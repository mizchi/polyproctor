// Playwright's side of proctor's gate (src/executor.ts, Adapter.gate): a suite's batches stop as
// one Playwright run does. Playwright loads every test file before it runs a test, and a file that
// does not load (a syntax error, an import that fails) stops the run before any test runs. A suite
// in several batches is several runs, each loading only its own files. So:
//
//   - each batch (PROCTOR_GATE=<dir>, PROCTOR_GATE_ID=<its name>) says which of its files did not
//     load (<dir>/collected-<id>.json) and, before its tests run (onBegin), waits until every
//     planned batch (<dir>/plan.json) has said so or has ended (<dir>/exit-<id>, the executor's);
//   - the gate, `playwright test --list --reporter=<this file>` with PROCTOR_GATE_WRITE=<dir>, loads
//     the files of the batches that had not started when the first did (<dir>/gate.json) and writes
//     <dir>/collected.json;
//   - when a file did not load, a batch writes each of its tests as one that did not run
//     (<dir>/stopped-<id>.json, which the executor reads when the batch's report does not say so)
//     and ends with Playwright's status for it (1).
//
// As a reporter of its own (--reporter=json,<this file>) it writes the JSON report of such a run
// (PLAYWRIGHT_JSON_OUTPUT_FILE); src/playwright-tap-reporter.mjs does the same with its TAP. Next
// to a command's own reporters (PW_TEST_REPORTER=<this file>, which Playwright adds to them: junit,
// html, a project's own) the batch ends before they write: stopped-<id>.json is its report then.
//
// A batch that starts with the first, held (PROCTOR_HOLD=<file>, written when its turn comes;
// PROCTOR_HOLD_PID, the executor's process), waits for it once the gate let it through (onBegin),
// its files loaded, as pytest's (src/pytest_gate.py). A run that sets up before it loads its files
// (a global setup or teardown, a web server, a plugin) waits before that (onConfigure): its setup
// is not to run beside the batches that run. Its files are then loaded apart first, as the gate
// loads them (playwright test --list, which sets nothing up), and said as its own: the files of all
// the held batches at once (<dir>/gate.json's held), by the first of them to get there
// (<dir>/apart.lock), whose answer the others take (<dir>/apart.json). Each wait (the gate's, its
// turn's) goes to <dir>/waits-<id>.json, when and with what CPU: what the executor takes out of the
// batch's time; and Playwright's clock is set back by it (playwright-core's time origin), so that
// the run's globalTimeout, which Playwright counts from before onConfigure, is not spent waiting;
// the timer Playwright sets for it once onConfigure returns (before onBegin) is taken as it is set
// and put off by each wait after (a Node timer's own refresh), so a held batch with a globalTimeout
// and no setup waits once its files are loaded too, and loads them once.
//
// The run's .last-run.json (what --last-failed reads, in the first project's outputDir) is each
// batch's own as Playwright writes it; once it is written (onExit), the batch writes its tests, the
// ones that ran and the ones that failed or did not run, to <dir>/lastrun-<id>.json, and the file
// again from all of them, as one run writes it: a test that a later batch (a retry) ran is as that
// batch left it.

import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, promises as fsp, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ME = fileURLToPath(import.meta.url);

const read = (f) => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return undefined;
  }
};
const write = (f, data) => {
  writeFileSync(`${f}.${process.pid}`, JSON.stringify(data));
  renameSync(`${f}.${process.pid}`, f);
};
const pause = new Int32Array(new SharedArrayBuffer(4));

/**
 * Playwright's clock set back by ms (playwright-core's, each copy this process loaded: its time
 * origin later, its monotonic time earlier, the wall clock they make the same): Playwright's
 * deadlines, the globalTimeout's first, do not count a wait of ours. Nothing where it is not there.
 */
function setBack(ms) {
  if (!(ms > 0)) return;
  for (const [k, m] of Object.entries(createRequire(import.meta.url).cache)) {
    if (!/playwright-core[\\/]lib[\\/]coreBundle\.js$/.test(k)) continue;
    const iso = m?.exports?.iso;
    if (typeof iso?.setTimeOrigin === 'function' && typeof iso.timeOrigin === 'function') iso.setTimeOrigin(iso.timeOrigin() + ms);
  }
}

