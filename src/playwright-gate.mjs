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

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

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
 * The gate's part in a reporter: onBegin(config, suite) says whether the run goes on (undefined)
 * or how many files did not load (the batch stops: stop() then ends it); onError and onEnd note the
 * batch's own files that did not load.
 */
export class Gate {
  constructor() {
    this.gate = process.env.PROCTOR_GATE;
    this.me = process.env.PROCTOR_GATE_ID;
    this.out = process.env.PROCTOR_GATE_WRITE;
    this.errors = new Set();
    this.said = false;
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
    // a file that did not load: Playwright begins with no test (and says why after): it runs none, so it need not wait
    if (this.out || !this.gate || !existsSync(this.gate) || !suite.allTests().length) return undefined;
    this.tell();
    let errors;
    while (!(errors = answer(this.gate))) Atomics.wait(pause, 0, 0, 5);
    if (!errors.size) return undefined;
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

  onEnd() {
    this.tell();
  }

  /** a batch stopped at the gate: its status as Playwright's for files that do not load */
  stop() {
    process.exit(1);
  }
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

/** the reporter of the gate (--list) and of a batch whose report is Playwright's JSON */
export default class GateReporter {
  constructor() {
    this.g = new Gate();
  }

  printsToStdio() {
    return false;
  }

  onBegin(config, suite) {
    const n = this.g.onBegin(config, suite);
    if (!n) return;
    const f = process.env.PLAYWRIGHT_JSON_OUTPUT_FILE;
    if (f) writeFileSync(f, JSON.stringify(skippedReport(config, suite, n)));
    this.g.stop();
  }

  onError(error) {
    this.g.onError(error);
  }

  onEnd() {
    this.g.onEnd();
  }
}
