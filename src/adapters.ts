// Adapters: the only runner-specific code. Each one knows how to
//   discover units, build an invocation for (units, k workers), and
//   read per-unit durations back from the runner's machine-readable report,
//   and its test cases (src/results.ts) for the reporters.
// The orchestrator never looks inside the runner beyond this. The 'command' adapter is all of it
// as data: a command line, a discovery command or glob, and the format its results come in.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, closeSync, constants, existsSync, globSync, openSync, readFileSync, readdirSync, readSync, statSync } from 'node:fs';
import { delimiter, dirname, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { AdapterName, CommandSpec, SuiteSpec } from './model.ts';
import { LLVM_TARGET_DIR, suiteRelative as relTo } from './coverage.ts';
import type { CargoNames, StreamParser, TestCase } from './results.ts';
import { libtestBinaryTimes, parseAll, parseE2eJson, parseJunit, parsePlaywrightJson, parseVitestJson, parser, unitsOf } from './results.ts';

const run = promisify(execFile);

/** directories no discovery looks in: dependencies, build output, caches, reports */
const SKIPPED_DIRS = new Set(['node_modules', '.git', '.proctor', '.proctor-out', 'test-results', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.venv', '.e2e', 'coverage', 'target', '_build', '.mooncakes']);
/** files whose text can change what a runner discovers (a target, a test path, a test dir) */
const MANIFESTS = /^(Cargo\.toml|go\.mod|go\.work|package\.json|pyproject\.toml|pytest\.ini|setup\.cfg|tox\.ini|conftest\.py|dune|dune-project|moon\.(pkg|mod)\.json|(playwright|vitest|e2e)\.config\.[cm]?[jt]s)$/;

/**
 * The tree a suite's discovery reads: the paths of the files under cwd (less SKIPPED_DIRS) and the text
 * of its manifests, as a hash. A test file added or removed, or a manifest changed, changes it; an
 * edit inside a file does not.
 */
/** a Go file's build constraint lines, from its head up to its package clause */
function goConstraints(file: string): string {
  let head = '';
  try {
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(8192);
      head = buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString('utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return '';
  }
  const out: string[] = [];
  for (const l of head.split('\n')) {
    if (/^\s*package\s/.test(l)) break;
    if (/^\/\/(go:build\s|\s*\+build\s)/.test(l)) out.push(l.trim());
  }
  return out.join('\n');
}

export function treeKey(cwd: string): string {
  const h = createHash('sha1');
  const walk = (dir: string, rel: string) => {
    let es;
    try {
      es = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of es.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIPPED_DIRS.has(e.name)) walk(join(dir, e.name), r);
      } else if (e.isFile()) {
        h.update(`${r}\n`);
        if (MANIFESTS.test(e.name)) h.update(readFileSync(join(dir, e.name)));
        // whether go builds a test file: its build constraints (//go:build, // +build) before its package clause
        else if (e.name.endsWith('_test.go')) h.update(goConstraints(join(dir, e.name)));
      }
    }
  };
  walk(cwd, '');
  return h.digest('hex').slice(0, 16);
}

export interface Invocation {
  argv: string[];
  env?: Record<string, string>;
}

/** A batch the runner runs with nothing of ours in between (Adapter.fast). */
export interface FastInvocation extends Invocation {
  /** a parser of its stream as it comes, in place of the adapter's */
  live?(suite: string): StreamParser;
  /** its output as invocation's would have been, once it has ended */
  post?(stdout: string, code: number): Promise<string>;
}

/** a test a batch runs alone of its unit: its file (the unit) and its names from the outermost group */
export interface SelectedTest {
  file: string;
  name: string[];
}

export interface UnitResult {
  path: string;
  ms: number;
  ok: boolean;
  /** epoch ms, when the runner reports it */
  startedAt?: number;
}

export interface Adapter {
  discover(cwd: string): Promise<string[]>;
  /**
   * What discovery depends on, cheaply (a glob's files themselves); a cache of the units stands while
   * it is the same. Without it: the suite's tree (treeKey).
   */
  discoveryKey?(cwd: string): string;
  /**
   * grep: a regex of the test names to run, when the batch runs only some (adapters that cannot filter
   * run all); tests: the same tests by file and names, for runners that take them one by one
   */
  invocation(cwd: string, units: string[], workers: number, outDir: string, grep?: string, tests?: SelectedTest[]): Invocation;
  /**
   * The batch with nothing of ours between the runner and its tests, where it can be (the executor
   * asks when no gate holds the suite's batches; env: the batch's environment, less the
   * invocation's): undefined, and invocation runs it.
   */
  fast?(cwd: string, units: string[], workers: number, outDir: string, grep?: string, tests?: SelectedTest[], env?: Record<string, string | undefined>): Promise<FastInvocation | undefined>;
  /**
   * Whether invocation takes, among a batch's tests, a unit whole as { file, name: [] }: a batch of
   * whole units and some tests of others then runs each as it is to (src/executor.ts); without it,
   * that batch runs them all whole.
   */
  wholeInTests?: boolean;
  /** cases: the batch's cases, when the executor already has them (read from the stream) */
  parse(cwd: string, outDir: string, stdout: string, cases?: TestCase[], units?: string[]): UnitResult[];
  /** The batch's test cases, from the same report. */
  cases?(cwd: string, outDir: string, stdout: string, suite: string): TestCase[];
  /** A parser for the runner's stdout as it comes, when its results are a stream there. */
  live?(cwd: string, suite: string, tests?: SelectedTest[]): StreamParser;
  /** Prior for the per-unit isolation cost (fork, import, test binary link), before history has data. */
  perUnitOverheadPriorMs: number;
  /** The runner refuses to write its report outside the project directory. */
  outDirInCwd?: boolean;
  /**
   * A first look at all the units of the suite's batches (a build, a collection), which they wait
   * for: when one does not build or collect, all of them stop, as one run of the runner over them
   * does. The executor runs it when a suite has several batches, with PROCTOR_GATE_WRITE=dir, and
   * gives each batch (and retry) PROCTOR_GATE=dir and PROCTOR_GATE_ID, the batch's name there
   * (src/cargo-each.mjs, src/pytest_gate.py, src/playwright-gate.mjs); it writes dir/exit when the
   * gate ends.
   */
  gate?(cwd: string, units: string[], dir: string): Invocation | undefined;
  /**
   * The batches say what they found themselves, as they start (dir/collected-<id>.json; the executor
   * writes dir/exit-<id> when one ends): the gate then looks only at the units of the batches that had
   * not started when the first did (dir/gate.json says which; none, and no gate, when they all start
   * together), and the batches wait for the planned ones (dir/plan.json). Without it, the gate looks
   * at all the units at once (a build, which the batches use).
   */
  batchesGate?: boolean;
  /**
   * With batchesGate: a batch waits, once it has collected and the gate let it through, until its
   * file is there (PROCTOR_HOLD=file; PROCTOR_HOLD_PID, the executor's process). The batches that
   * have not started when the first does then start with it, held, in place of a gate over their
   * units, as many as the memory takes (the gate for the others): each collects once
   * (src/pytest_gate.py). Playwright's (src/playwright-gate.mjs) wait so too, or, where the run sets
   * up before it loads its files (a global setup, a web server), before that, their files loaded
   * apart (playwright test --list) first.
   */
  holds?: boolean;
}

/** proctor's own directory, {ppr} in a command: its helpers (src/node-each.mjs, src/go-tap.mjs, the reporters and plugins) */
export const PKG = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');

/** The node_modules/.bin directories from dir up to /, then proctor's own: where a suite's command finds its runner, as in npm scripts. */
export function binDirs(dir: string): string[] {
  const out: string[] = [];
  for (let d = resolve(dir); ; d = dirname(d)) {
    const b = join(d, 'node_modules', '.bin');
    if (existsSync(b)) out.push(b);
    if (dirname(d) === d) break;
  }
  const own = join(PKG, 'node_modules', '.bin');
  return out.includes(own) || !existsSync(own) ? out : [...out, own];
}

/** PATH with the .bin directories of binDirs(dir) in front */
export const pathFor = (dir: string, path = process.env.PATH ?? '') => [...binDirs(dir), ...(path ? [path] : [])].join(delimiter);

/**
 * Why a command suite's runner would not start, or undefined: its program (`run[0]`, with {root},
 * {ppr} and {cwd} filled in) is no file it can run, by its path from cwd or on PATH with the
 * node_modules/.bin of binDirs(cwd) in front, as the batch looks for it (§94). Undefined too when
 * it cannot tell: another placeholder in it or in PATH, or Windows (PATHEXT, .cmd shims).
 */
export function missingProgram(spec: CommandSpec, cwd: string, root: string, path = process.env.PATH ?? ''): string | undefined {
  if (process.platform === 'win32' || !spec.run[0]) return undefined;
  const prog = expand(spec.run[0], { root, ppr: PKG, cwd });
  if (/\{\w+\}/.test(prog) || /\{\w+\}/.test(path)) return undefined;
  const runs = (f: string) => {
    try {
      accessSync(f, constants.X_OK);
      return statSync(f).isFile();
    } catch {
      return false;
    }
  };
  if (prog.includes('/')) {
    const f = resolve(cwd, prog);
    if (runs(f)) return undefined;
    return existsSync(f) ? `${f} is not a file it can run` : `${f} is not there`;
  }
  // (an empty entry of PATH is the directory it runs in)
  if (pathFor(cwd, path).split(delimiter).some((d) => runs(join(d || cwd, prog)))) return undefined;
  return `${prog} is in no directory of PATH, nor in a node_modules/.bin from ${cwd} up`;
}

/** a runner's executable: the nearest node_modules/.bin that has it, from the project root up, then proctor's own */
const bin = (root: string, name: string) => binDirs(root).map((d) => join(d, name)).find((f) => existsSync(f)) ?? join(root, 'node_modules', '.bin', name);
/** Playwright's reporter for the gate (and the batches' wait at it) */
const PW_GATE = join(PKG, 'src', 'playwright-gate.mjs');
/** PYTHONPATH with proctor's plugins (src/pytest_proctor.py, src/pytest_gate.py) in front */
const withOurPython = () => [join(PKG, 'src'), process.env.PYTHONPATH].filter(Boolean).join(delimiter);

/** The adapter of a suite; a name is enough for every adapter but 'command'. */
export function adapterFor(suite: AdapterName | SuiteSpec, root: string): Adapter {
  const name = typeof suite === 'string' ? suite : suite.adapter;
  switch (name) {
    case 'command': {
      const spec = typeof suite === 'string' ? undefined : suite.command;
      if (!spec) throw new Error(`suite ${typeof suite === 'string' ? '' : suite.name}: adapter 'command' needs a "command" spec`);
      return commandAdapter(spec, root);
    }
    case 'vitest':
      return {
        perUnitOverheadPriorMs: 80,
        async discover(cwd) {
          const { stdout } = await run(bin(root, 'vitest'), ['list', '--filesOnly', '--json'], { cwd });
          return (JSON.parse(stdout) as { file: string }[]).map((f) => relative(cwd, f.file)).sort();
        },
        invocation(cwd, units, k, out) {
          return {
            argv: [bin(root, 'vitest'), 'run', '--reporter=json', `--outputFile=${join(out, 'vitest.json')}`, `--maxWorkers=${k}`, ...units],
          };
        },
        parse(cwd, out) {
          const r = JSON.parse(readFileSync(join(out, 'vitest.json'), 'utf8'));
          return r.testResults.map((t: any) => ({
            path: relative(cwd, t.name),
            ms: t.endTime - t.startTime,
            ok: t.status === 'passed',
            startedAt: t.startTime,
          }));
        },
        cases: (cwd, out, _stdout, suite) => parseVitestJson(readFileSync(join(out, 'vitest.json'), 'utf8'), suite, relTo(cwd)),
      };

    case 'playwright':
      return {
        perUnitOverheadPriorMs: 20,
        async discover(cwd) {
          const { stdout } = await run(bin(root, 'playwright'), ['test', '--list', '--reporter=json'], { cwd, maxBuffer: 64 << 20 });
          const r = JSON.parse(stdout);
          return r.suites.map((s: any) => relative(cwd, join(r.config.rootDir, s.file))).sort();
        },
        invocation(cwd, units, k, out) {
          return {
            // proctor retries (src/executor.ts) and shards (src/shard.ts) itself: Playwright's retries stay off
            // (src/playwright-gate.mjs: the batches stop, as one Playwright run does, when a file does not load)
            argv: [bin(root, 'playwright'), 'test', `--reporter=json,${PW_GATE}`, '--retries=0', `--workers=${k}`, ...units],
            env: { PLAYWRIGHT_JSON_OUTPUT_FILE: join(out, 'playwright.json') },
          };
        },
        gate: (_cwd, units) => ({ argv: [bin(root, 'playwright'), 'test', '--list', `--reporter=${PW_GATE}`, ...units] }),
        batchesGate: true,
        holds: true,
        parse(cwd, out) {
          const r = JSON.parse(readFileSync(join(out, 'playwright.json'), 'utf8'));
          const acc = new Map<string, UnitResult>();
          const walk = (s: any) => {
            for (const sp of s.specs ?? [])
              for (const t of sp.tests)
                for (const res of t.results) {
                  const path = relative(cwd, join(r.config.rootDir, sp.file));
                  const prev = acc.get(path);
                  const started = Date.parse(res.startTime);
                  acc.set(path, {
                    path,
                    ms: (prev?.ms ?? 0) + res.duration,
                    ok: (prev?.ok ?? true) && (res.status === 'passed' || res.status === 'skipped'),
                    startedAt: Math.min(prev?.startedAt ?? Infinity, started),
                  });
                }
            for (const c of s.suites ?? []) walk(c);
          };
          for (const s of r.suites) walk(s);
          return [...acc.values()];
        },
        cases: (cwd, out, _stdout, suite) => parsePlaywrightJson(readFileSync(join(out, 'playwright.json'), 'utf8'), suite, relTo(cwd)),
      };

    case 'e2e':
      return {
        perUnitOverheadPriorMs: 50,
        outDirInCwd: true, // e2e run --output must be inside the project root
        async discover(cwd) {
          const { stdout } = await run(bin(root, 'e2e'), ['list', '--reporter', 'json'], { cwd, env: { ...process.env, E2E_TELEMETRY_DISABLED: '1' } });
          return [...new Set((JSON.parse(stdout).pairs as { file: string }[]).map((p) => p.file))].sort();
        },
        invocation(cwd, units, k, out) {
          return {
            argv: [bin(root, 'e2e'), 'run', '--reporter', 'json', '--workers', String(k), '--output', relative(cwd, out), ...units],
            env: { E2E_TELEMETRY_DISABLED: '1' },
          };
        },
        parse(cwd, out) {
          const r = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')).run;
          const acc = new Map<string, UnitResult>();
          for (const x of r.results) {
            if (!x.selected) continue;
            for (const a of x.attempts) {
              const prev = acc.get(x.file);
              acc.set(x.file, {
                path: x.file,
                ms: (prev?.ms ?? 0) + a.durationMs,
                ok: (prev?.ok ?? true) && x.status === 'passed',
                startedAt: Math.min(prev?.startedAt ?? Infinity, Date.parse(a.startedAt)),
              });
            }
          }
          return [...acc.values()];
        },
        cases: (cwd, out, _stdout, suite) => parseE2eJson(readFileSync(join(out, 'report.json'), 'utf8'), suite, relTo(cwd)),
      };

    case 'pytest':
      return {
        perUnitOverheadPriorMs: 5,
        // the files pytest collects, those that fail to collect too (src/pytest_proctor.py)
        async discover(cwd) {
          const env = { ...process.env, PYTHONPATH: withOurPython() };
          const { stdout } = await run('python3', ['-m', 'pytest', '--collect-only', '-p', 'no:cacheprovider', '-p', 'no:terminal', '-p', 'pytest_proctor', '--proctor-files'], { cwd, env, maxBuffer: 64 << 20 });
          return stdout.split('\n').filter(Boolean).sort();
        },
        // pytest has no workers without pytest-xdist: k is ignored, the
        // orchestrator gets parallelism by splitting into several invocations.
        // (src/pytest_gate.py: the batches stop, as one pytest does, when a file does not collect)
        invocation(cwd, units, _k, out) {
          return {
            argv: ['python3', '-m', 'pytest', '-q', '-p', 'no:cacheprovider', '-p', 'pytest_gate', '-o', 'junit_family=xunit1', `--junitxml=${join(out, 'junit.xml')}`, ...units],
            env: { PYTHONPATH: withOurPython() },
          };
        },
        gate: (_cwd, units) => ({ argv: ['python3', '-m', 'pytest', '--collect-only', '-q', '-p', 'no:cacheprovider', '-p', 'pytest_gate', ...units], env: { PYTHONPATH: withOurPython() } }),
        batchesGate: true,
        holds: true,
        parse(cwd, out) {
          const xml = readFileSync(join(out, 'junit.xml'), 'utf8');
          const acc = new Map<string, UnitResult>();
          for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
            const attr = (n: string) => new RegExp(`\\b${n}="([^"]*)"`).exec(m[1])?.[1];
            const path = attr('file')!;
            const failed = /<(failure|error)\b/.test(m[3] ?? '');
            const prev = acc.get(path);
            acc.set(path, { path, ms: (prev?.ms ?? 0) + Number(attr('time')) * 1000, ok: (prev?.ok ?? true) && !failed });
          }
          return [...acc.values()];
        },
        cases: (cwd, out, _stdout, suite) => parseJunit(readFileSync(join(out, 'junit.xml'), 'utf8'), suite, relTo(cwd)),
      };

    case 'cargo':
      return cargoAdapter(typeof suite === 'string' ? undefined : suite);

    case 'go':
      return goAdapter();
  }
}

/**
 * go test. A unit is a package with test files (go list: its build constraints and tags; not
 * testdata, nor another module's), './' and its directory. A batch is one go test -json over its
 * packages; the stream's cases name their unit by its import path, and the selected tests of a
 * retry go as -run '^(A|B)$'. As go test -json reports them, a test that did not finish (its binary
 * ended in it) is skipped, and a package that fails with no failed test (it did not build, TestMain
 * failed it, a test ended its binary) is a failed case named by its import path; its retry runs the
 * package whole, in a go test of its own when the batch also retries tests of other packages (-run
 * is go test's for all its packages). The binaries run through go test -exec (src/go-exec.sh, or
 * node's src/go-exec.mjs where there is no sh), which says a failed binary's exit status as go test
 * says it without -json, and runs GOFLAGS' -exec if it has one. (src/go-tap.mjs runs go test with a
 * test file as the unit, and its coverage per test.)
 */
const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const GO_EXEC_SH = fileURLToPath(new URL('../src/go-exec.sh', import.meta.url));
const GO_EXEC_MJS = fileURLToPath(new URL('../src/go-exec.mjs', import.meta.url));
/** a word as go's -exec takes it (quoted fields) */
const goQuote = (s: string) => (/^[\w./:@=+-]+$/.test(s) ? s : s.includes("'") ? JSON.stringify(s) : `'${s}'`);
/** go test -exec: ours, and the one GOFLAGS gives (ours replaces it on the command line, and runs it) */
function goExec(env: NodeJS.ProcessEnv = process.env): { flag: string[]; env: Record<string, string> } {
  const sh = (env.PROCTOR_GO_RUNNER ?? (process.platform === 'win32' ? 'node' : 'sh')) === 'sh';
  const theirs = /(?:^|\s)--?exec=(\S+)/.exec(env.GOFLAGS ?? '')?.[1];
  const prog = sh ? ['sh', GO_EXEC_SH] : [process.execPath, GO_EXEC_MJS];
  return { flag: ['-exec', prog.map(goQuote).join(' ')], env: theirs ? { PROCTOR_GO_EXEC: theirs } : {} };
}
export function goUnitOf(cwd: string) {
  const mod = /^module\s+(\S+)/m.exec(readFileSync(join(cwd, 'go.mod'), 'utf8'))![1];
  return (pkg: string) => (pkg === mod ? './' : pkg.startsWith(`${mod}/`) ? `./${pkg.slice(mod.length + 1)}` : pkg);
}

function goAdapter(): Adapter {
  return {
    perUnitOverheadPriorMs: 300, // each package is its own test binary: compile + link
    async discover(cwd) {
      const { stdout } = await run('go', ['list', '-e', '-f', '{{if or .TestGoFiles .XTestGoFiles}}{{.Dir}}{{end}}', './...'], { cwd, maxBuffer: 64 << 20 });
      return stdout.trim().split('\n').filter(Boolean).map((d) => './' + relative(cwd, d)).sort();
    },
    invocation(cwd, units, k, _out, _grep, tests) {
      const unit = goUnitOf(cwd);
      const exec = goExec();
      // -count=1: Go caches passing results, which would hide the work we want to schedule
      const go = (run: string[], pkgs: string[]) => ['go', 'test', '-json', '-count=1', `-p=${k}`, ...exec.flag, ...run, ...pkgs];
      if (!tests?.length) return { argv: go([], units), env: exec.env };
      // a package that failed by itself (its case named after it) runs whole; the others their
      // top-level tests (-run's levels would run more than they name of a test's subtests anyway)
      const whole = new Set(tests.filter((t) => t.name.length === 1 && unit(t.name[0]) === t.file).map((t) => t.file));
      const some = tests.filter((t) => !whole.has(t.file));
      const run = some.length ? ['-run', `^(${[...new Set(some.map((t) => reEscape(t.name[0])))].join('|')})$`] : [];
      const somePkgs = units.filter((u) => !whole.has(u));
      if (!whole.size) return { argv: go(run, units), env: exec.env };
      if (!somePkgs.length) return { argv: go([], units), env: exec.env };
      // -run is go test's for all its packages: a go test for each
      return { argv: [process.execPath, GO_EXEC_MJS, '--groups', JSON.stringify([go([], [...whole]), go(run, somePkgs)])], env: exec.env };
    },
    parse(cwd, _out, stdout) {
      const unit = goUnitOf(cwd);
      const out: UnitResult[] = [];
      for (const line of stdout.split('\n')) {
        if (!line.startsWith('{')) continue;
        const e = JSON.parse(line);
        if (e.Test || (e.Action !== 'pass' && e.Action !== 'fail')) continue;
        out.push({ path: unit(e.Package), ms: e.Elapsed * 1000, ok: e.Action === 'pass', startedAt: Date.parse(e.Time) - e.Elapsed * 1000 });
      }
      return out;
    },
    live(cwd, suite, tests) {
      const unit = goUnitOf(cwd);
      // a package's own case asked for again
      const packages = new Set((tests ?? []).filter((t) => t.name.length === 1 && unit(t.name[0]) === t.file).map((t) => t.name[0]));
      const p = parser('go-json', suite, { packages });
      const named = (cs: TestCase[]) => cs.map((c) => (c.file === undefined ? c : { ...c, file: unit(c.file) }));
      return { push: (t) => named(p.push(t)), end: () => named(p.end()) };
    },
  };
}

// ---- 'command': any runner -----------------------------------------------------------------------

/** {name} in a template; unknown names stay as they are */
const expand = (t: string, vars: Record<string, string>) => t.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m);
const STREAMING = new Set(['tap', 'go-json']);