/** whether a Node timer can be put off (its _idleTimeout, then refresh) */
const canPutOff = (() => {
  const t = setTimeout(() => {}, 1);
  clearTimeout(t);
  return typeof t?._idleTimeout === 'number' && typeof t?.refresh === 'function';
})();

/**
 * the timer Playwright sets for a run's globalTimeout (ms), synchronously once onConfigure returns
 * (its task runner's timeout watcher): the first setTimeout of about that delay (less what it took
 * to get there) before a microtask runs, then setTimeout is itself again. Its timer and when it was
 * set, or nothing.
 */
function takeTimer(ms) {
  const got = {};
  const set = globalThis.setTimeout;
  const back = () => {
    if (globalThis.setTimeout === take) globalThis.setTimeout = set;
  };
  function take(fn, delay, ...rest) {
    const t = set.call(this, fn, delay, ...rest);
    if (!got.timer && typeof delay === 'number' && delay <= ms && delay > ms - 5000) {
      Object.assign(got, { timer: t, at: Date.now(), delay });
      back();
    }
    return t;
  }
  globalThis.setTimeout = take;
  queueMicrotask(back);
  return got;
}

/** whether a process is there */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code !== 'ESRCH';
  }
}

/** the CPU (ms) of this process's children that ended (/proc/self/stat: cutime, cstime); 0 without /proc */
function childrenCpuMs() {
  try {
    const f = readFileSync('/proc/self/stat', 'utf8');
    const rest = f.slice(f.lastIndexOf(')') + 2).split(' ');
    return (Number(rest[13]) + Number(rest[14])) * 10;
  } catch {
    return 0;
  }
}

/** the files that did not load, once every planned batch is accounted for; undefined until then */
function answer(gate) {
  const plan = read(join(gate, 'plan.json'));
  const ended = existsSync(join(gate, 'exit'));
  const said = read(join(gate, 'collected.json'));
  if (!plan) return said ? new Set(said.errors ?? []) : ended ? new Set() : undefined;
  const g = read(join(gate, 'gate.json'));
  const covers = g ? new Set(g.covers ?? []) : undefined;
  const errors = new Set();
  for (const b of plan.batches ?? []) {
    const mine = read(join(gate, `collected-${b}.json`));
    if (mine) for (const e of mine.errors ?? []) errors.add(e);
    else if (existsSync(join(gate, `exit-${b}`))) continue;
    else if (covers?.has(b) && (said || ended)) continue;
    else return undefined;
  }
  if (said && covers?.size) for (const e of said.errors ?? []) errors.add(e);
  return errors;
}

/**
 * Whether a run sets up before it loads its tests: a global setup or teardown, a web server, a
 * plugin (not Playwright's own git information), as its configuration says (Playwright's whole
 * configuration, behind the one reporters see); yes when that cannot be read.
 */
export function setsUp(config) {
  const sym = config && Object.getOwnPropertySymbols(config).find((x) => x.description === 'configInternalSymbol');
  const c = sym ? config[sym] : undefined;
  if (!c || !Array.isArray(c.globalSetups) || !Array.isArray(c.webServers) || !Array.isArray(c.plugins)) return true;
  return c.globalSetups.length > 0 || (c.globalTeardowns?.length ?? 0) > 0 || c.webServers.length > 0 || c.plugins.some((p) => !/gitCommitInfo/.test(p.factory?.name ?? ''));
}

/**
 * the run's command line (playwright's cli, test, its options), listing with this reporter, as the
 * gate does (src/adapters.ts, inferredGate); with files, those for its own (mine: its units)
 */
export function listArgs(argv, files) {
  const out = [];
  const mine = new Set(files?.mine ?? []);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (/^--(?:reporter|workers|retries)=/.test(a) || /^-j\d+$/.test(a) || a === '--list' || mine.has(a)) continue;
    if (/^(?:--reporter|--workers|--retries|-j)$/.test(a)) {
      i++;
      continue;
    }
    out.push(a);
  }
  return [...out, ...(files?.all ?? []), `--reporter=${ME}`, '--list'];
}

