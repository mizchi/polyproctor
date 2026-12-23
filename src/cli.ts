// proctor (polyproctor): a polyglot test orchestrator. The command is ppr (bin/ppr.mjs).
//
//   node src/cli.ts discover                       list units per suite (cached in .proctor/units.json)
//   node src/cli.ts plan  [--strategy S] [--cores N] [--own-browser] [--admit F,F,...] [--cpu-model M] [--affected] [--json]
//   node src/cli.ts run   [--strategy S] [--cores N] [--own-browser] [--admit F,F,...] [--cpu-model M] [--no-learn]
//   node src/cli.ts analyze                        bottleneck report from history
//   node src/cli.ts calibrate [--ks K,K,...]       every suite alone at its default k, then at each k (learns)
//   node src/cli.ts bench [--reps N]               the strategies compared (docs/results.md §1)
//   node src/cli.ts bench-search [--reps N]        the planner's searches compared on this machine (docs/results.md §12)
//   node src/cli.ts report [suite=]FORMAT:FILE ...  any runners' results (FILE - = stdin) as one report
//   node src/cli.ts exec --format F [--suite S] [--results FILE] -- CMD ...
//                                                  any test command, its results read as they come
//   node src/cli.ts coverage [--run DIR]           the coverage of a run's suites (their "coverage" in the
//                                                  config; default the last run), merged and compared:
//                                                  overlap, lines only one test runs, a minimal set of
//                                                  tests, unit beside e2e (src/coverage.ts)
//   node src/cli.ts coverage SUITE=FORMAT:PATH ... the same from any tool's files (v8 dir, lcov, go, istanbul)
//   node src/cli.ts affected                       the tests a change since they last ran touches, and why
//   node src/cli.ts kpi [--last N] [--json] [--markdown]
//                                                  the runs' KPIs (src/kpi.ts, docs/kpi.md): how soon they told
//                                                  (startup, first failure for good, end; the CI's queue and setup
//                                                  where scripts/ci-kpi.mjs added them), the estimates' errors,
//                                                  and the change's predicted impact against what failed
//   node src/cli.ts shards N [--out FILE]          the split over N machines by learned cost, against an equal count
//   node src/cli.ts merge RUN_DIR ...              the runs of the shards as one: verdicts, reporters, exit code
//   node src/cli.ts flaky [--json]                 flaky tests from the results database: evidence, flake and flip
//                                                  rates, changepoints, quarantine, failure clusters (src/flaky.ts)
//   node src/cli.ts db merge FILE ...              other results databases (the shards', runs' at once) into this one
//   node src/cli.ts db lanes [--json]              the CI runs the database has, which ran at once, and the lanes learned
//   node src/cli.ts state merge DIR ...            the states of a sharded run's machines (their .proctor/<config>/: history,
//                                                  coverage map, results database) into this one, which they started from
//                                                  (src/statemerge.ts)
//   node src/cli.ts state import DIR               a state made elsewhere (the CI's, another checkout's .proctor/<config>/)
//                                                  into this one: a new checkout selects with what the other recorded
//   node src/cli.ts help, --help, -h               this text (the head of src/cli.ts), with no config
//   node src/cli.ts --version, -v                  the package's version
//
// --reporter R[=FILE] (several, or R,R): run, report and exec write the cases in these formats
//          (src/reporters.ts: tap, junit, dot, ctrf, list), to FILE or stdout. FORMAT: src/results.ts
//          (tap, junit, go-json, ctrf, vitest-json, playwright-json, e2e-json).
// --config FILE: the project is the config's directory (default proctor.config.json here); another config than
//          proctor.config.json keeps its units and history in .proctor/<its name>/
// --state DIR: the state (history, coverage map, results database, runs) in DIR instead (a machine's copy of it)
// --retries N: rerun what fails up to N times (default each suite's "retries", else 0), in a new process with only
//          the failed tests; a test that fails, then passes, is flaky, and does not fail the run (src/verdict.ts)
// --red-cost S|off: what a red run that a retry would have turned green costs, in seconds (default 600):
//          with fail-first's risks (--affected, --order fail-first) a failed test runs again only while
//          the chance that it was a flake times S is worth the attempt's time (src/retry.ts); off: the
//          suite's retries always
// --shard-by count|work|bound: an equal count per suite, LPT on learned work, or that refined on the shards' lower bounds (default)
// --shard i/n: run only shard i of n, split by learned cost (src/shard.ts); every machine with the same history
//          splits the same way (the run prints the split's digest), or give --shard-plan FILE from `shards`.
//          --shard-plan requires --shard i/n. Regenerate the file when units change. A stale or invalid split exits with code 2.
// --db FILE: the results database (default .proctor/<config>/results.db, src/resultdb.ts): every run that records
//          (no --no-record) adds its attempts, verdicts and exonerations, and the quarantine is worked out again
// --no-quarantine: a quarantined test's failure fails the run (by default it is exonerated: src/flaky.ts)
// --no-watch: a quarantined test's failure is always exonerated (by default one on code it has not
//          passed on, or with a new reason, is retried until it passes or is taken for a break, which
//          fails the run: src/flaky.ts, triageOf)
// --sources-by lines|files|suite: what "the same code" is for a test (src/sources.ts): by default the
//          code it can reach in the files it touches, when its suite has coverage and the coverage map
//          has it: in a JS/TS file, the blocks it ran and the imports, without comments (lines); the
//          files whole (files; tests is its old name); its suite's directory (suite)
// --no-relabel: a test's label is its digest now, even when a past label's code gives the same digest
//          under what the coverage map knows now (by default that label: src/sources.ts, relabeled)
// --watch-alpha X: the chance that a run fails by a false alarm of the watch (default 0.01), split over
//          the config's quarantined tests (--watch-correction bonferroni) or for each (none); or over
//          all runs, the watches a stream in the results database: spend (the chance of any false
//          alarm ever), lond (the share of false alarms among the breaks alarmed on; the default.
//          D counts a break once: a test on its code, whatever lanes or runs at once alarmed on it)
// --watch-attempts N: attempts of a watched test in one run, its suite's retries in (default 10, at most 11)
// --watch-period N: with spend or lond, spend alpha over each period of N runs (the results database's
//          runs, a sharded run once), not over all the watches to come: alpha holds for each period.
//          A time instead: 24h, 90d, 12w (that long), 3mo, 1y (calendar months, UTC): alpha accrues by
//          the time gone by, and the run's time says which period it is in (PROCTOR_NOW, ISO or ms, for
//          a replay; else when it starts). --watch-period-from DATE: where the periods count from
//          (default 1970-01-01: 3mo are the calendar quarters, 1y the years)
// --watch-lane i/L: runs that may run at once (CI runs of pull requests on copies of the results
//          database) each take another lane: lane i takes the slots i mod L, 1 / L of a period, and goes
//          on only with its own watches; `db merge` pays back what runs at once spent twice anyway.
//          auto: from the CI's run number (PROCTOR_RUN_NUMBER, GITHUB_RUN_NUMBER, CI_PIPELINE_IID, ...),
//          run n in lane (n - 1) mod W + 1 of W, W learned from which earlier runs each run's copy did
//          not have (`db lanes`), times the run's parallel jobs (PROCTOR_JOB_INDEX from 0/PROCTOR_JOB_TOTAL,
//          CI_NODE_INDEX/CI_NODE_TOTAL, ...) without --shard; auto/W: W lanes. Every CI run records
//          its number and what its copy did not have, auto or not
// --measure-cpu: measure the batches' CPU (/proc) in a run that does not learn (one that learns always does)
// --only S,S: plan or run only these suites
// --scope PATH[,PATH] (repeatable): of what the run would run (with --affected, what a change touches;
//          else every test), keep the tests that reach these paths: whose recorded coverage ran code in
//          them or read a file of them, or whose test file is in them, and those nothing is recorded of;
//          the others are left out, and named (src/affected.ts, scopeChoice). A path that ends with /, or
//          is a directory, holds what is under it; one with * ? [ is a glob; relative to the current
//          directory. FILE:NAME is a function, method, class or module of the file (bar, Foo::bar,
//          Foo.bar; a function inside one, a closure: bar.inner, §89), FILE:N-M its lines: the tests
//          whose records ran a line of it (§88). An empty value is no scope (--scope "$AGENT_SCOPE"
//          with nothing declared)
// --affected: plan or run only the tests whose recorded coverage a change touches (`affected` prints them);
//          every run of a suite with "coverage" records what its tests ran (.proctor/<config>/coverage-map.json)
//          unless --no-record
// --keep-runs N: after the run, keep the N newest runs' directories in .proctor/<config>/runs and remove
//          the older (default all stay); the history, coverage map and results database keep what they taught
// --order makespan | fail-first: plan for the end, or for the first failure: the tests most likely to
//          fail first (src/risk.ts learns how likely a test is to fail from the changed lines it ran),
//          and a small probe batch of them in front (default fail-first with --affected, else makespan)
// --mutator-selection SUITE=FILE (experimental, repeatable): break fail-first ties in plan and run
//          with detecting files from `mutator select-tests --since REF --format json`.
//          FILE is relative to the current directory. Run mutator at the suite's cwd.
// --mutator-since SUITE=REF (experimental, repeatable): run mutator select-tests in that suite's
//          cwd only if a fail-first tie could start a queued file sooner. One source per suite.
// --mutator-cache: reuse --mutator-since detections for an unchanged local Git project with JSON settings.
// --detections SUITE=FILE (experimental, repeatable): order ties with unit detections,
//          cargo-mutants outcomes.json or paired go test -json logs. One input per suite.
// --bail: stop at the first test that fails for good (after its retries; an exonerated one does not):
//          the batches running are killed, no other starts, and the run learns no times; the last line
//          says what did not run (src/executor.ts, ExecOptions.bail). In plan and run the default
//          optimizer can split a serial batch at a mutator tie for an earlier retry (§111).
// --budget D: the run has D (60, 60s, 1m, 1m30s, 500ms; a bare number is seconds) from ppr's start
//          to its tests' end (src/budget.ts): the units most likely to fail for their time, as many
//          as the estimates fit, in fail-first order (the default with it); at D the running batches
//          are killed and no other starts, as --bail stops. What ran decides the exit code (a cut is
//          no failure); the last line says what was left out and what was cut. With --affected or
//          --scope it chooses among what they select, else among all; of a unit a change touches
//          unevenly, the tests likeliest to fail apart from the rest of it (a long unit's part, §99)
// --resume: run only what the runs of the same code did not pass (src/checkpoint.ts): the units
//          that failed, that --bail stopped or never started, that ran in a batch that died. The same
//          code: the CI's run and commit (a re-run keeps them: GitHub's "Re-run failed jobs";
//          PPR_RESUME_KEY for another CI), else git's HEAD and the changed files' contents. When
//          they passed all, it runs all again. Every run that records writes the checkpoint
//          (.proctor/<config>/checkpoint.json), --resume or not. PPR_RESUME=off (0, false, no): all
//          again under --resume, the checkpoint aside (ppr's CI sets it on a re-run with debug logging)
// --pass-with-no-tests: a suite that finds no tests, or whose units ran whole and reported none, does
//          not fail the run (by default it does: a glob that matches nothing is not a pass)
// --no-kpi: run adds no line to .proctor/<config>/kpi.jsonl (by default each run adds its KPIs:
//          src/kpi.ts; `kpi` sums them up). PPR_KPI_TAG: what the run was for, in its line
// --status github: run posts a commit status (src/status.ts): pending at its start, failure as soon as
//          a test fails for good (before the run, and the CI's job, end), else the end's verdict.
//          PPR_STATUS_TOKEN (statuses: write; the tests' processes do not get it) or GITHUB_TOKEN,
//          GITHUB_REPOSITORY, PPR_STATUS_SHA (a pull request's head) or GITHUB_SHA; PPR_STATUS_CONTEXT
//          its name (default ppr). What fails to post is a warning
// --last N: kpi sums up the N newest runs (default all kept, the newest 2000)
// --markdown: kpi prints a Markdown table (the CI's step summary)
//
// The exit code: 0 the run passed; 1 a test failed (or reported nothing, or was stopped); 2 a usage or
// config error, said on one line `error: ...` with the fix on the next; 3 ppr's own error (its stack).
// --shapes suite=MxK,...: optimized keeps these shapes (M batches of K workers) instead of searching them
// --search descent | full: optimized searches the shapes by coordinate descent (default), or with
//          src/search.ts (Perotin-Sun starts, upward rank, SGS with forward-backward improvement,
//          random keys, insertion; the plan's order is the queue's order)
// --search-margin F: full keeps the descent's plan unless another is better by more than F (default
//          0.05, the model's mean error; 0 takes the best plan the model sees)
// S = sequential | parallel | optimized (default optimized)
// --admit: admission caps the optimizer may pick from, as multiples of the core count
//          (default 1,1.5,2,inf). --admit 1 = rigid list scheduling, never oversubscribe.
// --cpu-model: how many cores the planner thinks a batch asks for (default learned)
//          workers  k, one core per worker for the whole batch (the model before CPU weights)
//          util     the average number of busy workers, (O + sum(d)) / T, one core each
//          learned  util x the learned cores per busy worker (see src/cpu.ts)
//          CPU use is measured and learned whatever the model.

import { mark, profileReport } from './profile.ts';
mark('cli: modules loaded');

// --status github's token: out of the environment at once, so that no process ppr starts (discovery,
// the tests) gets it (src/status.ts)
const statusToken = process.env.PPR_STATUS_TOKEN;
delete process.env.PPR_STATUS_TOKEN;
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { Adapter } from './adapters.ts';
import { adapterFor, missingProgram, pathFor, treeKey } from './adapters.ts';
import { cachedDetections } from './mutation-cache.ts';
import { readDetections } from './detections.ts';
import { attemptsOf, execute } from './executor.ts';
import type { ShardSplit } from './shard.ts';
import { pruneRuns } from './runs.ts';
import { digestOf, parseShard, parseShardPlan, refineShards, splitByCount, splitShards, workOf } from './shard.ts';
import type { TestVerdict, Triage } from './verdict.ts';
import { caseKey, failedText, lostTests, verdictCounts, verdictsOf } from './verdict.ts';
import type { RetryRule } from './retry.ts';
import { DEFAULT_RED_COST_MS, flakeCounts, flakeRate, retriesWhenBroken, retryTriage } from './retry.ts';
import { causesOf, causesText, lineKeysOf, lineNow, stackFrames, stackKeys, type LineKey } from './causes.ts';
import { fileBlobs, ResultDb, sourcesOf, testIdOf, variantHash } from './resultdb.ts';
import type { CodeView, SourcesOf } from './sources.ts';
import { capturedSourcesOf, relabeled, viewSourcesOf } from './sources.ts';
import type { CiLane, CiRun, Correction, WatchPolicy, WatchStream } from './flaky.ts';
import {
  analyze as analyzeFlaky,
  attemptCounts,
  ciLaneOf,
  ciRunOf,
  CORRECTIONS,
  clusters as flakyClusters,
  accruedOf,
  DEFAULT_WATCH,
  flakyReport,
  laneCountOf,
  online,
  periodName,
  RUN_NUMBERS,
  storeQuarantine,
  triageOf,
  watchProfiles,
} from './flaky.ts';
import type { BatchRun, ExecOptions, RunResult } from './executor.ts';
import type { HistoryData } from './history.ts';
import { History } from './history.ts';
import type { AdapterName, Config, Plan, Strategy, SuiteSpec, Unit } from './model.ts';
import { coresOf, unitId } from './model.ts';
import { lowerBound, makeBatches, makespan, maxWorkers, mutationStats, plan as makePlan, releaseMs, simulate } from './planner.ts';
import type { PartTest } from './budget.ts';
import { bestPart, budgetPick, estimateBias, parseDuration, partMs, quickEndMs } from './budget.ts';
import type { BudgetCandidate, BudgetPick, BudgetSuite } from './budget.ts';
import type { PlanContext, Priority, Shape } from './planner.ts';
import { criticalChain, decisionsOf, slackOf } from './diagnose.ts';
import { exportOtlp, toOtlp } from './otlp.ts';
import { chromeTrace, planGantt, runGantt, summarizePlan } from './report.ts';
import type { RecordedPlan } from './replay.ts';
import { planLabel, replay } from './replay.ts';
import { planSearch } from './search.ts';
import type { Reporter, ReporterName } from './reporters.ts';
import { REPORTERS, reporter } from './reporters.ts';
import type { Format, TestCase } from './results.ts';
import { FORMATS, parser } from './results.ts';
import type { Coverage, CoverageFormat } from './coverage.ts';
import { COVERAGE_FORMATS, coverageText, overlap, readCoverage, sourceCode, toLcov, unitVsE2e } from './coverage.ts';
import { unitOfCase } from './adapters.ts';
import type { SuiteChoice, UnitChoice } from './affected.ts';
import { emptyMap, loadMap, observationsOf, partLines, partNames, recordRun as recordMap, scopeChoice, scopePart, scopeText, selectAffected, selectionText } from './affected.ts';
import { emptyHistory, observe, riskOf, testKey } from './risk.ts';
import { importHistory, importMap, mergeHistory, mergeMaps } from './statemerge.ts';
import { CHECKPOINT_FILE, carriedOf, codeKeyOf, nextCheckpoint, passedUnits, readCheckpoint, resumeSwitch, writeCheckpoint } from './checkpoint.ts';
import { appendKpi, KPI_FILE, kpiGroups, kpiLine, kpiOfRun, kpiText, readKpis } from './kpi.ts';
import { githubStatusTarget, statusPoster } from './status.ts';

// The project is the config's directory: suites' cwd, the coverage's paths and the state (.proctor/) are
// relative to it. --config defaults to proctor.config.json in the current directory.
const defaultConfig = 'proctor.config.json';

/** what the person running ppr can fix: exit 2, one line and its fix, no stack */
class UsageError extends Error {
  fix?: string;
  constructor(message: string, fix?: string) {
    super(message);
    this.fix = fix;
  }
}

function usageExit(e: UsageError): never {
  console.error(`error: ${e.message}`);
  if (e.fix) console.error(`  fix: ${e.fix}`);
  process.exit(2);
}

const { values: flags, positionals } = (() => {
  try {
    return parseFlags();
  } catch (e) {
    return usageExit(new UsageError((e as Error).message, '`ppr --help` lists them (the head of src/cli.ts; README.md, How to run it)'));
  }
})();

// help and the version, before the config is read: they need none. Help is the head of src/cli.ts (the
// package has src/ beside dist/), each command as ppr
const pkgFile = (f: string) => fileURLToPath(new URL(`../${f}`, import.meta.url));
if (flags.version) {
  console.log((JSON.parse(readFileSync(pkgFile('package.json'), 'utf8')) as { version: string }).version);
  process.exit(0);
}
if (flags.help || positionals[0] === 'help') {
  const head: string[] = [];
  for (const l of readFileSync(pkgFile('src/cli.ts'), 'utf8').split('\n')) {
    if (!l.startsWith('//')) break;
    head.push(l.replace(/^\/\/ ?/, '').replaceAll('node src/cli.ts', 'ppr'));
  }
  const version = (JSON.parse(readFileSync(pkgFile('package.json'), 'utf8')) as { version: string }).version;
  console.log(`${head.join('\n')}\n\nppr ${version}: README.md beside it (${pkgFile('README.md')}), and https://github.com/mizchi/polyproctor`);
  process.exit(0);
}

