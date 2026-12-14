// Adapters: the only runner-specific code. Each one knows how to
//   discover units, build an invocation for (units, k workers), and
//   read per-unit durations back from the runner's machine-readable report,
//   and its test cases (src/results.ts) for the reporters.
// The orchestrator never looks inside the runner beyond this. The 'command' adapter is all of it
// as data: a command line, a discovery command or glob, and the format its results come in.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, globSync, readFileSync, readdirSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { AdapterName, CommandSpec, SuiteSpec } from './model.ts';
import { LLVM_TARGET_DIR } from './coverage.ts';
import type { StreamParser, TestCase } from './results.ts';
import { libtestBinaryTimes, parseAll, parseE2eJson, parseJunit, parsePlaywrightJson, parseVitestJson, parser, unitsOf } from './results.ts';

const run = promisify(execFile);

/** directories no discovery looks in: dependencies, build output, caches, reports */
const SKIPPED_DIRS = new Set(['node_modules', '.git', '.proctor', '.proctor-out', 'test-results', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.venv', '.e2e', 'coverage', 'target', '_build', '.mooncakes']);
/** files whose text can change what a runner discovers (a target, a test path, a test dir) */
const MANIFESTS = /^(Cargo\.toml|go\.mod|package\.json|pyproject\.toml|pytest\.ini|setup\.cfg|tox\.ini|conftest\.py|dune|dune-project|moon\.(pkg|mod)\.json|(playwright|vitest|e2e)\.config\.[cm]?[jt]s)$/;

/**
 * The tree a suite's discovery reads: the paths of the files under cwd (less SKIPPED_DIRS) and the text
 * of its manifests, as a hash. A test file added or removed, or a manifest changed, changes it; an
 * edit inside a file does not.
 */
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
  /** cases: the batch's cases, when the executor already has them (read from the stream) */
  parse(cwd: string, outDir: string, stdout: string, cases?: TestCase[], units?: string[]): UnitResult[];
  /** The batch's test cases, from the same report. */
  cases?(cwd: string, outDir: string, stdout: string, suite: string): TestCase[];
  /** A parser for the runner's stdout as it comes, when its results are a stream there. */
  live?(cwd: string, suite: string): StreamParser;
  /** Prior for the per-unit isolation cost (fork, import, test binary link), before history has data. */
  perUnitOverheadPriorMs: number;
  /** The runner refuses to write its report outside the project directory. */
  outDirInCwd?: boolean;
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

/** a runner's executable: the nearest node_modules/.bin that has it, from the project root up, then proctor's own */
const bin = (root: string, name: string) => binDirs(root).map((d) => join(d, name)).find((f) => existsSync(f)) ?? join(root, 'node_modules', '.bin', name);
/** a path the runner reports, relative to the suite's cwd like the units */
const relTo = (cwd: string) => (p: string) => (isAbsolute(p) ? relative(cwd, p) : p);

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
            argv: [bin(root, 'playwright'), 'test', '--reporter=json', '--retries=0', `--workers=${k}`, ...units],
            env: { PLAYWRIGHT_JSON_OUTPUT_FILE: join(out, 'playwright.json') },
          };
        },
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
        async discover(cwd) {
          const { stdout } = await run('python3', ['-m', 'pytest', '--collect-only', '-q', '-p', 'no:cacheprovider'], { cwd });
          return [...new Set(stdout.split('\n').filter((l) => l.includes('::')).map((l) => l.split('::')[0]))].sort();
        },
        // pytest has no workers without pytest-xdist: k is ignored, the
        // orchestrator gets parallelism by splitting into several invocations.
        invocation(cwd, units, _k, out) {
          return {
            argv: ['python3', '-m', 'pytest', '-q', '-p', 'no:cacheprovider', '-o', 'junit_family=xunit1', `--junitxml=${join(out, 'junit.xml')}`, ...units],
          };
        },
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
      return {
        perUnitOverheadPriorMs: 300, // each package is its own test binary: compile + link
        async discover(cwd) {
          const { stdout } = await run('go', ['list', '-f', '{{.Dir}}', './...'], { cwd });
          return stdout.trim().split('\n').map((d) => './' + relative(cwd, d)).sort();
        },
        invocation(cwd, units, k) {
          // -count=1: Go caches passing results, which would hide the work we want to schedule
          return { argv: ['go', 'test', '-json', '-count=1', `-p=${k}`, ...units] };
        },
        parse(cwd, _out, stdout) {
          const mod = /^module\s+(\S+)/m.exec(readFileSync(join(cwd, 'go.mod'), 'utf8'))![1];
          const out: UnitResult[] = [];
          for (const line of stdout.split('\n')) {
            if (!line.startsWith('{')) continue;
            const e = JSON.parse(line);
            if (e.Test || (e.Action !== 'pass' && e.Action !== 'fail')) continue;
            const path = './' + e.Package.slice(mod.length + 1);
            out.push({ path, ms: e.Elapsed * 1000, ok: e.Action === 'pass', startedAt: Date.parse(e.Time) - e.Elapsed * 1000 });
          }
          return out;
        },
        live: (_cwd, suite) => parser('go-json', suite),
      };
  }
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
        const { stdout } = await run(argv[0], argv.slice(1), { cwd, maxBuffer: 64 << 20 });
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
      return { argv, env: Object.fromEntries(Object.entries(spec.env ?? {}).map(([n, x]) => [n, expand(x, v)])) };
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
  };
}

