// Executes a plan for real.
//
// - Services start at t=0 in parallel; a batch waits only for the services
//   its suite declared, and a service stops as soon as no remaining batch
//   needs it.
// - sequential: one batch after the other (the `a && b && c` baseline).
// - parallel:   every batch as soon as its services are up, no core budget.
// - optimized:  online list scheduling with a core budget and resource
//               capacities, in plan order, greedy backfilling. Estimates
//               only decide the order and the shapes; actual durations
//               decide when cores free up. A batch costs the cores the plan
//               says it asks for (k, or w x its average busy workers).
// - On Linux every batch runs under the CPU wrapper and the /proc sampler
//   (src/cpu.ts), which measure the cores per worker it really used, and the
//   machine's I/O pressure, which says whether the batch ran cold.

import { type SpawnOptions, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { Socket } from 'node:net';
import { availableParallelism, hostname, tmpdir, totalmem } from 'node:os';
import { join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Adapter, UnitResult } from './adapters.ts';
import { grepOf, testParents } from './affected.ts';
import { pathFor, unitOfCase } from './adapters.ts';
import type { Triage } from './verdict.ts';
import { caseKey, verdictsOf } from './verdict.ts';
import type { BatchCpu, CpuSample, Share } from './cpu.ts';
import { mark } from './profile.ts';
import { addShare, aloneDensityTicks, busyIn, CpuSampler, crowdedTicks, ioStallMs, killTree, memAvailableMb, procAvailable, readWrappedCpuMs, shareOf, treeRssMb, windowCpu, windowShare, workerSpans, wrapForCpu, ZERO_SHARE } from './cpu.ts';
import type { History } from './history.ts';
import type { Batch, Config, Plan, SuiteSpec } from './model.ts';
import type { TestCase } from './results.ts';
import { coresOf } from './model.ts';
import { TEXTS_HOOK } from './coverage.ts';
import { listMakespan } from './planner.ts';
import type { RunningService } from './services.ts';
import { startService } from './services.ts';

const JS_FILE = /\.[cm]?[jt]sx?$/;

export interface BatchRun {
  batch: Batch;
  startMs: number;
  endMs: number;
  code: number;
  units: UnitResult[];
  residualMs: number;
  error?: string;
  /** measured CPU use (Linux only) */
  cpu?: BatchCpu;
  /** progress rate the processor-sharing model gives this batch, with the measured demands: mean of min(1, C / demand(t)) */
  modelRate?: number;
  /** progress rate relative to running alone, measured (see the correction below); the model's rate where nothing was sampled */
  rate?: number;
  /** the same, per unit, over the unit's own time window (the batch's rate where too little was sampled or the runner gave no start time) */
  unitRates?: number[];
  /** share of a CPU the suite gets alone, which the rate is relative to */
  aloneShare?: number;
  /** the machine was stalled on I/O for more than COLD_IO_STALL of the batch's life (a cold page cache, typically) */
  cold?: boolean;
  /** no other batch ran at any time during its life (a sequential run): it teaches the share alone */
  solo?: boolean;
  /** learning only: the interference its units were divided by (beyond the contention correction; 1 alone) */
  interference?: number;
  /** the span id of the batch in the run's trace (TRACEPARENT of its runner) */
  spanId?: string;
  /** its test cases, when the adapter reads them (src/results.ts) */
  cases?: TestCase[];
  /** ms from the run's start until the orchestrator knew of a failure in it: when a streamed case said so, else when it ended */
  firstFailureMs?: number;
  /**
   * ms from its turn until its process started (its startMs): what the adapter prepares for it
   * (cargo some 0.4 s, go and vitest 0.1 s). The plan starts it on its turn, so its start-up learns it
   */
  launchMs?: number;
  /** 1, 2, ...: a retry, in a new process, of what failed in the attempt before (0 or absent: the planned batch) */
  attempt?: number;
  /** the retries that followed this batch, in order (src/verdict.ts adds their cases up) */
  retries?: BatchRun[];
  /** --bail: its process was killed when another batch's test failed for good, or --budget: at the run's deadline (its times are cut short; its tests did not all run) */
  stopped?: boolean;
  /** ms it waited (at the gate, for its turn when held) between its start and its end, which its overhead and CPU leave out */
  waitedMs?: number;
  /** held until its turn: the memory (MB) it took then */
  heldRssMb?: number;
}

/**
 * Why a batch started when it did (the executor's admission, recorded so that a run can be
 * replayed and its critical path found: src/replay.ts, src/diagnose.ts).
 */
export interface AdmissionDecision {
  t: number;
  batch: string;
  /** what held it back last: its services, the admission cap, or a resource */
  waitedFor?: 'services' | 'cores' | `resource:${string}` | 'previous';
  /** the batches whose end, or the services whose ready event, let it start */
  clearedBy: string[];
  /** cores counted as admitted after it, and the cap */
  admitted: number;
  cap: number;
  running: string[];
}

export interface ServiceRun {
  name: string;
  startMs: number;
  readyMs: number;
  stopMs: number;
  cold?: boolean;
}

export interface RunResult {
  strategy: Plan['strategy'];
  cores: number;
  wallMs: number;
  ok: boolean;
  batches: BatchRun[];
  services: ServiceRun[];
  /** machine CPU and per-batch demand over time (Linux only) */
  cpuSamples?: CpuSample[];
  /** Date.now() at t = 0 of the run (unit start times are epoch ms) */
  epochMs?: number;
  /** ms per sampler tick spent reading /proc */
  samplerTickMs?: number;
  /** W3C trace id of the run; each batch's runner got TRACEPARENT with it and the batch's span id */
  traceId?: string;
  /** span id of the run's root span */
  rootSpanId?: string;
  decisions?: AdmissionDecision[];
  /** ms from the start until the first failure was known (the run's verdict, if it fails) */
  firstFailureMs?: number;
  /** ms from the start until the first test failed for good (after its retries; ExecOptions.onVerdict) */
  verdictMs?: number;
  /**
   * --bail: the run stopped when a test of this batch failed for good (after its retries; an
   * exonerated one does not stop it), at bailMs; the batches killed then, and those never started
   */
  bail?: { batch: string; atMs: number; stopped: string[]; notStarted: string[] };
  /** --budget: the run stopped at its deadline (ExecOptions.deadline), at atMs; the batches killed then, and those never started (§98) */
  budget?: { atMs: number; stopped: string[]; notStarted: string[] };
}

/** W3C trace context ids: 16 bytes for a trace, 8 for a span, as lowercase hex. */
export const newTraceId = () => randomBytes(16).toString('hex');
export const newSpanId = () => randomBytes(8).toString('hex');
/** The TRACEPARENT a child process gets: version 00, sampled. */
export const traceparent = (traceId: string, spanId: string) => `00-${traceId}-${spanId}-01`;

/**
 * Where a suite's command records NODE_V8_COVERAGE: NODE_OPTIONS to preload src/node-texts-hook.cjs as
 * well, for the texts node runs of the TS files it transforms (readV8 then does not transform them
 * again). By --require (--import has node load a CommonJS main by its ES module loader), first, before
 * the preloads of the suite's own; in quotes where the path has blanks, quotes or backslashes (node's
 * reading of NODE_OPTIONS). A runner that is not node ignores NODE_OPTIONS; nothing where a hook is
 * there already.
 */
export function textsHook(env: Record<string, string | undefined>): { NODE_OPTIONS?: string } {
  if (!env.NODE_V8_COVERAGE || env.NODE_OPTIONS?.includes('node-texts-hook.')) return {};
  return { NODE_OPTIONS: [nodeOption(`--require=${fileURLToPath(TEXTS_HOOK)}`), env.NODE_OPTIONS].filter(Boolean).join(' ') };
}

const REAPER = fileURLToPath(new URL('../src/tmp-reaper.mjs', import.meta.url));
/** the socket to this process's reaper of its batch directories (src/tmp-reaper.mjs), started with the first; null if none starts */
let reaper: Socket | null | undefined;
let reapers = 0;
/** the directories the reaper is to remove, and their batches' processes: told again to a new reaper */
const told = new Map<string, number | undefined>();
/** this process's boot, pid namespace and start time (Linux), for its directories' owner */
let boot: string | undefined | null;
let ns: string | undefined | null;
let start: string | undefined | null;

function reaperOf(): Socket | null {
  if (reaper !== undefined) return reaper;
  // one killed again and again: not more than a few
  if (reapers++ >= 5) return (reaper = null);
  try {
    // an environment of its own: no hooks of a coverage this process runs under, which would write
    // into a batch's directory after it is gone (set empty: node-each's hook adds what an env lacks);
    // whose it is, for those who look for it
    const env: Record<string, string> = { NODE_V8_COVERAGE: '', PROCTOR_EACH_READS: '', NODE_OPTIONS: '', PROCTOR_REAPER_OF: String(process.pid) };
    for (const k of ['PATH', 'Path', 'SystemRoot', 'TMPDIR', 'TMP', 'TEMP']) if (process.env[k] !== undefined) env[k] = process.env[k]!;
    const opts: SpawnOptions = { stdio: ['ignore', 'ignore', 'ignore', 'pipe'], detached: true, windowsHide: true, cwd: parse(tmpdir()).root, env };
    // out of this process's tree where there is a shell: started by one that exits (its parent is
    // then init), so that a kill of the tree this process is in (a CI job's end, killTree of a ppr
    // that runs this one in a batch) does not reach it as well
    const r = process.platform !== 'win32' && existsSync('/bin/sh') ? spawn('/bin/sh', ['-c', '"$0" "$1" &', process.execPath, REAPER], opts) : spawn(process.execPath, [REAPER], opts);
    const io = r.stdio[3] as Socket | null;
    if (!io) throw new Error('no socket');
    r.on('error', () => gone(io));
    io.on('error', () => {});
    // the socket ends when the reaper does (it writes nothing)
    io.on('data', () => {});
    io.on('close', () => gone(io));
    // it does not keep this process running: its socket ends when this process does
    r.unref();
    io.unref();
    reaper = io;
  } catch {
    reaper = null;
  }
  return reaper;
}
/** the reaper ended while this process runs (killed): another, told what it was */
function gone(io: Socket) {
  if (reaper !== io) return;
  reaper = undefined;
  if (!told.size) return;
  const r = reaperOf();
  for (const [d, pid] of told) {
    r?.write(`${JSON.stringify(['+', d])}\n`);
    if (pid) r?.write(`${JSON.stringify(['pid', d, pid])}\n`);
  }
}
const tell = (m: unknown[]) => reaperOf()?.write(`${JSON.stringify(m)}\n`);

/**
 * A directory for the temporary files of ppr's runners in a batch's process (`PROCTOR_TMP`: node-each,
 * go-tap, cargo-each, the Playwright gate make theirs there), removed when the process ends, however it
 * ends: a runner removes its own as it exits, but not when it is killed (a batch's timeout, a held
 * batch let go: killTree's SIGKILL). Not the run's own: its tests' and tools' temporary files are where
 * they put them (TMPDIR is left as it is, for the caches tools keep there).
 *
 * Nor when ppr itself is killed: its reaper (src/tmp-reaper.mjs) is told of each directory and the
 * process it is given to (`started`), and when ppr is gone, kills the processes of those still there
 * and removes them. It runs out of ppr's tree, so that a kill of the tree does not end it with ppr;
 * killed while ppr runs, another is started and told it all again. Each directory says whose it is
 * (`.ppr-owner.json`), so that another reaper (as it starts, and every minute while it waits) kills
 * the processes and removes the directories of a ppr gone with its reaper (both killed at once).
 */
export function batchTmp(): { PROCTOR_TMP: string; started: (pid: number | undefined) => void; drop: () => void } {
  const d = mkdtempSync(join(tmpdir(), 'ppr-tmp-'));
  if (boot === undefined) {
    try {
      boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      // a container that shares the temporary directory, with the same host name: its pids are not ours
      ns = readlinkSync('/proc/self/ns/pid');
      // this process's start time (the 22nd field of its stat): its pid, when used again, is not taken for it
      const st = readFileSync('/proc/self/stat', 'utf8');
      start = st.slice(st.lastIndexOf(')') + 2).split(' ')[19] ?? null;
    } catch {
      boot ??= null;
      ns ??= null;
      start ??= null;
    }
  }
  try {
    writeFileSync(join(d, '.ppr-owner.json'), JSON.stringify({ host: hostname(), boot: boot ?? undefined, ns: ns ?? undefined, pid: process.pid, start: start ?? undefined }));
  } catch {
    // its reaper removes it all the same
  }
  told.set(d, undefined);
  tell(['+', d]);
  return {
    PROCTOR_TMP: d,
    started: (pid) => {
      if (!pid) return;
      told.set(d, pid);
      tell(['pid', d, pid]);
    },
    drop: () => {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // a process of the batch still writes there: the reaper kills it and removes it when ppr ends
      }
      if (existsSync(d)) return;
      told.delete(d);
      tell(['-', d]);
    },
  };
}