function parseFlags() {
  return parseArgs({
  allowPositionals: true,
  options: {
    strategy: { type: 'string', default: 'optimized' },
    cores: { type: 'string' },
    config: { type: 'string', default: defaultConfig },
    'own-browser': { type: 'boolean', default: false },
    'no-learn': { type: 'boolean', default: false },
    'cpu-model': { type: 'string', default: 'learned' },
    reps: { type: 'string', default: '2' },
    admit: { type: 'string', default: '1,1.5,2,inf' },
    quiet: { type: 'boolean', default: false },
    /** optimized: keep these shapes instead of searching them, e.g. vitest=1x3,e2e=2x1 */
    shapes: { type: 'string' },
    /** calibrate: the k to run every suite alone at, besides its default (default 1..cores) */
    ks: { type: 'string' },
    search: { type: 'string', default: 'descent' },
    'search-margin': { type: 'string', default: '0.05' },
    reporter: { type: 'string', multiple: true },
    /** exec: the format of the command's results, its suite name, and the file it writes them to (default its stdout) */
    format: { type: 'string', default: 'tap' },
    suite: { type: 'string' },
    results: { type: 'string' },
    /** coverage: the run to read (default the last), and for files given directly: globs of the source files to count */
    run: { type: 'string' },
    include: { type: 'string', multiple: true },
    'web-root': { type: 'string' },
    compare: { type: 'string', multiple: true },
    /** run: only these suites */
    only: { type: 'string' },
    /** run: only the tests a change since they last ran touches (src/affected.ts) */
    affected: { type: 'boolean', default: false },
    'mutator-selection': { type: 'string', multiple: true },
    'mutator-since': { type: 'string', multiple: true },
    'mutator-cache': { type: 'boolean' },
    detections: { type: 'string', multiple: true },
    /** run, affected: only the tests that reach these paths (src/affected.ts, scopeChoice) */
    scope: { type: 'string', multiple: true },
    /** run: leave the coverage map as it is */
    'no-record': { type: 'boolean', default: false },
    /** run: keep only the newest N runs' directories */
    'keep-runs': { type: 'string' },
    'measure-cpu': { type: 'boolean', default: false },
    retries: { type: 'string' },
    'red-cost': { type: 'string' },
    shard: { type: 'string' },
    'shard-plan': { type: 'string' },
    'shard-by': { type: 'string' },
    out: { type: 'string' },
    db: { type: 'string' },
    /** the state directory: history, coverage map, results database, runs (default .proctor/ beside the config) */
    state: { type: 'string' },
    'no-quarantine': { type: 'boolean', default: false },
    'no-watch': { type: 'boolean', default: false },
    'watch-alpha': { type: 'string' },
    'watch-correction': { type: 'string' },
    'watch-attempts': { type: 'string' },
    'watch-period': { type: 'string' },
    'watch-period-from': { type: 'string' },
    'watch-lane': { type: 'string' },
    'sources-by': { type: 'string' },
    'no-relabel': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    /** plan for the end (makespan) or for the first failure (fail-first; the default with --affected) */
    order: { type: 'string' },
    /** run: stop at the first test that fails for good (after its retries) */
    bail: { type: 'boolean', default: false },
    /** run: only what the runs of the same code did not pass (src/checkpoint.ts) */
    resume: { type: 'boolean', default: false },
    /** run: the time the run has, from ppr's start to its tests' end: the riskiest units that fit, stopped at it (src/budget.ts) */
    budget: { type: 'string' },
    /** run: a suite that finds no tests, or whose tests report none, does not fail the run */
    'pass-with-no-tests': { type: 'boolean', default: false },
    /** run: add no KPI line; kpi: the newest N runs, as a Markdown table */
    'no-kpi': { type: 'boolean', default: false },
    /** run: post the verdict as a commit status as soon as it is known (github) */
    status: { type: 'string' },
    last: { type: 'string' },
    markdown: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
    version: { type: 'boolean', short: 'v', default: false },
  },
  });
}

// the project: the config's directory, or its root (relative to it), for a config kept elsewhere
const root = (() => {
  const dir = dirname(resolve(flags.config!));
  let r: string | undefined;
  try {
    r = (JSON.parse(readFileSync(flags.config!, 'utf8')) as Partial<Config>).root;
  } catch {
    // no config yet (help), or one that does not parse: setup says so
  }
  // Git reports the physical worktree root even when the config is reached through a symlink.
  const project = r ? resolve(dir, r) : dir;
  return existsSync(project) ? realpathSync(project) : project;
})();

const ORDERS = ['makespan', 'fail-first'] as const;
function planOrder(): (typeof ORDERS)[number] {
  const o = flags.order ?? (flags.affected || flags.budget !== undefined ? 'fail-first' : 'makespan');
  if (!(ORDERS as readonly string[]).includes(o)) throw new UsageError(`--order must be one of ${ORDERS.join(', ')}`);
  return o as (typeof ORDERS)[number];
}

// another config keeps its own units and history
const stateDir = flags.state ? resolve(flags.state) : basename(flags.config!) === defaultConfig ? join(root, '.proctor') : join(root, '.proctor', basename(flags.config!, '.json'));

/** this machine's units of each suite in a sharded run of every test (--shard without --affected) */
let shardShare: Map<string, Unit[]> | undefined;
/** run --scope: its paths (scopeOf), for the KPIs */
let scope: string[] | undefined;

/** --reporter R[=FILE]: reporters, and whether one writes to stdout (the run's own summary then goes to stderr) */
function openReporters(specs: string[]): { onCase(c: TestCase): void; end(summary?: { wallMs?: number }): void; stdout: boolean } {
  const rs: { r: Reporter; flush?: () => void }[] = [];
  let stdout = false;
  for (const spec of specs.flatMap((x) => x.split(','))) {
    const [name, file] = spec.split('=') as [ReporterName, string | undefined];
    if (!REPORTERS.includes(name)) throw new UsageError(`--reporter must be one of ${REPORTERS.join(', ')} (optionally =FILE)`);
    if (!file || file === '-') {
      stdout = true;
      rs.push({ r: reporter(name, (x) => process.stdout.write(x)) });
      continue;
    }
    let buf = '';
    rs.push({ r: reporter(name, (x) => (buf += x)), flush: () => writeFileSync(file, buf) });
  }
  return {
    stdout,
    onCase: (c) => rs.forEach((x) => x.r.onCase(c)),
    end: (summary) => rs.forEach((x) => (x.r.end(summary), x.flush?.())),
  };
}

const formatOf = (f: string): Format => {
  if (!FORMATS.includes(f as Format)) throw new UsageError(`format must be one of ${FORMATS.join(', ')}`);
  return f as Format;
};

type Search = 'descent' | 'full';
const SEARCHES: Search[] = ['descent', 'full'];

function findChromium(): string | undefined {
  if (process.env.PROCTOR_CHROMIUM) return process.env.PROCTOR_CHROMIUM;
  const base = '/opt/pw-browsers';
  if (!existsSync(base)) return undefined;
  const dirs = readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const d of dirs) {
    const p = join(base, d, 'chrome-linux64', 'chrome');
    if (existsSync(p)) return p;
  }
  return undefined;
}

/** a selection of units (src/affected.ts), and the share of its time each runs */
interface Chosen {
  units: Map<string, Unit[]>;
  share: Map<string, number>;
  /** a test's chance to fail (src/risk.ts): what the change touches in it, else its unit's reason, else its own rate */
  risk?: (suite: string, unit: string, name: string[]) => number;
  /**
   * --budget (riskChoice): of a whole unit a change touches, its touched tests (their learned times
   * and chances, taken as independent), how many tests it has, their times together, and its other
   * tests' own rates together, by unitId: for bestPart to take apart (§99)
   */
  parts?: Map<string, { tests: PartTest[]; all: number; wholeMs: number; restIdle: number }>;
}

const CPU_MODELS = ['workers', 'util', 'learned'] as const;
type CpuModel = (typeof CPU_MODELS)[number];

interface Setup {
  config: Config;
  adapters: Map<string, Adapter>;
  history: History;
  variant: (suite: string) => string;
  /** flat: unit durations that do not depend on k (the stretch ignored); units: these instead of the discovered ones */
  ctx: (cfg?: Config, model?: CpuModel, flat?: boolean, only?: Chosen) => PlanContext;
  /** every suite's units as discovered */
  units: Map<string, Unit[]>;
  chromium?: string;
}

/** the config as written: one that is not there, or does not parse, is a usage error */
function readConfig(): Config {
  let text: string;
  try {
    text = readFileSync(flags.config!, 'utf8');
  } catch (e) {
    throw new UsageError(`no config at ${flags.config} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message})`, `write one (README.md, Config), or point --config at it (\`ppr --help\` lists the commands)`);
  }
  let raw: Config;
  try {
    raw = JSON.parse(text) as Config;
  } catch (e) {
    throw new UsageError(`${flags.config} is not JSON: ${(e as Error).message}`, 'fix the JSON (README.md, Config has an example)');
  }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.suites)) throw new UsageError(`${flags.config} has no "suites" list`, 'give it "suites": [{ "name", "adapter", "cwd", ... }] (README.md, Config)');
  // what an adapter would throw at its first batch (exit 3 until §91): the person's to fix
  const seen = new Set<string>();
  for (const [i, s] of (raw.suites as unknown[]).entries()) {
    const suite = s as Partial<SuiteSpec> | null;
    const name = typeof suite?.name === 'string' && suite.name ? suite.name : undefined;
    const where = `${flags.config}: suites[${i}]${name ? ` (${name})` : ''}`;
    if (!suite || typeof suite !== 'object' || !name) throw new UsageError(`${where} has no "name"`, 'give each suite a "name" (README.md, Config)');
    if (seen.has(name)) throw new UsageError(`${where}: another suite is named ${name} too`, 'give each suite a name of its own: its state and records go by it');
    seen.add(name);
    if (!ADAPTERS.includes(suite.adapter as AdapterName)) throw new UsageError(`${where}: "adapter" must be one of ${ADAPTERS.join(', ')}, not ${JSON.stringify(suite.adapter)}`, 'README.md, Config lists them');
    // (exit 3 by join(root, undefined) until §94)
    if (typeof suite.cwd !== 'string') throw new UsageError(`${where} has no "cwd"`, `give the directory its runner runs in, relative to ${ROOT_IS} ("." for that one)`);
    if (suite.adapter !== 'command') continue;
    const c = suite.command;
    if (!c || typeof c !== 'object' || !Array.isArray(c.run) || !c.run.length || c.run.some((x) => typeof x !== 'string'))
      throw new UsageError(`${where}: adapter 'command' needs "command": { "run": [the runner and its arguments], "format": ... }`, 'README.md, Config (and src/model.ts, CommandSpec)');
    if (!FORMATS.includes(c.format)) throw new UsageError(`${where}: "command.format" must be one of ${FORMATS.join(', ')}, not ${JSON.stringify(c.format)}`, 'the format the runner writes its results in (src/results.ts)');
  }
  return raw;
}
const ADAPTERS: AdapterName[] = ['vitest', 'playwright', 'e2e', 'pytest', 'go', 'cargo', 'command'];
/** what a suite's cwd is relative to, for the fixes */
const ROOT_IS = "the config's directory (or its \"root\")";

/**
 * A suite's cwd that is no directory, a usage error before anything reads it (§94): until then a
 * command suite's batch ended ppr by an uncaught `spawn /bin/sh ENOENT` (exit 1), which named no cwd.
 */
function checkCwds(config: Config): void {
  for (const [i, s] of config.suites.entries()) {
    const dir = join(root, s.cwd);
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory())
      throw new UsageError(`${flags.config}: suites[${i}] (${s.name}): "cwd" ${JSON.stringify(s.cwd)} is not a directory (${dir})`, `give the directory its runner runs in, relative to ${ROOT_IS}`);
  }
}

/**
 * run: a command suite whose runner would not start, a usage error before the plan runs (§94): until
 * then its batches ended at once (the shell's 127) and the run said only that the suite reported no test.
 */
function checkPrograms(config: Config): void {
  for (const s of config.suites) {
    if (s.adapter !== 'command' || !s.command) continue;
    // a service may put the runner on PATH: then the batch alone knows
    if ((s.services ?? []).some((n) => config.services?.find((x) => x.name === n)?.exports?.PATH !== undefined)) continue;
    const why = missingProgram(s.command, join(root, s.cwd), root, s.command.env?.PATH ?? s.env?.PATH);
    if (why) throw new UsageError(`${flags.config}: suite ${s.name}: "command.run" cannot start: ${why}`, `install the runner, or give its path (relative to the suite's cwd, or from {root})`);
  }
}

/** Only the suite-relative file is shared across runners. Their test names and ids can differ. */
function mutationFiles(text: string, flag: string, file: string, fix: string): Set<string> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new UsageError(`${flag}: ${file} is not valid JSON`, fix);
  }
  if (!data || typeof data !== 'object') throw new UsageError(`${flag}: ${file} needs a selection object`, fix);
  // Read only the fields needed to order files. A future format must not silently fall back to legacy killers.
  let rows: unknown;
  let field: string;
  if ('schemaVersion' in data) {
    if (data.schemaVersion !== 1) throw new UsageError(`${flag}: unsupported schemaVersion in ${file} (expected 1)`, fix);
    if (!('basis' in data) || (data.basis !== 'snapshot' && data.basis !== 'static'))
      throw new UsageError(`${flag}: ${file} needs a snapshot or static basis`, fix);
    field = 'detections';
    rows = 'detections' in data && data.detections;
    if (data.basis === 'static' && Array.isArray(rows) && rows.length)
      throw new UsageError(`${flag}: static selection in ${file} cannot contain detections`, fix);
  } else {
    field = 'killers';
    rows = 'killers' in data && data.killers;
  }
  if (!Array.isArray(rows)) throw new UsageError(`${flag}: ${file} needs a ${field} array`, fix);
  const files = new Set<string>();
  for (const row of rows) {
    if (typeof row?.file !== 'string' || !row.file || !Number.isSafeInteger(row.kills) || row.kills < 1)
      throw new UsageError(`${flag}: ${file} needs a file and a positive kill count in each ${field} entry`, fix);
    files.add(normalize(row.file));
  }
  return files;
}

async function mutationDetectors(config: Config): Promise<Pick<PlanContext, 'detectedMutation' | 'mutationSelection'>> {
  if (!flags['mutator-selection'] && !flags['mutator-since'] && !flags.detections) return {};
  const bySuite = new Map<string, Set<string>>();
  const pending = new Map<string, { cwd: string; ref: string }>();
  for (const flag of ['mutator-selection', 'mutator-since', 'detections'] as const) {
    for (const arg of flags[flag] ?? []) {
      const split = arg.indexOf('=');
      if (split < 1 || split === arg.length - 1)
        throw new UsageError(`--${flag} expects SUITE=${flag === 'mutator-since' ? 'REF' : 'FILE'}`);
      const suite = arg.slice(0, split);
      const value = arg.slice(split + 1);
      const spec = config.suites.find((s) => s.name === suite);
      if (!spec) throw new UsageError(`--${flag}: no suite ${suite}`);
      if (bySuite.has(suite) || pending.has(suite)) throw new UsageError(`--${flag}: duplicate suite ${suite}`);
      if (flag === 'detections') {
        try {
          bySuite.set(suite, await readDetections(value, spec, join(root, spec.cwd)));
        } catch (e) {
          throw new UsageError(`--detections: ${suite}: ${(e as Error).message}`, `check the detection report at ${value}`);
        }
        continue;
      }
      if (flag === 'mutator-since') {
        if (value.startsWith('-')) throw new UsageError(`--mutator-since: expected a Git ref for ${suite}`);
        pending.set(suite, { cwd: join(root, spec.cwd), ref: value });
        continue;
      }
      const fix = `run \`mutator select-tests --since REF --format json\` in suite ${suite}'s cwd and save its output to ${value}`;
      let text: string;
      try {
        text = readFileSync(value, 'utf8');
      } catch (e) {
        throw new UsageError(`--mutator-selection: cannot read ${value}: ${(e as Error).message}`, fix);
      }
      bySuite.set(suite, mutationFiles(text, '--mutator-selection', value, fix));
    }
  }
  const detectedMutation = (u: Unit) => bySuite.get(u.suite)?.has(normalize(u.path)) ?? false;
  if (!pending.size) return { detectedMutation };
  const mutationSelection: NonNullable<PlanContext['mutationSelection']> = {
    generatedSuites: [], selectionMs: 0,
    ...(flags['mutator-cache'] && { cachedSuites: [] }),
    load(suite) {
      const source = pending.get(suite);
      if (!source) return;
      const { cwd, ref } = source;
      const start = performance.now();
      const generate = () => {
        const r = spawnSync('mutator', ['select-tests', '--since', ref, '--format', 'json'], {
          cwd, env: { ...process.env, PATH: pathFor(cwd) }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
        });
        const fix = `check mutator select-tests in ${cwd}, or pass --mutator-selection ${suite}=FILE`;
        if (r.error || r.status !== 0) {
          const reason = r.error?.message ?? (r.stderr.trim().split('\n')[0] || r.signal || `exit ${r.status}`);
          throw new UsageError(`--mutator-since: ${suite}: ${reason}`, fix);
        }
        return mutationFiles(r.stdout, '--mutator-since', suite, fix);
      };
      const { files, cached } = flags['mutator-cache'] ? cachedDetections(stateDir, suite, cwd, ref, generate) : { files: generate(), cached: false };
      bySuite.set(suite, files);
      pending.delete(suite);
      if (cached) mutationSelection.cachedSuites!.push(suite);
      else mutationSelection.generatedSuites.push(suite);
      mutationSelection.selectionMs += Math.round(performance.now() - start);
    },
  };
  return { detectedMutation, mutationSelection };
}

async function setup(opts: { ownBrowser: boolean; cores?: number }): Promise<Setup> {
  const raw = readConfig();
  checkCwds(raw);
  const mutation = await mutationDetectors(raw);
  const chromium = findChromium();
  // --own-browser: Playwright workers launch their own Chromium (Playwright's default),
  // so the suite no longer waits for the shared browser service.
  const config: Config = {
    ...raw,
    // no cores in the config: the machine's (a config shared by machines of different sizes)
    cores: opts.cores ?? raw.cores ?? availableParallelism(),
    // a config may name no services
    services: (raw.services ?? []).map((s) => (s.kind === 'browser' ? { ...s, executablePath: s.executablePath ?? chromium } : s)),
    suites: raw.suites.map((s) =>
      opts.ownBrowser && s.adapter === 'playwright' ? { ...s, services: (s.services ?? []).filter((n) => n !== 'browser') } : s,
    ),
  };
  const adapters = new Map(config.suites.map((s) => [s.name, adapterFor(s, root)]));
  const history = new History(join(stateDir, 'history.json'));
  const variant = (suite: string) => {
    const s = config.suites.find((x) => x.name === suite)!;
    return opts.ownBrowser && s.adapter === 'playwright' ? `${suite}|own-browser` : suite;
  };
  const units0 = await discover(config, adapters, false);
  const ctx = (cfg = config, model = flags['cpu-model'] as CpuModel, flat = false, only?: Chosen): PlanContext => {
    if (!CPU_MODELS.includes(model)) throw new UsageError(`--cpu-model must be one of ${CPU_MODELS.join(', ')}`);
    const est0 = history.estimates(cfg, variant, (suite) => adapters.get(suite)!.perUnitOverheadPriorMs, flat);
    // a unit that runs some of its tests takes their share of its time (src/affected.ts), and its
    // per-unit overhead whole (its process, its file's load: as long for one test as for all, §99)
    const est = only ? { ...est0, unitMs: (u: Unit, k: number) => partMs(est0.unitMs(u, k), est0.unitOverheadMs?.(u.suite) ?? 0, only.share.get(unitId(u)) ?? 1) } : est0;
    const units = only?.units ?? units0;
    const order = { order: planOrder(), ...mutation, live: (suite: string) => !!adapters.get(suite)?.live };
    if (model === 'workers') return { config: cfg, units, est, demand: 'workers', ...order };
    return { config: cfg, units, est: model === 'util' ? { ...est, cpuWeight: () => 1 } : est, demand: 'busy', ...order };
  };
  return { config, adapters, history, variant, ctx, chromium, units: units0 };
}