/**
 * Which unit a case belongs to: its file when that is a unit, after normalizing the spelling
 * (./a, a/./b), or the one unit whose path ends the other's.
 */
export function unitOfCase(file: string | undefined, units: string[]): string | undefined {
  if (file === undefined) return units.length === 1 ? units[0] : undefined;
  if (units.includes(file)) return file;
  const n = (p: string) => normalize(p).replace(/^\.\//, '').replace(/\/$/, '');
  const f = n(file);
  const same = units.filter((u) => n(u) === f);
  if (same.length === 1) return same[0];
  const tail = units.filter((u) => n(u).endsWith('/' + f) || f.endsWith('/' + n(u)));
  if (tail.length === 1) return tail[0];
  // a module named without its extension (pytest's xunit2 classname)
  const bare = units.filter((u) => n(u).replace(/\.[^./]+$/, '') === f);
  return bare.length === 1 ? bare[0] : undefined;
}

export function commandAdapter(spec: CommandSpec, root: string): Adapter {
  const vars = (cwd: string, k = 1, out = '') => ({ root, ppr: PKG, cwd, workers: String(k), out });
  const gate = inferredGate(spec);
  const pwEnv = spec.gate ? undefined : playwrightGateEnv(spec);
  const reportFile = (cwd: string, out: string) => (spec.report ? resolve(cwd, expand(spec.report, vars(cwd, 1, out))) : undefined);
  const read = (cwd: string, out: string, stdout: string, suite: string) => {
    const f = reportFile(cwd, out);
    return parseAll(spec.format, f ? readFileSync(f, 'utf8') : stdout, suite, { relative: relTo(cwd) });
  };
  return {
    perUnitOverheadPriorMs: spec.perUnitOverheadPriorMs ?? 50,
    outDirInCwd: spec.outDirInCwd,
    async discover(cwd) {
      const d = spec.discover;
      if (!d) return ['.'];
      if (Array.isArray(d)) {
        const argv = d.map((a) => expand(a, vars(cwd)));
        // with the command's env (PYTHONPATH for a plugin), less what names a batch's directory
        const env = { ...process.env, ...Object.fromEntries(Object.entries(spec.env ?? {}).filter(([, x]) => !x.includes('{out}')).map(([n, x]) => [n, expand(x, vars(cwd))])) };
        const { stdout } = await run(argv[0], argv.slice(1), { cwd, env, maxBuffer: 64 << 20 });
        return [...new Set(stdout.split('\n').map((l) => l.trim()).filter(Boolean))].sort();
      }
      return globbed(d.glob, cwd);
    },
    ...(spec.discover && !Array.isArray(spec.discover) ? { discoveryKey: (cwd: string) => createHash('sha1').update(globbed((spec.discover as { glob: string | string[] }).glob, cwd).join('\n')).digest('hex').slice(0, 16) } : {}),
    invocation(cwd, units, k, out, grep, tests) {
      const v = { ...vars(cwd, k, out), ...(grep !== undefined ? { grep } : {}) };
      // a suite without discovery is one unit, '.', which is not an argument
      const us0 = units.length === 1 && units[0] === '.' && !spec.discover ? [] : units;
      // the selected tests one by one in place of their files, when the runner takes them so (pytest's node ids)
      const sel = spec.select;
      const us = sel && tests?.length ? tests.map((t) => expand(sel.arg, { file: t.file, name: t.name.join(sel.join ?? ' ') })) : us0;
      const run = spec.run.filter((a) => grep !== undefined || !a.includes('{grep}'));
      const argv = run.includes('{units}') ? run.flatMap((a) => (a === '{units}' ? us : [expand(a, v)])) : [...run.map((a) => expand(a, v)), ...us];
      return { argv, env: { ...Object.fromEntries(Object.entries(spec.env ?? {}).map(([n, x]) => [n, expand(x, v)])), ...pwEnv } };
    },
    parse(cwd, out, stdout, cases, units = []) {
      const cs = cases ?? read(cwd, out, stdout, '');
      if (!spec.discover) return unitsOf(cs.map((c) => ({ ...c, file: '.' })));
      return unitsOf(cs.flatMap((c) => {
        const u = unitOfCase(c.file, units);
        return u === undefined ? [] : [{ ...c, file: u }];
      }));
    },
    cases: (cwd, out, stdout, suite) => read(cwd, out, stdout, suite),
    ...(spec.report || !STREAMING.has(spec.format) ? {} : { live: (cwd: string, suite: string) => parser(spec.format, suite, { relative: relTo(cwd) }) }),
    ...(gate
      ? {
          gate: (cwd: string, units: string[], dir: string) => {
            // all the tests: no {grep}, as in a batch that runs all
            const v = vars(cwd, 1, dir);
            const g = gate.filter((a) => !a.includes('{grep}'));
            const argv = g.includes('{units}') ? g.flatMap((a) => (a === '{units}' ? units : [expand(a, v)])) : [...g.map((a) => expand(a, v)), ...units];
            return { argv, env: Object.fromEntries(Object.entries(spec.env ?? {}).map(([n, x]) => [n, expand(x, v)])) };
          },
          ...(spec.gate ? {} : { batchesGate: true, ...(pytestGated(spec.run) || playwrightTest(spec.run) ? { holds: true } : {}) }),
        }
      : {}),
  };
}

/**
 * The gate of a command that runs pytest with proctor's plugin, or Playwright with proctor's
 * reporter (they wait at the gate, and say what they collected): the same command, collecting
 * (pytest's --collect-only, Playwright's --list). Others have none unless the spec gives one; false
 * turns it off.
 */
export function inferredGate(spec: CommandSpec): string[] | undefined {
  if (spec.gate === false) return undefined;
  if (spec.gate) return spec.gate;
  const run = spec.run;
  if (pytestGated(run)) return [...run, '--collect-only'];
  if (!playwrightTest(run) || run.includes('--list')) return undefined;
  // proctor's reporter in the command waits at the gate; any other gets it next to them (playwrightGateEnv)
  if (!ownPlaywrightReporter(run) && !playwrightGateEnv(spec)) return undefined;
  // the same run, listing: Playwright's --list with proctor's reporter, without the options of running
  const out: string[] = [];
  for (let i = 0; i < run.length; i++) {
    const a = run[i];
    if (/^--(?:reporter|workers|retries)=/.test(a) || /^-j\d+$/.test(a)) continue;
    if (/^(?:--reporter|--workers|--retries|-j)$/.test(a)) {
      i++;
      continue;
    }
    out.push(a);
  }
  return [...out, `--reporter=${PW_GATE}`, '--list'];
}

/** a command that runs pytest with proctor's plugin (python -m pytest -p pytest_proctor or pytest_gate), not collecting only */
const pytestGated = (run: string[]) =>
  (run.some((a, i) => (a === 'pytest_proctor' || a === 'pytest_gate') && run[i - 1] === '-p') || run.some((a) => a === '-ppytest_proctor' || a === '-ppytest_gate')) &&
  run.some((a, i) => a === 'pytest' && run[i - 1] === '-m') &&
  !run.includes('--collect-only');
/** a command that runs `playwright test` (its bin, npx playwright, its cli.js) */
const playwrightTest = (run: string[]) => run.some((a, i) => (/(?:^|[\\/])playwright(?:\.cmd)?$/.test(a) || /playwright[\\/]cli\.js$/.test(a)) && run[i + 1] === 'test');
/** the command's reporter is proctor's, which waits at the gate itself */
const ownPlaywrightReporter = (run: string[]) => run.some((a) => /^--reporter=.*(?:playwright-tap-reporter|playwright-gate)\.mjs$/.test(a));

/**
 * The environment that puts proctor's gate next to a Playwright command's own reporters
 * (PW_TEST_REPORTER: Playwright adds it to the configured ones): for a command whose reporters are
 * not proctor's, unless it names a reporter that way itself.
 */
export function playwrightGateEnv(spec: CommandSpec): Record<string, string> | undefined {
  if (spec.gate === false || !playwrightTest(spec.run) || ownPlaywrightReporter(spec.run) || spec.run.includes('--list')) return undefined;
  if (spec.env?.PW_TEST_REPORTER !== undefined || process.env.PW_TEST_REPORTER !== undefined) return undefined;
  return { PW_TEST_REPORTER: PW_GATE };
}

const globbed = (glob: string | string[], cwd: string) => [...new Set((Array.isArray(glob) ? glob : [glob]).flatMap((g) => globSync(g, { cwd })))].sort();

export const suiteCwd = (root: string, s: SuiteSpec) => resolve(root, s.cwd);
export const exists = existsSync;

// ---- 'cargo': cargo test ------------------------------------------------------------------------

/**
 * cargo test. A unit is a test binary, named by its source from the suite's directory: src/lib.rs
 * (and the library's doc tests), src/main.rs and src/bin/x.rs, tests/x.rs, or in a workspace
 * crates/a/src/lib.rs. Discovery reads the targets cargo test tests from the suite's directory (the
 * workspace's default members, or the member it is in; cargo metadata, kept while its sources stay:
 * src/cargo-meta.mjs; no build). A batch runs src/cargo-each.mjs, whose every cargo test builds all
 * those packages (cargo test's features). When its units are taken whole, it runs one cargo test of
 * them (no target flags for all, else --lib, --bin, --test), whose runner (src/cargo-run.sh, or node)
 * runs each binary as cargo hands it over. Otherwise it first runs one cargo test of its units with a
 * runner that only writes down each binary, its arguments, directory and environment (the batches of
 * a suite share one such capture, of all their units: the executor's gate), and if any package does
 * not build, no test runs, as cargo test does; then it runs the binaries in cargo's
 * order, where cargo would, through the project's own runner when it has one (target.<triple>.runner,
 * a cfg runner, CARGO_TARGET_<T>_RUNNER). The libraries' doc tests run last (cargo test --doc). Its
 * stream names the units (src/results.ts, libtest), with --test-threads=k, and selected tests go as
 * libtest's --exact, each to its unit's binary. cargo runs the binaries one after another, so k is
 * the threads inside one binary; proctor gets more by running several batches. A binary that ends
 * before its tests do is a failed test named by its target, and its tests without a result are
 * skipped (the one it ended in did not finish: on Linux the one whose thread called exit, src/cargo-exit.c).
 * With coverage in the llvm format, it builds with -C
 * instrument-coverage into a target directory of its own (target/llvm-cov, so that the plain build
 * stays) and each binary writes its profile into the batch's coverage path (src/coverage.ts,
 * readLlvm), the doc tests' too, their compiled tests kept (coverage/objects). With
 * coverage.perTest, each test runs in a process of its own (k at a time), with a profile of its own:
 * coverage per test, not per binary. A binary whose test ended it runs whole again, for cargo test's
 * results. Doc tests run k at a time, each with a profile of its own.
 */
const CARGO_EACH = fileURLToPath(new URL('../src/cargo-each.mjs', import.meta.url));
const CARGO_META = new URL('../src/cargo-meta.mjs', import.meta.url).href;
export interface CargoTarget { pkg: string; kind: string; name: string; unit: string }
/** Resolve both discovery and mutation evidence against the same tested workspace targets. */
export async function cargoTargets(cwd: string): Promise<CargoTarget[]> {
  const m = await import(CARGO_META);
  const meta = m.cargoMetadata(cwd);
  return m.selectedPackages(meta, cwd).flatMap((p: { name: string }) =>
    m.testedTargets(p).map((t: { name: string; src_path: string }) => ({
      pkg: p.name, kind: m.kindOf(t), name: t.name, unit: relative(cwd, t.src_path),
    })));
}
type CargoFast = { argv: string[]; env: Record<string, string>; names: CargoNames; post(stdout: string, code: number): Promise<string> };
type CargoEach = { fast(cwd: string, units: string[], k: number, out: string, o: { tests?: SelectedTest[]; coverage?: string; env?: Record<string, string | undefined> }): CargoFast | undefined };
let cargoEach: Promise<CargoEach> | undefined;
export function cargoAdapter(suite?: SuiteSpec): Adapter {
  const llvm = suite?.coverage?.format === 'llvm' ? suite.coverage : undefined;
  // with coverage: built instrumented, in a target directory of its own, the profiles in the batch's
  const covEnv = (cwd: string, out: string): Record<string, string> =>
    llvm ? { RUSTFLAGS: `${process.env.RUSTFLAGS ?? ''} -C instrument-coverage`.trim(), CARGO_TARGET_DIR: join(cwd, LLVM_TARGET_DIR), LLVM_PROFILE_FILE: join(out, llvm.path, '%m-%p.profraw') } : {};
  return {
    perUnitOverheadPriorMs: 30, // a test binary's start
    // --only=UNIT: is the unit whole (src/cargo-each.mjs)
    wholeInTests: true,
    // cargo test alone, where src/cargo-each.mjs need not be between it and the binaries (its fast;
    // not with coverage per test, a process each)
    fast: llvm?.perTest
      ? undefined
      : async (cwd, units, k, out, _grep, tests, env) => {
          const m = await (cargoEach ??= import(pathToFileURL(CARGO_EACH).href) as Promise<CargoEach>);
          const cov = covEnv(cwd, out);
          const f = m.fast(cwd, units, k, out, { tests, ...(llvm ? { coverage: join(out, llvm.path) } : {}), env: { ...(env ?? process.env), CARGO_TERM_COLOR: 'never', ...cov } });
          if (!f) return undefined;
          return {
            argv: f.argv,
            env: { CARGO_TERM_COLOR: 'never', ...cov, ...f.env },
            live: (s) => parser('libtest', s, { relative: relTo(cwd), cargo: f.names }),
            post: f.post,
          };
        },
    async discover(cwd) {
      // what cargo test tests from here, from cargo metadata, kept while its sources stay (src/cargo-meta.mjs)
      return [...new Set((await cargoTargets(cwd)).map((t) => t.unit))].sort();
    },
    invocation(cwd, units, k, out, _grep, tests) {
      const env = { CARGO_TERM_COLOR: 'never', ...covEnv(cwd, out) };
      // a test of its unit's binary; a unit whole (no name): its file and a colon
      const only = (tests ?? []).map((t) => `--only=${t.file ? `${t.file}:` : ''}${t.name.join('::')}`);
      // a process per test: coverage per test
      const each = [...(llvm?.perTest ? ['--each'] : []), ...(llvm ? [`--coverage=${join(out, llvm.path)}`] : [])];
      return { argv: [process.execPath, CARGO_EACH, `--threads=${k}`, ...each, ...only, '--', ...units], env };
    },
    // the capture of all the batches' units, built (PROCTOR_GATE_WRITE: src/cargo-each.mjs)
    gate(cwd, units, dir) {
      return this.invocation(cwd, units, 1, dir);
    },
    parse(cwd, _out, stdout, cases, units = []) {
      // a binary's time is libtest's "finished in" (stable libtest times no test); cases say it otherwise
      const times = libtestBinaryTimes(stdout);
      const fromCases = unitsOf(cases ?? []);
      return units.flatMap((u) => {
        const t = times.get(u);
        const c = fromCases.find((x) => x.path === u);
        if (!t && !c) return [];
        return [{ path: u, ms: c && c.ms > 0 ? c.ms : (t?.ms ?? 0), ok: (t?.ok ?? true) && (c?.ok ?? true) }];
      });
    },
    cases: (cwd, _out, stdout, suite) => parseAll('libtest', stdout, suite, { relative: relTo(cwd) }),
    live: (cwd, suite) => parser('libtest', suite, { relative: relTo(cwd) }),
  };
}