/** An option as one argument of NODE_OPTIONS: in double quotes, \\ and " escaped, where it has blanks, quotes or backslashes. */
export const nodeOption = (arg: string) => (/[\s"\\]/.test(arg) ? `"${arg.replace(/[\\"]/g, '\\$&')}"` : arg);

export interface ExecOptions {
  root: string;
  runId: string;
  runDir: string;
  config: Config;
  plan: Plan;
  history: History;
  adapters: Map<string, Adapter>;
  variant: (suite: string) => string;
  learn: boolean;
  /** learn the share each suite gets alone, even if learn is false (the bench's sequential runs) */
  learnAlone?: boolean;
  /**
   * false: do not learn the share alone, even when learning the rest. For runs alone at a k other
   * than the runner's default (the calibration): the correction divides by the share alone at the
   * default k, so that a batch alone at another k is corrected for its own threads' contention
   * there (src/history.ts, stretch), and mixing k would undo that.
   */
  learnAloneShare?: boolean;
  /** Extra env for every child, e.g. PROCTOR_CHROMIUM for suites that launch their own browser. */
  env: Record<string, string>;
  /**
   * the memory (MB) the batches held until their turn may take, all suites' (at most, and by
   * default, a share, HELD_MEMORY_SHARE, of what the machine has less what the batches running
   * then are to grow by: what each took before, src/history.ts runRss)
   */
  heldMemoryMb?: number;
  /** while batches are held, the memory (MB) the machine is to keep: below it, held ones let go of theirs (default: HELD_RESERVE_SHARE of its memory, HELD_RESERVE_MIN_MB at least) */
  heldReserveMb?: number;
  /** the memory (MB) the machine can give now (default: MemAvailable, src/cpu.ts) */
  memAvailableMb?: () => number;
  log: (line: string) => void;
  /** measure CPU per batch through /proc (default: when available) */
  measureCpu?: boolean;
  /** each test case as it completes: while the runner writes it when its results are a stream, else at the batch's end */
  onCase?: (c: TestCase, batch: Batch) => void;
  /**
   * How many times proctor reruns what failed in a batch of the suite (default: the suite's "retries", else 0).
   * A retry is a new process with only the failed tests (the units' tests, through the adapter's
   * grep; an adapter that cannot select reruns their files), or the whole batch when it failed
   * without a failed test (a crash). It holds the batch's cores, and nothing learns from it.
   */
  retries?: (suite: string) => number;
  /**
   * what becomes of a failed test (src/verdict.ts): a quarantined one (src/flaky.ts) is excused, or
   * watched (retried past the suite's retries, then excused or failed); the rest are ordinary
   */
  triage?: Triage;
  /**
   * stop at the first test that fails for good (after its retries): no batch starts after it, the
   * running ones are killed, no retry starts, and the run learns no times (those cut short are not
   * the batches' times, and the batches beside them were crowded by batches that ended early)
   */
  bail?: boolean;
  /**
   * --budget: when the run must end (epoch ms, Date.now's): then it stops as --bail stops it (no
   * batch or retry starts after it, the running ones are killed, no times are learned), and what
   * ran by then is the run; what ran is not a failure for being cut (§98)
   */
  deadline?: number;
  /**
   * once, when the first test fails for good (the run's verdict: a failure no retry is left for and
   * nothing excuses): as it streams in where nothing retries it, else when its batch's retries end
   * (an early commit status, src/status.ts; §85)
   */
  onVerdict?: (v: { batch: string; atMs: number; tests: TestCase[] }) => void;
  /** each batch as it ends, its retries with it (the checkpoint written as the run goes: src/checkpoint.ts; §92) */
  onBatch?: (r: BatchRun) => void;
}

const BATCH_TIMEOUT_MS = 10 * 60_000;
/** a runner's stream quiet this long: its parser tells what it can (StreamParser.idle: a TAP failure that said nothing more) */
export const STREAM_IDLE_MS = 100;
/** retries a watched test may get past its suite's (the triage decides sooner: src/flaky.ts) */
const WATCH_RETRIES_MAX = 10;
/** the memory a batch held until its turn takes, before a run has said (a Playwright run that loaded its files: some 150 MB; pytest's less) */
export const HELD_RSS_PRIOR_MB = 256;
/** the share of the machine's available memory the held batches may take */
export const HELD_MEMORY_SHARE = 0.5;
/** the memory a running batch takes per worker, before a run of its suite has said (Playwright's some 250 MB) */
export const RUN_RSS_PRIOR_MB = 256;
/** below this share of the machine's memory available (HELD_RESERVE_MIN_MB at least), held batches let go of theirs */
export const HELD_RESERVE_SHARE = 0.05;
export const HELD_RESERVE_MIN_MB = 256;
/** how often, while batches are held, the executor looks at the memory available (ms) */
const HELD_CHECK_MS = 250;
// The measured rate stays accurate under heavy contention (weights within a few % at
// rates 0.3-0.5); below this there is no data.
const MIN_RATE_FOR_WEIGHT = 0.25;
// Below this rate the contention correction leaves units too long, and the
// stretch f(k) learned from them takes the error for the k: on the bench of
// 2026-12-08 the one run at rates 0.33-0.36 taught playwright f(4) = 1.42 and
// e2e f(3) = 1.22, where batches at the same k got 1.11-1.13 and 0.91-1.00 at
// rates 0.73-0.85, and 1.03-1.05 alone (playwright). Their units still teach
// their durations, as before.
const MIN_RATE_FOR_STRETCH = 0.5;
// Sampled thread time needed for a share: for a suite alone (pooled over the run's
// batches that ran alone, or over its uncontended ticks), and for one unit's window.
const MIN_ALONE_SAMPLE_MS = 300;
const MIN_UNIT_SAMPLE_MS = 50;
// Share of a batch's life during which the machine was stalled on I/O (PSI some)
// above which the batch counts as cold. Measured here (sequential plan): warm,
// at most 0.3% per batch; page cache dropped (the host still caches the disk),
// at most 1.8% and no slower; page cache dropped and reads throttled to 40 MB/s,
// vitest 41% (w 0.84 instead of 1.02), go 38% (0.68 instead of 0.83), playwright
// 12% (0.92 instead of 1.11), while pytest at 4.6% and e2e at 1.1% were hardly
// affected (0.94, 0.98). Low enough to catch a cold start, high enough that
// ordinary background I/O on a workstation does not stop the learning.
const COLD_IO_STALL = 0.1;
const isCold = (stallMs: number | undefined, wallMs: number) => stallMs !== undefined && wallMs > 0 && stallMs / wallMs > COLD_IO_STALL;

/** For each batch, whether no other batch ran at any time during its life. */
/**
 * Workers of batch i's suite running at once, averaged over its life and rounded: its own k plus
 * the workers of the suite's other batches, each weighted by how long it overlapped. The planner
 * counts n the same way (src/planner.ts, simulate).
 */
export function concurrentWorkers(batches: { batch: { suite: string; workers: number }; startMs: number; endMs: number }[], i: number): number {
  const b = batches[i];
  const life = b.endMs - b.startMs;
  if (life <= 0) return b.batch.workers;
  const others = batches.reduce((a, x, j) => (j === i || x.batch.suite !== b.batch.suite ? a : a + x.batch.workers * Math.max(0, Math.min(b.endMs, x.endMs) - Math.max(b.startMs, x.startMs))), 0);
  return Math.max(1, Math.round(b.batch.workers + others / life));
}

/** The other suites that share a service with the suite: the ones whose batches can delay its units beyond the CPU. */
export function partnersOf(config: { suites: { name: string; services?: string[] }[] }, suite: string): string[] {
  const mine = new Set(config.suites.find((s) => s.name === suite)?.services ?? []);
  return config.suites.filter((s) => s.name !== suite && (s.services ?? []).some((x) => mine.has(x))).map((s) => s.name);
}

/** For each of the suites, the share of b's life during which at least one of its batches ran. */
export function besideShares(batches: { batch: { suite: string }; startMs: number; endMs: number }[], b: { startMs: number; endMs: number }, suites: string[]): Record<string, number> {
  const life = b.endMs - b.startMs;
  return Object.fromEntries(
    suites.map((t) => {
      const iv = batches
        .filter((x) => x.batch.suite === t && x !== b)
        .map((x) => [Math.max(x.startMs, b.startMs), Math.min(x.endMs, b.endMs)] as const)
        .filter(([a, e]) => e > a)
        .sort((p, q) => p[0] - q[0]);
      let covered = 0;
      let end = -Infinity;
      for (const [a, e] of iv) {
        if (e <= end) continue;
        covered += e - Math.max(a, end);
        end = e;
      }
      return [t, life > 0 ? covered / life : 0];
    }),
  );
}

/** For each of the suites, its workers running beside b, averaged over b's life (each batch weighted by how long it overlapped). */
export function besideWorkers(batches: { batch: { suite: string; workers: number }; startMs: number; endMs: number }[], b: { startMs: number; endMs: number }, suites: string[]): Record<string, number> {
  const life = b.endMs - b.startMs;
  return Object.fromEntries(
    suites.map((t) => [
      t,
      life > 0 ? batches.filter((x) => x.batch.suite === t && x !== b).reduce((a, x) => a + x.batch.workers * Math.max(0, Math.min(b.endMs, x.endMs) - Math.max(b.startMs, x.startMs)), 0) / life : 0,
    ]),
  );
}

export function ranAlone(batches: { startMs: number; endMs: number }[]): boolean[] {
  return batches.map((a, i) => batches.every((b, j) => j === i || b.endMs <= a.startMs || b.startMs >= a.endMs));
}

/** the tests of a batch the gate stopped (src/playwright-gate.mjs), when it says so */
function readStopped(f: string): { why: string; tests: { file: string; name: string[] }[] } | undefined {
  try {
    const r = JSON.parse(readFileSync(f, 'utf8'));
    return Array.isArray(r?.tests) ? { why: String(r.why ?? 'the test did not run'), tests: r.tests } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A batch's waits (src/pytest_gate.py, src/playwright-gate.mjs: [{from, to, cpuMs}], epoch ms) within
 * [fromMs, toMs] of the run's clock (epochMs its start): how long, and the CPU they took.
 */
export function readWaits(f: string, epochMs: number, fromMs: number, toMs: number): { ms: number; cpuMs: number } {
  let ms = 0;
  let cpuMs = 0;
  try {
    const ws = JSON.parse(readFileSync(f, 'utf8'));
    for (const w of Array.isArray(ws) ? ws : []) {
      const a = Math.max(fromMs, Number(w.from) - epochMs);
      const b = Math.min(toMs, Number(w.to) - epochMs);
      if (Number.isFinite(a) && Number.isFinite(b) && b > a) ms += b - a;
      if (Number.isFinite(Number(w.cpuMs))) cpuMs += Math.max(0, Number(w.cpuMs));
    }
  } catch {
    // none written
  }
  return { ms, cpuMs };
}

export async function execute(o: ExecOptions): Promise<RunResult> {
  const t0 = performance.now();
  const epochMs = Date.now();
  const now = () => performance.now() - t0;
  const traceId = newTraceId();
  const rootSpanId = newSpanId();
  const decisions: AdmissionDecision[] = [];
  const suites = new Map(o.config.suites.map((s) => [s.name, s]));
  const suiteOf = (b: Batch) => suites.get(b.suite)!;
  const sampler = o.measureCpu !== false && procAvailable ? new CpuSampler(now) : undefined;
  sampler?.start();

  // ---- services
  const needed = new Set(o.plan.batches.flatMap((b) => suiteOf(b).services ?? []));
  const serviceRuns = new Map<string, ServiceRun>();
  const running = new Map<string, Promise<RunningService>>();
  for (const name of needed) {
    const spec = o.config.services.find((s) => s.name === name);
    if (!spec) throw new Error(`unknown service ${name}`);
    const sr: ServiceRun = { name, startMs: now(), readyMs: NaN, stopMs: NaN };
    serviceRuns.set(name, sr);
    const io0 = procAvailable ? ioStallMs() : undefined;
    running.set(
      name,
      startService(spec, o.root).then((s) => {
        sr.readyMs = now();
        const io1 = io0 !== undefined ? ioStallMs() : undefined;
        sr.cold = isCold(io0 !== undefined && io1 !== undefined ? io1 - io0 : undefined, s.startupMs);
        if (s.pid) sampler?.addService(name, s.pid);
        o.log(`service ${name} ready in ${s.startupMs.toFixed(0)}ms${sr.cold ? ' (cold)' : ''}`);
        if (o.learn) o.history.observeService(name, s.startupMs, sr.cold);
        return s;
      }),
    );
  }
  const remainingUsers = new Map([...needed].map((n) => [n, o.plan.batches.filter((b) => suiteOf(b).services?.includes(n)).length]));
  const release = async (b: Batch) => {
    for (const n of suiteOf(b).services ?? []) {
      const left = remainingUsers.get(n)! - 1;
      remainingUsers.set(n, left);
      if (left === 0) {
        await (await running.get(n)!).stop();
        serviceRuns.get(n)!.stopMs = now();
      }
    }
  };

  // ---- gates: a suite's first look at all the units of its batches (a build, a collection), which
  // they wait for, so that a suite in several batches stops as one run of its runner does. A gate
  // over all of them starts at once (a build the batches then use); where the batches say what they
  // found themselves (Adapter.batchesGate: a collection), the gate looks only at the units of the
  // batches that have not started once the first has (none, when all of them start together).
  type Gate = { dir: string; pid?: number; done: Promise<void>; planned: Set<string>; spawned: Set<string>; later?: boolean };
  const gates = new Map<string, Gate>();
  const safeId = (id: string) => id.replace(/[^\w.-]/g, '_');
  const startGate = (s: SuiteSpec, g: Gate, units: string[]) => {
    const adapter = o.adapters.get(s.name)!;
    const cwd = join(o.root, s.cwd);
    const inv = adapter.gate!(cwd, units, g.dir);
    if (!inv) {
      writeFileSync(join(g.dir, 'exit'), '1');
      return;
    }
    const t = now();
    g.done = (async () => {
      let code = 1;
      try {
        // as its batches run: with the services' environment
        const svc = await Promise.all((s.services ?? []).map((n) => running.get(n)!));
        const env0 = { ...process.env, ...o.env, ...s.env, ...Object.assign({}, ...svc.map((x) => x.env)), ...inv.env };
        const env = { ...env0, PATH: pathFor(cwd, env0.PATH), PROCTOR_GATE_WRITE: g.dir };
        const out = openSync(join(g.dir, 'out.txt'), 'w');
        const tmp = batchTmp();
        code = await new Promise<number>((res) => {
          const child = spawn(inv.argv[0], inv.argv.slice(1), { cwd, env: { ...env, PROCTOR_TMP: tmp.PROCTOR_TMP }, stdio: ['ignore', out, out] });
          tmp.started(child.pid);
          g.pid = child.pid;
          const timer = setTimeout(() => (child.pid ? killTree(child.pid) : child.kill('SIGKILL')), BATCH_TIMEOUT_MS);
          child.on('error', () => res(1));
          child.on('close', (c) => {
            clearTimeout(timer);
            res(c ?? 1);
          });
        });
        tmp.drop();
        closeSync(out);
      } finally {
        // a batch that waits for what the gate did not write runs as it would alone
        g.pid = undefined;
        writeFileSync(join(g.dir, 'exit'), String(code));
        o.log(`gate ${s.name} done in ${((now() - t) / 1000).toFixed(1)}s exit=${code}`);
      }
    })().catch(() => {});
  };
  for (const s of o.config.suites) {
    const adapter = o.adapters.get(s.name);
    const mine = o.plan.batches.filter((b) => b.suite === s.name);
    if (!adapter?.gate || mine.length < 2) continue;
    const dir = resolve(o.runDir, 'gates', safeId(s.name));
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const g: Gate = { dir, done: Promise.resolve(), planned: new Set(mine.map((b) => b.id)), spawned: new Set(), ...(adapter.batchesGate ? { later: true } : {}) };
    gates.set(s.name, g);
    if (!g.later) startGate(s, g, [...new Set(mine.flatMap((b) => b.units.map((u) => u.path)))].sort());
    else writeFileSync(join(dir, 'plan.json'), JSON.stringify({ batches: mine.map((b) => safeId(b.id)) }));
  }
  /**
   * a planned batch of a suite whose batches gate themselves starts: once those starting with it
   * have, the gate takes the others; or, where the batches can be held (Adapter.holds), the others
   * start too, held until their turn (no gate: each collects its own units once)
   */
  const spawnedIn = (s: SuiteSpec, b: Batch) => {
    const g = gates.get(s.name);
    if (!g?.later || !g.planned.has(b.id) || g.spawned.has(b.id)) return;
    g.spawned.add(b.id);
    if (g.spawned.size > 1) return;
    setTimeout(() => {
      const rest = o.plan.batches.filter((x) => g.planned.has(x.id) && !g.spawned.has(x.id));
      // as many held as the memory takes (the first to run first), the gate for the others
      const room = o.adapters.get(s.name)!.holds ? heldRoom(s, rest.length) : 0;
      const holding = rest.slice(0, room);
      const covered = rest.slice(room);
      const tmp = join(g.dir, 'gate.json.tmp');
      // (held: each one's units, for a held batch to load them all apart at once, src/playwright-gate.mjs)
      writeFileSync(tmp, JSON.stringify({ covers: covered.map((x) => safeId(x.id)), held: Object.fromEntries(holding.map((x) => [safeId(x.id), x.units.map((u) => u.path)])) }));
      renameSync(tmp, join(g.dir, 'gate.json'));
      for (const x of holding) holdBatch(x, g);
      if (holding.length) watchHeld();
      if (covered.length) startGate(s, g, [...new Set(covered.flatMap((x) => x.units.map((u) => u.path)))].sort());
      else writeFileSync(join(g.dir, 'exit'), '0');
    }, 0);
  };
  // the batches running (their process), each to take as much memory as one of its suite did before
  // (src/history.ts runRss, per worker; RUN_RSS_PRIOR_MB before a run has said): what they are yet
  // to take is not there for the held ones
  const memAvail = o.memAvailableMb ?? memAvailableMb;
  const runningNow = new Map<string, { pid: number; suite: string; workers: number }>();
  // --bail: the processes of the attempts running now, those it killed, and the batch that failed
  const active = new Set<Proc>();
  const stopping = new Set<Proc>();
  // (--budget's deadline stops the run the same way: bailed.budget)
  let bailed: (NonNullable<RunResult['bail']> & { budget?: true }) | undefined;
  // the first test that failed for good, when (ExecOptions.onVerdict)
  let verdictMs: number | undefined;
  const failedForGood = (b: Batch, tests: TestCase[]) => {
    if (verdictMs !== undefined) return;
    verdictMs = now();
    try {
      o.onVerdict?.({ batch: b.id, atMs: verdictMs, tests });
    } catch {}
  };
  const failsNow = (b: Batch, c: TestCase) => {
    const t = o.triage?.(c, [c]);
    return t === undefined ? (o.retries?.(b.suite) ?? suiteOf(b).retries ?? 0) === 0 : t !== 'retry' && 'fail' in t;
  };
  const stopAll = () => {
    for (const p of active) {
      stopping.add(p);
      p.kill();
    }
  };
  const bail = (b: Batch) => {
    if (bailed) return;
    bailed = { batch: b.id, atMs: now(), stopped: [], notStarted: [] };
    o.log(`bail  ${b.id}: a test failed for good; stopping ${active.size} running`);
    stopAll();
  };
  const timeIsUp = () => {
    if (bailed) return;
    bailed = { batch: '', atMs: now(), stopped: [], notStarted: [], budget: true };
    o.log(`budget: the run's time is up; stopping ${active.size} running`);
    stopAll();
  };
  const deadline = o.deadline === undefined ? undefined : setTimeout(timeIsUp, Math.max(0, o.deadline - Date.now()));
  const growthMb = () => {
    let mb = 0;
    for (const [id, r] of runningNow) {
      const peak = (o.history?.runRssMb?.(o.variant(r.suite)) ?? RUN_RSS_PRIOR_MB) * r.workers;
      if (peak > 0) mb += Math.max(0, peak - (sampler?.rssMb(id) ?? treeRssMb(r.pid) ?? 0));
    }
    return mb;
  };
  // the memory the held batches take (MB, those not taken yet), and how many more of a suite's fit
  let heldMb = 0;
  const heldRoom = (s: SuiteSpec, n: number) => {
    const per = Math.max(1, o.history?.heldRssMb?.(o.variant(s.name)) ?? HELD_RSS_PRIOR_MB);
    const grows = growthMb();
    const mem = Math.min(o.heldMemoryMb ?? Infinity, (memAvail() - grows) * HELD_MEMORY_SHARE);
    if (grows > 0) o.log(`hold  ${s.name}: the running batches to grow by ${grows.toFixed(0)} MB`);
    const room = Math.max(0, Math.min(n, Math.floor((mem - heldMb) / per)));
    heldMb += room * per;
    perHeld.set(s.name, per);
    return room;
  };
  const perHeld = new Map<string, number>();
  // the batches held from the start: their process, until their turn (runAttempt), killed if it never comes
  // (released: it let go of its memory, below, and starts afresh at its turn)
  type Held = { p: Prepared; proc: Proc; spawnMs: number; go: string; taken: boolean; released?: boolean; gate: Gate };
  const held = new Map<string, Promise<Held>>();
  const heldNow = new Map<string, Held>();
  const holdBatch = (b: Batch, g: Gate) => {
    g.spawned.add(b.id);
    const go = resolve(g.dir, `go-${safeId(b.id)}`);
    o.log(`hold  ${b.id} units=${b.units.length}`);
    const h = (async (): Promise<Held> => {
      const p = await prepare(b, 0, go);
      const x: Held = { p, proc: launch(b, p), spawnMs: now(), go, taken: false, gate: g };
      heldNow.set(b.id, x);
      return x;
    })();
    h.catch(() => {});
    held.set(b.id, h);
  };
  // While batches are held, the memory the machine has: when it runs short (the running batches
  // took more than they did before, or others than the run's), the held batch whose turn is the
  // furthest, once it has answered the gate (collected-<id>.json: the others do not wait for it),
  // lets go of its memory. It starts afresh when its turn comes.
  const reserveMb = o.heldReserveMb ?? Math.max(HELD_RESERVE_MIN_MB, (totalmem() / 2 ** 20) * HELD_RESERVE_SHARE);
  let heldCheck: ReturnType<typeof setInterval> | undefined;
  const releaseHeld = () => {
    const waiting = [...held.keys()].filter((id) => !heldNow.get(id)?.taken && !heldNow.get(id)?.released);
    if (!waiting.length) {
      clearInterval(heldCheck);
      heldCheck = undefined;
      return;
    }
    const avail = memAvail();
    if (avail >= reserveMb) return;
    for (const b of [...o.plan.batches].reverse()) {
      const x = heldNow.get(b.id);
      if (!x || x.taken || x.released || !existsSync(join(x.gate.dir, `collected-${safeId(b.id)}.json`))) continue;
      x.released = true;
      x.proc.kill();
      heldMb = Math.max(0, heldMb - (perHeld.get(x.p.s.name) ?? 0));
      o.log(`release ${b.id}: ${avail.toFixed(0)} MB available, below ${reserveMb.toFixed(0)} MB`);
      return;
    }
  };
  const watchHeld = () => {
    heldCheck ??= setInterval(releaseHeld, HELD_CHECK_MS);
    heldCheck.unref?.();
  };
  const dropHeld = async () => {
    clearInterval(heldCheck);
    for (const h of held.values()) {
      const x = await h.catch(() => undefined);
      if (x && !x.taken) x.proc.kill();
    }
  };

  // ---- one batch, then its retries
  const runBatch = async (b: Batch): Promise<BatchRun> => {
    const first = await runAttempt(b, 0);
    const n = o.retries?.(b.suite) ?? suiteOf(b).retries ?? 0;
    let last = first;
    // every attempt of each test so far, for the triage
    const seen = new Map<string, TestCase[]>();
    const note = (r: BatchRun) => {
      for (const c of r.cases ?? []) seen.set(caseKey(c), [...(seen.get(caseKey(c)) ?? []), c]);
    };
    note(first);
    for (let i = 1; i <= n + WATCH_RETRIES_MAX && !bailed; i++) {
      // a failed test runs again while its suite's retries last; past them only when the triage says so
      const pick = (c: TestCase) => {
        const t = o.triage?.(c, seen.get(caseKey(c)) ?? [c]);
        return t === 'retry' || (t === undefined && i <= n);
      };
      const r = retryOf(b, last, i, pick, i <= n);
      if (!r) break;
      o.log(`retry ${r.id}: ${r.units.map((u) => (u.tests ? `${u.path} [${u.tests.length}]` : u.path)).join(', ')}`);
      last = await runAttempt(r, i);
      note(last);
      (first.retries ??= []).push(last);
    }
    await release(b);
    if (!first.stopped && !runOk([first], o.triage)) {
      failedForGood(b, (last.cases ?? []).filter((c) => c.status === 'failed'));
      if (o.bail) bail(b);
    }
    try {
      o.onBatch?.(first);
    } catch {}
    return first;
  };

  const textOf = (f: string) => {
    try {
      return readFileSync(f, 'utf8');
    } catch {
      return '';
    }
  };
  /** a batch's process as it is to run: its command and environment, where it writes (hold: held until that file is there) */
  const prepare = async (b: Batch, attempt: number, hold?: string) => {
    const s = suiteOf(b);
    const svc = await Promise.all((s.services ?? []).map((n) => running.get(n)!));
    const adapter = o.adapters.get(s.name)!;
    const cwd = join(o.root, s.cwd);
    const outDir = adapter.outDirInCwd ? join(cwd, '.proctor-out', o.runId, b.id) : join(o.runDir, 'batches', b.id);
    mkdirSync(outDir, { recursive: true });
    // only some tests: when every unit of the batch says which (a unit that runs whole runs the rest too)
    const some = b.units.every((u) => u.tests?.length);
    // and the test() parents of node:test's subtests (testParents): the parent runs them
    const parents = some ? b.units.flatMap((u) => (u.tests!.some((t) => t.length > 1) && JS_FILE.test(u.path) ? testParents(textOf(join(cwd, u.path)), u.tests!) : [])) : [];
    const grep = some ? [grepOf(b.units.flatMap((u) => u.tests!)), ...new Set(parents)].join('|') : undefined;
    // whole units and some tests of others in one batch: to an adapter that takes a unit whole among
    // the tests (wholeInTests), each as it is to; the command adapter's runner, each file's own pattern
    // (null: all of it) in PROCTOR_GREPS (src/node-each.mjs reads it); another runs them all whole
    const mixed = !some && b.units.some((u) => u.tests?.length);
    const tests = some
      ? b.units.flatMap((u) => u.tests!.map((name) => ({ file: u.path, name })))
      : mixed && adapter.wholeInTests
        ? b.units.flatMap((u) => (u.tests?.length ? u.tests.map((name) => ({ file: u.path, name })) : [{ file: u.path, name: [] as string[] }]))
        : undefined;
    const greps = mixed && !adapter.wholeInTests ? Object.fromEntries(b.units.map((u) => [u.path, u.tests?.length ? [grepOf(u.tests), ...new Set(u.tests.some((t) => t.length > 1) && JS_FILE.test(u.path) ? testParents(textOf(join(cwd, u.path)), u.tests) : [])].join('|') : null])) : undefined;
    const grepsFile = greps ? join(outDir, 'greps.json') : undefined;
    if (grepsFile) writeFileSync(grepsFile, JSON.stringify(greps));
    // a batch waits for its suite's gate, a retry too (it is there by then: it uses the gate's build,
    // and stops when the gate found an error); without one, the runner alone where it can be
    const gate = gates.get(s.name);
    const unitPaths = b.units.map((u) => u.path);
    const base = { ...process.env, ...o.env, ...s.env, ...Object.assign({}, ...svc.map((x) => x.env)) };
    const fast = gate ? undefined : await adapter.fast?.(cwd, unitPaths, b.workers, outDir, grep, tests, { ...base, PATH: pathFor(cwd, base.PATH) }).catch(() => undefined);
    const inv = fast ?? adapter.invocation(cwd, unitPaths, b.workers, outDir, grep, tests);
    const spanId = newSpanId();
    const env0 = { ...base, ...inv.env };
    // the runner is found as in an npm script: node_modules/.bin from the suite's directory up
    const env = {
      ...env0,
      PATH: pathFor(cwd, env0.PATH),
      TRACEPARENT: traceparent(traceId, spanId),
      ...textsHook(env0),
      ...(gate ? { PROCTOR_GATE: gate.dir, PROCTOR_GATE_ID: safeId(b.id) } : {}),
      ...(hold ? { PROCTOR_HOLD: hold, PROCTOR_HOLD_PID: String(process.pid) } : {}),
      // its own or none (not one of a run this one runs under)
      PROCTOR_GREPS: grepsFile ?? '',
    };
    mkdirSync(join(o.runDir, 'batches'), { recursive: true });
    const statFile = join(o.runDir, 'batches', `${b.id}.cpu-stat`);
    const argv = sampler ? wrapForCpu(inv.argv, statFile) : inv.argv;
    return { s, adapter, cwd, outDir, tests, gate, unitPaths, fast, spanId, env, statFile, argv };
  };
  type Prepared = Awaited<ReturnType<typeof prepare>>;
  /** a batch's process, its output kept as it comes (onData: whoever reads it as it comes, too) */
  type Proc = { pid?: number; stdout: string; stderr: string; onData?: (d: string) => void; code: Promise<number>; kill: () => void };
  const launch = (b: Batch, p: Prepared): Proc => {
    mark(`spawn ${b.id}`);
    const tmp = batchTmp();
    const child = spawn(p.argv[0], p.argv.slice(1), { cwd: p.cwd, env: { ...p.env, PROCTOR_TMP: tmp.PROCTOR_TMP }, stdio: ['ignore', 'pipe', 'pipe'] });
    tmp.started(child.pid);
    const proc: Proc = { pid: child.pid, stdout: '', stderr: '', code: Promise.resolve(1), kill: () => (child.pid ? killTree(child.pid) : child.kill('SIGKILL')) };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      proc.stdout += d;
      proc.onData?.(d);
    });
    child.stderr.on('data', (d) => (proc.stderr = (proc.stderr + d).slice(-8000)));
    proc.code = new Promise((res) =>
      child.on('close', (c) => {
        mark(`exit ${b.id}`);
        tmp.drop();
        // the batches that wait for it at the gate do not any more
        if (p.gate) writeFileSync(join(p.gate.dir, `exit-${safeId(b.id)}`), String(c ?? 1));
        res(c ?? 1);
      }),
    );
    return proc;
  };

  const runAttempt = async (b: Batch, attempt: number): Promise<BatchRun> => {
    const turnMs = now();
    // a batch held from the start (holdRest) runs in the process it has; others start one now (and
    // one that let go of its memory, released, its turn come)
    const h = attempt ? undefined : held.get(b.id);
    const prepared = attempt || h ? undefined : await prepare(b, attempt);
    const x = h ? await h : undefined;
    let p: Prepared;
    let proc: Proc;
    let heldMs: number | undefined;
    let heldRssMb: number | undefined;
    // (its time from its process's start: what it waited for, held or at the gate, is taken out at the end)
    let spawnMs: number;
    if (x && !x.released) {
      x.taken = true;
      ({ p, proc } = x);
      heldRssMb = proc.pid ? treeRssMb(proc.pid) : undefined;
      heldMb = Math.max(0, heldMb - (perHeld.get(p.s.name) ?? 0));
      writeFileSync(x.go, '');
      spawnMs = x.spawnMs;
      heldMs = now() - x.spawnMs;
    } else {
      p = prepared ?? (await prepare(b, attempt));
      proc = launch(b, p);
      spawnMs = now();
      if (!attempt) spawnedIn(p.s, b);
    }
    const { s, adapter, cwd, outDir, tests, gate, unitPaths, fast, spanId, statFile } = p;
    if (proc.pid) sampler?.addBatch(b.id, proc.pid, s.services ?? [], b.workers);
    if (proc.pid) runningNow.set(b.id, { pid: proc.pid, suite: s.name, workers: b.workers });
    active.add(proc);
    // one that starts as the run bails (its process was on its way): it stops too
    if (bailed) {
      stopping.add(proc);
      proc.kill();
    }
    // A fresh process is already running during registration. Count that interval once,
    // using the same start for busy time and the boundary between launch and execution.
    const startMs = heldMs === undefined ? spawnMs : now();
    // a held batch's process started before its turn: what it prepared is not in the turn's time
    const launchMs = heldMs === undefined ? Math.max(0, startMs - turnMs) : undefined;
    o.log(`start ${b.id} k=${b.workers} units=${b.units.length} est=${(b.estMs / 1000).toFixed(1)}s${heldMs !== undefined ? ` (held ${(heldMs / 1000).toFixed(1)}s)` : ''}`);
    const live = fast?.live ? fast.live(s.name) : adapter.live?.(cwd, s.name, tests);
    const streamed: TestCase[] = [];
    let firstFailureMs: number | undefined;
    const caseDone = (cs0: TestCase[]) => {
      // (the parser's own objects: diagnostics that come late go to them, StreamParser.idle)
      const cs = attempt ? cs0.map((c) => Object.assign(c, { attempt })) : cs0;
      for (const c of cs) {
        streamed.push(c);
        if (c.status === 'failed') firstFailureMs ??= now();
        o.onCase?.(c, b);
        // a failure that nothing retries or excuses is final as it streams in (--bail: the run stops;
        // the triage asked now is the one the batch's end asks of its first attempt)
        if (c.status === 'failed' && !attempt && verdictMs === undefined && failsNow(b, c)) {
          failedForGood(b, [c]);
          if (o.bail) bail(b);
        }
      }
    };
    let idle: NodeJS.Timeout | undefined;
    if (live) {
      const quiet = () => {
        try {
          caseDone(live.idle!());
        } catch {}
      };
      const read = (d: string) => {
        try {
          caseDone(live.push(d));
        } catch {
          // a line the parser cannot read: the report at the end says what went wrong
        }
        if (live.idle) {
          clearTimeout(idle);
          idle = setTimeout(quiet, STREAM_IDLE_MS);
        }
      };
      // (what a held batch wrote while it was, then the rest as it comes)
      if (proc.stdout) read(proc.stdout);
      proc.onData = read;
    }
    const timer = setTimeout(proc.kill, BATCH_TIMEOUT_MS);
    const code = await proc.code;
    clearTimeout(timer);
    clearTimeout(idle);
    runningNow.delete(b.id);
    active.delete(proc);
    const cut = stopping.has(proc);
    if (cut && !attempt) bailed!.stopped.push(b.id);
    const { stdout, stderr } = proc;
    const endMs = now();
    const wrapped = readWrappedCpuMs(statFile);
    // its time and CPU less its waits (the gate's, its turn's: src/pytest_gate.py, src/playwright-gate.mjs)
    const waits = gate ? readWaits(join(gate.dir, `waits-${safeId(b.id)}.json`), epochMs, spawnMs, endMs) : { ms: 0, cpuMs: 0 };
    const busyMs = Math.max(0, endMs - spawnMs - waits.ms);
    const cpu = sampler?.finishBatch(b.id, busyMs, wrapped !== undefined ? Math.max(0, wrapped - waits.cpuMs) : undefined);
    // the runner's own output, as the adapter's invocation would have written it
    const text = fast?.post ? await fast.post(stdout, code).catch(() => stdout) : stdout;
    let cases: TestCase[] | undefined;
    try {
      if (live) {
        caseDone(live.end());
        cases = streamed;
        if (text !== stdout && adapter.cases) {
          // what the stream did not say (a binary that ended early: its tests without a result, its own failure)
          const told = new Set(streamed.map(caseKey));
          cases = adapter.cases(cwd, outDir, text, s.name).map((c) => (attempt ? { ...c, attempt } : c));
          for (const c of cases) {
            if (told.has(caseKey(c))) continue;
            if (c.status === 'failed') firstFailureMs ??= endMs;
            o.onCase?.(c, b);
          }
        }
      } else if (adapter.cases) {
        cases = adapter.cases(cwd, outDir, text, s.name).map((c) => (attempt ? { ...c, attempt } : c));
        for (const c of cases) {
          if (c.status === 'failed') firstFailureMs ??= endMs;
          o.onCase?.(c, b);
        }
      }
    } catch {
      cases = live ? streamed : undefined;
    }
    // a batch the gate stopped before its runner wrote a report (Playwright's own reporters, next to
    // proctor's gate: src/playwright-gate.mjs): its tests, which did not run
    const stopped = gate ? readStopped(join(gate.dir, `stopped-${safeId(b.id)}.json`)) : undefined;
    if (stopped && !cases?.length) {
      cases = stopped.tests.map((t) => ({ suite: s.name, file: t.file, name: t.name, status: 'skipped' as const, ms: 0, message: stopped.why, ...(attempt ? { attempt } : {}) }));
      for (const c of cases) o.onCase?.(c, b);
    }
    let units: UnitResult[] = [];
    let error: string | undefined;
    try {
      units = adapter.parse(cwd, outDir, text, cases, unitPaths);
    } catch (e) {
      error = stopped ? `${stopped.why}\n${stderr.slice(-2000)}` : `could not read the report: ${(e as Error).message}\n${stderr.slice(-2000)}`;
    }
    if (cut) error = bailed!.budget ? `stopped at the run's deadline (--budget)` : `stopped by --bail: a test of ${bailed!.batch} failed for good`;
    if (code !== 0 && !error) error = stderr.slice(-2000);
    if ((code !== 0 || error) && !cut) firstFailureMs ??= endMs;
    // the runner took the units in the batch's order (a fail-first order is not LPT's: §97)
    const msOf = new Map(units.map((u) => [u.path, u.ms]));
    const listed = new Set(b.units.map((u) => u.path));
    const residualMs = busyMs - listMakespan([...b.units.map((u) => msOf.get(u.path) ?? 0), ...units.filter((u) => !listed.has(u.path)).map((u) => u.ms)], b.workers);
    mark(`parsed ${b.id}`);
    if (adapter.outDirInCwd) {
      // the runner insisted on writing inside the project: keep a copy, leave the project clean
      cpSync(outDir, join(o.runDir, 'batches', b.id), { recursive: true });
      rmSync(outDir, { recursive: true, force: true });
    }
    const cpuNote =
      (cpu?.demandCores !== undefined && Number.isFinite(cpu.demandCores) ? `, wanted ${cpu.demandCores.toFixed(2)} cores, CPU share ${(cpu.share ?? 1).toFixed(2)}` : '') +
      (isCold(cpu?.ioStallMs, endMs - startMs) ? `, cold: machine stalled on I/O ${((cpu!.ioStallMs! / (endMs - startMs)) * 100).toFixed(0)}% of the time` : '');
    o.log(`done  ${b.id} in ${((endMs - startMs) / 1000).toFixed(1)}s exit=${code} (overhead ${(residualMs / 1000).toFixed(1)}s${waits.ms >= 50 ? `, waited ${(waits.ms / 1000).toFixed(1)}s` : ''}${cpuNote})`);
    return {
      batch: b,
      startMs,
      endMs,
      code,
      units,
      residualMs,
      error,
      cpu,
      spanId,
      ...(cases ? { cases } : {}),
      ...(firstFailureMs !== undefined ? { firstFailureMs } : {}),
      ...(launchMs !== undefined ? { launchMs } : {}),
      ...(attempt ? { attempt } : {}),
      ...(cut ? { stopped: true } : {}),
      ...(waits.ms > 0 ? { waitedMs: waits.ms } : {}),
      ...(heldRssMb !== undefined ? { heldRssMb } : {}),
    };
  };

  // ---- strategies
  const results: BatchRun[] = [];
  const decide = (b: Batch, d: Omit<AdmissionDecision, 't' | 'batch'>) => decisions.push({ t: now(), batch: b.id, ...d });
  try {
    if (o.plan.strategy === 'sequential') {
      let prev: string | undefined;
      for (const b of o.plan.batches) {
        if (bailed) break;
        decide(b, { ...(prev ? { waitedFor: 'previous' as const } : {}), clearedBy: prev ? [prev] : [], admitted: coresOf(b), cap: Infinity, running: [] });
        results.push(await runBatch(b));
        prev = b.id;
      }
    } else if (o.plan.strategy === 'parallel') {
      o.plan.batches.forEach((b, i) => decide(b, { clearedBy: [], admitted: o.plan.batches.slice(0, i + 1).reduce((a, x) => a + coresOf(x), 0), cap: Infinity, running: o.plan.batches.slice(0, i).map((x) => x.id) }));
      results.push(...(await Promise.all(o.plan.batches.map(runBatch))));
    } else {
      results.push(...(await listExecute(o, runBatch, suiteOf, running, decide, () => !!bailed)));
    }
  } finally {
    clearTimeout(deadline);
    await dropHeld();
  }

  // a gate that no batch waits for any more (every batch and retry is done): it stops now
  for (const g of gates.values()) if (g.pid) killTree(g.pid);
  await Promise.all([...gates.values()].map((g) => g.done));
  sampler?.stop();
  mark('batches done');

  if (bailed) {
    const ran = new Set(results.map((r) => r.batch.id));
    bailed.notStarted = o.plan.batches.filter((b) => !ran.has(b.id)).map((b) => b.id);
  }
  // a run that bailed learns no times (ExecOptions.bail); what it shows is computed all the same
  learnFromRun(
    { config: o.config, history: o.history, variant: o.variant, perUnitPrior: (suite) => o.adapters.get(suite)!.perUnitOverheadPriorMs, learn: o.learn && !bailed, learnAlone: o.learnAlone && !bailed, learnAloneShare: o.learnAloneShare },
    results,
    sampler?.samples ?? [],
    epochMs,
  );

  for (const [n, p] of running) {
    const sr = serviceRuns.get(n)!;
    if (Number.isNaN(sr.stopMs)) {
      await (await p).stop();
      sr.stopMs = now();
    }
  }
  return {
    strategy: o.plan.strategy,
    cores: o.config.cores,
    wallMs: now(),
    ok: runOk(results, o.triage),
    batches: results,
    services: [...serviceRuns.values()],
    cpuSamples: sampler?.samples,
    epochMs,
    samplerTickMs: sampler && sampler.ticks ? sampler.overheadMs / sampler.ticks : undefined,
    traceId,
    rootSpanId,
    decisions,
    ...(bailed && !bailed.budget ? { bail: bailed } : {}),
    ...(bailed?.budget ? { budget: { atMs: bailed.atMs, stopped: bailed.stopped, notStarted: bailed.notStarted } } : {}),
    ...(verdictMs !== undefined ? { verdictMs } : {}),
    ...(results.some((r) => r.firstFailureMs !== undefined) ? { firstFailureMs: Math.min(...results.flatMap((r) => (r.firstFailureMs !== undefined ? [r.firstFailureMs] : []))) } : {}),
  };
}

async function listExecute(
  o: ExecOptions,
  runBatch: (b: Batch) => Promise<BatchRun>,
  suiteOf: (b: Batch) => SuiteSpec,
  running: Map<string, Promise<RunningService>>,
  decide: (b: Batch, d: Omit<AdmissionDecision, 't' | 'batch'>) => void = () => {},
  /** --bail: true once the run stops: no batch is admitted after it */
  stopped: () => boolean = () => false,
): Promise<BatchRun[]> {
  const caps = new Map((o.config.resources ?? []).map((r) => [r.name, r.capacity]));
  const used = new Map<string, number>();
  const ready = new Set<string>();
  for (const [n, p] of running) p.then(() => ready.add(n));
  const usage = (b: Batch) =>
    Object.entries(suiteOf(b).resources ?? {}).map(([r, m]) => [r, m === 'per-worker' ? b.workers : 1] as const);
  const queue = [...o.plan.batches];
  const out: BatchRun[] = [];
  // admission cap: = cores for rigid list scheduling, more to let the OS share the cores
  let free = o.plan.admitCores;
  let inflight = 0;
  const live = new Set<string>();
  const lastWait = new Map<string, AdmissionDecision['waitedFor']>();

  return new Promise((resolve, reject) => {
    // cleared: the batch that just ended, or the service that just got ready
    const pump = (cleared?: { batch?: string; service?: string }) => {
      if (stopped()) {
        if (inflight === 0) resolve(out);
        return;
      }
      for (let i = 0; i < queue.length; ) {
        const b = queue[i];
        const servicesUp = (suiteOf(b).services ?? []).every((n) => ready.has(n));
        const fits = coresOf(b) <= free + 1e-9 || inflight === 0;
        const badRes = usage(b).find(([r, n]) => !((used.get(r) ?? 0) + n <= (caps.get(r) ?? Infinity) || (used.get(r) ?? 0) === 0));
        if (servicesUp && fits && !badRes) {
          queue.splice(i, 1);
          free -= coresOf(b);
          inflight++;
          for (const [r, n] of usage(b)) used.set(r, (used.get(r) ?? 0) + n);
          const waited = lastWait.get(b.id);
          const by = waited === 'services' ? (cleared?.service ? [cleared.service] : []) : waited ? (cleared?.batch ? [cleared.batch] : []) : [];
          decide(b, { ...(waited ? { waitedFor: waited } : {}), clearedBy: by, admitted: o.plan.admitCores - free, cap: o.plan.admitCores, running: [...live] });
          live.add(b.id);
          runBatch(b)
            .then((r) => {
              out.push(r);
              free += coresOf(b);
              inflight--;
              live.delete(b.id);
              for (const [res, n] of usage(b)) used.set(res, (used.get(res) ?? 0) - n);
              if ((queue.length === 0 || stopped()) && inflight === 0) resolve(out);
              else pump({ batch: b.id });
            })
            .catch(reject);
        } else {
          lastWait.set(b.id, !servicesUp ? 'services' : !fits ? 'cores' : `resource:${badRes![0]}`);
          i++;
        }
      }
    };
    for (const [n, p] of running) p.then(() => pump({ service: n }), reject);
    pump();
  });
}

/**
 * Average progress rate of each batch over its lifetime under processor sharing:
 * mean of min(1, C / demand(t)), demand = sum of the cores the live batches ask for.
 */
export function contentionRates(runs: BatchRun[], cores: number, coresFor: (r: BatchRun) => number = (r) => coresOf(r.batch)): Map<BatchRun, number> {
  const ts = [...new Set(runs.flatMap((r) => [r.startMs, r.endMs]))].sort((a, b) => a - b);
  const acc = new Map<BatchRun, number>(runs.map((r) => [r, 0]));
  for (let i = 0; i + 1 < ts.length; i++) {
    const [a, b] = [ts[i], ts[i + 1]];
    const live = runs.filter((r) => r.startMs <= a && r.endMs >= b);
    const demand = live.reduce((n, r) => n + coresFor(r), 0);
    const rate = demand <= cores ? 1 : cores / demand;
    for (const r of live) acc.set(r, acc.get(r)! + rate * (b - a));
  }
  return new Map(runs.map((r) => [r, r.endMs > r.startMs ? acc.get(r)! / (r.endMs - r.startMs) : 1]));
}

/** What learning from a run needs: the executor's options, or the same for a recorded run (src/costmodel.ts). */
export interface LearnOptions {
  config: Config;
  history: History;
  variant: (suite: string) => string;
  /** the adapter's prior for the per-unit overhead b */
  perUnitPrior: (suite: string) => number;
  learn: boolean;
  learnAlone?: boolean;
  learnAloneShare?: boolean;
}

/**
 * Learning from a run's batches (and its CPU samples), after it ran. It also fills in the batches'
 * rate, unit rates, share alone, weight, cold, solo and interference. Recorded runs can be learned
 * again with it, in order, to rebuild a bench's history (src/costmodel.ts).
 */
export function learnFromRun(o: LearnOptions, results: BatchRun[], samples: CpuSample[], epochMs: number): void {
  const suites = new Map(o.config.suites.map((s) => [s.name, s]));
  const suiteOf = (b: Batch) => suites.get(b.suite)!;
  // Learn after the run, with durations normalised by contention: a batch that
  // shared the cores with others looks longer than it would alone, and
  // learning that as is makes every later estimate drift up.
  //
  // The correction is measured, per batch and per unit over the unit's own
  // time window: rate = s / s_alone, where s is the share of a CPU the batch's
  // threads and its part of the services' threads got (src/cpu.ts, Share), and
  // s_alone is the same share with nobody else around, learned per suite: from
  // the batches that ran alone start to end (a sequential run), which outrank
  // the rest; otherwise from the ticks of crowded runs in which the machine was
  // not oversubscribed. Those are few and fall where other batches start or end:
  // learned from them, vitest's was 0.84 (0.96 alone) and go's 0.94 (0.85),
  // which put crowded units off by 12% on the bench of 2026-12-08, whichever
  // rule decided that a tick was alone. A batch that ran alone still gets
  // s / s_alone, which is 1 at the k s_alone was learned at: at another k it
  // also waits for its own threads, and that belongs in its demand (w), which
  // the planner scales with k, not in its units' durations. Playwright at k=4
  // alone got 0.80 of the CPU it wanted, at k=2 0.90.
  //   - CPU-weighted across threads, because the threads doing a unit's work
  //     are the ones that run most; short-burst threads (vite's helpers, GC)
  //     wait a lot for the little they run and drag the plain share down.
  //   - weighted by time across sampler ticks, because the batch is slowed for
  //     as long as it waits: weighting ticks by CPU counts the ticks in which it
  //     got a CPU more and under-corrects crowded runs.
  //   - with the services, because a Playwright test waits for the renderer,
  //     and the renderer is slowed by the contention too.
  //   - relative to alone, because some suites wait for their own bursts with
  //     nobody else around (go: 0.84).
  //   - per unit, because the contention changes over a batch's life.
  // Checked against the same units run alone (the sequential runs) on the bench
  // of 2026-12-08 (probes/compare-corrections.ts). The model's uniform slowdown,
  // mean(min(1, C / demand(t))), learned units 5% too short and weights 9% too
  // high (19% and 19% at rates below 0.5): a thread blocked on I/O or on the
  // browser is not slowed by contention, the model slows everything. This gives
  // 0% and +1% (+2% and +4% below 0.5), and -3% and 0% (-1% and 0%) on a
  // second bench, where weighting ticks by CPU gave -1% and -5% (+4% and -11%).
  // The model's rate stays as the fallback where nothing was sampled (not Linux).
  //
  // A unit with its own window gets its CPU density's rate instead, where the
  // suite's density alone is known, unless its threads hardly waited (§73):
  //   rate_u = max(min(1, s_u), min(1, rho_u / rho_alone))
  // rho_u is the CPU of the batch's tree in the window (exact up to clock ticks,
  // with the processes that exited: src/cpu.ts, windowCpu) per busy-worker ms in
  // it, and rho_alone the same where nobody slowed the batch (the ticks within
  // its workers' spans in which its threads hardly waited: aloneDensityTicks). A
  // runner keeps its workers busy while some unit has not begun (workerSpans):
  // between two files vitest imports and collects the next, and its JSON
  // reporter's windows hold the tests only; counted by the windows, vitest's
  // crowded units were learned 15% long, by the spans 3% (§74). Those spans
  // once gave each unit to the free worker that finished last, and a worker
  // looked done while it imported the next file: vitest's units shorter than a
  // tick were learned 12% long in the ticks where such a span ended (§75). rho_alone is the suite's demand per
  // busy worker crowded where that stays at a core (a thread per worker, whose
  // share reads its progress: pytest, vitest; by the less crowded half of the
  // run's crowded ticks: crowded hard, vitest read 1.14 in a first run and was
  // learned 18% long there, §76), else the trend of the density
  // over the share at a share of 1 (src/history.ts, aloneDensity): from the
  // median of the ticks at 0.9, vitest read 0.85 where it was crowded all along
  // (0.98 alone) and was learned 25% long. A unit shorter than a tick reads the
  // density of the ticks it ran in, how crowded they were: by its share over
  // s_alone (0.67-0.84 learned from crowded runs, 0.95 alone), vitest's units
  // under 200ms (31 of 40) were learned 19% long. A unit does the same
  // work however crowded it ran, so its CPU stays and its time stretches: alone,
  // its time is its time crowded times rho_u / rho_alone. The share reads go
  // low: a go test binary's goroutine moves between the runtime's threads, and
  // the thread it left waits for a CPU with nothing to do, so the waits of
  // several threads count. Under 7 busy loops on 4 cores, p01's threads got
  // 0.47 of what they wanted, and p01 ran at 0.56 of its speed alone (0.57 from
  // the density). Within its own window go's share alone is 1.0 at k = 1, so
  // only s_alone from the batch's whole life (0.70-0.94 by state, with its
  // build) lifted it, by as much as it happened to be: crowded runs taught p01
  // 2.66s, 3.03s alone, and another state 11% too long. The share, as it is,
  // stays where it reads higher: a unit that waits for a timer or for I/O uses
  // less CPU than the suite's units do, and its density reads it slowed down
  // when its threads did not wait. A batch that ran alone keeps s / s_alone (1
  // at its k, as above). Against the units' times in sequential runs, over the
  // 112 learning runs of 14 states: go -2.2% (8.3% mean absolute) by the share
  // over s_alone, -17% by the share as it is, +0.6% (5.2%) like this; pytest
  // +9.3% (9.6%), +1.8% and +6.0% (6.4%); with the share over s_alone in the
  // max, go +2.6% (6.2%) and pytest +9.8%. Each tick's density over its share
  // in rho_alone made pytest +3.3% and go -2.5% (1.16 in one state).
  //
  // The same rate turns the busy time into the busy time alone, for the weight:
  //   w = CPU / (rate * busy)
  //   busy = residual + b * n * (1 - 1/k) + sum of the reported unit times
  // so that w * busy is the CPU the batch really used. The residual counts
  // the per-file overhead b once per file divided over the k workers (it is
  // wall time); the planner counts it as busy time on every worker, b * n,
  // so the difference is added back (b from the history). Without it vitest
  // learned 1.24 cores per busy worker instead of 1.03.
  const modelRates = contentionRates(results, o.config.cores, (r) => r.cpu?.demandCores ?? coresOf(r.batch));
  const solo = ranAlone(results);
  results.forEach((r, i) => {
    r.cold = isCold(r.cpu?.ioStallMs, r.endMs - r.startMs);
    if (solo[i]) r.solo = true;
  });
  // this run's share alone by variant: over the whole life of the batches that ran alone,
  // else over the uncontended ticks of the others
  const pooledSolo = new Map<string, Share>();
  const pooled = new Map<string, Share>();
  for (const r of results) {
    if (r.cold) continue;
    const v = o.variant(r.batch.suite);
    if (r.solo && r.cpu?.shareTicks) pooledSolo.set(v, addShare(pooledSolo.get(v) ?? ZERO_SHARE, r.cpu.shareTicks));
    else if (r.cpu?.aloneShareTicks) pooled.set(v, addShare(pooled.get(v) ?? ZERO_SHARE, r.cpu.aloneShareTicks));
  }
  const defined = (m: Map<string, Share>) => new Map([...m].flatMap(([v, p]) => { const x = shareOf(p, MIN_ALONE_SAMPLE_MS); return x === undefined ? [] : [[v, x] as const]; }));
  const runSolo = defined(pooledSolo);
  const runAlone = defined(pooled);
  // the workers' busy spans (run time, ms) by batch, from the units' windows, and the suites' density alone in this run
  const windowsOf = new Map(results.map((r) => [r, workerSpans(r.units.flatMap((u): [number, number][] => (u.startedAt === undefined ? [] : [[u.startedAt - epochMs, u.startedAt - epochMs + u.ms]])))]));
  const pooledDensity = new Map<string, [number, number, number][]>();
  const pooledCrowded = new Map<string, [number, number, number][]>();
  for (const r of results) {
    const w = windowsOf.get(r)!;
    if (r.cold || !w.length) continue;
    const v = o.variant(r.batch.suite);
    pooledDensity.set(v, [...(pooledDensity.get(v) ?? []), ...aloneDensityTicks(samples, r.batch.id, w)]);
    // the demand is that of a batch crowded by others: a batch alone that crowds itself (vitest at k=4
    // and 5 on 4 cores) read 1.2 per busy worker, as go does (§74); the planner counts that by f(n)
    if (!r.solo) pooledCrowded.set(v, [...(pooledCrowded.get(v) ?? []), ...crowdedTicks(samples, r.batch.id, w)]);
  }

  for (const r of results) {
    r.modelRate = modelRates.get(r)!;
    const v = o.variant(r.batch.suite);
    const alone = o.history.aloneShare(v, true) ?? runSolo.get(v) ?? o.history.aloneShare(v) ?? runAlone.get(v) ?? 1;
    const share = r.cpu?.shareTicks ? shareOf(r.cpu.shareTicks) : undefined;
    const rate = share !== undefined ? Math.min(1, share / alone) : r.modelRate;
    r.rate = rate;
    r.aloneShare = share !== undefined ? alone : undefined;
    const density = o.history.aloneDensity(v, pooledDensity.get(v), pooledCrowded.get(v));
    r.unitRates = r.units.map((u) => {
      if (share === undefined || u.startedAt === undefined) return rate;
      const t0u = u.startedAt - epochMs;
      const su = shareOf(windowShare(samples, r.batch.id, t0u, t0u + u.ms), MIN_UNIT_SAMPLE_MS);
      const byShare = su !== undefined ? Math.min(1, su / alone) : rate;
      // a unit shorter than a tick reads the density of the ticks it ran in: how crowded they were
      const cpu = density !== undefined ? windowCpu(samples, r.batch.id, t0u, t0u + u.ms) : undefined;
      const busy = busyIn(windowsOf.get(r)!, t0u, t0u + u.ms);
      if (cpu === undefined || !(busy > 0)) return byShare;
      // the share, as it is, only says whether the unit was slowed at all; alone, the batch keeps its rate at its k
      const raw = Math.min(1, su ?? share);
      return Math.max(raw, Math.min(1, cpu / busy / density!), r.solo ? byShare : 0);
    });
    const s = suiteOf(r.batch);
    const b = o.history.data.overhead[v]?.b ?? o.perUnitPrior(s.name);
    const k = r.batch.workers;
    const busyMs = Math.max(0, r.residualMs) + b * r.units.length * (1 - 1 / k) + r.units.reduce((a, u) => a + u.ms, 0);
    if (r.cpu?.cpuMs !== undefined && busyMs > 0) r.cpu.weight = (r.cpu.cpuMs + r.cpu.serviceCpuMs) / (rate * busyMs);
  }
  // the rate of a batch alone at its k, for the planner (src/history.ts): measured, warm, a second or more
  if (o.learn || o.learnAlone)
    for (const r of results)
      if (r.solo && !r.cold && r.aloneShare !== undefined && r.endMs - r.startMs >= 1000) o.history.observeSelfRate(o.variant(r.batch.suite), r.batch.workers, r.rate!);
  if ((o.learn || o.learnAlone) && o.learnAloneShare !== false) {
    for (const [v, share] of runSolo) o.history.observeAloneShare(v, share, true);
    for (const [v, share] of runAlone) if (!runSolo.has(v)) o.history.observeAloneShare(v, share);
    for (const [v, ticks] of pooledDensity) o.history.observeAloneDensity(v, ticks);
    for (const [v, ticks] of pooledCrowded) o.history.observeCrowdedDemand(v, ticks);
  }
  if (o.learn) {
    // the memory a held batch takes, the most of this run's (the executor holds as many as it has room for)
    const rss = new Map<string, number>();
    for (const r of results) if (r.heldRssMb !== undefined && r.heldRssMb > 0) rss.set(o.variant(r.batch.suite), Math.max(rss.get(o.variant(r.batch.suite)) ?? 0, r.heldRssMb));
    for (const [v, mb] of rss) o.history.observeHeldRss(v, mb);
    // and the most one took as it ran, per worker (what those running are to take when others are held)
    const peak = new Map<string, number>();
    for (const r of results) if (r.cpu?.peakRssMb) peak.set(o.variant(r.batch.suite), Math.max(peak.get(o.variant(r.batch.suite)) ?? 0, r.cpu.peakRssMb / Math.max(1, r.batch.workers)));
    for (const [v, mb] of peak) o.history.observeRunRss(v, mb);
    const ns = results.map((_, i) => concurrentWorkers(results, i));
    // The delay of crowded batches beyond the correction, against the units' solo durations, by
    // the suites they share a service with (src/history.ts). Warm batches that shared the machine.
    const beside = results.map((r) => besideShares(results, r, partnersOf(o.config, r.batch.suite)));
    // and the workers of every other suite beside it, for cost models that use them (src/costmodel.ts)
    const besideW = results.map((r) => besideWorkers(results, r, o.config.suites.map((s) => s.name).filter((t) => t !== r.batch.suite)));
    results.forEach((r, i) => {
      if (r.solo || r.cold || r.rate! < MIN_RATE_FOR_WEIGHT) return;
      const rho = o.history.soloRatio(r.batch.suite, ns[i], r.units.map((u, j) => ({ path: u.path, ms: u.ms * r.unitRates![j], failed: !u.ok })));
      if (rho !== undefined) o.history.observeInterference(r.batch.suite, beside[i], rho, besideW[i]);
    });
    // Units by suite and n, the suite's workers running at once, pooled over the run's batches: the
    // stretch f(n) is learned per run (src/history.ts). A cold batch (stalled on the disk) fills
    // gaps in the history but does not overwrite warm values. Crowded units are divided by the
    // interference, so that the delay stays out of their durations.
    const byN = new Map<string, { suite: string; n: number; cold: boolean; solo: boolean; units: { path: string; ms: number; failed: boolean; stretch: boolean }[] }>();
    results.forEach((r, i) => {
      const n = ns[i];
      const key = `${r.batch.suite}\0${n}\0${!!r.cold}\0${!!r.solo}`;
      const grp = byN.get(key) ?? { suite: r.batch.suite, n, cold: !!r.cold, solo: !!r.solo, units: [] };
      byN.set(key, grp);
      const stretch = r.rate! >= MIN_RATE_FOR_STRETCH;
      const c = r.solo ? 1 : o.history.interferenceAt(r.batch.suite, beside[i], besideW[i]);
      r.interference = c;
      r.units.forEach((u, j) => grp.units.push({ path: u.path, ms: (u.ms * r.unitRates![j]) / c, failed: !u.ok, stretch }));
    });
    for (const grp of byN.values()) if (grp.units.length) o.history.observeUnits(grp.suite, grp.n, grp.units, grp.cold, grp.solo);
    for (const r of results) {
      if (r.units.length === 0) continue;
      const s = suiteOf(r.batch);
      // its start-up from its turn: what the adapter prepared before its process started counts too
      // (not slowed by the crowding: it is ppr's own work, in the lost cores)
      o.history.observeOverhead(o.variant(s.name), r.residualMs * r.rate! + (r.launchMs ?? 0), r.batch.units.length, r.batch.workers, o.perUnitPrior(s.name), r.cold);
    }
    // The weight the planner uses is what makes its CPU of a batch, w * (O + sum of the units at n,
    // the suite's workers at once), the CPU the batch used (with its part of the services). The
    // CPU is the same however crowded the batch was (it does the same work); the busy time is
    // not, and what the contention correction leaves of the crowding in O and the units' times
    // (a runner whose coordinating thread waits: its workers sleep and their share shows no
    // wait) went into a weight learned against the busy time once more and came out of it again
    // in the planner, which then had too little CPU in the run (vitest 0.80 where its CPU over its
    // estimated work was 0.88; the run's 33.7 core-s against 37.5).
    const est = o.history.estimates(o.config, o.variant, o.perUnitPrior);
    results.forEach((r, i) => {
      if (r.units.length === 0) return;
      const s = suiteOf(r.batch);
      // A batch of under a second is mostly start-up; its weight says little about the suite.
      // A cold batch waited for the disk, which looks like a worker that waits (w < 1): after a
      // reboot one cold run taught go 0.61 and vitest 0.76, the planner then put 6 go workers on
      // 4 cores, every later run was too contended to correct it, and it stuck.
      // The weight has a sound prior (1), so cold batches do not teach it at all.
      if (r.cpu?.cpuMs === undefined || r.cold || r.endMs - r.startMs < 1000 || r.rate! < MIN_RATE_FOR_WEIGHT) return;
      const work = est.overheadMs(s.name) + r.batch.units.reduce((a, u) => a + est.unitMs(u, Math.max(r.batch.workers, ns[i])), 0);
      if (work > 0) o.history.observeWeight(o.variant(s.name), (r.cpu.cpuMs + r.cpu.serviceCpuMs) / work);
    });
    // The cores the tests did not get while they wanted more than all of them (src/cpu.ts):
    // steal and ppr itself, over a second or more of such ticks
    let satMs = 0;
    let lostMs = 0;
    for (let i = 1; i < samples.length; i++) {
      const x = samples[i];
      if (!x.saturated || x.lost === undefined) continue;
      const dt = x.t - samples[i - 1].t;
      satMs += dt;
      lostMs += x.lost * dt;
    }
    if (satMs >= 1000) o.history.observeLostCores(lostMs / satMs, availableParallelism());
  }

}

/**
 * The retry after an attempt of batch b: its failed tests that pick takes (default all; not one that
 * is excused: a quarantined test is not retried unless watched), grouped by unit, in a new batch; a
 * unit whole whose own failure is one of them (a file that does not load: node names it by the
 * file's path, §97); the whole batch when it failed without a failed test (if crashes are retried),
 * or with one that belongs to no unit of it; none when nothing is left to run.
 */
export function retryOf(b: Batch, last: BatchRun, attempt: number, pick: (c: TestCase) => boolean = () => true, crashes = true): Batch | undefined {
  const failed = (last.cases ?? []).filter((c) => c.status === 'failed' && pick(c));
  const crashed = (last.code !== 0 || !!last.error) && !(last.cases ?? []).some((c) => c.status === 'failed');
  const id = `${b.id}.retry${attempt}`;
  if (crashed) return crashes ? { ...b, id, units: last.batch.units } : undefined;
  if (!failed.length) return undefined;
  const paths = b.units.map((u) => u.path);
  const tests = new Map<string, Map<string, string[]>>();
  const whole = new Set<string>();
  for (const c of failed) {
    const named = c.name.length === 1 ? unitOfCase(c.name[0], paths) : undefined;
    const u = unitOfCase(c.file, paths) ?? (c.file === undefined ? named : undefined);
    if (u === undefined) return { ...b, id, units: last.batch.units };
    if (named === u) whole.add(u);
    const m = tests.get(u) ?? new Map<string, string[]>();
    m.set(c.name.join('\u0000'), c.name);
    tests.set(u, m);
  }
  const units = [...tests].map(([path, m]) => (whole.has(path) ? { suite: b.suite, path } : { suite: b.suite, path, tests: [...m.values()] }));
  const est = b.estMs * (units.length / Math.max(1, b.units.length));
  return { ...b, id, units, workers: Math.max(1, Math.min(b.workers, failed.length)), estMs: est, cores: undefined };
}

/** Every attempt of a batch, the planned one first. */
export const attemptsOf = (r: BatchRun): BatchRun[] => [r, ...(r.retries ?? [])];

/**
 * A run passes when no test failed for good (a flaky one passed on a retry; an exonerated one is
 * excused) and every batch's last attempt ran its tests to the end (a crash with no failed test fails
 * it), but a batch the run itself stopped (--bail, --budget): its tests that ended are what it says.
 */
export function runOk(results: BatchRun[], triage?: Triage): boolean {
  for (const r of results) {
    const all = attemptsOf(r);
    const last = all[all.length - 1];
    const failedCases = (last.cases ?? []).filter((c) => c.status === 'failed');
    // (a batch the run stopped: its tests that ended are what it says, --bail's failure or --budget's end the rest)
    if (!last.stopped && last.error && !failedCases.length) return false;
    if (!last.stopped && last.code !== 0 && !failedCases.length) return false;
    const vs = verdictsOf(all.flatMap((a) => a.cases ?? []), triage);
    if (vs.some((v) => v.verdict === 'failed')) return false;
  }
  return true;
}