async function discover(config: Config, adapters: Map<string, Adapter>, refresh: boolean): Promise<Map<string, Unit[]>> {
  const cache = join(stateDir, 'units.json');
  const keysFile = join(stateDir, 'units.keys.json');
  // a suite's cached units stand while what its discovery reads is the same (a test file added in a
  // commit is discovered, in a CI that keeps .proctor between runs too); the others are discovered
  const cached = !refresh && existsSync(cache) ? (JSON.parse(readFileSync(cache, 'utf8')) as Record<string, Unit[]>) : {};
  const keys0 = !refresh && existsSync(keysFile) ? (JSON.parse(readFileSync(keysFile, 'utf8')) as Record<string, string | null>) : {};
  const keys = Object.fromEntries(config.suites.map((s) => {
    // A discovery command may read arbitrary file contents or the environment.
    if (s.adapter === 'command' && Array.isArray(s.command?.discover)) return [s.name, null] as const;
    const cwd = join(root, s.cwd);
    return [s.name, adapters.get(s.name)!.discoveryKey?.(cwd) ?? treeKey(cwd)] as const;
  }));
  const fresh = (s: SuiteSpec) => keys[s.name] !== null && cached[s.name] && keys0[s.name] === keys[s.name];
  if (config.suites.every(fresh)) return new Map(config.suites.map((s) => [s.name, cached[s.name]]));
  const entries = await Promise.all(
    config.suites.map(async (s) => {
      if (fresh(s)) return [s.name, cached[s.name]] as const;
      const paths = await adapters.get(s.name)!.discover(join(root, s.cwd));
      return [s.name, paths.map((path) => ({ suite: s.name, path }))] as const;
    }),
  );
  mkdirSync(stateDir, { recursive: true });
  // the suites of other configs that share the state stay
  writeFileSync(cache, JSON.stringify({ ...cached, ...Object.fromEntries(entries) }, null, 2) + '\n');
  writeFileSync(keysFile, JSON.stringify({ ...keys0, ...keys }, null, 2) + '\n');
  return new Map(entries);
}

const range = (lo: number, hi: number) => Array.from({ length: Math.max(0, hi - lo + 1) }, (_, i) => lo + i);
const parseAdmit = (v: string) => v.split(',').map((x) => (x.trim() === 'inf' ? Infinity : Number(x)));
const parseShapes = (v?: string): Record<string, Shape> | undefined =>
  v
    ? Object.fromEntries(
        v.split(',').map((x) => {
          const m = /^\s*([^=]+)=(\d+)x(\d+)\s*$/.exec(x);
          if (!m) throw new UsageError(`--shapes: expected suite=MxK, got ${x}`);
          return [m[1], { m: Number(m[2]), k: Number(m[3]) }];
        }),
      )
    : undefined;