/**
 * The gate's part in a reporter: onBegin(config, suite) says whether the run goes on (undefined)
 * or how many files did not load (the batch stops: stop() then ends it); onError and onEnd note the
 * batch's own files that did not load. onConfigure: a held batch's turn, when its run sets up.
 */
export class Gate {
  constructor() {
    this.gate = process.env.PROCTOR_GATE;
    this.me = process.env.PROCTOR_GATE_ID;
    this.out = process.env.PROCTOR_GATE_WRITE;
    this.hold = process.env.PROCTOR_HOLD;
    this.holdPid = process.env.PROCTOR_HOLD_PID;
    this.errors = new Set();
    this.said = false;
    this.waits = [];
    this.started = Date.now();
  }

  /** a wait of the batch (or its gate's work): when (epoch ms) and its CPU (its children's too), for the executor (waits-<id>.json) */
  waited(fn) {
    const from = Date.now();
    const c = process.cpuUsage();
    const k = childrenCpuMs();
    try {
      return fn();
    } finally {
      const u = process.cpuUsage(c);
      const to = Date.now();
      this.waits.push({ from, to, cpuMs: (u.user + u.system) / 1000 + childrenCpuMs() - k });
      if (this.gate && this.me && existsSync(this.gate)) write(join(this.gate, `waits-${this.me}.json`), this.waits);
      setBack(to - from);
      this.putOff(to - from);
    }
  }

  /** the run's globalTimeout timer (taken as Playwright set it) put off by a wait of ms */
  putOff(ms) {
    const t = this.timer?.timer;
    if (!t || !(ms > 0) || t._destroyed) return;
    this.timer.delay += ms;
    t._idleTimeout = Math.max(1, this.timer.at + this.timer.delay - Date.now());
    t.refresh();
  }

  /** a held batch's wait for its turn (its file): the run ends when the executor that held it is gone */
  turn() {
    const go = this.hold;
    if (!go) return;
    this.hold = undefined;
    this.waited(() => {
      let looked = Date.now();
      while (!existsSync(go)) {
        Atomics.wait(pause, 0, 0, 5);
        if (!this.holdPid || Date.now() - looked < 1000) continue;
        looked = Date.now();
        try {
          process.kill(Number(this.holdPid), 0);
        } catch (e) {
          if (e?.code !== 'ESRCH') continue;
          process.stderr.write('the run that held this batch is gone\n');
          process.exit(1);
        }
      }
    });
  }

  /**
   * before the run sets up: a held batch whose run sets up loads its files apart and waits for its
   * turn here. One with a globalTimeout takes the timer Playwright sets for it once this returns,
   * to put it off by its waits after; where a Node timer cannot be put off, it waits here too
   * (Playwright's clock set back by the wait, the timer set after does not count it).
   */
  onConfigure(config) {
    if (this.out || !this.gate || !this.me || !existsSync(this.gate)) return;
    this.holdHere(config);
    this.clearOnce(config);
  }

  holdHere(config) {
    if (!this.hold) return;
    const timed = config?.globalTimeout > 0;
    if (timed && canPutOff && !setsUp(config)) {
      this.timer = takeTimer(config.globalTimeout);
      return;
    }
    if (!(setsUp(config) || timed)) return;
    // (when they cannot be loaded apart, it waits once they are loaded, as any held batch; loading
    // them apart is the gate's work, not the batch's run: out of its time as its waits)
    if (this.waited(() => this.loadHeld())) this.turn();
  }

