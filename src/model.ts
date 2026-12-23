// Core data model. Everything the planner sees is plain data, so the scheduler
// is independent of any particular language or runner.

import type { CoverageFormat } from './coverage.ts';
import type { Format } from './results.ts';

/** Where a suite's batches leave their coverage (src/coverage.ts), for `ppr coverage`. */
export interface CoverageSpec {
  format: CoverageFormat;
  /** a directory (v8) or a file, relative to the batch's directory (the {out} of a command) */
  path: string;
  /** v8 from a browser: the directory the page's URLs are served from, relative to cwd */
  webRoot?: string;
  /** source files to count, globs relative to cwd */
  include?: string[];
  /** llvm: the binaries the profiles may belong to, globs relative to cwd (default the cargo adapter's: the files of target/llvm-cov/debug/deps/, and of build/<package>/<hash>/out/ there as cargo 1.100 lays a build out) */
  objects?: string[];
  /** cargo (llvm): a process per test, for coverage per test (src/cargo-each.mjs), not per test binary */
  perTest?: boolean;
  /** unit: tests that call the code; e2e: tests that drive it from outside. Compared pairwise. */
  role?: 'unit' | 'e2e';
  /**
   * Files the suite may depend on beyond its coverage, globs relative to cwd (default all; `..` for
   * files beside it, `!glob` to leave out what an earlier glob took): a change to one no test's
   * coverage names runs the suite whole (src/affected.ts)
   */
  inputs?: string[];
}

export type AdapterName = 'vitest' | 'playwright' | 'e2e' | 'pytest' | 'go' | 'cargo' | 'command';

/**
 * adapter 'command': any runner in any language, told how to run it and which format its results
 * come in (src/results.ts). Templates: {units} as a whole argument becomes the batch's units, one
 * argument each (appended when no argument is {units}); {workers}, {out} (the batch's directory),
 * {cwd}, {root} (the project: the config's directory) and {ppr} (proctor's own directory, for its helpers:
 * src/node-each.mjs, src/go-tap.mjs, the reporters, the pytest plugin) expand inside any argument, report
 * path or env value. The command finds its runner as an npm script does: node_modules/.bin from the suite's
 * directory up, then proctor's own, are in front of PATH.
 */
export interface CommandSpec {
  /** an argument with {grep} is there only when the batch runs some of its units' tests: a regex of their names */
  run: string[];
  /** argv that prints the units one per line, or globs relative to cwd. Without it the suite is one unit, '.' */
  discover?: string[] | { glob: string | string[] };
  format: Format;
  /** the file the runner writes its results to; default its stdout (streamed when the format allows) */
  report?: string;
  env?: Record<string, string>;
  /** prior for the per-unit isolation cost before history has data, ms (default 50) */
  perUnitOverheadPriorMs?: number;
  /** the runner writes its report only inside its cwd */
  outDirInCwd?: boolean;
  /**
   * How the runner takes one test, when the batch runs only some: each selected test becomes this
   * argument in place of the units, {file} its file and {name} its names joined by `join` (default
   * ' '); pytest: { "arg": "{file}::{name}", "join": "::" }. Without it, {grep} does the selecting.
   */
  select?: { arg: string; join?: string };
  /**
   * A first look at all the units of the suite's batches that they wait for (Adapter.gate), {units}
   * all of them, {out} its directory, before any of them runs a test: a build, say. A command that
   * runs pytest with src/pytest_proctor.py (or src/pytest_gate.py), or `playwright test` (with
   * its own reporters proctor's goes next to them, PW_TEST_REPORTER), has one without it: the same
   * command, collecting (adapters.ts inferredGate); false turns that off.
   */
  gate?: string[] | false;
}

/** A long-lived dependency that is expensive to start: a browser, a dev server, a simulator. */
export interface ServiceSpec {
  name: string;
  kind: 'browser' | 'static' | 'command';
  /** browser: Chromium binary. Falls back to $PROCTOR_CHROMIUM. */
  executablePath?: string;
  /** static: directory to serve. */
  dir?: string;
  /** command: argv, cwd, and a regex whose named groups become template variables. */
  command?: string[];
  cwd?: string;
  ready?: string;
  /** Env exported to suites that use the service. `{GROUP}` expands from the ready regex. */
  exports?: Record<string, string>;
}

/** A shared resource with limited capacity: an API rate limit, a device farm, a DB. */
export interface ResourceSpec {
  name: string;
  capacity: number;
}

export interface SuiteSpec {
  name: string;
  adapter: AdapterName;
  /** adapter 'command': how to run it */
  command?: CommandSpec;
  coverage?: CoverageSpec;
  /** Directory the runner is invoked in, relative to the config file. */
  cwd: string;
  /** Services the suite needs before it can start. */
  services?: string[];
  /** Resources the suite holds while it runs. `per-worker` consumes k units, `per-batch` one. */
  resources?: Record<string, 'per-worker' | 'per-batch'>;
  /** Upper bound of the runner's own parallelism. 1 means the runner is sequential. */
  maxWorkers?: number;
  /** Whether several invocations on disjoint units may run at the same time. Default true. */
  splittable?: boolean;
  /** What the runner does when nobody tells it how many workers to use. */
  defaultWorkers?: number;
  /**
   * How many times proctor reruns a failed test (src/executor.ts, retryOf): in a new process with only
   * the failed tests. The runner's own retries stay off (Playwright --retries=0), so that every
   * attempt is a result proctor sees and keeps (src/verdict.ts). Default 0.
   */
  retries?: number;
  /**
   * How long a test may run before its runner fails it (Playwright's test timeout): the prior of
   * how long a failing test takes, for the plan's failing case (Estimates.failCase). Without it, a
   * failing test is taken to take as long as a passing one until failures are seen.
   */
  testTimeoutMs?: number;
  /** Whether the runner spreads one file's tests over its workers (Playwright fullyParallel). Default false. */
  parallelTests?: boolean;
  env?: Record<string, string>;
}