async function runOnce(
  st: Setup,
  strategy: Strategy,
  opts: {
    learn: boolean;
    learnAlone?: boolean;
    learnAloneShare?: boolean;
    /** learn what failing tests take and how many tests each unit has, even when not learning the rest (a run of some of a unit's tests) */
    learnFails?: boolean;
    quiet: boolean;
    label?: string;
    admit?: number[];
    model?: CpuModel;
    config?: Config;
    search?: Search;
    reporters?: ReturnType<typeof openReporters>;
    chosen?: Chosen;
    onVerdict?: ExecOptions['onVerdict'];
    /** each batch as it ends (its retries with it), with its tests' verdicts */
    onBatch?: (r: BatchRun, verdicts: TestVerdict[]) => void;
    /** --budget: fewer units when the plan does not end in the time left (undefined: it does), planned again; at most twice */
    refit?: (plan: Plan) => { chosen: Chosen; config: Config } | undefined;
    /** --budget: when the run must end (epoch ms) */
    deadline?: number;
  },
) {
  // config: plan for these suites (and their defaultWorkers) instead of the whole config; chosen: these units.
  // The retry rule twice: the plan counts the retries a broken test gets, the run takes them
  const rule = retryRuleOf(st, opts.chosen);
  const planOf = (config: Config | undefined, chosen: Chosen | undefined) =>
    planWith({ ...st.ctx(config, opts.model, false, chosen), retriesWhenBroken: retriesOfBroken(st, rule) }, strategy, opts.admit ?? parseAdmit(flags.admit!), opts.search ?? (flags.search as Search));
  let config = opts.config;
  let plan = planOf(config, opts.chosen);
  for (let i = 0; opts.refit && i < 2; i++) {
    const next = opts.refit(plan);
    if (!next) break;
    mark(`plan (${plan.batches.reduce((a, b) => a + b.units.length, 0)} units, estimated ${(plan.estMakespanMs / 1000).toFixed(1)}s: past --budget)`);
    config = next.config;
    plan = planOf(config, next.chosen);
  }
  mark('plan');
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${strategy}${opts.label ? '-' + opts.label : ''}`;
  const runDir = join(stateDir, 'runs', runId);
  mkdirSync(runDir, { recursive: true });
  // estFlatMs: the same plan with unit durations that do not depend on k (for comparison)
  writeFileSync(join(runDir, 'plan.json'), JSON.stringify({ ...plan, estFlatMs: flatEstimate(st, plan, opts.model ?? 'learned', config) }, null, 2));
  mark('plan.json');
  const epoch = Date.now();
  const sources: RunSources = flags['no-record'] && (flags['no-quarantine'] || !existsSync(dbPath())) ? () => undefined : sourcesOfRun(st);
  const ciLane = ciLaneOfRun();
  if (!opts.quiet && laneSpec()?.auto) console.error(laneNote(ciLane));
  const q = quarantineOf(st, sources, ciLane, { at: epoch, ...(opts.quiet ? { quiet: true } : {}) });
  // the quarantine's triage first; an ordinary failure then by whether its next attempt is worth it
  const stop = rule ? retryTriage(rule) : undefined;
  const stopped = new Map<string, string>();
  const triage: Triage | undefined = stop
    ? (c, attempts) => {
        const t = q?.(c, attempts);
        if (t !== undefined) return t;
        const s = stop(c, attempts);
        if (s && s !== 'retry' && 'fail' in s) stopped.set(caseKey(c), s.fail);
        return s;
      }
    : q;
  const result = await execute({
    root,
    runId,
    runDir,
    config: st.config,
    plan,
    history: st.history,
    adapters: st.adapters,
    variant: st.variant,
    learn: opts.learn,
    learnAlone: opts.learnAlone,
    learnAloneShare: opts.learnAloneShare,
    // the CPU of a batch (the runner under a shell that reads its cutime, and /proc sampled) is for learning;
    // a run that does not learn skips it unless asked (about 20ms of a 0.7s run)
    measureCpu: opts.learn || !!opts.learnAlone || !!opts.learnAloneShare || flags['measure-cpu'],
    ...(flags.retries !== undefined ? { retries: () => Number(flags.retries) } : {}),
    ...(triage ? { triage } : {}),
    ...(flags.bail ? { bail: true } : {}),
    ...(opts.deadline !== undefined ? { deadline: opts.deadline } : {}),
    env: st.chromium ? { PROCTOR_CHROMIUM: st.chromium } : {},
    log: (l) => opts.quiet || console.error(`  [${((Date.now() - epoch) / 1000).toFixed(1).padStart(5)}s] ${l}`),
    ...(opts.reporters ? { onCase: (c: TestCase) => opts.reporters!.onCase(c) } : {}),
    ...(opts.onVerdict ? { onVerdict: opts.onVerdict } : {}),
    ...(opts.onBatch ? { onBatch: (r: BatchRun) => opts.onBatch!(r, verdictsOf(attemptsOf(r).flatMap((a) => a.cases ?? []), q)) } : {}),
  });
  mark('execute');
  opts.reporters?.end({ wallMs: result.wallMs });
  // the cases apart: result.json keeps the shape the probes read
  const allCases = result.batches.flatMap(attemptsOf).flatMap((b) => (b.cases ?? []).map((c) => ({ batch: b.batch.id, ...c })));
  const verdicts = verdictsOf(allCases, q).map((v) => (v.verdict === 'failed' && !v.note && stopped.has(caseKey(v)) ? { ...v, stopped: stopped.get(caseKey(v))! } : v));
  const lost = lostTests(result.batches, allCases);
  if (lost.length) console.error(`${lost.length} tests the run was to run by name gave no result (their runner's output did not say it): ${lost.slice(0, 4).join('; ')}${lost.length > 4 ? '; …' : ''}`);
  // what failing tests take (every attempt), how many tests the units that ran whole have, and how
  // the risky units failed together (the plan's failing cases)
  const learnFails = opts.learn || !!opts.learnFails;
  if (learnFails) {
    st.history.observeCases(
      allCases.filter((c) => c.status === 'failed'),
      // (a batch --bail stopped did not run its units whole)
      result.batches.flatMap((b) => (b.stopped ? [] : (b.cases ?? []).filter((c) => b.batch.units.some((u) => u.path === c.file && !u.tests)))),
    );
    const failed = new Set(verdicts.filter((v) => v.verdict === 'failed').map((v) => unitId({ suite: v.suite, path: v.file ?? '' })));
    // a run that bailed did not see whether the units it did not finish fail with the one that failed
    if (!result.bail && !result.budget) st.history.observeCoFailure(plan.batches.flatMap((b) => b.units).map((u) => ({ risk: u.risk ?? 0, failed: failed.has(unitId(u)) })));
  }
  if (opts.learn || opts.learnAlone || learnFails) st.history.save();
  mark('history saved');
  writeFileSync(join(runDir, 'cases.json'), JSON.stringify(allCases));
  writeFileSync(join(runDir, 'verdicts.json'), JSON.stringify(verdicts));
  if (!flags['no-record']) recordResults(st, runId, epoch, result, allCases, verdicts, sources, q, ciLane);
  sources.close?.();
  mark('results recorded');
  writeFileSync(join(runDir, 'result.json'), JSON.stringify({ ...result, batches: result.batches.map((b) => ({ ...b, cases: undefined })) }, null, 2));
  const decisions = decisionsOf(result, (suite) => st.config.suites.find((s) => s.name === suite)?.services ?? []);
  writeFileSync(join(runDir, 'trace.json'), JSON.stringify(chromeTrace({ ...result, batches: result.batches.flatMap(attemptsOf) }, epoch, { decisions, chain: criticalChain(result, decisions), slack: slackOf(result, decisions) })));
  const shapes = (plan as { search?: { shapes: Record<string, Shape> } }).search?.shapes;
  const otlp = JSON.stringify(toOtlp(result, plan, { runId, decisions, provenance: (u) => provenanceOf(st.history, u), mode: (suite) => (shapes?.[suite] ? `${shapes[suite].m}x${shapes[suite].k}` : undefined) }));
  writeFileSync(join(runDir, 'otlp.json'), otlp);
  // sent while the rest is recorded (where OTEL_EXPORTER_OTLP_* give an endpoint)
  const sending = exportOtlp(otlp);
  mark('cases, result, trace, otlp written');
  // (what --bail stopped: the summary's last line says)
  for (const b of result.batches) if (b.error && !b.stopped) console.error(`!! ${b.batch.id} exit=${b.code}\n${b.error}`);
  if (!flags['no-record']) recordCoverage(st, runDir, result, epoch);
  mark('coverage recorded');
  if (!flags['no-record']) recordSpectra(st, runId, runDir);
  mark('spectra recorded');
  const said = await sending;
  if (said) console.error(`!! ${said}`);
  mark('otlp sent');
  return { plan, result, runDir, verdicts };
}

const mapPath = () => join(stateDir, 'coverage-map.json');
const dbPath = () => flags.db ?? join(stateDir, 'results.db');

const shardBy = (): 'count' | 'work' | 'bound' => {
  const v = flags['shard-by'] ?? 'bound';
  if (v !== 'count' && v !== 'work' && v !== 'bound') throw new UsageError(`--shard-by: count, work or bound, got ${v}`);
  return v;
};

/** a shard's lower bound (src/planner.ts lowerBound): what refineShards evens out */
const shardBound = (st: Setup) => {
  const base = st.ctx();
  return (sh: Record<string, Unit[]>) => {
    const suites = base.config.suites.filter((s) => sh[s.name]?.length);
    return suites.length ? lowerBound({ ...base, config: { ...base.config, suites }, units: new Map(Object.entries(sh)) }).ms : 0;
  };
};

/**
 * the split every shard computes: an equal count per suite ('count', Playwright's way), LPT on work
 * ('work'), or that refined on the shards' lower bounds ('bound')
 */
function shardSplit(st: Setup, n: number, units: Map<string, Unit[]>, by: 'count' | 'work' | 'bound'): ShardSplit {
  const x = { config: st.config, units, est: st.ctx().est };
  if (by === 'count') {
    const shards = splitByCount(n, units);
    return { n, shards, workMs: shards.map((sh) => workOf(x, sh)), digest: digestOf(shards) };
  }
  const lpt = splitShards(n, x);
  return by === 'work' ? lpt : refineShards(x, lpt, shardBound(st));
}
/** the variant of a suite's results: the runner and the platform (ResultDB: key-value pairs) */
const variantOfSuite = (st: Setup) => (suite: string) => ({ runner: st.config.suites.find((s) => s.name === suite)?.adapter ?? 'unknown', os: process.platform, arch: process.arch });

/**
 * What becomes of a failed test (src/verdict.ts): one quarantined in the results database is
 * excused, or watched for a break (src/flaky.ts, triageOf; not with --no-watch). None without a
 * quarantine.
 */
/** --watch-period: N runs, or a time (24h, 90d, 12w; 3mo, 1y calendar months), from --watch-period-from */
function watchPeriodOf(): Pick<WatchPolicy, 'period' | 'span'> {
  const spec = flags['watch-period'];
  const from = flags['watch-period-from'];
  if (spec === undefined) {
    if (from !== undefined) throw new UsageError('--watch-period-from needs --watch-period with a time (90d, 3mo, ...)');
    return {};
  }
  if (/^\d+$/.test(spec)) {
    if (from !== undefined) throw new UsageError(`--watch-period-from needs a period of time (90d, 3mo, ...), not of runs (${spec})`);
    if (!(Number(spec) >= 1)) throw new UsageError(`--watch-period must be at least 1 run, not ${spec}`);
    return { period: Number(spec) };
  }
  const m = /^(\d+(?:\.\d+)?)(h|d|w|mo|y)$/.exec(spec);
  if (!m) throw new UsageError(`--watch-period must be a number of runs or a time (24h, 90d, 12w, 3mo, 1y), not ${spec}`);
  const origin = from === undefined ? 0 : Date.parse(from);
  if (!Number.isFinite(origin)) throw new UsageError(`--watch-period-from must be a date (2026-01-01, or an ISO time), not ${from}`);
  const n = Number(m[1]);
  if (m[2] === 'mo' || m[2] === 'y') {
    const months = n * (m[2] === 'y' ? 12 : 1);
    if (!(Number.isInteger(months) && months >= 1)) throw new UsageError(`--watch-period: whole months only, not ${spec}`);
    return { span: { months, origin } };
  }
  const ms = n * { h: 3_600_000, d: 86_400_000, w: 604_800_000 }[m[2] as 'h' | 'd' | 'w'];
  if (!(ms >= 3_600_000)) throw new UsageError(`--watch-period must be at least 1h, not ${spec}`);
  return { span: { ms, origin } };
}

/** the run's time for its period of time: PROCTOR_NOW (ISO, or ms), else when it started */
function runTimeOf(started: number): number {
  const now = process.env.PROCTOR_NOW;
  if (now === undefined || now === '') return started;
  const t = /^\d+$/.test(now) ? Number(now) : Date.parse(now);
  if (!Number.isFinite(t)) throw new UsageError(`PROCTOR_NOW must be an ISO time or ms since 1970, not ${now}`);
  return t;
}

/** the line a run with a period of time starts with: the period, how much of it has gone by, and what the lane has of its alpha */
function periodNote(policy: WatchPolicy, stream: WatchStream): string | undefined {
  const pd = stream.period;
  if (!policy.span || !pd || pd.elapsed === undefined) return undefined;
  const L = stream.lane?.count ?? 1;
  const day = (t: number) => new Date(t).toISOString().replace(/T00:00:00\.000Z$/, '').replace(/:\d\d\.\d{3}Z$/, 'Z');
  const accrued = accruedOf(policy, pd.elapsed) / L;
  return `watch ${periodName(policy, pd.index)} to ${day(pd.end!)}: ${(pd.elapsed * 100).toFixed(0)}% gone by, ${accrued.toFixed(3)} of its α accrued${L > 1 ? ` for lane ${stream.lane!.index}/${L}` : ''}, ${pd.spent.toFixed(3)} spent`;
}

/** --watch-lane i/L, auto (W learned) or auto/W */
function parseLane(spec: string): { index: number; count: number; auto?: undefined } | { auto: true; count?: number } {
  const a = /^auto(?:\/(\d+))?$/.exec(spec);
  if (a) {
    if (a[1] !== undefined && !(Number(a[1]) >= 1)) throw new UsageError(`--watch-lane: expected auto/W with W at least 1, not ${spec}`);
    return { auto: true, ...(a[1] !== undefined ? { count: Number(a[1]) } : {}) };
  }
  const m = /^(\d+)\/(\d+)$/.exec(spec);
  const index = Number(m?.[1]);
  const count = Number(m?.[2]);
  if (!m || !(index >= 1 && index <= count)) throw new UsageError(`--watch-lane: expected i/L with i from 1 to L, auto or auto/W, not ${spec}`);
  return { index, count };
}
const laneSpec = () => (flags['watch-lane'] === undefined ? undefined : parseLane(flags['watch-lane']));

/**
 * This CI run's lane by its number (--watch-lane auto), and what it records for later runs to learn
 * from (every CI run, auto or not): the runs before it the database does not have as it starts.
 */
function ciLaneOfRun(): CiLane | undefined {
  const spec = laneSpec();
  if (flags['no-record'] && !spec?.auto) return undefined;
  const ci = ciRunOf(process.env);
  if (!ci) return undefined;
  // shards split a lane's slots; other jobs of the run take lanes of their own
  const run: CiRun = flags.shard ? { run: ci.run, from: ci.from, ...(ci.attempt ? { attempt: ci.attempt } : {}) } : ci;
  const db =existsSync(dbPath()) ? new ResultDb(dbPath()) : undefined;
  const got = db?.ciRuns(run.job?.index ?? 1) ?? { history: [], has: new Set<number>(), empty: true };
  db?.close();
  return ciLaneOf(run, got.history, got.has, { ...(spec?.auto ? (spec.count ? { count: spec.count } : {}) : { count: 1 }), empty: got.empty });
}

/** the lane this run's watches take: --watch-lane i/L, or auto's (none: one lane) */
function laneOfRun(ciLane?: CiLane): { index: number; count: number } | undefined {
  const spec = laneSpec();
  return spec?.auto ? ciLane?.lane : spec;
}

/** what --watch-lane auto made of this run */
function laneNote(c?: CiLane): string {
  if (!c) return `watch lane: no CI run number (${RUN_NUMBERS.join(', ')}): one lane`;
  const lane = c.lane ? `${c.lane.index}/${c.lane.count}` : '1/1 (one lane)';
  const how = !c.learned
    ? 'given'
    : c.learned.runs
      ? `learned: of the last ${c.learned.runs} runs, ${c.learned.atOnce} ran at once with an earlier one, ${c.learned.shared} would share a lane with it`
      : 'no CI runs in the database yet';
  const parts = [`watch lane ${lane}: run ${c.ci.run} (${c.ci.from})${c.ci.job ? `, job ${c.ci.job.index}/${c.ci.job.total}` : ''}, ${c.count} lane${c.count === 1 ? '' : 's'} (${how})`];
  if (c.unseen === null) parts.push('the database had no runs: later runs cannot tell what this one did not have');
  if (c.mates.length) parts.push(`run ${c.mates[0]} of its lane is not in the database (it may run at once: db merge pays back what both spend)`);
  if (c.ci.attempt) parts.push(`a rerun (attempt ${c.ci.attempt}): it keeps run ${c.ci.run}'s lane, later runs of that lane may run at once`);
  return parts.join('; ');
}

/** `db lanes`: the CI runs the database has, which earlier ones each ran at once with, and the lanes that keeps apart */
function lanesReport(): string {
  const db = new ResultDb(dbPath());
  const recent = db.ciInvocations(30);
  const jobs = [...new Set(recent.map((r) => r.ci_job ?? 1))].sort((x, y) => x - y);
  const byJob = jobs.map((j) => {
    const got = db.ciRuns(j);
    const learned = laneCountOf(got.history, got.has);
    // how many of the recent runs would share a lane with a run at once, by lane count
    const shared = Array.from({ length: Math.max(4, learned.count + 1) }, (_, k) => ({ lanes: k + 1, shared: new Set(learned.pairs.filter(([m, n]) => (m - n) % (k + 1) === 0).map(([m]) => m)).size }));
    return { job: j, runs: learned.runs, lanes: learned.count, atOnce: new Set(learned.pairs.map(([m]) => m)).size, shared };
  });
  const has = new Map(jobs.map((j) => [j, db.ciRuns(j).has]));
  db.close();
  const rows = recent.map((r) => {
    const unseen = r.unseen ? (JSON.parse(r.unseen) as number[]) : null;
    return { run: r.ci_run, job: r.ci_job ?? 1, lane: r.lane && r.lanes ? `${r.lane}/${r.lanes}` : null, atOnce: unseen?.filter((n) => has.get(r.ci_job ?? 1)!.has(n)) ?? null, id: r.id };
  });
  if (flags.json) return JSON.stringify({ jobs: byJob, runs: rows }, null, 2);
  if (!recent.length) return `no CI runs in ${dbPath()} (a run records its number from ${RUN_NUMBERS.join(', ')})`;
  const out: string[] = [];
  for (const j of byJob) {
    out.push(`${jobs.length > 1 ? `job ${j.job}: ` : ''}${j.lanes} lane${j.lanes === 1 ? '' : 's'} (--watch-lane auto): of the last ${j.runs} runs, ${j.atOnce} ran at once with an earlier one`);
    out.push(`  runs that would share a lane with one at once: ${j.shared.map((s) => `${s.lanes} lane${s.lanes === 1 ? '' : 's'} ${s.shared}`).join(', ')}`);
  }
  out.push('', 'run    job  lane    ran at once with (earlier runs its copy did not have, in the database now)');
  for (const r of rows) out.push(`${String(r.run).padEnd(6)} ${String(r.job).padEnd(4)} ${(r.lane ?? '-').padEnd(7)} ${r.atOnce === null ? '(an empty copy)' : r.atOnce.join(', ') || '-'}`);
  return out.join('\n');
}

function quarantineOf(st: Setup, sources: SourcesOf, ciLane?: CiLane, run: { at: number; quiet?: boolean } = { at: Date.now() }): (ReturnType<typeof triageOf> & { correction: Correction }) | undefined {
  if (flags['no-quarantine'] || !existsSync(dbPath())) return undefined;
  const alpha = flags['watch-alpha'] === undefined ? DEFAULT_WATCH.alpha : Number(flags['watch-alpha']);
  if (!(alpha > 0 && alpha < 1)) throw new UsageError(`--watch-alpha must be between 0 and 1, not ${flags['watch-alpha']}`);
  const correction = (flags['watch-correction'] ?? DEFAULT_WATCH.correction) as Correction;
  if (!CORRECTIONS.includes(correction)) throw new UsageError(`--watch-correction must be ${CORRECTIONS.join(', ')}, not ${correction}`);
  // the executor runs a watched test at least 11 times (its suite's retries, then 10 more)
  const maxAttempts = flags['watch-attempts'] === undefined ? DEFAULT_WATCH.maxAttempts : Number(flags['watch-attempts']);
  if (!(Number.isInteger(maxAttempts) && maxAttempts >= 1 && maxAttempts <= 11)) throw new UsageError(`--watch-attempts must be an integer from 1 to 11, not ${flags['watch-attempts']}`);
  const { period, span } = watchPeriodOf();
  if ((period || span) && !online(correction)) throw new UsageError(`--watch-period needs --watch-correction spend or lond, not ${correction}`);
  if (laneSpec() && !online(correction)) throw new UsageError(`--watch-lane needs --watch-correction spend or lond, not ${correction}`);
  const lane = laneOfRun(ciLane);
  const db = new ResultDb(dbPath());
  const profiles = watchProfiles(db);
  // over all runs: the watches' stream as the database has it (a shard takes every n-th slot of its lane)
  let stream: WatchStream | undefined;
  if (online(correction)) {
    const shard = flags.shard ? parseShard(flags.shard) : undefined;
    stream = db.watchStream({ ...(period ? { period } : {}), ...(span ? { span, at: runTimeOf(run.at) } : {}), ...(lane ? { lane } : {}), ...(shard ? { shard: { index: shard.i, count: shard.n } } : {}) });
  }
  db.close();
  if (!profiles.size) return undefined;
  const policy: WatchPolicy = { ...DEFAULT_WATCH, alpha, correction, maxAttempts, ...(period ? { period } : {}), ...(span ? { span } : {}) };
  const note = stream && periodNote(policy, stream);
  if (note && !run.quiet) console.error(note);
  const v = variantOfSuite(st);
  // the family the run's alpha is split over: the quarantined tests of this config's suites, in this
  // run's variants (all of them, not only a shard's: the shards make up one run)
  const hashes = new Map(st.config.suites.map((s) => [s.name, variantHash(v(s.name))]));
  const family = [...profiles.values()].filter((p) => hashes.get(p.testId.slice(0, p.testId.indexOf('://'))) === p.variantHash).length;
  const t = triageOf(profiles, {
    key: (c) => `${testIdOf(c)}\u0000${variantHash(v(c.suite))}`,
    sources,
    watch: !flags['no-watch'],
    policy,
    family,
    ...(stream ? { stream } : {}),
  });
  return Object.assign(t, { correction });
}

/**
 * The code each test of this run runs on, as it is when the run starts (src/sources.ts): the digest
 * of the code it can reach in the files it touches (by line, or with --sources-by files the files
 * whole), by the coverage map before the run; its suite's directory's without an entry in the map,
 * without coverage, or with --sources-by suite.
 */
function sourcesOfRun(st: Setup): RunSources {
  const by = flags['sources-by'] === 'tests' ? 'files' : (flags['sources-by'] ?? 'lines');
  if (by !== 'lines' && by !== 'files' && by !== 'suite') throw new UsageError(`--sources-by must be lines, files or suite, not ${by}`);
  const cwdOf = (s: string) => resolve(root, st.config.suites.find((x) => x.name === s)?.cwd ?? '.');
  const dirs = st.config.suites.map((s) => cwdOf(s.name));
  const bySuite = sourcesOf(root, dirs);
  const suite = (s: string) => bySuite.get(cwdOf(s));
  if (by === 'suite' || !st.config.suites.some((s) => s.coverage)) return (c) => suite(c.suite);
  const map = existsSync(mapPath()) ? loadMap(mapPath()) : emptyMap();
  const o = { root, suites: st.config.suites, units: unitPaths(st), map, by: by as 'lines' | 'files' };
  const fresh = capturedSourcesOf({ ...o, blob: fileBlobs(root, dirs), suite });
  // past labels whose code is the same under what the map knows now (src/sources.ts), unless --no-relabel
  if (flags['no-relabel'] || !existsSync(dbPath())) return Object.assign(fresh.sources, { view: fresh.view });
  const db = new ResultDb(dbPath());
  const views = new Map<string, SourcesOf | undefined>();
  const again = (inv: string) => {
    if (!views.has(inv)) {
      const v = db.viewOf(inv);
      views.set(inv, v ? viewSourcesOf(v, (b) => db.textOf(b), o) : undefined);
    }
    return views.get(inv);
  };
  const sources = relabeled(fresh.sources, { idOf: testIdOf, past: (id) => db.labelsOf(id).map((l) => ({ sources: l.sources, again: () => again(l.invocation_id) })) });
  return Object.assign(sources, { view: fresh.view, close: () => db.close() });
}

/** a run's sources (sourcesOfRun): with the code its tests ran on, to record, and the database it read past labels from */
type RunSources = SourcesOf & { view?: () => { view: CodeView; texts: Map<string, string> }; close?: () => void };

/** The run into the results database, and the quarantine worked out again from the whole history. */
function recordResults(
  st: Setup,
  runId: string,
  epoch: number,
  result: RunResult,
  cases: (TestCase & { batch?: string })[],
  verdicts: ReturnType<typeof verdictsOf>,
  sources: RunSources,
  q?: ReturnType<typeof quarantineOf>,
  ciLane?: CiLane,
) {
  let commit: string | undefined;
  try {
    commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    commit = undefined;
  }
  const db = new ResultDb(dbPath());
  try {
    db.record(
      {
        id: runId,
        startedAt: epoch,
        wallMs: result.wallMs,
        config: basename(flags.config!),
        ...(flags.shard ? { shard: flags.shard } : {}),
        ok: result.ok,
        retries: flags.retries !== undefined ? Number(flags.retries) : -1,
        gitCommit: commit,
        // the run's place in the CI's sequence, for later runs' lanes
        ...(ciLane ? { ci: { run: ciLane.ci.run, ...(ciLane.ci.job ? { job: ciLane.ci.job.index } : {}), ...((l) => (l ? { lane: l.index, lanes: l.count } : {}))(laneOfRun(ciLane)), unseen: ciLane.unseen } } : {}),
      },
      cases,
      verdicts,
      { variant: variantOfSuite(st), sources },
    );
    // the code the run's tests ran on, for later runs' labels
    if (sources.view) {
      const { view, texts } = sources.view();
      db.recordView(runId, view, texts, (f) => (existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : undefined));
    }
    // the watches' stream: how each watch of this run ended, from its test's verdict
    const ws = q && online(q.correction) ? q.watches() : [];
    if (ws.length) {
      const v = variantOfSuite(st);
      const by = new Map(verdicts.map((x) => [`${testIdOf(x)}\u0000${variantHash(v(x.suite))}`, x]));
      const outcomeOf = (x?: (typeof verdicts)[number]) => (x?.note && x.verdict === 'failed' ? 'alarm' : x?.verdict === 'passed' || x?.verdict === 'flaky' ? 'passed' : 'undecided');
      db.recordWatches(runId, q!.correction, ws.map((w) => ({ ...w, outcome: outcomeOf(by.get(`${w.testId}\u0000${w.variantHash}`)) })));
    }
    storeQuarantine(db, analyzeFlaky(db.verdicts(), attemptCounts(db)));
  } finally {
    db.close();
  }
}

/**
 * Each attempt's coverage of a test, retries included, with its case: coverage per test only (a
 * unit's as a whole has other tests' lines in it), of an attempt that passed or failed; others: the
 * other units of its batch (relative to the root), which ran in its process.
 */
function attemptCoverage(config: Config, runDir: string, want: (k: TestCase) => boolean = () => true): { c: Coverage; k: TestCase & { batch: string }; others: string[]; cwd: string }[] {
  const out: { c: Coverage; k: TestCase & { batch: string }; others: string[]; cwd: string }[] = [];
  const result = JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8')) as RunResult;
  const cases = existsSync(join(runDir, 'cases.json')) ? (JSON.parse(readFileSync(join(runDir, 'cases.json'), 'utf8')) as (TestCase & { batch: string })[]) : [];
  for (const s of config.suites) {
    const spec = s.coverage;
    if (!spec) continue;
    const cwd = join(root, s.cwd);
    // (not what --bail stopped: its process was killed mid-write, and its tests did not all run)
    for (const b of result.batches.filter((x) => x.batch.suite === s.name).flatMap(attemptsOf).filter((x) => !x.stopped)) {
      const units = b.batch.units.map((u) => u.path);
      const path = join(runDir, 'batches', b.batch.id, spec.path);
      if (!existsSync(path)) continue;
      const mine = cases.filter((c) => c.batch === b.batch.id && (c.status === 'passed' || c.status === 'failed'));
      // a batch without a test it wants is not read (its coverage can take seconds: LLVM's, per test)
      if (!mine.some(want)) continue;
      for (const c of readCoverage(spec.format, path, { suite: s.name, root, cwd, webRoot: spec.webRoot, include: spec.include, units, pieces: true, ...(spec.objects ? { objects: spec.objects } : {}) })) {
        if (!c.name.length) continue;
        const k = mine.find((x) => unitOfCase(x.file, units) === c.unit && x.name.join('\0') === c.name.join('\0'));
        if (k) out.push({ c, k, others: units.filter((u) => u !== c.unit).map((u) => relative(root, join(cwd, u))), cwd });
      }
    }
  }
  return out;
}

/**
 * A path a failure's text names (a file:// URL, an absolute path, or one relative to the suite's
 * directory or the root), relative to the root; undefined for one outside the project or not there.
 */
function projectPath(cwd: string): (p: string) => string | undefined {
  return (p) => {
    let abs: string | undefined;
    if (p.startsWith('file://')) {
      try {
        abs = fileURLToPath(p);
      } catch {
        return undefined;
      }
    } else abs = isAbsolute(p) ? p : [join(cwd, p), join(root, p)].find((x) => existsSync(x));
    if (!abs || !existsSync(abs)) return undefined;
    const r = relative(root, abs);
    // (the project's names, with / on Windows too)
    return r.startsWith('..') || isAbsolute(r) ? undefined : r.split(sep).join('/');
  };
}

/**
 * The lines each attempt of a flaky test ran (src/causes.ts), into the results DB: the tests the
 * detection has seen flake, or quarantined, this run included. Not the lines of the other test files
 * its process loaded: they run at import, when a first attempt shares its process with them and a
 * retry does not, and would pass for causes.
 */
function recordSpectra(st: Setup, runId: string, runDir: string) {
  if (!st.config.suites.some((s) => s.coverage)) return;
  const db = new ResultDb(dbPath());
  try {
    const flaky = new Set(
      analyzeFlaky(db.verdicts(), attemptCounts(db))
        .filter((t) => t.evidence > 0 || t.quarantined)
        .map((t) => `${t.testId}\0${t.variantHash}`),
    );
    if (!flaky.size) return;
    const v = variantOfSuite(st);
    const texts = new Map<string, string | undefined>();
    const text = (f: string) => {
      if (!texts.has(f)) texts.set(f, existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : undefined);
      return texts.get(f);
    };
    const rows: Parameters<ResultDb['recordSpectra']>[1] = [];
    const wanted = (k: TestCase) => flaky.has(`${testIdOf(k)}\0${variantHash(v(k.suite))}`);
    for (const { c, k, others, cwd } of attemptCoverage(st.config, runDir, wanted)) {
      const testId = testIdOf(k);
      const vh = variantHash(v(k.suite));
      if (!wanted(k)) continue;
      const keys = lineKeysOf(c.lines, text, c.pieces, others);
      // a failing attempt's stack: where it failed, of the lines it ran (src/causes.ts)
      const stack = k.status === 'failed' ? stackKeys(keys, stackFrames(`${k.message ?? ''}\n${k.details ?? ''}`, projectPath(cwd), { read: text, root }), text) : undefined;
      rows.push({ testId, variantHash: vh, attempt: k.attempt ?? 0, ok: k.status === 'passed', keys, ...(stack?.length ? { stack } : {}) });
    }
    if (rows.length) db.recordSpectra(runId, rows);
  } finally {
    db.close();
  }
}

/** What the run's tests ran, into the coverage map (src/affected.ts); since: when its tests began (a file written later makes a record stale) */
function recordCoverage(st: Setup, runDir: string, result: RunResult, since: number) {
  if (!st.config.suites.some((s) => s.coverage)) return;
  const { covs } = readRunCoverage(st.config, runDir);
  mark('coverage: read');
  // what --bail stopped: its coverage is not read, its tests that ended before it are, from their
  // cases (the one that stopped the run is often among them: its failure is what fail-first learns)
  const cut = result.batches.filter((b) => b.stopped).flatMap((b) => {
    const units = b.batch.units.map((u) => u.path);
    const done = (b.cases ?? []).filter((c) => c.status === 'passed' || c.status === 'failed');
    if (st.config.suites.find((s) => s.name === b.batch.suite)?.coverage)
      return done.flatMap((c) => ((u) => (u === undefined ? [] : [{ suite: b.batch.suite, unit: u, name: c.name, ok: c.status !== 'failed' }]))(unitOfCase(c.file, units)));
    const ok = new Map<string, boolean>();
    for (const c of done) {
      const u = unitOfCase(c.file, units);
      if (u !== undefined) ok.set(u, (ok.get(u) ?? true) && c.status !== 'failed');
    }
    return [...ok].map(([unit, k]) => ({ suite: b.batch.suite, unit, name: [], ok: k }));
  });
  // (before the map: a run whose tests all came without coverage of their own records them too)
  const uncovered = uncoveredOf(st, result, covs);
  if (!covs.length && !cut.length && !uncovered.length) return;
  const map = loadMap(mapPath());
  // what the tests that ran did, against why they ran: the selection the map before the run makes
  // (the files are as they were when the run started)
  const before = selectAffected(map, { root, suites: st.config.suites, units: unitPaths(st) });
  const ran = [
    ...covs.flatMap((c) => (c.unit === undefined ? [] : [{ suite: c.suite, unit: c.unit, name: c.name, ok: c.ok ?? true }])),
    // and those with none of their own: what they did, all the same (§95)
    ...uncovered.map((u) => ({ suite: u.suite, unit: u.unit, name: u.name, ok: u.ok })),
    // suites without coverage: their units, as a whole
    ...result.batches.filter((b) => !b.stopped && !st.config.suites.find((s) => s.name === b.batch.suite)?.coverage).flatMap((b) => b.units.map((u) => ({ suite: b.batch.suite, unit: u.path, name: [], ok: u.ok }))),
    ...cut,
  ];
  mark('coverage: the selection before the run');
  map.history = observe(map.history ?? emptyHistory(), observationsOf(before, ran));
  const wholeUnits = new Set(result.batches.flatMap((b) => (b.stopped ? [] : b.batch.units.filter((u) => !u.tests).map((u) => `${u.suite}:${u.path}`))));
  // a sharded run of every test: the machines run each suite whole between them, on the same code, so
  // this machine's share of a suite stands for the suite (its inventory: src/affected.ts, recordRun)
  const unitsOf = (s: SuiteSpec) => (shardShare?.get(s.name)?.length ? shardShare.get(s.name)! : (st.units.get(s.name) ?? []));
  const wholeSuites = new Set(st.config.suites.filter((s) => unitsOf(s).length > 0 && unitsOf(s).every((u) => wholeUnits.has(`${s.name}:${u.path}`))).map((s) => s.name));
  const at = new Date().toISOString();
  if (uncovered.length)
    console.error(
      `coverage: ${uncovered.length} tests ran with no coverage of their own (${uncovered
        .slice(0, 3)
        .map((u) => `${u.unit} ${u.name.join(' > ')}`)
        .join('; ')}${uncovered.length > 3 ? '; …' : ''}): --affected and --scope keep them until a run records theirs`,
    );
  recordMap(map, covs, { root, suites: st.config.suites, wholeUnits, wholeSuites, at, since, uncovered });
  const stale = map.entries.filter((e) => e.stale && e.at === at);
  if (stale.length) console.error(`coverage: ${stale.length} tests ran while files of theirs were written (${[...new Set(stale.flatMap((e) => e.stale!))].slice(0, 4).join(', ')}): --affected runs them again`);
  mark('coverage: into the map');
  writeFileSync(mapPath(), JSON.stringify(map));
  mark('coverage: map written');
}

const unitPaths = (st: Setup) => new Map([...st.units].map(([s, us]) => [s, us.map((u) => u.path)]));

/**
 * The tests of suites with coverage that ran (passed or failed, in a batch --bail did not stop) and
 * that no coverage is of: neither their own nor their unit's as a whole. Until §95 they left no
 * record, and nothing said so: --affected ran them only when their test file changed (a name with a
 * backslash, which TAP doubled, was one).
 */
function uncoveredOf(st: Setup, result: RunResult, covs: Coverage[]): { suite: string; unit: string; name: string[]; ok: boolean; ms?: number }[] {
  const has = new Set(covs.map((c) => `${c.suite}\0${c.unit}\0${c.name.join('\0')}`));
  const out = new Map<string, { suite: string; unit: string; name: string[]; ok: boolean; ms?: number }>();
  for (const b of result.batches) {
    if (b.stopped || !st.config.suites.find((s) => s.name === b.batch.suite)?.coverage) continue;
    const units = b.batch.units.map((u) => u.path);
    for (const c of b.cases ?? []) {
      if (c.status !== 'passed' && c.status !== 'failed') continue;
      const unit = unitOfCase(c.file, units);
      if (unit === undefined) continue;
      const k = `${b.batch.suite}\0${unit}\0${c.name.join('\0')}`;
      if (has.has(k) || has.has(`${b.batch.suite}\0${unit}\0`)) continue;
      // its last attempt says
      out.set(k, { suite: b.batch.suite, unit, name: c.name, ok: c.status === 'passed', ...(c.ms !== undefined ? { ms: c.ms } : {}) });
    }
  }
  return [...out.values()];
}

/** --status: where to post the run's commit statuses (undefined, said on stderr, when the CI does not say) */
function statusOf(kind: string) {
  if (kind !== 'github') throw new UsageError(`--status: github, not ${kind}`);
  const t = githubStatusTarget({ ...process.env, ...(statusToken ? { PPR_STATUS_TOKEN: statusToken } : {}) });
  if ('missing' in t) {
    console.error(`status: none posted (${t.missing.join(', ')} not set)`);
    return undefined;
  }
  return statusPoster(t, (l) => console.error(l));
}

/** the units a selection says the change touches (not those it runs for their own reasons: idle) */
const touchedOf = (sel: SuiteChoice[]) => sel.flatMap((c) => c.units.filter((u) => u.kind !== 'idle').map((u) => `${c.suite}:${u.unit}`));
/** what affectedChoice or riskChoice found touched, for the run's KPIs */
let choiceTouched: string[] | undefined;

/**
 * The change's predicted impact for the KPIs: the units it touches by the coverage map (undefined:
 * no map). Before the run: the run's coverage updates the map's snapshots.
 */
function predictedUnits(st: Setup): string[] | undefined {
  if (!existsSync(mapPath())) return undefined;
  return choiceTouched ?? touchedOf(selectAffected(loadMap(mapPath()), { root, suites: st.config.suites, units: unitPaths(st) }));
}

/**
 * The tests a change touches, as units for the planner, with the share of each unit's time and its
 * risk; with a scope, those of them that reach it; every: every test (--scope without --affected),
 * which the scope narrows.
 */
function affectedChoice(st: Setup, scope?: string[], every = false): { sel: SuiteChoice[]; chosen: Chosen } {
  const map = loadMap(mapPath());
  let sel = selectAffected(map, { root, suites: st.config.suites, units: unitPaths(st) });
  choiceTouched = touchedOf(sel);
  if (every) sel = everyUnit(st, map, sel);
  if (scope) {
    const r = scopeChoice(map, sel, { root, suites: st.config.suites, scope });
    console.error(scopeText(r, scope));
    sel = r.sel;
  }
  const units = new Map<string, Unit[]>();
  const share = new Map<string, number>();
  for (const c of sel) {
    units.set(c.suite, c.units.map((u) => ({ suite: c.suite, path: u.unit, ...(u.tests ? { tests: u.tests } : {}), risk: u.risk, ...(u.kind !== 'idle' ? { touched: true } : {}) })));
    for (const u of c.units) if (u.tests && u.ms !== undefined && u.wholeMs) share.set(`${c.suite}:${u.unit}`, Math.min(1, Math.max(0.05, u.ms / u.wholeMs)));
  }
  return { sel, chosen: { units, share, risk: testRisks(sel, map) } };
}

/** a unit's own chance to fail when nothing touched it: of its recorded tests, else the unit's */
function idleRisk(map: ReturnType<typeof loadMap>, u: { suite: string; path: string }): number {
  const ps = map.entries.filter((e) => e.suite === u.suite && e.unit === u.path).map((e) => riskOf(map.history, testKey(e.suite, e.unit, e.name), 'idle'));
  return ps.length ? 1 - ps.reduce((a, p) => a * (1 - p), 1) : riskOf(map.history, testKey(u.suite, u.path, []), 'idle');
}

/** every unit whole, with what a change touches in it (its picks, kind and risk), else its own rate */
function everyUnit(st: Setup, map: ReturnType<typeof loadMap>, sel: SuiteChoice[]): SuiteChoice[] {
  return st.config.suites.map((s) => {
    const c = sel.find((x) => x.suite === s.name);
    return {
      suite: s.name,
      units: (st.units.get(s.name) ?? []).map((u): UnitChoice => {
        const a = c?.units.find((x) => x.unit === u.path);
        return { unit: u.path, reasons: a?.reasons ?? ['every test'], picks: a?.picks ?? [], ...(a?.kind ? { kind: a.kind } : {}), risk: a?.risk ?? idleRisk(map, u) };
      }),
      skipped: [],
    };
  });
}

/** the things a --scope name names that its note lists (§93) */
const MAX_NAMES = 6;

/** --scope's paths, relative to the root (a directory's with its /); undefined when none is given */
function scopeOf(): string[] | undefined {
  const given = (flags.scope ?? []).flatMap((v) => v.split(',')).map((p) => p.trim()).filter(Boolean);
  if (!given.length) return undefined;
  const inside = (p: string, abs: string) => {
    const rel = relative(root, abs).split(sep).join('/');
    if (rel.startsWith('..') || isAbsolute(rel)) throw new UsageError(`--scope: ${p} is outside the project (${root})`, 'give paths inside the project, relative to the current directory');
    return rel;
  };
  const isFile = (abs: string) => existsSync(abs) && statSync(abs).isFile();
  return given.map((p) => {
    const abs = resolve(p);
    if (/[*?[]/.test(p)) return inside(p, abs);
    // FILE:NAME, FILE:N-M: a part of a file there is (the first : after which the file is one)
    if (!existsSync(abs)) {
      for (let i = p.indexOf(':'); i > 0; i = p.indexOf(':', i + 1)) {
        const [file, sel] = [p.slice(0, i), p.slice(i + 1)];
        if (!sel || !isFile(resolve(file))) continue;
        const rel = inside(p, resolve(file));
        const part = `${rel}:${sel}`;
        if (!scopePart(part)) throw new UsageError(`--scope: ${p}: a part of a file needs a file with an extension`, 'give the file whole');
        const text = readFileSync(resolve(file), 'utf8');
        if (!partLines(text, rel, sel)) throw new UsageError(`--scope: ${file} has nothing named ${sel}`, 'give a function, method, class or module of it by name (bar, Foo::bar, Foo.bar; a function inside one: bar.inner), or its lines (N or N-M)');
        // a name more than one thing has: each is in the scope; which, so that one can be named (§93)
        const names = partNames(text, rel, sel);
        if (names.length > 1) console.error(`--scope ${part} names ${names.length}, each in the scope: ${names.slice(0, MAX_NAMES).join('; ')}${names.length > MAX_NAMES ? '; …' : ''} (to take one, name what holds it: outer.inner)`);
        return part;
      }
    }
    const rel = inside(p, abs);
    const dir = p.endsWith('/') || (existsSync(abs) && statSync(abs).isDirectory());
    return dir ? (rel ? `${rel}/` : '') : rel;
  });
}

/** each test's chance to fail: its pick's, else its unit's when the unit runs whole for a reason of its own, else its own rate */
function testRisks(sel: SuiteChoice[], map: ReturnType<typeof loadMap>): NonNullable<Chosen['risk']> {
  const picks = new Map<string, number>();
  const units = new Map<string, number>();
  for (const c of sel)
    for (const u of c.units) {
      if (u.kind) units.set(testKey(c.suite, u.unit, []), u.risk);
      for (const p of u.picks) picks.set(testKey(c.suite, u.unit, p.name), p.risk);
    }
  return (suite, unit, name) => picks.get(testKey(suite, unit, name)) ?? units.get(testKey(suite, unit, [])) ?? riskOf(map.history, testKey(suite, unit, name), 'idle');
}

/** the retry rule (src/retry.ts) of this run: with risks to go by and a results database, unless --red-cost off */
function retryRuleOf(st: Setup, chosen: Chosen | undefined): RetryRule | undefined {
  const cost = flags['red-cost'] ?? String(DEFAULT_RED_COST_MS / 1000);
  if (cost === 'off' || !chosen?.risk) return undefined;
  const redCostMs = Number(cost) * 1000;
  if (!(redCostMs >= 0)) throw new UsageError(`--red-cost must be seconds or off, not ${cost}`);
  const db = existsSync(dbPath()) ? new ResultDb(dbPath()) : undefined;
  const counts = db ? flakeCounts(db) : { tests: new Map(), suites: new Map() };
  db?.close();
  const v = variantOfSuite(st);
  const risk = chosen.risk;
  return {
    breakChance: (c) => risk(c.suite, c.file ?? '', c.name),
    flakeRate: (c) => flakeRate(counts.tests.get(`${testIdOf(c)}\u0000${variantHash(v(c.suite))}`), counts.suites.get(c.suite)),
    suiteFlakeRate: (suite) => flakeRate(undefined, counts.suites.get(suite)),
    retries: suiteRetries(st),
    redCostMs,
  };
}

const suiteRetries = (st: Setup) => (suite: string) => (flags.retries !== undefined ? Number(flags.retries) : (st.config.suites.find((s) => s.name === suite)?.retries ?? 0));

/** for the plan: how many retries a unit's tests get when the change broke it (the rule, with the unit's risk; without one, its suite's retries) */
function retriesOfBroken(st: Setup, rule: RetryRule | undefined): (u: Unit, testMs: number) => number {
  if (!rule) return (u) => suiteRetries(st)(u.suite);
  return (u, ms) => retriesWhenBroken(u.risk ?? 0, rule.suiteFlakeRate?.(u.suite) ?? 0, rule.retries(u.suite), rule.redCostMs, ms);
}

/** Every unit, with its risk: what the change touches in it, else its own rate when nothing does (fail-first without --affected). */
function riskChoice(st: Setup): Chosen {
  const map = loadMap(mapPath());
  const sel = selectAffected(map, { root, suites: st.config.suites, units: unitPaths(st) });
  const chosen = new Map<string, number>(sel.flatMap((c) => c.units.map((u) => [`${c.suite}:${u.unit}`, u.risk] as [string, number])));
  const idle = (u: Unit) => idleRisk(map, u);
  choiceTouched = touchedOf(sel);
  const touched = new Set(choiceTouched);
  // of a unit the change touches: its touched tests, for --budget to take apart (§99). Each with its
  // chance as independent of the others: a line's tests share it already (ranBy); the tests of a
  // reason that fail together as one (src/affected.ts's unitRisk) share its chance evenly, so that
  // none of them is likelier than the rest and a part of them is as likely as its share
  const parts: NonNullable<Chosen['parts']> = new Map();
  const weight = (p: number) => -Math.log(1 - Math.min(0.999, Math.max(0, p)));
  for (const c of sel)
    for (const u of c.units) {
      if (!u.picks.length || u.picks.some((p) => !p.name.length)) continue;
      const es = map.entries.filter((e) => e.suite === c.suite && e.unit === u.unit);
      const msOf = new Map(es.map((e) => [e.name.join('\0'), e.ms]));
      const wholeMs = es.reduce((a, e) => a + (e.ms ?? 0), 0);
      if (!(wholeMs > 0) || u.picks.some((p) => msOf.get(p.name.join('\0')) === undefined)) continue;
      const together = new Map<string, { max: number; n: number }>();
      for (const p of u.picks)
        if (p.ranBy === undefined) {
          const g = together.get(p.why) ?? { max: 0, n: 0 };
          together.set(p.why, { max: Math.max(g.max, p.risk), n: g.n + 1 });
        }
      const chanceOf = (p: (typeof u.picks)[number]) => {
        const g = together.get(p.why);
        return p.ranBy !== undefined || !g ? p.risk : 1 - Math.exp(-weight(g.max) / g.n);
      };
      const names = new Set(u.picks.map((p) => p.name.join('\0')));
      const rest = es.filter((e) => !names.has(e.name.join('\0'))).map((e) => riskOf(map.history, testKey(e.suite, e.unit, e.name), 'idle'));
      parts.set(`${c.suite}:${u.unit}`, {
        tests: u.picks.map((p) => ({ name: p.name, ms: msOf.get(p.name.join('\0'))!, p: chanceOf(p) })),
        all: es.length,
        wholeMs,
        restIdle: 1 - rest.reduce((a, p) => a * (1 - p), 1),
      });
    }
  return {
    units: new Map([...st.units].map(([s, us]) => [s, us.map((u) => ({ ...u, risk: chosen.get(unitId(u)) ?? idle(u), ...(touched.has(unitId(u)) ? { touched: true } : {}) }))])),
    share: new Map(),
    risk: testRisks(sel, map),
    parts,
  };
}

/** what ppr takes from --budget's choice to its tests' start: the plan, the run's directory, the quarantine, the first batch's spawn (1.2s of ppr's own, §98) */
const BUDGET_START_MS = 1200;
/** of it, what is left after the plan */
const BUDGET_AFTER_PLAN_MS = 600;

/**
 * --budget: of chosen, the units most likely to fail for their time that fit in what is left of
 * budgetMs (src/budget.ts); refit takes fewer when the plan of them does not end in time; text says
 * what it chose, summary what ran, what was left out and what the end cut.
 */
function budgetChoice(st: Setup, config: Config, chosen: Chosen, budgetMs: number) {
  const ctx = st.ctx(config, undefined, false, chosen);
  const info = new Map(config.suites.map((s): [string, BudgetSuite] => [s.name, { releaseMs: releaseMs(ctx, s), overheadMs: ctx.est.overheadMs(s.name), workers: maxWorkers(ctx, s) }]));
  const suites = (name: string) => info.get(name)!;
  // each unit, and of one the change touches unevenly, the tests likeliest to fail apart from the
  // rest of it (§99): a long unit whose part is short and likely to fail need not be taken whole
  const heads = new Map<Unit, { head: BudgetCandidate; rest?: BudgetCandidate; share?: number }>();
  const cands = config.suites.flatMap((s): BudgetCandidate[] => {
    const us = chosen.units.get(s.name) ?? [];
    const k = Math.max(1, Math.min(suites(s.name).workers, us.length));
    return us.flatMap((u): BudgetCandidate[] => {
      const ms = ctx.est.unitMs(u, k);
      const part = u.tests ? undefined : chosen.parts?.get(unitId(u));
      const best = part && bestPart(part.tests, part.all, ms, ctx.est.unitOverheadMs?.(s.name) ?? 0, part.wholeMs, part.restIdle);
      if (!best) {
        const head = { unit: u, ms, p: u.risk ?? 0 };
        heads.set(u, { head });
        return [head];
      }
      const head: BudgetCandidate = { unit: { ...u, tests: best.tests }, ms: best.ms, p: best.p };
      const rest: BudgetCandidate = { unit: u, ms: Math.max(0, ms - head.ms), p: best.restP, restOf: head };
      heads.set(u, { head, rest, share: best.share });
      return [head, rest];
    });
  });
  const allUnits = heads.size;
  const parted = new Set([...heads.values()].filter((h) => h.rest).map((h) => h.head));
  const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  // the estimates as this machine bears them out
  const bias = estimateBias(readKpis(join(stateDir, KPI_FILE)));
  const avail = budgetMs - performance.now() - BUDGET_START_MS;
  let pick = budgetPick(cands, avail / bias.ratio, suites, config.cores);
  if (!pick.keep.length) {
    const least = Math.min(...cands.map((c) => quickEndMs([c], suites, config.cores))) * bias.ratio;
    throw new UsageError(
      `--budget ${flags.budget}: no unit fits in the ${secs(Math.max(0, avail))} left (ppr took ${secs(performance.now())} to get here; the quickest unit is estimated at ${secs(least)})`,
      'give the run more time, or fewer units to choose from with --affected or --scope',
    );
  }
  // a unit kept: whole, or its part alone (the rest left out)
  const keptOf = (p: BudgetPick) => {
    const keep = new Set(p.keep);
    const out = new Map<Unit, Unit>();
    for (const [u, h] of heads) if (keep.has(h.head)) out.set(u, h.rest && !keep.has(h.rest) ? h.head.unit : u);
    return out;
  };
  const choiceOf = (p: BudgetPick) => {
    const kept = keptOf(p);
    const units = new Map([...chosen.units].map(([s, us]) => [s, us.flatMap((u) => (kept.has(u) ? [kept.get(u)!] : []))] as [string, Unit[]]).filter(([, us]) => us.length));
    const share = new Map(chosen.share);
    for (const [u, k] of kept) if (k !== u && k.tests) share.set(unitId(u), heads.get(u)!.share!);
    return { chosen: { ...chosen, units, share }, config: { ...config, suites: config.suites.filter((s) => units.has(s.name)) } };
  };
  const counts = (p: BudgetPick) => {
    const kept = keptOf(p);
    return { kept: kept.size, parts: [...kept].filter(([u, k]) => k !== u).length, left: allUnits - kept.size };
  };
  return {
    choice: choiceOf(pick),
    /** the plan's end past what is left: fewer units, by the quick estimate in the same proportion */
    refit: (plan: Plan) => {
      const left = (budgetMs - performance.now() - BUDGET_AFTER_PLAN_MS) / bias.ratio;
      if (plan.estMakespanMs <= left || pick.keep.length <= 1) return undefined;
      const next = budgetPick(cands, pick.estMs * (Math.max(0, left) / plan.estMakespanMs), suites, config.cores);
      if (!next.keep.length || next.estMs >= pick.estMs) return undefined;
      pick = next;
      return choiceOf(pick);
    },
    left: () => counts(pick).left,
    text: () => {
      const left = [...pick.left].sort((a, b) => b.p - a.p || b.ms - a.ms);
      const leftMs = left.reduce((a, c) => a + c.ms, 0);
      const n = counts(pick);
      const some = n.parts ? ` (${n.parts} of them in part: the tests likeliest to fail)` : '';
      const name = (c: BudgetCandidate) => `${c.unit.suite}:${c.unit.path}${c.restOf ? ' (the rest)' : parted.has(c) ? ` (${c.unit.tests!.length} test${c.unit.tests!.length === 1 ? '' : 's'})` : ''}`;
      return `budget: ${secs(budgetMs)} from ppr's start (${secs(performance.now())} gone): ${n.kept} of ${allUnits} units${some}, estimated to take ${secs(pick.estMs * bias.ratio)}${bias.ratio > 1 ? ` (the estimates ×${bias.ratio.toFixed(2)}, as the last ${bias.runs} runs to the end took)` : ''}; the chance one fails: ${pct(pick.catchKept)} of these, ${pct(pick.catchAll)} of all${
        left.length ? `; left out ${left.length} (${secs(leftMs)} of their time): ${left.slice(0, MAX_NAMES).map((c) => `${name(c)} p=${c.p.toFixed(2)} ${secs(c.ms)}`).join(', ')}${left.length > MAX_NAMES ? ', …' : ''}` : ''
      }`;
    },
    summary: (result: RunResult, plan: Plan) => {
      const ran = plan.batches.reduce((a, b) => a + b.units.length, 0);
      const units = (ids: string[]) => ids.reduce((a, id) => a + (plan.batches.find((x) => x.id === id)?.units.length ?? 0), 0);
      const told = result.batches.filter((r) => r.stopped).reduce((a, r) => a + (r.cases ?? []).filter((c) => c.status !== 'skipped').length, 0);
      const from = (result.epochMs ?? performance.timeOrigin) - performance.timeOrigin;
      const cut = result.budget;
      const what = pick.left.length || cut ? '; the run is no verdict on what was left out or cut' : '';
      const n = counts(pick);
      return `budget: ${secs(budgetMs)}: ${ran} of ${allUnits} units planned${n.parts ? ` (${n.parts} in part)` : ''}, ${n.left} left out; ${
        cut
          ? `its time was up at ${secs(from + cut.atMs)} from ppr's start: ${cut.stopped.length} batches killed (${units(cut.stopped)} units, ${told} tests reported before), ${cut.notStarted.length} never started (${units(cut.notStarted)} units)`
          : `the tests ended at ${secs(from + result.wallMs)} from ppr's start`
      }${what}`;
    },
  };
}

/** the suites whose units all ran whole and whose runs reported no test at all (not even a skipped one), with their unit counts */
function silentSuites(plan: Plan, result: RunResult): [string, number][] {
  const out: [string, number][] = [];
  for (const suite of new Set(plan.batches.map((b) => b.suite))) {
    const bs = plan.batches.filter((b) => b.suite === suite);
    if (bs.some((b) => b.units.some((u) => u.tests))) continue;
    const told = result.batches.filter((r) => r.batch.suite === suite).flatMap(attemptsOf).some((r) => r.cases?.length);
    if (!told) out.push([suite, bs.reduce((a, b) => a + b.units.length, 0)]);
  }
  return out;
}

/** --bail: the batch that stopped the run, and what did not run to the end (the last line of the run's summary) */
function bailText(result: RunResult, plan: Plan): string {
  const b = result.bail!;
  const units = (ids: string[]) => ids.reduce((a, id) => a + (plan.batches.find((x) => x.id === id)?.units.length ?? 0), 0);
  // (a runner's cases need not say their file: the tests a killed batch reported, not its units)
  const told = result.batches.filter((r) => r.stopped).reduce((a, r) => a + (r.cases ?? []).filter((c) => c.status !== 'skipped').length, 0);
  return `bail: stopped at ${(b.atMs / 1000).toFixed(1)}s by a test of ${b.batch} that failed for good; not run to the end: ${b.stopped.length} batches killed (${units(b.stopped)} units, ${told} tests reported before), ${b.notStarted.length} never started (${units(b.notStarted)} units)`;
}

function onlySuites(config: Config): Config {
  const names = flags.only?.split(',');
  if (!names) return config;
  for (const n of names) if (!config.suites.some((s) => s.name === n)) throw new UsageError(`--only: no suite ${n}`);
  return { ...config, suites: config.suites.filter((s) => names.includes(s.name)) };
}

/** plan and run apply the same per-test filters before the planner sees the units. */
function selectedSuites(st: Setup, scope: string[] | undefined, config: Config) {
  const a = affectedChoice(st, scope, !flags.affected);
  const sel = a.sel.filter((c) => config.suites.some((s) => s.name === c.suite));
  const suites = config.suites.filter((s) => sel.some((c) => c.suite === s.name && c.units.length));
  return { chosen: a.chosen, sel, config: { ...config, suites } };
}

function selectionSummary(sel: SuiteChoice[], st: Setup): string {
  const ran = sel.reduce((a, c) => a + c.units.length, 0);
  const all = [...st.units.values()].reduce((a, us) => a + us.length, 0);
  const left = sel.reduce((a, c) => a + c.skipped.length, 0);
  const leftMs = sel.reduce((a, c) => a + c.skipped.reduce((x, t) => x + (t.ms ?? 0), 0), 0);
  return `affected: ${ran} of ${all} units; ${left} recorded tests left out (${(leftMs / 1000).toFixed(1)}s of their time when they last ran)`;
}

function planWith(ctx: PlanContext, strategy: Strategy, admitFactors: number[], search: Search): Plan {
  if (!SEARCHES.includes(search)) throw new UsageError(`--search must be one of ${SEARCHES.join(', ')}`);
  const fixed = parseShapes(flags.shapes);
  const plan = strategy === 'optimized' && search === 'full'
    ? planSearch(ctx, { admitFactors, fixed, margin: Number(flags['search-margin']) })
    : makePlan(ctx, strategy, { admitFactors, fixed, bail: flags.bail && flags.budget === undefined });
  const mutation = mutationStats(ctx, plan.batches);
  if (mutation) plan.mutation = mutation;
  return plan;
}

/** Where a unit's estimate comes from: runs alone, only crowded runs, only cold runs, or none (a prior). */
function provenanceOf(h: History, unit: string): string {
  const s = h.data.units[unit];
  return !s ? 'prior' : s.cold ? 'cold' : s.solo !== undefined ? 'solo' : 'crowded';
}

function analyze(st: Setup): string {
  const ctx = st.ctx();
  const out = ['suite        units  work    per-invocation  per-unit  overhead share  cores per busy worker  (overhead share: of core-time at k=1, one batch)'];
  for (const s of st.config.suites) {
    const us = ctx.units.get(s.name) ?? [];
    const ov = st.history.data.overhead[st.variant(s.name)];
    const work = us.reduce((a, u) => a + (st.history.data.units[`${s.name}:${u.path}`]?.ms ?? 0), 0);
    const a = ov?.a ?? NaN;
    const b = ov?.b ?? NaN;
    const over = a + b * us.length;
    const w = st.history.data.weights?.[st.variant(s.name)];
    out.push(
      `${s.name.padEnd(12)} ${String(us.length).padStart(5)}  ${(work / 1000).toFixed(1).padStart(5)}s  ${(a / 1000).toFixed(2).padStart(13)}s  ${b.toFixed(0).padStart(6)}ms  ${((over / (over + work)) * 100).toFixed(0).padStart(13)}%  ${w ? `${w.w.toFixed(2)} (n=${w.n})` : '-'}`,
    );
  }
  const svc = Object.entries(st.history.data.services).map(([n, v]) => `${n} ${v.ms.toFixed(0)}ms`).join(', ');
  out.push(`service startup: ${svc || '(none observed)'}`);
  // work above is at the anchor k; f(k) scales it
  const stretch = Object.entries(st.history.data.stretch ?? {}).map(
    ([s, v]) => `${s} n=${v.anchor}: 1${Object.entries(v.f).map(([k, f]) => `, n=${k}: ${f.f.toFixed(2)}${f.cold ? ' (cold)' : ''}`).join('')}`,
  );
  out.push(`unit stretch f(n), n = the suite's workers at once: ${stretch.join('; ') || '(none observed)'}`);
  const inter = Object.entries(st.history.data.interference ?? {}).flatMap(([s, v]) => {
    const cs = Object.entries(v.c).map(([t, c]) => `beside ${t} ${c.toFixed(2)}`);
    return cs.length ? [`${s} ${cs.join(', ')} (${v.obs.length} batches)`] : [];
  });
  out.push(`interference, unit time x c while a suite sharing a service runs beside: ${inter.join('; ') || '(none observed)'}`);
  return out.join('\n');
}

async function main() {
  const cmd = positionals[0] ?? 'plan';
  const cores = flags.cores ? Number(flags.cores) : undefined;
  const strategy = flags.strategy as Strategy;

  if (cmd === 'report') {
    // any runners' results, read and written as one
    const out = openReporters(flags.reporter?.length ? flags.reporter : ['list']);
    for (const arg of positionals.slice(1)) {
      const m = /^(?:([^=:]+)=)?([\w-]+):(.+)$/.exec(arg);
      if (!m) throw new UsageError(`report: ${arg}: expected [suite=]FORMAT:FILE`);
      const format = formatOf(m[2]);
      const p = parser(format, m[1] ?? format);
      const text = m[3] === '-' ? readFileSync(0, 'utf8') : readFileSync(m[3], 'utf8');
      [...p.push(text), ...p.end()].forEach((c) => out.onCase(c));
    }
    out.end();
    return;
  }

  if (cmd === 'exec') {
    // any test command: its stdout (or --results FILE afterwards) read in --format, reported as it comes
    const argv = positionals.slice(1);
    if (!argv.length) throw new UsageError('exec: give the command after --');
    const format = formatOf(flags.format!);
    const out = openReporters(flags.reporter?.length ? flags.reporter : ['dot']);
    const p = parser(format, flags.suite ?? basename(argv[0]));
    let failed = false;
    const take = (cs: TestCase[]) => cs.forEach((c) => ((failed ||= c.status === 'failed'), out.onCase(c)));
    const t0 = Date.now();
    const code = await new Promise<number>((res) => {
      const child = spawn(argv[0], argv.slice(1), { stdio: ['inherit', 'pipe', 'inherit'] });
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d: string) => flags.results || take(p.push(d)));
      child.on('close', (c) => res(c ?? 1));
      child.on('error', (e) => (console.error(e.message), res(127)));
    });
    take(flags.results ? [...p.push(readFileSync(flags.results, 'utf8')), ...p.end()] : p.end());
    out.end({ wallMs: Date.now() - t0 });
    process.exitCode = failed ? 1 : code;
    return;
  }

  if (cmd === 'coverage') {
    coverage(positionals.slice(1));
    return;
  }

  if (cmd === 'merge') {
    // the shards' runs as one run: their cases (attempts included), verdicts, reporters
    const out = openReporters(flags.reporter?.length ? flags.reporter : ['dot']);
    const all: TestCase[] = [];
    for (const d of positionals.slice(1)) for (const c of JSON.parse(readFileSync(join(d, 'cases.json'), 'utf8')) as TestCase[]) {
      all.push(c);
      out.onCase(c);
    }
    out.end();
    const vs = verdictsOf(all);
    const vc = verdictCounts(vs);
    console.error(`merged ${positionals.length - 1} runs: ${vs.length} tests, ${vc.passed} passed, ${vc.failed} failed, ${vc.flaky} flaky, ${vc.exonerated} exonerated, ${vc.skipped} skipped`);
    process.exitCode = vc.failed ? 1 : 0;
    return;
  }

  if (cmd === 'flaky') {
    const db = new ResultDb(dbPath());
    const tests = analyzeFlaky(db.verdicts(), attemptCounts(db));
    const cs = flakyClusters(db);
    // cause lines (src/causes.ts): of the tests shown that have spectra of both kinds
    const shown = new Set(tests.filter((t) => t.evidence > 0 || t.quarantined).map((t) => `${t.testId}\0${t.variantHash}`));
    const causes = db
      .spectraTests()
      .filter((t) => shown.has(`${t.test_id}\0${t.variant_hash}`))
      .map((t) => {
        const { spectra, keys } = db.spectraOf(t.test_id, t.variant_hash);
        return { testId: t.test_id, variantHash: t.variant_hash, ...causesOf(spectra, keys) };
      });
    db.close();
    const texts = new Map<string, string | undefined>();
    const where = (k: LineKey) => {
      if (!texts.has(k.file)) texts.set(k.file, existsSync(join(root, k.file)) ? readFileSync(join(root, k.file), 'utf8') : undefined);
      const l = lineNow(k, texts.get(k.file));
      return l ? `${k.file}:${l}` : `${k.file} (${k.block || 'gone'})`;
    };
    const located = causes.map((c) => ({ ...c, lines: c.lines.map((l) => ({ ...l, at: where(l) })) }));
    if (flags.json) console.log(JSON.stringify({ tests, clusters: cs, causes: located }, null, 2));
    else {
      console.log(flakyReport(tests, cs));
      if (causes.length) console.log(['', 'cause lines (Ochiai, the lines failing attempts ran more than passing ones):', ...causes.map((c) => causesText(c.testId, c, where))].join('\n'));
    }
    return;
  }

  if (cmd === 'db') {
    if (positionals[1] === 'lanes') {
      console.log(lanesReport());
      return;
    }
    if (positionals[1] !== 'merge') throw new UsageError('db: expected `db merge FILE ...` or `db lanes`');
    const db = new ResultDb(dbPath());
    const m = db.merge(positionals.slice(2));
    storeQuarantine(db, analyzeFlaky(db.verdicts(), attemptCounts(db)));
    db.close();
    console.error(`merged ${m.verdicts} verdicts into ${dbPath()}`);
    // runs at once that took the same slot, or went on with the same watch: paid back with debts
    for (const t of m.twice)
      console.error(
        t.how === 'slot'
          ? `  watch #${t.slot} (${t.testId}) of ${t.path}: another run at once took the slot; moved to #${t.movedTo}, what it spent twice paid back`
          : `  watch #${t.slot} (${t.testId}): ${t.path} went on with it at once; it goes on, its share paid back once more`,
      );
    return;
  }

  if (cmd === 'state') {
    const json = <T>(f: string, empty: T): T => (existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as T) : empty);
    const noHistory: HistoryData = { units: {}, overhead: {}, services: {} };
    if (positionals[1] === 'import') {
      // a state made elsewhere (the CI's): a checkout that ran nothing yet selects as it would (src/statemerge.ts)
      const d = positionals[2];
      if (!d || positionals.length > 3) throw new UsageError('state import: expected `state import DIR` (a .proctor/<config>/ made elsewhere: the CI\'s, another checkout\'s)');
      if (!existsSync(join(d, 'coverage-map.json')) && !existsSync(join(d, 'history.json'))) throw new UsageError(`state import: ${d} has no coverage-map.json or history.json`, 'give the .proctor/<config>/ directory of the other state (the CI uploads it as an artifact: docs/commands.md)');
      mkdirSync(stateDir, { recursive: true });
      const hPath = join(stateDir, 'history.json');
      const h = importHistory(json(hPath, noHistory), json(join(d, 'history.json'), noHistory));
      writeFileSync(hPath, JSON.stringify(h, null, 2) + '\n');
      const m = importMap(loadMap(mapPath()), loadMap(join(d, 'coverage-map.json')));
      writeFileSync(mapPath(), JSON.stringify(m.map));
      let verdicts = 0;
      if (existsSync(join(d, 'results.db'))) {
        const db = new ResultDb(dbPath());
        verdicts = db.merge([join(d, 'results.db')]).verdicts;
        storeQuarantine(db, analyzeFlaky(db.verdicts(), attemptCounts(db)));
        db.close();
      }
      console.error(`imported ${d} into ${stateDir}: ${m.map.entries.length} tests in the coverage map (${m.taken} records taken, ${m.kept} of this one's kept: newer, or failed here), ${Object.keys(h.units).length} units in the history, ${verdicts} verdicts into the results database`);
      return;
    }
    // the machines of a sharded run, each with its own copy of the state: their learning into this one
    if (positionals[1] !== 'merge' || positionals.length < 3) throw new UsageError('state: expected `state merge DIR ...` (each a .proctor/<config>/ of a machine that started from this state) or `state import DIR` (a state made elsewhere)');
    const dirs = positionals.slice(2);
    for (const d of dirs) if (!existsSync(d)) throw new UsageError(`state merge: no ${d}`);
    mkdirSync(stateDir, { recursive: true });
    const hPath = join(stateDir, 'history.json');
    const h = mergeHistory(json(hPath, noHistory), dirs.map((d) => json(join(d, 'history.json'), noHistory)));
    writeFileSync(hPath, JSON.stringify(h, null, 2) + '\n');
    const m = mergeMaps(loadMap(mapPath()), dirs.map((d) => loadMap(join(d, 'coverage-map.json'))));
    writeFileSync(mapPath(), JSON.stringify(m));
    // the discovery's cache, when this state has none (a machine discovered every suite)
    for (const f of ['units.json', 'units.keys.json']) {
      const from = dirs.map((d) => join(d, f)).find((x) => existsSync(x));
      if (!existsSync(join(stateDir, f)) && from) writeFileSync(join(stateDir, f), readFileSync(from));
    }
    const dbs = dirs.map((d) => join(d, 'results.db')).filter((f) => existsSync(f));
    let verdicts = 0;
    if (dbs.length) {
      const db = new ResultDb(dbPath());
      verdicts = db.merge(dbs).verdicts;
      storeQuarantine(db, analyzeFlaky(db.verdicts(), attemptCounts(db)));
      db.close();
    }
    console.error(`merged ${dirs.length} states into ${stateDir}: ${Object.keys(h.units).length} units in the history, ${m.entries.length} tests in the coverage map, ${verdicts} verdicts into the results database`);
    return;
  }

  if (cmd === 'kpi') {
    const last = flags.last === undefined ? undefined : Number(flags.last);
    if (last !== undefined && !(Number.isInteger(last) && last >= 1)) throw new UsageError('--last must be a whole number of runs, 1 or more');
    const rs = readKpis(join(stateDir, KPI_FILE));
    const some = last ? rs.slice(-last) : rs;
    console.log(flags.json ? JSON.stringify(kpiGroups(some), null, 2) : kpiText(kpiGroups(some), flags.markdown));
    return;
  }

  if (cmd === 'discover') {
    const raw = readConfig();
    checkCwds(raw);
    const adapters = new Map(raw.suites.map((s) => [s.name, adapterFor(s, root)]));
    const units = await discover(raw, adapters, true);
    for (const [s, us] of units) console.log(`${s.padEnd(12)} ${us.length} units`);
    return;
  }

  const st = await setup({ ownBrowser: flags['own-browser']!, cores });
  mark('setup (config, units, history)');

  if (cmd === 'plan') {
    // the plan a run would make: fail-first with the change's risks, and the retries a broken test gets (runOnce's)
    const scope = scopeOf();
    const config = onlySuites(st.config);
    const selected = flags.affected || scope ? selectedSuites(st, scope, config) : undefined;
    if (selected && !selected.config.suites.length) {
      console.log(flags.json ? 'null' : 'nothing to run');
      return;
    }
    const chosen = selected?.chosen ?? (planOrder() === 'fail-first' ? riskChoice(st) : undefined);
    const ctx = { ...st.ctx(selected?.config ?? config, undefined, false, chosen), retriesWhenBroken: retriesOfBroken(st, retryRuleOf(st, chosen)) };
    const p = planWith(ctx, strategy, parseAdmit(flags.admit!), flags.search as Search);
    if (flags.json) {
      console.log(JSON.stringify(p));
      return;
    }
    console.log(summarizePlan(p));
    console.log(planGantt(p));
    return;
  }

  if (cmd === 'analyze') {
    console.log(analyze(st));
    return;
  }

  if (cmd === 'shards') {
    const n = Number(positionals[1]);
    const x = { config: st.config, units: st.units, est: st.ctx().est };
    const splits: [string, Record<string, Unit[]>[]][] = (['count', 'work', 'bound'] as const).map((k) => [k, shardSplit(st, n, st.units, k).shards]);
    const by = shardBy();
    const chosenSplit = shardSplit(st, n, st.units, by);
    const planned = (sh: Record<string, Unit[]>) => {
      const cfg = { ...st.config, suites: st.config.suites.filter((s) => sh[s.name]?.length) };
      return cfg.suites.length ? planWith(st.ctx(cfg, undefined, false, { units: new Map(Object.entries(sh)), share: new Map() }), 'optimized', parseAdmit(flags.admit!), flags.search as Search).estMakespanMs : 0;
    };
    const bound = shardBound(st);
    const sec = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
    const c = (sh: Record<string, Unit[]>) => Object.values(sh).reduce((a, us) => a + us.length, 0);
    console.log(`split ${chosenSplit.digest} (--shard-by ${by}): ${n} shards. count: an equal count of units per suite (Playwright's --shard); work: LPT on learned work; bound: work, then moves that lower the largest lower bound`);
    console.log(`| shard | ${splits.map(([k]) => `${k}: units | work | bound | planned`).join(' | ')} |\n|---|${splits.map(() => '---:|---:|---:|---:').join('|')}|`);
    const maxes = splits.map(() => [0, 0, 0]);
    for (let i = 0; i < n; i++) {
      const cells = splits.map(([, sh], j) => {
        const w = workOf(x, sh[i]);
        const b = bound(sh[i]);
        const p = planned(sh[i]);
        maxes[j] = [Math.max(maxes[j][0], w), Math.max(maxes[j][1], b), Math.max(maxes[j][2], p)];
        return `${c(sh[i])} | ${sec(w)} | ${sec(b)} | ${sec(p)}`;
      });
      console.log(`| ${i + 1}/${n} | ${cells.join(' | ')} |`);
    }
    console.log(`| max | ${maxes.map(([w, b, p]) => ` | ${sec(w)} | ${sec(b)} | ${sec(p)}`).join(' | ')} |`);
    if (flags.out) writeFileSync(flags.out, JSON.stringify(chosenSplit, null, 2));
    return;
  }

  if (cmd === 'affected') {
    const { sel } = affectedChoice(st, scopeOf());
    console.log(selectionText(sel));
    console.log(selectionSummary(sel, st));
    return;
  }

  if (cmd === 'run') {
    // --budget: the time the run has, from ppr's start (src/budget.ts)
    const budgetMs = flags.budget === undefined ? undefined : parseDuration(flags.budget);
    if (flags.budget !== undefined && !(budgetMs! > 0)) throw new UsageError(`--budget must be a time, not ${flags.budget}`, 'give 60, 60s, 1m, 1m30s or 500ms (a bare number is seconds)');
    // PPR_RESUME=off: every test again under --resume (the CI's switch: a re-run with debug logging)
    const resumeOn = flags.resume ? resumeSwitch(process.env.PPR_RESUME) : 'off';
    if (resumeOn === undefined)
      throw new UsageError(`PPR_RESUME must be on or off, not ${process.env.PPR_RESUME}`, 'PPR_RESUME=off runs every test again under --resume (the checkpoint aside); on or unset, --resume leaves out what passed');
    // the code the run is of, as it starts (the checkpoint's key: a run that records writes it)
    const keyOf = flags.resume || !flags['no-record'] ? codeKeyOf(root, { exclude: [join(root, '.proctor'), stateDir, ...['', '-wal', '-shm', '-journal'].map((x) => dbPath() + x)] }) : undefined;
    const keepRuns = Number(flags['keep-runs']);
    if (flags['keep-runs'] !== undefined && !(Number.isInteger(keepRuns) && keepRuns >= 1)) throw new UsageError('--keep-runs must be a whole number of runs, 1 or more');
    const reporters = flags.reporter?.length ? openReporters(flags.reporter) : undefined;
    let config = onlySuites(st.config);
    scope = scopeOf();
    checkPrograms(config);
    // a suite that finds no tests is not a pass: its discovery (a glob, a cwd) is wrong, or its tests went
    const none = config.suites.filter((s) => !st.units.get(s.name)?.length);
    if (none.length && !flags['pass-with-no-tests'])
      throw new UsageError(
        `${none.map((s) => `suite ${s.name}`).join(', ')} found no tests (in ${[...new Set(none.map((s) => join(root, s.cwd)))].join(', ')})`,
        `fix the suite's discovery in ${flags.config}, or pass --pass-with-no-tests`,
      );
    if (none.length) console.error(`no tests: ${none.map((s) => `suite ${s.name}`).join(', ')} found none (--pass-with-no-tests)`);
    // Validate the full assignment before --affected or --scope can return an empty selection.
    const shard = flags.shard ? parseShard(flags.shard) : undefined;
    const file = flags['shard-plan'];
    let saved: ShardSplit | undefined;
    if (file !== undefined) {
      if (!shard) throw new UsageError('--shard-plan requires --shard i/n');
      try {
        saved = parseShardPlan(JSON.parse(readFileSync(file, 'utf8')), shard.n, st.units);
      } catch (e) {
        throw new UsageError(`--shard-plan ${file}: ${(e as Error).message}`, `regenerate the split with ppr shards ${shard.n} --out ${file} using the same config`);
      }
    }
    let chosen: Chosen | undefined;
    if (flags.affected || scope) {
      const selected = selectedSuites(st, scope, config);
      const { sel } = selected;
      chosen = selected.chosen;
      if (flags.affected) {
        console.error(selectionText(sel));
        console.error(selectionSummary(sel, st));
      }
      config = selected.config;
      if (!config.suites.length) {
        console.error('nothing to run');
        reporters?.end({ wallMs: 0 });
        return;
      }
    } else if (planOrder() === 'fail-first' || budgetMs !== undefined) chosen = riskChoice(st);
    if (shard) {
      const { i, n } = shard;
      const pool = new Map([...(chosen?.units ?? st.units)].filter(([s]) => config.suites.some((x) => x.name === s)));
      const split = saved ?? shardSplit(st, n, pool, shardBy());
      // A saved plan assigns files. The current run supplies the selected tests and risks.
      const mine = new Map<string, Unit[]>();
      for (const [suite, us] of Object.entries(split.shards[i - 1])) {
        const paths = new Set(us.map((u) => u.path));
        const selected = pool.get(suite)?.filter((u) => paths.has(u.path));
        if (selected?.length) mine.set(suite, selected);
      }
      if (!flags.affected && !scope) shardShare = mine;
      console.error(`shard ${i}/${n} of split ${split.digest}: ${[...mine].map(([s, us]) => `${s} ${us.length}`).join(', ') || 'nothing'} (estimated work ${(split.workMs[i - 1] / 1000).toFixed(1)}s)`);
      config = { ...config, suites: config.suites.filter((s) => mine.has(s.name)) };
      if (!config.suites.length) {
        console.error('nothing to run in this shard');
        reporters?.end({ wallMs: 0 });
        return;
      }
      chosen = { units: mine, share: chosen?.share ?? new Map(), ...(chosen?.risk ? { risk: chosen.risk } : {}) };
    }
    // --resume: what passed in the runs of this code does not run again
    const cpFile = join(stateDir, CHECKPOINT_FILE);
    // (of a batch the run stopped, a unit passed that told as many tests as it has: src/checkpoint.ts)
    const testsOfUnit = (suite: string, path: string) => st.history.data.units[unitId({ suite, path })]?.tests;
    const key = keyOf && (await keyOf);
    const code = key && !('none' in key) ? key : undefined;
    const old = code ? readCheckpoint(cpFile) : undefined;
    let carried = 0;
    let carriedFrom = '';
    if (flags.resume && resumeOn === 'off') console.error(`resume: off (PPR_RESUME=${process.env.PPR_RESUME}): running all, the checkpoint aside`);
    else if (flags.resume) {
      const suites = config.suites;
      const c = code ? carriedOf(old, code, suites, st.units) : { carried: new Map<string, Set<string>>(), why: key && 'none' in key ? key.none : 'no key' };
      const pool = chosen?.units ?? new Map([...st.units].filter(([s]) => suites.some((x) => x.name === s)));
      const rest = new Map([...pool].map(([s, us]) => [s, us.filter((u) => !c.carried.get(s)?.has(u.path))] as [string, Unit[]]).filter(([, us]) => us.length));
      const count = (m: Map<string, Unit[]>) => [...m.values()].reduce((a, us) => a + us.length, 0);
      const left = count(pool) - count(rest);
      const from = old ? `${old.of}${old.attempt ? ` (attempt ${old.attempt})` : ''}` : '';
      if (c.why) console.error(`resume: ${c.why}: running all`);
      else if (!rest.size) console.error(`resume: every unit passed in ${from}: running all again`);
      else if (!left) console.error(`resume: none of these units passed in ${from}: running all`);
      else {
        carried = left;
        carriedFrom = old!.attempt ? `attempt ${old!.attempt}` : 'an earlier run';
        console.error(`resume: ${left} unit${left === 1 ? '' : 's'} passed in ${from}, not run again; ${count(rest)} to run`);
        config = { ...st.config, suites: suites.filter((s) => rest.has(s.name)) };
        chosen = { units: rest, share: chosen?.share ?? new Map(), ...(chosen?.risk ? { risk: chosen.risk } : {}) };
      }
    }
    const carriedText = carried ? `${carried} unit${carried === 1 ? '' : 's'} passed in ${carriedFrom}` : '';
    // --budget: of these, the units most likely to fail for their time that fit in what is left of it
    const budget = budgetMs === undefined ? undefined : budgetChoice(st, config, chosen!, budgetMs);
    if (budget) {
      mark('budget: choice');
      ({ chosen, config } = budget.choice);
      console.error(budget.text());
    }
    // a unit that runs some of its tests would teach a unit time that is not its own
    const partial = [...(chosen?.units.values() ?? [])].some((us) => us.some((u) => u.tests));
    const learns = !flags['no-learn'] && strategy !== 'parallel';
    const predicted = flags['no-kpi'] ? undefined : predictedUnits(st);
    mark('kpi: prediction');
    const status = flags.status === undefined ? undefined : statusOf(flags.status);
    status?.post('pending', `running the tests${carried ? ` (${carriedText}, not run again)` : ''}`);
    // the first test that failed for good, as it was posted (the end's failure names it again)
    let firstFailed: string | undefined;
    const onVerdict: ExecOptions['onVerdict'] = status
      ? (v) => {
          const what = v.tests[0] ? `${v.tests[0].file ? `${v.tests[0].file} ` : ''}${v.tests[0].name.join(' > ')}` : v.batch;
          const at = `${(v.atMs / 1000).toFixed(1)}s`;
          firstFailed = `${what} at ${at}`;
          status.post('failure', `${what} failed for good at ${at}${flags.bail ? ' (stopping: --bail)' : ''}`);
        }
      : undefined;
    // what passed so far, written as each batch ends: a run cut short (a job's time out, a cancel)
    // leaves what its batches that ended got through (§92); the run's end writes it again, whole
    const ranSoFar = new Map<string, Set<string>>();
    const passedSoFar = new Map<string, Set<string>>();
    const add = (m: Map<string, Set<string>>, suite: string, paths: Iterable<string>) => {
      const set = m.get(suite) ?? new Set<string>();
      for (const p of paths) set.add(p);
      m.set(suite, set);
    };
    const onBatch =
      code && !flags['no-record']
        ? (r: BatchRun, v: TestVerdict[]) => {
            add(ranSoFar, r.batch.suite, r.batch.units.map((u) => u.path));
            for (const [suite, paths] of passedUnits({ batches: [r] }, v, testsOfUnit)) add(passedSoFar, suite, paths);
            writeCheckpoint(cpFile, nextCheckpoint(old, code, st.config.suites, ranSoFar, passedSoFar));
          }
        : undefined;
    const { plan, result, runDir, verdicts: vs } = await runOnce(st, strategy, {
      learn: learns && !partial,
      learnFails: learns,
      quiet: flags.quiet!,
      reporters,
      config,
      chosen,
      onVerdict,
      ...(onBatch ? { onBatch } : {}),
      ...(budget ? { refit: budget.refit, deadline: performance.timeOrigin + budgetMs! } : {}),
    });
    const kpi = flags['no-kpi']
      ? undefined
      : kpiOfRun({ startedAt: performance.timeOrigin, endedAt: Date.now(), plan, result, verdicts: vs, predicted, order: planOrder(), bail: !!flags.bail, affected: !!flags.affected, ...(scope ? { scoped: true } : {}), carried, ...(budget ? { budget: { ms: budgetMs!, left: budget.left() } } : {}) });
    // Keep this evidence even when another suite failed or --pass-with-no-tests permits silence.
    const silent = result.bail || result.budget ? undefined : silentSuites(plan, result);
    if (kpi) {
      if (silent) kpi.silentSuites = silent.map(([name]) => name);
      appendKpi(join(stateDir, KPI_FILE), kpi);
    }
    // what passed, for a run again of this code (the units that started: what they did now is what counts)
    if (code && !flags['no-record']) {
      const ran = new Map<string, Set<string>>();
      for (const b of result.batches) ran.set(b.batch.suite, new Set([...(ran.get(b.batch.suite) ?? []), ...b.batch.units.map((u) => u.path)]));
      writeCheckpoint(cpFile, nextCheckpoint(old, code, st.config.suites, ran, passedUnits(result, vs, testsOfUnit)));
      mark('checkpoint written');
    }
    // a reporter on stdout keeps it: the run's own summary goes to stderr
    const say = reporters?.stdout ? console.error : console.log;
    say(summarizePlan(plan));
    say(`actual ${(result.wallMs / 1000).toFixed(1)}s (estimated ${(plan.estMakespanMs / 1000).toFixed(1)}s), ok=${result.ok}${carried ? `; ${carriedText} (--resume)` : ''}`);
    const vc = verdictCounts(vs);
    // no reporter counts the tests: the counts, always
    if ((!reporters && vs.length) || vc.flaky || vc.exonerated || vs.some((v) => v.note || v.stopped) || result.batches.some((b) => b.retries?.length))
      say(`verdicts: ${vc.passed} passed, ${vc.failed} failed, ${vc.flaky} flaky (failed, then passed on a retry), ${vc.exonerated} exonerated, ${vc.skipped} skipped${vs.filter((v) => v.verdict === 'flaky' || v.verdict === 'exonerated' || v.note || v.stopped).map((v) => `\n  ${v.verdict} ${v.suite} ${v.file ?? ''} ${v.name.join(' > ')} [${v.attempts.join(', ')}]${v.exonerated ? ` (${v.exonerated})` : ''}${v.note ? ` (${v.note})` : ''}${v.stopped ? ` (${v.stopped})` : ''}`).join('')}`);
    if (plan.estEndMs !== undefined) say(`end: ${(result.wallMs / 1000).toFixed(1)}s (expected ${(plan.estEndMs / 1000).toFixed(1)}s, the units the change may break failing, together or apart, with their retries)`);
    if (kpi) say(kpiLine(kpi));
    if (plan.estVerdictMs !== undefined || result.firstFailureMs !== undefined)
      say(`verdict: first failure ${result.firstFailureMs === undefined ? 'none' : `at ${(result.firstFailureMs / 1000).toFixed(1)}s`} (expected verdict ${plan.estVerdictMs === undefined ? '-' : `${(plan.estVerdictMs / 1000).toFixed(1)}s`})`);
    for (const b of result.batches)
      if (b.cpu?.weight !== undefined)
        say(
          `  ${b.batch.id.padEnd(16)} k=${b.batch.workers} wanted ${b.cpu.demandCores!.toFixed(2)} cores (plan ${coresOf(b.batch).toFixed(2)}), ${b.cpu.weight.toFixed(2)} per busy worker (plan ${(b.batch.weight ?? 1).toFixed(2)}), rate ${(b.rate ?? 1).toFixed(2)} of alone (model ${(b.modelRate ?? 1).toFixed(2)})`,
        );
    say(runGantt({ ...result, batches: result.batches.flatMap(attemptsOf) }));
    say(`trace: ${join(runDir, 'trace.json')}`);
    // no reporter shows the cases: the tests that failed for good, last
    if (!reporters && failedText(vs)) say(failedText(vs));
    // a suite whose units ran whole and told of no test passed nothing (a runner that found no test
    // in its files, a report it did not write): not a pass either
    const quiet = flags['pass-with-no-tests'] ? [] : (silent ?? []);
    if (quiet.length) say(`no tests: ${quiet.map(([n, k]) => `suite ${n} ran ${k} units and they reported no test`).join('; ')} (--pass-with-no-tests allows it)`);
    // what --bail left out, last (the run is not a verdict on those tests)
    if (result.bail) say(bailText(result, plan));
    // what --budget left out, and what it cut (the run is not a verdict on those either)
    if (budget) say(budget.summary(result, plan));
    if (flags['keep-runs'] !== undefined) pruneRuns(join(stateDir, 'runs'), keepRuns);
    process.exitCode = result.ok && !quiet.length ? 0 : 1;
    // the end's verdict, with the counts; after a failure posted as it came, a failure still (what
    // failed for good fails the run), now with every failure counted and the first named (§93)
    if (status) {
      const counts = `${vc.passed} passed, ${vc.failed} failed${vc.flaky ? `, ${vc.flaky} flaky` : ''}${quiet.length ? ', a suite reported no tests' : ''} in ${(result.wallMs / 1000).toFixed(1)}s${budget ? ` (--budget: ${budget.left()} units left out${result.budget ? ', cut at its end' : ''})` : ''}`;
      if (status.last() === 'failure') status.post('failure', `${counts}; first: ${firstFailed ?? 'a test'}${result.bail ? ' (stopped: --bail)' : ''}${carried ? `; ${carriedText}` : ''}`);
      else status.post(process.exitCode === 0 ? 'success' : 'failure', `${counts}${carried ? `; ${carriedText}` : ''}`);
      await status.done();
      mark('status posted');
    }
    mark('summary printed');
    profileReport();
    return;
  }

  if (cmd === 'calibrate') {
    for (const { k, result } of await calibrate(st, flags.ks ? flags.ks.split(',').map(Number) : undefined, flags.quiet!))
      console.log(`sequential ${k}: ${(result.wallMs / 1000).toFixed(1)}s ok=${result.ok}`);
    console.log(analyze(st));
    return;
  }

  if (cmd === 'bench-search') {
    await benchSearch(st, Number(flags.reps));
    return;
  }
  if (cmd === 'bench') {
    await bench(st, Number(flags.reps));
    return;
  }
  throw new UsageError(`unknown command ${cmd}`);
}