  /**
   * the run's output (each project's outputDir: test-results) cleared once for the suite's batches,
   * as one run of Playwright clears it, not by each batch as it starts (which takes what those that
   * run already put there: traces, screenshots): by the first to get here (output.lock, its pid),
   * Playwright's own clear let through; the others' clear waits for that one's (output.done, or the
   * first gone) and leaves the output as it is. (A batch held before its run sets up gets here after
   * its turn: the first to clear is one that runs.)
   */
  clearOnce(config) {
    const dirs = new Set((config?.projects ?? []).map((p) => p?.outputDir).filter((d) => typeof d === 'string' && d).map((d) => resolve(d)));
    if (!dirs.size || typeof fsp?.rm !== 'function') return;
    const lock = join(this.gate, 'output.lock');
    const done = join(this.gate, 'output.done');
    let fd;
    try {
      fd = openSync(lock, 'wx');
    } catch {}
    const first = fd !== undefined;
    const said = () => {
      if (!existsSync(done)) write(done, { pid: process.pid });
    };
    if (first) {
      writeSync(fd, String(process.pid));
      closeSync(fd);
      this.cleared = said;
      process.once('exit', said);
    }
    const rm = fsp.rm;
    const back = () => {
      if (fsp.rm === take) fsp.rm = rm;
    };
    this.unclear = back;
    const clearing = [];
    // the first's clear, once it is through; the others', once the first's is
    const theirs = (path, rest) =>
      new Promise((res) => {
        let looked = Date.now();
        const look = () => {
          if (existsSync(done)) return res();
          if (Date.now() - looked >= 1000) {
            looked = Date.now();
            let pid = 0;
            try {
              pid = Number(readFileSync(lock, 'utf8')) || 0;
            } catch {}
            if (pid && !alive(pid) && !existsSync(done)) return res(rm(path, ...rest));
          }
          setTimeout(look, 5);
        };
        look();
      });
    const take = (path, ...rest) => {
      const at = typeof path === 'string' ? resolve(path) : undefined;
      if (!at || !dirs.has(at)) return rm(path, ...rest);
      dirs.delete(at);
      if (!dirs.size) back();
      if (!first) return theirs(path, rest);
      const r = rm(path, ...rest);
      clearing.push(r);
      // (Playwright clears them all at once: said when they all are)
      if (clearing.length === 1) queueMicrotask(() => Promise.allSettled(clearing).then(said));
      return r;
    };
    fsp.rm = take;
  }

  /**
   * the held batches' files loaded apart once, by the first to get here (apart.lock, its pid), for
   * all of them (gate.json's held: each one's units), their answer in apart.json; the others take
   * it (or load their own when that one is gone). Whether they were loaded.
   */
  loadHeld() {
    const held = read(join(this.gate, 'gate.json'))?.held;
    if (!held?.[this.me] || Object.keys(held).length < 2) return this.loadApart();
    const lock = join(this.gate, 'apart.lock');
    const done = join(this.gate, 'apart.json');
    let fd;
    try {
      fd = openSync(lock, 'wx');
    } catch {}
    if (fd !== undefined) {
      writeSync(fd, String(process.pid));
      closeSync(fd);
      const ok = this.loadApart({ mine: held[this.me], all: [...new Set(Object.values(held).flat())] });
      write(done, { ok, errors: [...this.errors] });
      return ok;
    }
    let looked = Date.now();
    while (!existsSync(done)) {
      Atomics.wait(pause, 0, 0, 5);
      if (Date.now() - looked < 1000) continue;
      looked = Date.now();
      let pid = 0;
      try {
        pid = Number(readFileSync(lock, 'utf8')) || 0;
      } catch {}
      if (pid && !alive(pid) && !existsSync(done)) return this.loadApart();
    }
    const a = read(done);
    if (!a?.ok) return false;
    for (const e of a.errors ?? []) this.errors.add(e);
    this.tell();
    return true;
  }