export interface Config {
  /** the project's directory, relative to this file (default: its directory): where suites' cwd, {root} and .proctor/ are */
  root?: string;
  /** the cores the run may use (in the file, default: the machine's, os.availableParallelism) */
  cores: number;
  suites: SuiteSpec[];
  services: ServiceSpec[];
  resources?: ResourceSpec[];
}

/** One schedulable unit of work: a test file, or a package in Go. */
export interface Unit {
  suite: string;
  path: string;
  /** only these tests of it (names from the outermost group), when a selection says so (src/affected.ts) */
  tests?: string[][];
  /** the chance that it fails, when known (src/risk.ts): fail-first plans run the risky ones first */
  risk?: number;
  /** the change touches it (its risk is more than its own rate when nothing does): fail-first runs it ahead of those it does not touch, however small its risk */
  touched?: boolean;
}

export const unitId = (u: Unit) => `${u.suite}:${u.path}`;

/** Duration estimates the planner works from. All in milliseconds. */
export interface Estimates {
  /** with k workers in the unit's batch: a unit can take longer when its runner has more of them */
  unitMs(u: Unit, k: number): number;
  /**
   * How much longer the suite's units take with n of its workers running at once, in any number
   * of batches, relative to the anchor (unitMs(u, k) = unitMs at the anchor * stretch(suite, k)).
   * 1 if unknown.
   */
  stretch?(suite: string, n: number): number;
  /**
   * Progress rate of the suite with n of its workers running at once and nothing else (one batch
   * alone: n = k), relative to the suite alone at its runner's default k: below 1 where its
   * threads wait for each other more (src/history.ts). 1 if unknown.
   */
  selfRate?(suite: string, n: number): number;
  /**
   * How much longer the suite's units take while batches of these other suites run beside its
   * batch (a shared browser: src/history.ts). 1 if unknown.
   */
  interference?(suite: string, beside: string[]): number;
  /**
   * The same from the workers of each other suite running beside the batch (a cost model that
   * counts them: src/costmodel.ts). Used instead of interference when present.
   */
  interferenceWorkers?(suite: string, beside: Record<string, number>): number;
  /**
   * The unit when the change breaks it, with k workers in its batch: failing of its tests failing,
   * each taking testMs (as long as its failing tests took, src/history.ts), the rest passing, and
   * fixedMs once for the unit (its share of the runner's overhead). Undefined: nothing known of
   * failing times.
   */
  failCase?(u: Unit, k: number): { tests: number; failing: number; testMs: number; fixedMs: number };
  /**
   * How units fail together beyond their risks, learned (src/history.ts): 0, each on its own; 1, one
   * break takes them down together, the riskiest first. Default 0.
   */
  coFailure?: number;
  /** Fixed cost of one runner invocation: process start, config, transform, worker spawn. */
  overheadMs(suite: string): number;
  /** Of unitMs, what a unit takes whatever of its tests run (its process, its file's load): the per-unit overhead b. 0 if unknown. */
  unitOverheadMs?(suite: string): number;
  serviceStartMs(service: string): number;
  /**
   * Cores a busy worker of the suite keeps busy when it has the machine to itself.
   * 1 if unknown. > 1 when a worker drives other processes (a browser), < 1 when it waits (an API).
   */
  cpuWeight?(suite: string): number;
  /**
   * Cores of the machine the tests do not get when they want all of them: what the hypervisor
   * steals and what ppr itself takes, learned (src/history.ts). The batches share the cores less
   * these (src/planner.ts, capacityOf). 0 if unknown.
   */
  lostCores?(): number;
}

/** One runner invocation over a subset of units with k workers. */
export interface Batch {
  id: string;
  suite: string;
  units: Unit[];
  workers: number;
  estMs: number;
  /** CPU weight per busy worker the plan assumed. Default 1. */
  weight?: number;
  /** Average cores the batch asks for while it runs. Default: one per worker. */
  cores?: number;
}

/** Cores a batch asks for. */
export const coresOf = (b: Batch) => b.cores ?? b.workers;

export type Strategy = 'sequential' | 'parallel' | 'optimized';

export interface Plan {
  /** Optional diagnostics on the final fail-first batches, independent of the risk model. */
  mutation?: { matchedUnits: number; mixedTies: number; generatedSuites?: string[]; cachedSuites?: string[]; selectionMs?: number };
  strategy: Strategy;
  cores: number;
  /** Admission cap in workers: the executor never runs batches asking for more than this at once. */
  admitCores: number;
  /** Execution order. `optimized` uses list scheduling over this order. */
  batches: Batch[];
  /** Simulated schedule from the estimates. */
  schedule: ScheduledBatch[];
  estMakespanMs: number;
  /** fail-first: the expected time to the verdict (the first failure known, or the end) */
  estVerdictMs?: number;
  /** with risks: the expected time to the first failure known for good, in a run that has one (§85) */
  estFailingVerdictMs?: number;
  /** with risks: the expected time to the end, the units the change breaks taking their failing time */
  estEndMs?: number;
  lowerBound: LowerBound;
}

export interface ScheduledBatch {
  batch: Batch;
  startMs: number;
  endMs: number;
}

export interface LowerBound {
  ms: number;
  /** Which bound binds: total work over cores, one suite that cannot finish sooner, or a resource's capacity. */
  binding: 'area' | 'longest-suite' | 'resource';
  areaMs: number;
  longestSuiteMs: number;
  longestSuite: string;
  resourceMs: number;
  resource: string;
}