/**
 * What a run's suites with "coverage" in the config left in their batches' directories, each test
 * with its time and whether it passed (from the run's cases), and the code lines of their sources.
 */
function readRunCoverage(config: Config, runDir: string): { covs: Coverage[]; code: Map<string, Set<number>> } {
  const covs: Coverage[] = [];
  const code = new Map<string, Set<number>>();
  const result = JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8')) as RunResult;
  const cases = existsSync(join(runDir, 'cases.json')) ? (JSON.parse(readFileSync(join(runDir, 'cases.json'), 'utf8')) as (TestCase & { batch: string })[]) : [];
  for (const s of config.suites) {
    const spec = s.coverage;
    if (!spec) continue;
    const cwd = join(root, s.cwd);
    for (const b of result.batches.filter((x) => x.batch.suite === s.name && !x.stopped)) {
      const units = b.batch.units.map((u) => u.path);
      const path = join(runDir, 'batches', b.batch.id, spec.path);
      if (!existsSync(path)) continue;
      const read = readCoverage(spec.format, path, { suite: s.name, root, cwd, webRoot: spec.webRoot, include: spec.include, units, ...(spec.objects ? { objects: spec.objects } : {}) });
      // a test's cost: its case's time; a unit's: the time of its cases
      const mine = cases.filter((c) => c.batch === b.batch.id).map((c) => ({ ...c, unit: unitOfCase(c.file, units) }));
      for (const c of read) {
        const same = mine.filter((x) => x.unit === c.unit && (c.name.length === 0 || x.name.join('\0') === c.name.join('\0')));
        if (same.length) {
          c.ms = same.reduce((a, x) => a + (x.ms ?? 0), 0);
          c.ok = same.every((x) => x.status !== 'failed');
        } else c.ok = b.code === 0;
      }
      covs.push(...read);
    }
    if (spec.include) for (const [f, ls] of sourceCode(root, cwd, spec.include)) code.set(f, ls);
  }
  return { covs, code };
}