  /** the batch's files (or files: those for its own) loaded as the gate loads them (no setup), said as its own; whether they were */
  loadApart(files) {
    const dir = mkdtempSync(join(process.env.PROCTOR_TMP ?? tmpdir(), 'proctor-pw-'));
    try {
      const env = { ...process.env, PROCTOR_GATE_WRITE: dir };
      for (const k of ['PROCTOR_GATE', 'PROCTOR_GATE_ID', 'PROCTOR_HOLD', 'PROCTOR_HOLD_PID', 'PW_TEST_REPORTER', 'PLAYWRIGHT_JSON_OUTPUT_FILE']) delete env[k];
      spawnSync(process.execPath, [...process.execArgv, ...listArgs(process.argv.slice(1), files)], { cwd: process.cwd(), env, stdio: 'ignore' });
      const said = read(join(dir, 'collected.json'));
      if (!said) return false;
      for (const e of said.errors ?? []) this.errors.add(e);
      this.tell();
      return true;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** a file that did not load (an error with a place, before any test ran) */
  onError(error) {
    if (error?.location?.file) this.errors.add(error.location.file);
  }

  tell() {
    if (this.said) return;
    this.said = true;
    if (this.out) write(join(this.out, 'collected.json'), { errors: [...this.errors] });
    else if (this.gate && this.me && existsSync(this.gate)) write(join(this.gate, `collected-${this.me}.json`), { errors: [...this.errors] });
  }

  onBegin(config, suite) {
    this.rootDir = config?.rootDir;
    this.config = config;
    this.suite = suite;
    // (the clear is behind: Playwright clears before it loads)
    this.unclear?.();
    this.cleared?.();
    // a file that did not load: Playwright begins with no test (and says why after): it runs none, so it need not wait
    if (this.out || !this.gate || !existsSync(this.gate) || !suite.allTests().length) return undefined;
    this.tell();
    let errors;
    this.waited(() => {
      while (!(errors = answer(this.gate))) Atomics.wait(pause, 0, 0, 5);
    });
    if (!errors.size) {
      this.turn();
      return undefined;
    }
    // its tests did not run: what the executor takes as the batch's report when the runner's says nothing
    const n = errors.size;
    const tests = suite.allTests().map((t) => {
      const path = t.titlePath();
      const at = path.findIndex((x) => x && t.location.file.endsWith(x));
      return { file: relative(process.cwd(), t.location.file), name: path.slice(at + 1) };
    });
    write(join(this.gate, `stopped-${this.me}.json`), { n, why: whyNot(n), tests });
    return n;
  }

  onEnd(result) {
    this.tell();
    this.result = result;
    this.ended = Date.now();
  }

  /**
   * the run's .last-run.json as one run of the suite's batches writes it (once Playwright wrote this
   * batch's: onExit): the tests each batch ran, the last to run a test saying whether it failed
   */
  onExit() {
    if (this.out || !this.gate || !this.me || !existsSync(this.gate) || !this.suite || this.ended === undefined) return;
    const file = lastRunFile(this.config, this.started);
    if (!file) return;
    const tests = this.suite.allTests();
    write(join(this.gate, `lastrun-${this.me}.json`), {
      at: this.ended,
      status: this.result?.status,
      ran: tests.map((t) => t.id),
      failed: tests.filter((t) => !t.ok() || didNotRun(t)).map((t) => t.id),
    });
    // each batch writes it once its own is there, from all there are then, until no other came meanwhile
    for (let seen; ; ) {
      const names = readdirSync(this.gate).filter((f) => /^lastrun-.*\.json$/.test(f)).sort();
      if (names.join('\0') === seen) return;
      seen = names.join('\0');
      const runs = names.map((f) => read(join(this.gate, f))).filter(Boolean).sort((a, b) => a.at - b.at);
      const failed = new Map();
      for (const r of runs) {
        const f = new Set(r.failed);
        for (const id of r.ran) failed.set(id, f.has(id));
      }
      const ids = [...failed].filter(([, f]) => f).map(([id]) => id);
      const bad = runs.map((r) => r.status).find((x) => x === 'interrupted' || x === 'timedout');
      write(file, { status: bad ?? (ids.length ? 'failed' : 'passed'), failedTests: ids });
    }
  }

  /** a batch stopped at the gate: its status as Playwright's for files that do not load */
  stop() {
    process.exit(1);
  }
}

/** a test Playwright's .last-run.json takes as failed though it did not fail: it did not run (packages/playwright/src/runner/lastRun.ts) */
const didNotRun = (t) => t.outcome() === 'skipped' && !t.results.some((r) => r.status === 'interrupted') && (!t.results.length || t.expectedStatus !== 'skipped');

/**
 * the .last-run.json Playwright wrote for this run (started then): where PLAYWRIGHT_LAST_RUN_OUTPUT_FILE
 * or --last-failed-file says, else in a project's outputDir (the first of those it runs: the newest
 * there is). A file's time is the kernel's coarse clock, some milliseconds behind Date.now().
 */
function lastRunFile(config, started) {
  const argv = process.argv;
  const i = argv.findIndex((a) => a === '--last-failed-file' || a.startsWith('--last-failed-file='));
  const over = i < 0 ? process.env.PLAYWRIGHT_LAST_RUN_OUTPUT_FILE : argv[i].includes('=') ? argv[i].slice(argv[i].indexOf('=') + 1) : argv[i + 1];
  const files = over ? [resolve(process.cwd(), over)] : [...new Set((config?.projects ?? []).map((p) => join(p.outputDir, '.last-run.json')))];
  let best;
  for (const f of files) {
    try {
      const t = statSync(f).mtimeMs;
      if (t >= started - 1000 && (!best || t > best.t)) best = { f, t };
    } catch {}
  }
  return best?.f;
}

export const whyNot = (n) => `the test did not run: ${n} error${n === 1 ? '' : 's'} while loading the test files`;

/** Playwright's JSON report of a run whose tests did not run (n files did not load) */
function skippedReport(config, suite, n) {
  const files = new Map();
  const specOf = (t) => {
    const path = t.titlePath();
    const file = relative(config.rootDir, t.location.file);
    const at = path.findIndex((x) => x && t.location.file.endsWith(x));
    const groups = path.slice(at + 1, -1);
    let s = files.get(file);
    if (!s) files.set(file, (s = { title: file, file, line: 0, column: 0, specs: [], suites: [] }));
    for (const g of groups) {
      let c = s.suites.find((x) => x.title === g);
      if (!c) s.suites.push((c = { title: g, file, line: 0, column: 0, specs: [], suites: [] }));
      s = c;
    }
    s.specs.push({
      title: t.title,
      ok: true,
      tags: [],
      file,
      line: t.location.line,
      column: t.location.column,
      tests: [{ timeout: 0, annotations: [], expectedStatus: 'skipped', projectName: t.parent?.project?.()?.name ?? '', status: 'skipped', results: [{ status: 'skipped', duration: 0, errors: [], error: { message: whyNot(n) }, startTime: new Date().toISOString() }] }],
    });
  };
  for (const t of suite.allTests()) specOf(t);
  return { config: { rootDir: config.rootDir }, suites: [...files.values()], errors: [], stats: { expected: 0, unexpected: 0, flaky: 0, skipped: suite.allTests().length } };
}

/**
 * The configuration and the suite of onBegin, as Playwright gives them to a reporter of its v2
 * (onConfigure(config), then onBegin(suite): the configuration before the run sets up) or, where it
 * does not know them, of its first (onBegin(config, suite)).
 */
export const begun = (r, a, b) => (b ? [a, b] : [r.config, a]);

/** the reporter of the gate (--list) and of a batch whose report is Playwright's JSON */
export default class GateReporter {
  constructor() {
    this.g = new Gate();
  }

  version() {
    return 'v2';
  }

  printsToStdio() {
    return false;
  }

  onConfigure(config) {
    this.config = config;
    this.g.onConfigure(config);
  }

  onBegin(a, b) {
    const [config, suite] = begun(this, a, b);
    const n = this.g.onBegin(config, suite);
    if (!n) return;
    const f = process.env.PLAYWRIGHT_JSON_OUTPUT_FILE;
    if (f) writeFileSync(f, JSON.stringify(skippedReport(config, suite, n)));
    this.g.stop();
  }

  onError(error) {
    this.g.onError(error);
  }

  onEnd(result) {
    this.g.onEnd(result);
  }

  onExit() {
    this.g.onExit();
  }
}