const globbed = (glob: string | string[], cwd: string) => [...new Set((Array.isArray(glob) ? glob : [glob]).flatMap((g) => globSync(g, { cwd })))].sort();

export const suiteCwd = (root: string, s: SuiteSpec) => resolve(root, s.cwd);
export const exists = existsSync;

// ---- 'cargo': cargo test ------------------------------------------------------------------------

/**
 * cargo test. A unit is a test binary, named by its source: src/lib.rs (--lib), src/main.rs and
 * src/bin/x.rs (--bin), tests/x.rs (--test x). Discovery reads the targets from Cargo.toml's
 * layout (cargo metadata, no build). A batch is one cargo test over its binaries, cargo's stderr on
 * stdout so that the stream says which binary runs (src/results.ts, libtest), with
 * --test-threads=k; selected tests go as libtest filters with --exact. cargo runs the binaries one
 * after another, so k is the threads inside one binary; proctor gets more by running several batches.
 * With coverage in the llvm format, it builds with -C instrument-coverage into a target directory
 * of its own (target/llvm-cov, so that the plain build stays) and each binary writes its profile
 * into the batch's coverage path (src/coverage.ts, readLlvm). With coverage.perTest, each test runs
 * in a process of its own (src/cargo-each.mjs, k at a time), with a profile of its own: coverage
 * per test, not per binary.
 */
const CARGO_EACH = fileURLToPath(new URL('../src/cargo-each.mjs', import.meta.url));
export function cargoAdapter(suite?: SuiteSpec): Adapter {
  const llvm = suite?.coverage?.format === 'llvm' ? suite.coverage : undefined;
  const pkgName = (cwd: string) => /^\s*name\s*=\s*"([^"]+)"/m.exec(readFileSync(join(cwd, 'Cargo.toml'), 'utf8'))?.[1] ?? 'main';
  const flagOf = (cwd: string, unit: string): string[] => {
    if (unit === 'src/lib.rs') return ['--lib'];
    if (unit === 'src/main.rs') return ['--bin', pkgName(cwd)];
    const bin = /^src\/bin\/([^/]+?)(?:\/main)?\.rs$/.exec(unit);
    if (bin) return ['--bin', bin[1]];
    const t = /^tests\/([^/]+?)(?:\/main)?\.rs$/.exec(unit);
    if (t) return ['--test', t[1]];
    throw new Error(`cargo: no target for ${unit}`);
  };
  return {
    perUnitOverheadPriorMs: 30, // a test binary's start
    async discover(cwd) {
      const { stdout } = await run('cargo', ['metadata', '--no-deps', '--format-version', '1'], { cwd, maxBuffer: 64 << 20 });
      const meta = JSON.parse(stdout) as { packages: { targets: { kind: string[]; src_path: string; test?: boolean }[] }[] };
      return meta.packages
        .flatMap((p) => p.targets)
        .filter((t) => t.kind.some((k) => k === 'lib' || k === 'bin' || k === 'test') && t.test !== false)
        .map((t) => relative(cwd, t.src_path))
        .sort();
    },
    invocation(cwd, units, k, out, _grep, tests) {
      const cov: Record<string, string> = llvm
        ? { RUSTFLAGS: `${process.env.RUSTFLAGS ?? ''} -C instrument-coverage`.trim(), CARGO_TARGET_DIR: join(cwd, LLVM_TARGET_DIR), LLVM_PROFILE_FILE: join(out, llvm.path, '%m-%p.profraw') }
        : {};
      const env = { CARGO_TERM_COLOR: 'never', ...cov };
      const targets = units.flatMap((u) => flagOf(cwd, u));
      // a process per test: coverage per test
      if (llvm?.perTest) return { argv: [process.execPath, CARGO_EACH, `--threads=${k}`, `--coverage=${join(out, llvm.path)}`, ...(tests ?? []).map((t) => `--only=${t.name.join('::')}`), '--', ...targets], env };
      const filters = tests?.length ? ['--exact', ...tests.map((t) => t.name.join('::'))] : [];
      return { argv: ['sh', '-c', 'exec "$@" 2>&1', 'sh', 'cargo', 'test', '--no-fail-fast', ...targets, '--', `--test-threads=${k}`, ...filters], env };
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