/**
 * The coverage of a run's suites, or of files given as SUITE=FORMAT:PATH (paths relative to the
 * current directory), merged and compared. Each test costs its time in the run's cases.
 */
function coverage(inputs: string[]) {
  const covs: Coverage[] = [];
  const code = new Map<string, Set<number>>();
  const pairs: [string, string][] = (flags.compare ?? []).map((x) => x.split(':') as [string, string]);
  let outDir: string | undefined;
  if (inputs.length) {
    const cwd = process.cwd();
    for (const arg of inputs) {
      const m = /^([^=]+)=([\w-]+):(.+)$/.exec(arg);
      if (!m || !COVERAGE_FORMATS.includes(m[2] as CoverageFormat)) throw new UsageError(`coverage: ${arg}: expected SUITE=FORMAT:PATH, FORMAT one of ${COVERAGE_FORMATS.join(', ')}`);
      covs.push(...readCoverage(m[2] as CoverageFormat, m[3], { suite: m[1], root: cwd, cwd, webRoot: flags['web-root'], include: flags.include }));
    }
    if (flags.include) for (const [f, ls] of sourceCode(cwd, cwd, flags.include)) code.set(f, ls);
  } else {
    const config = readConfig();
    const runs = join(stateDir, 'runs');
    // default: the last run that left coverage
    const runDir = flags.run ?? readdirSync(runs).sort().reverse().map((d) => join(runs, d)).find((d) => existsSync(join(d, 'result.json')) && readRunCoverage(config, d).covs.length) ?? join(runs, readdirSync(runs).sort().pop()!);
    outDir = runDir;
    const read = readRunCoverage(config, runDir);
    covs.push(...read.covs);
    for (const [f, ls] of read.code) code.set(f, ls);
    if (!pairs.length) {
      const role = (r: string) => config.suites.filter((s) => s.coverage?.role === r).map((s) => s.name);
      for (const u of role('unit')) for (const e of role('e2e')) pairs.push([u, e]);
    }
  }
  if (!covs.length) throw new UsageError('coverage: no coverage found');
  const report = overlap(covs, code);
  const vs = pairs.map(([u, e]) => unitVsE2e(covs, u, e, inputs.length ? process.cwd() : root));
  console.log(coverageText(report, vs));
  if (outDir) {
    writeFileSync(join(outDir, 'coverage.json'), JSON.stringify({ ...report, unitVsE2e: vs }, null, 2));
    // merged, and per suite: LCOV for any other tool (genhtml, a coverage service)
    writeFileSync(join(outDir, 'coverage.lcov'), toLcov(covs, '', code));
    for (const s of new Set(covs.map((c) => c.suite))) writeFileSync(join(outDir, `coverage-${s}.lcov`), toLcov(covs.filter((c) => c.suite === s), s));
    console.log(`\n${join(outDir, 'coverage.json')}, coverage.lcov, coverage-<suite>.lcov`);
  }
}

/**
 * Every suite alone at each k, learning: first a sequential run at the runners' default k, which
 * teaches the share alone and is the anchor of the stretch f(n) (src/history.ts), then one
 * sequential run per k in ks (default 1..C) with the suites that can use a k not yet run, which
 * teaches f(n) from batches alone (outranking crowded runs) and everything else but the share
 * alone. Costs about four sequential runs on 4 cores.
 */
async function calibrate(st: Setup, ks?: number[], quiet = true) {
  const ctx = st.ctx();
  const kOf = (s: SuiteSpec, k: number) => Math.max(1, Math.min(k, maxWorkers(ctx, s)));
  const defaults = new Map(st.config.suites.map((s) => [s.name, kOf(s, s.defaultWorkers ?? st.config.cores)]));
  const done = new Map(st.config.suites.map((s) => [s.name, new Set([defaults.get(s.name)!])]));
  const out: { k: string; plan: Plan; result: RunResult }[] = [];
  const first = await runOnce(st, 'sequential', { learn: true, quiet, label: 'calibrate' });
  out.push({ k: 'default k', ...first });
  for (const k of ks ?? range(1, st.config.cores)) {
    const suites = st.config.suites.filter((s) => !done.get(s.name)!.has(kOf(s, k))).map((s) => ({ ...s, defaultWorkers: kOf(s, k) }));
    if (!suites.length) continue;
    for (const s of suites) done.get(s.name)!.add(s.defaultWorkers);
    const r = await runOnce(st, 'sequential', { learn: true, learnAloneShare: false, quiet, label: `calibrate-k${k}`, config: { ...st.config, suites } });
    out.push({ k: `k=${k} (${suites.map((s) => s.name).join(', ')})`, ...r });
  }
  return out;
}

/** The same plan (shapes, priority, admission) estimated with unit durations that do not depend on k. */
function flatEstimate(st: Setup, plan: Plan, model: CpuModel, cfg?: Config): number {
  const ctx = st.ctx(cfg, model, true);
  const search = (plan as { search?: { shapes: Record<string, Shape>; priority: Priority | 'given'; admitFactor: number } }).search;
  if (!search) return makePlan(ctx, plan.strategy).estMakespanMs;
  // the plan's own order (src/search.ts): its batches with the flat estimates, in that order
  if (search.priority === 'given') return replay(ctx, plan as RecordedPlan).makespanMs;
  const batches = st.config.suites.filter((s) => search.shapes[s.name]).flatMap((s) => makeBatches(ctx, s, search.shapes[s.name]));
  return makespan(simulate(ctx, batches, search.priority, st.config.cores * search.admitFactor));
}

/**
 * Experiments:
 *  1. learn: the calibration (calibrate: every suite alone, at the k its runner uses by default,
 *     which teaches the share each suite gets alone and is the anchor of the stretch f(n), then at
 *     each other k, which teaches f(n) alone), then three optimized runs to fill the history
 *     (priors -> measurements, CPU weights included).
 *  2. strategies: sequential / parallel / optimized (rigid and with admission search), interleaved,
 *     all planned with the learned CPU model, plus the searched optimizer planned with the old
 *     model (k cores per batch). For sequential and parallel, whose batches do not depend on the
 *     model, the estimate under every model is computed on the same run. They do not learn,
 *     except that the sequential runs keep teaching the share alone.
 *  3. drivers: Playwright alone without CPU work, shared browser vs a browser per worker.
 */
type Rows = Record<string, unknown>[];

/** A bench row for a run, and one per batch and per service. */
function recordRun(rows: Rows, exp: string, label: string, plan: Plan, r: RunResult, extra: Record<string, unknown> = {}) {
  const search = (plan as { search?: unknown }).search;
  rows.push({ exp, label, strategy: r.strategy, wallMs: Math.round(r.wallMs), estMs: Math.round(plan.estMakespanMs), lbMs: Math.round(plan.lowerBound.ms), ok: r.ok, search, samplerTickMs: r.samplerTickMs, ...extra });
  for (const b of r.batches)
    rows.push({
      exp: 'batch', parent: `${exp}/${label}`, suite: b.batch.suite, id: b.batch.id, workers: b.batch.workers, wallMs: Math.round(b.endMs - b.startMs),
      estMs: Math.round(b.batch.estMs), planCores: coresOf(b.batch), planWeight: b.batch.weight ?? 1, cores: b.cpu?.demandCores, weight: b.cpu?.weight,
      share: b.cpu?.share, modelRate: b.modelRate, rate: b.rate, aloneShare: b.aloneShare, cpuMs: b.cpu?.cpuMs, serviceCpuMs: b.cpu?.serviceCpuMs,
      ioStallMs: b.cpu?.ioStallMs, cold: b.cold, solo: b.solo, residualMs: Math.round(b.residualMs),
    });
  for (const s of r.services) rows.push({ exp: 'service', parent: `${exp}/${label}`, name: s.name, startupMs: Math.round(s.readyMs - s.startMs), cold: s.cold });
  const others = extra.est_workers ? ` (workers ${((extra.est_workers as number) / 1000).toFixed(1)}s, util ${((extra.est_util as number) / 1000).toFixed(1)}s)` : '';
  console.error(`${exp.padEnd(10)} ${label.padEnd(38)} actual ${(r.wallMs / 1000).toFixed(1)}s  est ${(plan.estMakespanMs / 1000).toFixed(1)}s${others}  lb ${(plan.lowerBound.ms / 1000).toFixed(1)}s ok=${r.ok}`);
}

async function bench(st: Setup, reps: number) {
  const rows: Rows = [];
  const record = (exp: string, label: string, plan: Plan, r: RunResult, extra: Record<string, unknown> = {}) => recordRun(rows, exp, label, plan, r, extra);
  console.error('# 1. learning (history starts from priors)');
  for (const { k, plan, result } of await calibrate(st)) record('calibrate', `sequential, ${k}`, plan, result);
  for (let i = 0; i < 3; i++) {
    const { plan, result } = await runOnce(st, 'optimized', { learn: true, quiet: true, label: `learn${i}` });
    record('learn', `optimized #${i + 1}`, plan, result);
  }
  console.error(analyze(st));
  console.error('# 2. strategies');
  const gantts: Record<string, string> = {};
  const all = [1, 1.5, 2, Infinity];
  const variants: { label: string; strategy: Strategy; admit?: number[]; model?: CpuModel }[] = [
    { label: 'sequential', strategy: 'sequential' },
    { label: 'parallel', strategy: 'parallel' },
    { label: 'optimized (rigid, admit=C)', strategy: 'optimized', admit: [1] },
    { label: 'optimized (admit searched)', strategy: 'optimized', admit: all },
    { label: 'optimized (admit searched, old model)', strategy: 'optimized', admit: all, model: 'workers' },
  ];
  for (let i = 0; i < reps; i++) {
    for (const v of variants) {
      // the sequential runs keep teaching the share alone (and nothing else)
      const { plan, result } = await runOnce(st, v.strategy, { learn: false, learnAlone: v.strategy === 'sequential', quiet: true, label: `rep${i}`, admit: v.admit, model: v.model ?? 'learned' });
      const extra = {
        ...(v.strategy === 'optimized'
          ? { model: v.model ?? 'learned' }
          : Object.fromEntries(CPU_MODELS.map((m) => [`est_${m}`, Math.round(makePlan(st.ctx(undefined, m), v.strategy).estMakespanMs)]))),
        est_flat: Math.round(flatEstimate(st, plan, v.model ?? 'learned')),
      };
      record('strategy', v.label, plan, result, extra);
      gantts[v.label] = `${summarizePlan(plan)}\nactual ${(result.wallMs / 1000).toFixed(1)}s\n${runGantt(result)}`;
    }
  }
  // Drivers: Playwright alone with the CPU work removed (PROCTOR_BURN_SCALE=0), so what is
  // left is runner + driver overhead. Shared browser service vs a browser per worker,
  // for one invocation with 4 workers and for 4 invocations with 1 worker each.
  console.error('# 3. drivers (playwright only, PROCTOR_BURN_SCALE=0)');
  const shapes = [{ m: 1, k: 4 }, { m: 4, k: 1 }];
  for (let i = 0; i < reps + 2; i++) {
    for (const own of [false, true]) {
      for (const shape of shapes) {
        const st2 = await setup({ ownBrowser: own, cores: st.config.cores });
        const only: Config = { ...st2.config, suites: st2.config.suites.filter((s) => s.adapter === 'playwright') };
        const ctx2 = st2.ctx(only);
        const batches = makeBatches(ctx2, only.suites[0], shape);
        const plan: Plan = { strategy: 'optimized', cores: only.cores, admitCores: only.cores, batches, schedule: [], estMakespanMs: 0, lowerBound: lowerBound(ctx2) };
        const label = `${own ? 'browser per worker' : 'shared browser'} ${shape.m}x${shape.k}`;
        const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-driver-${own ? 'own' : 'shared'}-${shape.m}x${shape.k}-${i}`;
        const runDir = join(stateDir, 'runs', runId);
        mkdirSync(runDir, { recursive: true });
        const r = await execute({
          root, runId, runDir, config: only, plan, history: st2.history, adapters: st2.adapters, variant: st2.variant,
          learn: false, env: { ...(st2.chromium ? { PROCTOR_CHROMIUM: st2.chromium } : {}), PROCTOR_BURN_SCALE: '0' }, log: () => {},
        });
        const span = Math.max(...r.batches.map((b) => b.endMs)) - Math.min(...r.batches.map((b) => b.startMs));
        const browser = r.services.find((x) => x.name === 'browser');
        const warmup = i < 2;
        const cpu = r.batches.map((b) => ({ k: b.batch.workers, cpuMs: b.cpu?.cpuMs, serviceCpuMs: b.cpu?.serviceCpuMs, cores: b.cpu?.demandCores, weight: b.cpu?.weight, share: b.cpu?.share }));
        rows.push({ exp: 'driver', label, own, shape, wallMs: Math.round(r.wallMs), batchSpanMs: Math.round(span), browserStartupMs: browser ? Math.round(browser.readyMs - browser.startMs) : null, ok: r.ok, warmup, cpu });
        console.error(`driver     ${label.padEnd(26)} wall ${(r.wallMs / 1000).toFixed(2)}s batches ${(span / 1000).toFixed(2)}s${browser ? ` (browser service ${((browser.readyMs - browser.startMs) / 1000).toFixed(2)}s)` : ''} ok=${r.ok}${warmup ? ' (warm-up)' : ''}`);
      }
    }
  }
  const out = join(stateDir, `bench-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(out, JSON.stringify({ rows, gantts, analysis: analyze(await setup({ ownBrowser: false, cores: st.config.cores })) }, null, 2));
  for (const [s, g] of Object.entries(gantts)) console.log(`\n## ${s}\n${g}`);
  console.log(`\nbench written to ${out}`);
}

/**
 * The planner's searches on this machine (docs/results.md §12). After the same learning as bench (the
 * calibration, then three optimized runs), interleaved runs of
 *   descent      the coordinate descent the planner had (admission searched),
 *   full search  src/search.ts (admission searched; the plan's order is the queue's),
 *   first model  the descent with the first model (a batch asks for k cores),
 *   parallel     everything at once, a reference for the machine's drift between reps.
 * The runs do not learn, so every rep runs the same plans. Each run is also replayed with the
 * history it was planned with (src/replay.ts), which gives the model's error on that plan.
 */
async function benchSearch(st: Setup, reps: number) {
  const rows: Rows = [];
  console.error('# 1. learning (history starts from priors)');
  for (const { k, plan, result } of await calibrate(st)) recordRun(rows, 'calibrate', `sequential, ${k}`, plan, result);
  for (let i = 0; i < 3; i++) {
    const { plan, result } = await runOnce(st, 'optimized', { learn: true, quiet: true, label: `learn${i}` });
    recordRun(rows, 'learn', `optimized #${i + 1}`, plan, result);
  }
  console.error(analyze(st));
  console.error('# 2. searches');
  const all = [1, 1.5, 2, Infinity];
  const variants: { label: string; strategy: Strategy; admit?: number[]; model?: CpuModel; search?: Search }[] = [
    { label: 'descent', strategy: 'optimized', admit: all, search: 'descent' },
    { label: 'full search', strategy: 'optimized', admit: all, search: 'full' },
    { label: 'first model', strategy: 'optimized', admit: all, model: 'workers', search: 'descent' },
    { label: 'parallel', strategy: 'parallel' },
  ];
  const gantts: Record<string, string> = {};
  for (let i = 0; i < reps; i++)
    for (const v of variants) {
      const { plan, result } = await runOnce(st, v.strategy, { learn: false, quiet: true, label: `${v.label.replace(/ /g, '-')}-rep${i}`, admit: v.admit, model: v.model ?? 'learned', search: v.search });
      const replayedMs = Math.round(replay(st.ctx(), plan as RecordedPlan).makespanMs);
      recordRun(rows, 'search', v.label, plan, result, { replayedMs, plan: planLabel(st.config, plan as RecordedPlan), model: v.model ?? 'learned' });
      gantts[v.label] = `${summarizePlan(plan)}\nactual ${(result.wallMs / 1000).toFixed(1)}s\n${runGantt(result)}`;
    }
  const median = (xs: number[]) => {
    const y = [...xs].sort((a, b) => a - b);
    return y.length % 2 ? y[y.length >> 1] : (y[y.length / 2 - 1] + y[y.length / 2]) / 2;
  };
  const sec = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  console.log('| plan | runs | actual (median) | [min, max] | planned estimate | replayed |\n|---|---:|---:|---|---:|---:|');
  for (const v of variants) {
    const rs = rows.filter((r) => r.exp === 'search' && r.label === v.label) as { wallMs: number; estMs: number; replayedMs: number; plan: string }[];
    const w = rs.map((r) => r.wallMs);
    console.log(`| ${v.label}: ${[...new Set(rs.map((r) => r.plan))].join(' / ')} | ${rs.length} | ${sec(median(w))} | [${sec(Math.min(...w))}, ${sec(Math.max(...w))}] | ${sec(median(rs.map((r) => r.estMs)))} | ${sec(median(rs.map((r) => r.replayedMs)))} |`);
  }
  const out = join(stateDir, `bench-search-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(out, JSON.stringify({ rows, gantts, analysis: analyze(st) }, null, 2));
  for (const [s, g] of Object.entries(gantts)) console.log(`\n## ${s}\n${g}`);
  console.log(`\nbench written to ${out}`);
}

main().catch((e) => {
  if (e instanceof UsageError) usageExit(e);
  console.error(e);
  console.error('ppr: an internal error (exit 3), not a test failure: the stack above says where');
  process.exit(3);
});
