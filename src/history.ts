// Duration history. Like CTest's COST: a weighted average of past runs, with
// priors for things never seen.
//
// Runner overhead is split into two parts, fitted by least squares on the
// residual R = batch wall time - LPT_k(reported unit times):
//   R ~ a + b * (n / k)
//   a: per invocation (process start, config load, worker spawn, browser launch)
//   b: per unit (fork + module graph import per file, test binary link per Go package)
// b is what vitest-pool-fastforks attacks; a is what a shared driver attacks.
// Overhead is keyed by suite "variant" (e.g. shared vs own browser) because it depends on it.
//
// A unit's duration depends on how many of its suite's workers run at once (n):
// on the sweep of 2026-12-08 (probes/sweep-k.ts) e2e's units took 1.10x,
// 1.34x and 1.51x as long at k = 2, 3, 4 as at k = 1, alone, after the
// contention correction (1.12x, 1.46x, 1.80x before it). The correction takes
// out the time spent waiting for a CPU; what is left is more work per unit
// (e2e used 8.3s of CPU at k = 1, 11.2s at k = 4) and waiting for something
// else. It is the same with the workers in separate invocations: of e2e split
// in 3 batches of k = 1 run side by side, the two that started later took
// 1.06-1.48x (5 of 6 over 1.24; 1.5-1.9 other e2e workers on average) at rates
// near 0.9, and e2e took 0.87-0.94x next to 2 Playwright workers. So the history keeps, per suite, the stretch f(n): a unit's
// duration with n of the suite's workers running over its duration at the
// anchor n, the first n the suite was seen at (f = 1 there). One batch alone
// has n = k. Unit durations are stored at the anchor (observed / f(n)), and a
// run at a new n teaches f(n) as the median over its units of observed /
// stored. The planner asks for unitMs(u, k) = stored * f(k), and its
// simulation slows a batch by f(n) / f(k) while n > k; f is interpolated
// linearly between the n seen, flat beyond them (the old assumption: no
// change).
//
// Learned from crowded runs, f is off by up to 0.24 (e2e f(1) 0.73, 0.91
// alone), and the error goes into the stored durations too: the units seen
// at that n are divided by it. So, as for the share alone, an f(n) learned
// from batches that ran alone outranks one from crowded runs: a crowded
// observation fills a gap but never overwrites a solo value, and the first
// solo one replaces crowded ones. The calibration (`calibrate`) runs every
// suite alone at each k to get them.
//
// Crowded runs leave a delay that the contention correction does not see. It
// divides a unit's time by the rate r = s / s_alone, the share of a CPU the
// batch got relative to alone, as if the unit were slowed by waiting for a CPU
// only. Learned into the stored durations, the rest made them 15% (vitest) and
// 26% (playwright) longer than alone on the bench of 2026-12-08, which put the
// estimate of a run alone (sequential) 8% over. So the units keep a second
// duration, solo, learned from batches that ran alone only (the calibration),
// and each crowded batch gives rho = (the sum of its units' corrected times)
// / (the sum of solo * f(n)). Summed, not the median: pytest's median was 0.54
// at rate 0.55, its sum 1.01 (most of its units hardly slow down, the long ones
// do, and pytest gives no start times, so all get the batch's rate).
//
// Against the CPU rate, rho was flat (bench of 2026-12-08, results/*-crowd-v1,
// probes/crowd-residual.py): fitted as ln rho = (1 - g) ln r, g was
// 0.94-1.09 for every suite but playwright (1.22). Playwright's units often took
// 1.1-1.5x as long while e2e ran beside it, whatever the rate: the two share the
// browser, and wait for each other in it (vitest, pytest and go beside it: 1.00).
// So the delay is kept per pair of suites that share a service: c(S, T), how
// much longer S's units take while a batch of T runs beside S's batch, fitted
// over the last MAX_OBS crowded batches of S as
//   ln rho = sum over T of x_T ln c(S, T)
// (x_T: the share of the batch's life during which T ran; least squares, c >= 1).
// Only suites that share a service, because with a few learning runs a
// coefficient for every pair overfits: fitted on the 3 learning runs of the
// bench, a coefficient per pair predicted the other runs worse than none for e2e and go
// (rmse 0.18 and 0.22 against 0.09 and 0.03), while the bench's 134 crowded
// batches gave every pair but playwright beside e2e (1.22) a c of 1.00-1.09.
// The stored durations go on learning from every run, divided by
// prod c(S, T)^x_T, so they follow the code; the solo durations only set c.
// The planner's simulation slows a batch's units by c(S, T) while T runs beside
// it. A pair seen beside each other for less than one batch's life in all
// (MIN_PRESENCE) has c = 1.
//
// A batch alone at a k above its runner's default waits for its own threads
// more than at the default: the contention correction divides by the share
// alone at the default k, so its rate is below 1 even alone (e2e at k=4 0.83-
// 0.84, k=3 0.90-0.93; playwright at k=4 0.88-0.89, on the benches of
// 2026-12-08), and that wait is taken out of its units. The planner used to
// put it back only when the batch asked for more cores than there are, which
// it rarely did, so e2e at k=4 alone took 1.17-1.23x its simulated time. So the
// history keeps that rate per variant and k (selfRates, an EWMA over warm
// batches that ran alone, from the calibration), interpolated between the k
// seen like f, 1 where none. The simulation slows a suite by it at n, its
// workers running at once, like f: two e2e batches of k=2 side by side at the
// end of a rigid plan took 1.37-1.47x their simulated time with the rate taken
// at their own k (1.00).
//
// Observations made while the machine was stalled on the disk ("cold": the
// first run after a boot reads every runner and toolchain from disk) are
// outranked by warm ones: a cold observation fills a gap but never overwrites
// a warm value, and the first warm observation replaces cold ones. Without
// this, one cold run after a reboot taught go 0.49s of overhead per package
// instead of about 0.15s, kept in the fit for the next 30 runs. A machine that
// is always cold (a fresh CI runner every time) still learns, from cold runs.
//
// A unit's stored duration is its passing time: an observation in which it failed does not move it
// once it has passed (on the bookshop, three e2e tests that timed out at 30s taught cart.spec.ts
// 104s, and the plans after it expected e2e to take 53s, 28s, 20s, 12s while it took 4s). What its
// failing tests took is learned apart, per unit and per suite (observeCases: every attempt's
// failed cases), and so is how many tests it has and what share of them failed when it ran whole
// and failed. The planner's failing case (failCase) takes that share of a broken unit's tests
// failing (the unit's, else its suite's, else FAIL_SHARE_PRIOR), each as long as the unit's failing
// tests took, shrunk toward the suite's per-test timeout (testTimeoutMs) by FAIL_PRIOR_WEIGHT
// failing tests: a test that failed in 5s once may wait 30s for what never comes the next time
// (c19 of the bookshop).
//
// Units also fail together: a change that breaks a contract takes down every end-to-end file that
// goes through it. How much, beyond their risks, is one number rho (observeCoFailure), the weight of
// "one break takes them down together" against "each fails on its own" in the planner's failing
// cases (src/planner.ts, expectedEndMs). Under that mixture, when u fails, another unit v fails with
//
//   P(v | u) = rho min(1, p_v / p_u) + (1 - rho) p_v
//
// so every run in which risky units failed gives, for each failed u and each other risky v,
// 1(v failed) - p_v against rho (min(1, p_v / p_u) - p_v). rho is the ratio of their sums, each
// decayed by CO_FAIL_DECAY per run, with CO_FAIL_WEIGHT of CO_FAIL_PRIOR in it, clipped to [0, 1].
// A run in which nothing failed says nothing of it (it says the risks were high, not how failures
// go together).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AdapterName, Config, Estimates, Unit } from './model.ts';
import { unitId } from './model.ts';
import { ALONE_TICK_SHARES } from './cpu.ts';

interface Stat {
  /** the passing time (failing times only while it has never passed) */
  ms: number;
  n: number;
  fails: number;
  /** observations in which it passed (n - fails in a history from before they were counted) */
  passes?: number;
  /** a failing test of the unit: its time (an EWMA over runs of their mean), and how many were seen (every attempt) */
  failTestMs?: number;
  failTests?: number;
  /** its number of tests, when it last ran whole */
  tests?: number;
  /** the share of its tests that failed when it ran whole and failed (an EWMA over those runs) */
  failShare?: number;
  /** learned from cold observations only */
  cold?: boolean;
  /** at the anchor, like ms, but learned from warm batches that ran alone only: the reference the interference is measured against */
  solo?: number;
}

interface Interference {
  /**
   * crowded batches of the suite: x, the share of the batch's life during which each suite it
   * shares a service with ran beside it, and rho, its units' corrected time over solo * f(n)
   */
  obs: { x: Record<string, number>; rho: number }[];
  /** by suite beside it: how much longer the suite's units take while it runs, fitted on obs */
  c: Record<string, number>;
}

interface Factor {
  f: number;
  n: number;
  /** learned from cold observations only */
  cold?: boolean;
  /** learned from batches that ran alone, start to end */
  solo?: boolean;
}

interface OverheadStat {
  obs: { x: number; r: number; cold?: boolean }[];
  a: number;
  b: number;
}

export interface HistoryData {
  units: Record<string, Stat>;
  overhead: Record<string, OverheadStat>;
  services: Record<string, Stat>;
  /** cores per busy worker, by suite variant (see src/cpu.ts) */
  weights?: Record<string, { w: number; n: number }>;
  /**
   * The machine: the cores the tests did not get while they wanted all of them (the hypervisor's
   * steal and ppr's own CPU, src/cpu.ts), and the cores it had (src/executor.ts, learnFromRun).
   */
  machine?: { lostCores: number; cpus: number; n: number };
  /**
   * share of a CPU a suite's threads got (src/cpu.ts, Share) with nobody else
   * around, by variant (below 1 when its own threads outnumber the cores in
   * bursts, as go's test binaries do). The contention correction divides by it.
   * solo: learned from batches that ran alone, start to end (a sequential
   * run); otherwise from the ticks of a crowded run in which the machine was
   * not oversubscribed, which are few and fall where other batches start or
   * end (vitest 0.84 from those, 0.96 alone).
   */
  aloneShares?: Record<string, { s: number; n: number; solo?: boolean }>;
  /**
   * CPU per busy worker of a suite's units with nobody else slowing them, by variant: the CPU of
   * the batch's tree over the busy-worker time, the workers busy while some unit has not begun
   * (src/cpu.ts, workerSpans), in the ticks in which its threads hardly waited
   * (aloneDensityTicks). A unit's CPU is the same however crowded it ran, so its time alone is its
   * time crowded times its density over this. Alone, by the spans: go 0.97-1.00, pytest 1.00,
   * vitest 0.97-1.02 at k = 2, 3, 4. The runs' ticks, as [density, busy-worker ms, the threads'
   * share], the last DENSITY_TICKS of them (busy: 'tail'; those counted by the units' windows
   * alone, before §74, and by the workers' chained spans, before §75, are dropped).
   *
   * The lower the share, the lower the density, and how much depends on the suite (§74): pytest's
   * and vitest's fall with the share (their density over their share is 0.97-1.00 at every share
   * from 0.8 up: the share reads their progress), go's stay at 0.95-1.00 down to 0.8 (its idle
   * threads wait for a CPU while the goroutine runs on another, so its share reads low). The median
   * of the ticks at 0.9 read pytest 0.935-0.975 and, where vitest was crowded all along, vitest 0.85
   * (0.98 alone). So the density alone is the trend between the ticks at 0.9 and those at 0.8 to
   * 0.9, at a share of 1 (aloneDensity). A suite crowded all along has no ticks at 0.9, and its ticks
   * at 0.8 to 0.9 cannot tell the two apart; its demand per busy worker crowded can (demand:
   * observeCrowdedDemand, from batches beside others): it stays at a core where each worker runs one
   * thread (pytest 0.98-1.00, vitest 1.00-1.04 by state), and there it is the density alone; go's is
   * 1.14-1.22. vitest alone at k=4 and 5 on 4 cores read 1.2 in the few ticks it crowded itself (4.7s).
   * Crowded hard, vitest's reads more than a core too: at a share of 0.3 to 0.6, 1.14 in the first
   * run of each state and 1.01 in the others (where its short files run beside the others), so the
   * demand is that of the less crowded half of a run's crowded ticks (demandOf, §76).
   * go gets ticks at 0.9 where it runs at most one package per core (0.1-1.9s a run) and hardly any
   * where 6 packages share 4 cores (0.06s in 8 runs; 1.9s at 0.8). A tick in which the next
   * package's link ran and exited reads more CPU than the threads ran (412 against 304ms): such
   * ticks pooled made go's 1.07, their median 1.00 (§73).
   */
  aloneDensities?: Record<string, { ticks: [number, number, number][]; n: number; busy?: 'spans' | 'tail'; demand?: { w: number; n: number; of?: 'calm' } }>;
  /** unit duration with n of the suite's workers running over that at the anchor n, by suite (see the top of the file) */
  stretch?: Record<string, { anchor: number; f: Record<string, Factor> }>;
  /** progress rate (s / s_alone) of warm batches that ran alone, by variant and k: below 1 where their own threads wait for each other more than at the default k */
  selfRates?: Record<string, Record<string, { r: number; n: number }>>;
  /** the delay a suite's units get from the suites it shares a service with (see the top of the file) */
  interference?: Record<string, Interference>;
  /** a failing test of the suite: its time (an EWMA over runs of their mean), and how many were seen */
  failTests?: Record<string, { ms: number; n: number }>;
  /** the share of a failing unit's tests that failed, by suite (an EWMA over runs of their mean) */
  failShares?: Record<string, number>;
  /** how units fail together beyond their risks: the sums of rho's estimate (see the top of the file) */
  coFail?: { num: number; den: number };
  /** the memory (MB) a batch held until its turn takes (src/executor.ts), by variant: the most of a run's, an EWMA over runs */
  heldRss?: Record<string, { mb: number; n: number }>;
  /** the most memory (MB) a batch of the variant took while it ran, per worker (the executor counts it for those that run when it holds others) */
  runRss?: Record<string, { mb: number; n: number }>;
}

const ALPHA = 0.5; // weight of the newest observation
// The ticks that ran as if alone, for a suite's density alone (aloneDensities): at least this much
// busy-worker time over the runs, and the last this many ticks kept.
const MIN_DENSITY_SAMPLE_MS = 500;
// and in each half (ALONE_TICK_SHARES: from 0.9, from 0.8 to 0.9) for the trend between them; with less
// in one, the density is the other's median. The median of a few ticks can be one in which the next
// package's link ran: from 416 ms at 0.9 in its first run, go read 1.37, and learned 20% short for 5 runs.
const MIN_DENSITY_HALF_MS = 500;
const DENSITY_TICKS = 300;
// how the ticks' busy time was counted: by the workers busy while some unit had not begun (src/cpu.ts, workerSpans)
const BUSY = 'tail' as const;
// A suite's crowded demand per busy worker at or under this: a thread per worker. By the less crowded
// half of a run's crowded ticks (demandOf), the first runs of the states read pytest 0.96-1.02,
// vitest 0.95-1.06 and go 1.09-1.18, and all their runs vitest up to 1.10 (p90 1.05), go from 1.01
// (p10 1.10), learned as an EWMA; this is between the first runs' (§76: at 1.05, a first run of
// vitest that read 1.056 was taken for go's and learned 10% long). By all the crowded ticks,
// vitest's first runs read up to 1.14, past 1.08 in 3 of 13 (§75).
const ONE_THREAD_DEMAND = 1.07;
// which crowded ticks the demand was learned from: the less crowded half of each run's (demandOf);
// the demand learned from all of them (§74, §75) is dropped
const DEMAND = 'calm' as const;
/** the median of [value, weight] pairs, weighted */
const weightedMedian = (xs: [number, number][]): number => {
  const sorted = [...xs].sort((a, b) => a[0] - b[0]);
  const total = sorted.reduce((n, [, w]) => n + w, 0);
  let acc = 0;
  for (const [x, w] of sorted) if ((acc += w) >= total / 2) return x;
  return sorted.at(-1)![0];
};
const round3 = (x: number) => Math.round(x * 1000) / 1000;
/**
 * a run's demand per busy worker crowded (density over share; the median, weighted by busy time), from
 * MIN_DENSITY_SAMPLE_MS: that of its less crowded ticks, from the highest share down to half their busy
 * time (and MIN_DENSITY_SAMPLE_MS). Crowded hard, a thread per worker can read more than a core: in the
 * first runs, vitest's ticks at a share of 0.3 to 0.6 read 1.14 and those at 0.6 to 0.8 1.00, and all
 * of them 1.14 in one, where go's read 1.09-1.18 (§76).
 */
const demandOf = (ticks: [number, number, number][]): number | undefined => {
  const xs = ticks.filter(([c, b, sh]) => b > 0 && sh > 0 && c >= 0 && Number.isFinite(c)).sort((x, y) => y[2] - x[2]);
  const total = xs.reduce((n, [, b]) => n + b, 0);
  if (!(total >= MIN_DENSITY_SAMPLE_MS)) return undefined;
  const calm: [number, number][] = [];
  let acc = 0;
  for (const [c, b, sh] of xs) {
    calm.push([c / b / sh, b]);
    if ((acc += b) >= Math.max(MIN_DENSITY_SAMPLE_MS, total / 2)) break;
  }
  return weightedMedian(calm);
};
/** [CPU, busy, share] ticks as [density, busy, share], rounded for the state file */
const densityTicks = (ticks: [number, number, number][]): [number, number, number][] =>
  ticks.flatMap(([c, b, sh]): [number, number, number][] => (b > 0 && c >= 0 && Number.isFinite(c) ? [[round3(c / b), Math.round(b), round3(sh)]] : []));
/** failing tests' worth of the per-test timeout in a unit's failing test time (see the top of the file) */
export const FAIL_PRIOR_WEIGHT = 1;
/** the share of a failing unit's tests that fail, before any is seen */
export const FAIL_SHARE_PRIOR = 0.5;
/** rho before any run in which risky units failed, its weight (in the estimate's denominator), and the decay of the sums per run (see the top of the file) */
export const CO_FAIL_PRIOR = 0.5;
export const CO_FAIL_WEIGHT = 1;
export const CO_FAIL_DECAY = 0.8;
const MAX_OBS = 30;
// sum of x^2 over an interference fit's observations below which a pair says nothing: one batch beside the other for its whole life
const MIN_PRESENCE = 1;
const MAX_INTERFERENCE = 3;

const median = (xs: number[]) => {
  const ys = [...xs].sort((a, b) => a - b);
  const m = ys.length >> 1;
  return ys.length % 2 ? ys[m] : (ys[m - 1] + ys[m]) / 2;
};

// Priors, used until a run has been observed.
const OVERHEAD_PRIOR: Record<AdapterName, number> = { vitest: 1500, playwright: 2000, e2e: 2500, pytest: 400, go: 1500, cargo: 500, command: 1000 };
const UNIT_PRIOR = 500;
const SERVICE_PRIOR: Record<string, number> = { browser: 800, static: 50, command: 1000 };

/** How much the prior slope weighs in fitOverhead: as much as this many batches at x = 0 and 2 x̄. */
export const OVERHEAD_SLOPE_PRIOR_WEIGHT = 2;

/**
 * r = a + b x with a, b >= 0, through the observations' mean, the slope shrunk toward the
 * adapter's prior (bPrior): b = (Sxr + λ bPrior) / (Sxx + λ), λ = OVERHEAD_SLOPE_PRIOR_WEIGHT x̄².
 * The mean is what the runs determine; how it splits into a per-invocation a and a per-unit b is
 * not, unless the runs had very different x. Fitted by least squares alone, vitest's split went
 * from a = 0, b = 209 ms on one bench to a = 3.07 s, b = 0 on another (x of 6 to 20 units a
 * worker), and the small shards (3 units a worker) planned five vitest invocations as if they
 * cost 0.6 s each, where they took 1.3 to 1.9 s (§72). A slope that makes a < 0 goes through the
 * origin and the mean instead.
 */
export function fitOverhead(obs: { x: number; r: number }[], bPrior: number): { a: number; b: number } {
  const n = obs.length;
  const mx = obs.reduce((s, o) => s + o.x, 0) / n;
  const mr = obs.reduce((s, o) => s + o.r, 0) / n;
  const sxx = obs.reduce((s, o) => s + (o.x - mx) ** 2, 0);
  const sxr = obs.reduce((s, o) => s + (o.x - mx) * (o.r - mr), 0);
  const lambda = OVERHEAD_SLOPE_PRIOR_WEIGHT * mx * mx;
  let b = sxx + lambda > 1e-9 ? (sxr + lambda * bPrior) / (sxx + lambda) : bPrior;
  b = Math.max(0, b);
  let a = mr - b * mx;
  if (a < 0) {
    a = 0;
    b = mx > 0 ? mr / mx : 0;
  }
  return { a, b };
}

/**
 * c in ln rho = sum over T of x_T ln c_T, least squares with every ln c_T >= 0 (active set: drop
 * the most negative, refit); a T seen for less than MIN_PRESENCE in all is left out (c = 1).
 */
export function fitInterference(obs: { x: Record<string, number>; rho: number }[]): Record<string, number> {
  const keys = [...new Set(obs.flatMap((o) => Object.keys(o.x)))].filter((t) => obs.reduce((a, o) => a + (o.x[t] ?? 0) ** 2, 0) >= MIN_PRESENCE);
  let act = [...keys];
  const y = obs.map((o) => Math.log(o.rho));
  for (;;) {
    const a = solveLeastSquares(obs.map((o) => act.map((t) => o.x[t] ?? 0)), y);
    const neg = act.map((t, i) => [t, a[i]] as const).filter(([, v]) => v < 0);
    if (!neg.length) return Object.fromEntries(keys.map((t) => [t, act.includes(t) ? Math.min(MAX_INTERFERENCE, Math.exp(a[act.indexOf(t)])) : 1]));
    const worst = neg.reduce((m, v) => (v[1] < m[1] ? v : m))[0];
    act = act.filter((t) => t !== worst);
  }
}

/** Normal equations, Gaussian elimination with partial pivoting; a singular column gets 0. */
function solveLeastSquares(X: number[][], y: number[]): number[] {
  const m = X[0]?.length ?? 0;
  const A = Array.from({ length: m }, (_, i) => [...Array.from({ length: m }, (_, j) => X.reduce((a, r) => a + r[i] * r[j], 0)), X.reduce((a, r, k) => a + r[i] * y[k], 0)]);
  for (let c = 0; c < m; c++) {
    const p = A.reduce((best, r, i) => (i >= c && Math.abs(r[c]) > Math.abs(A[best][c]) ? i : best), c);
    [A[c], A[p]] = [A[p], A[c]];
    if (Math.abs(A[c][c]) < 1e-12) continue;
    for (let r = 0; r < m; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k <= m; k++) A[r][k] -= f * A[c][k];
    }
  }
  return A.map((r, i) => (Math.abs(r[i]) < 1e-12 ? 0 : r[m] / r[i]));
}

/**
 * f(n) as a suite's units can stretch: 1 at the anchor, no shorter with more of its workers at once
 * and no longer with fewer. What a crowded run teaches at one n carries what the contention
 * correction leaves of the crowding; learned as is, vitest's units at 3 workers took 1.35 times
 * those at 4 and the planner put 4 workers where 3 ran faster, and the plan's estimate was the
 * lower for it (§72). The fit is the least-squares non-decreasing one (pool adjacent violators),
 * each point weighted by its observations and the anchor fixed at 1: a point out of order is
 * averaged with its neighbours, not carried to every n past it.
 */
export function monotone(anchor: number, points: (readonly [number, number, number?])[]): [number, number][] {
  const pts = [[anchor, 1, Infinity] as const, ...points.filter(([x]) => x !== anchor).map(([x, f, w]) => [x, f, Math.max(1, w ?? 1)] as const)].sort((a, b) => a[0] - b[0]);
  // blocks of pooled points: their mean, weight and how many points they hold
  const blocks: { f: number; w: number; n: number }[] = [];
  for (const [, f, w] of pts) {
    blocks.push({ f, w, n: 1 });
    while (blocks.length > 1 && blocks[blocks.length - 2].f > blocks[blocks.length - 1].f) {
      const b = blocks.pop()!;
      const a = blocks.pop()!;
      const w2 = a.w + b.w;
      // the anchor's infinite weight keeps the block at 1
      blocks.push({ f: !Number.isFinite(w2) ? (Number.isFinite(a.w) ? b.f : a.f) : (a.f * a.w + b.f * b.w) / w2, w: w2, n: a.n + b.n });
    }
  }
  const out: [number, number][] = [];
  let i = 0;
  for (const b of blocks) for (let j = 0; j < b.n; j++) out.push([pts[i++][0], b.f]);
  return out;
}

/** Linear between the points, flat beyond them. */
function interpolate(points: (readonly [number, number])[], n: number): number {
  points = [...points].sort((a, b) => a[0] - b[0]);
  if (n <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [n1, f1] = points[i];
    if (n <= n1) {
      const [n0, f0] = points[i - 1];
      return f0 + ((f1 - f0) * (n - n0)) / (n1 - n0);
    }
  }
  return points[points.length - 1][1];
}

/**
 * EWMA where a better kind of observation replaces the worse and the worse never overwrites
 * the better: warm over cold (as for unit durations), then, among those, solo over crowded (as
 * for the share alone).
 */
function observeFactor(table: Record<string, Factor>, key: string, f: number, cold: boolean, solo: boolean) {
  const rank = (x: { cold?: boolean; solo?: boolean }) => (x.cold ? 0 : 2) + (x.solo ? 1 : 0);
  const obs = { f, n: 1, ...(cold ? { cold } : {}), ...(solo ? { solo } : {}) };
  const e = table[key];
  if (!e) table[key] = obs;
  else if (rank(obs) > rank(e)) table[key] = { ...obs, n: e.n + 1 };
  else {
    e.n++;
    if (rank(obs) === rank(e)) e.f = ALPHA * f + (1 - ALPHA) * e.f;
  }
}

export class History {
  data: HistoryData;
  path: string;
  /** the fitted f(n) of each suite, with the table it was fitted from and its version (see stretchAt) */
  private fits = new Map<string, { st: NonNullable<HistoryData['stretch']>[string]; version: number; fit: [number, number][] }>();
  private stretchVersion = 0;
  constructor(path: string) {
    this.path = path;
    this.data = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { units: {}, overhead: {}, services: {} };
  }
  save() {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.data, null, 2) + '\n');
  }
  private ewma(table: Record<string, Stat>, key: string, ms: number, failed = false, cold = false) {
    const s = table[key];
    if (!s) {
      table[key] = { ms, n: 1, fails: failed ? 1 : 0, passes: failed ? 0 : 1, ...(cold ? { cold } : {}) };
      return;
    }
    const passed = s.passes ?? s.n - s.fails;
    s.n++;
    if (failed) {
      s.fails++;
      s.passes = passed;
      // its failing tests' time is learned apart (observeCases); a failing time stands only until it passes
      if (passed > 0) return;
    } else {
      s.passes = passed + 1;
      if (passed === 0) {
        // the first pass replaces the failing times
        s.ms = ms;
        if (cold) s.cold = true;
        else delete s.cold;
        return;
      }
    }
    if (cold && !s.cold) return; // does not overwrite a warm value
    if (!cold && s.cold) {
      s.ms = ms; // the first warm observation replaces cold ones
      delete s.cold;
    } else s.ms = ALPHA * ms + (1 - ALPHA) * s.ms;
  }
  /**
   * The cases of a run: failed, from every attempt (what failing tests take, by unit and by suite);
   * whole, those of the units that ran whole in a first attempt (how many tests each has, and the
   * share of them that failed in one that failed).
   */
  observeCases(failed: { suite: string; file?: string; ms?: number }[], whole: { suite: string; file?: string; name: string[]; status?: string }[]) {
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const push = <T>(m: Map<string, T[]>, k: string, v: T) => {
      const xs = m.get(k);
      if (xs) xs.push(v);
      else m.set(k, [v]);
    };
    const take = (st: { ms: number; n: number } | undefined, xs: number[]) =>
      st && st.n > 0 ? { ms: ALPHA * mean(xs) + (1 - ALPHA) * st.ms, n: st.n + xs.length } : { ms: mean(xs), n: xs.length };
    const suites = new Map<string, number[]>();
    const units = new Map<string, number[]>();
    for (const c of failed) {
      if (c.ms === undefined) continue;
      push(suites, c.suite, c.ms);
      if (c.file) push(units, unitId({ suite: c.suite, path: c.file }), c.ms);
    }
    for (const [suite, xs] of suites) (this.data.failTests ??= {})[suite] = take(this.data.failTests?.[suite], xs);
    for (const [id, xs] of units) {
      const s = this.data.units[id];
      if (!s) continue;
      const t = take(s.failTests ? { ms: s.failTestMs!, n: s.failTests } : undefined, xs);
      s.failTestMs = t.ms;
      s.failTests = t.n;
    }
    const names = new Map<string, string[]>();
    const failing = new Map<string, string[]>();
    for (const c of whole) {
      if (!c.file) continue;
      const id = unitId({ suite: c.suite, path: c.file });
      push(names, id, c.name.join('\u0000'));
      if (c.status === 'failed') push(failing, id, c.name.join('\u0000'));
    }
    const shares = new Map<string, number[]>();
    for (const [id, ns] of names) {
      const s = this.data.units[id];
      if (!s) continue;
      s.tests = new Set(ns).size;
      const f = failing.get(id);
      if (!f) continue;
      const share = new Set(f).size / s.tests;
      s.failShare = s.failShare === undefined ? share : ALPHA * share + (1 - ALPHA) * s.failShare;
      push(shares, id.slice(0, id.indexOf(':')), share);
    }
    for (const [suite, xs] of shares) {
      const was = this.data.failShares?.[suite];
      (this.data.failShares ??= {})[suite] = was === undefined ? mean(xs) : ALPHA * mean(xs) + (1 - ALPHA) * was;
    }
  }
  /** A run's risky units (risk > 0), each with whether it failed for good: how they failed together (rho, see the top of the file). */
  observeCoFailure(units: { risk: number; failed: boolean }[]) {
    const risky = units.filter((u) => u.risk > 0 && u.risk < 1);
    if (risky.length < 2 || !risky.some((u) => u.failed)) return;
    let num = 0;
    let den = 0;
    for (const u of risky) {
      if (!u.failed) continue;
      for (const v of risky) {
        if (v === u) continue;
        num += Number(v.failed) - v.risk;
        den += Math.min(1, v.risk / u.risk) - v.risk;
      }
    }
    const c = this.data.coFail;
    this.data.coFail = { num: (c?.num ?? 0) * CO_FAIL_DECAY + num, den: (c?.den ?? 0) * CO_FAIL_DECAY + den };
  }
  /** rho: how units fail together beyond their risks, 0 (each on its own) to 1 (one break takes them down together) */
  coFailure(): number {
    const c = this.data.coFail;
    const r = ((c?.num ?? 0) + CO_FAIL_WEIGHT * CO_FAIL_PRIOR) / ((c?.den ?? 0) + CO_FAIL_WEIGHT);
    return Math.min(1, Math.max(0, r));
  }
  observeUnit(u: Unit, ms: number, failed: boolean, cold = false) {
    this.ewma(this.data.units, unitId(u), ms, failed, cold);
  }
  /**
   * Units of one suite run with n of its workers at once (one run: pool its batches at the same n).
   * Teaches f(n) from the units already known, then stores each unit at the anchor.
   * stretch: false for a unit that should not teach f(n) (its batch was too crowded to correct well).
   * solo: the units' batches ran alone, start to end; their f(n) outranks one from crowded runs, and
   * (when warm) they teach the solo durations.
   */
  observeUnits(suite: string, n: number, units: { path: string; ms: number; failed: boolean; stretch?: boolean }[], cold = false, solo = false) {
    const st = ((this.data.stretch ??= {})[suite] ??= { anchor: n, f: {} });
    if (n !== st.anchor) {
      // a unit learned from cold runs says little to a warm one
      const ratios = units.flatMap((x) => {
        const base = this.data.units[unitId({ suite, path: x.path })];
        return base && !x.failed && x.stretch !== false && base.ms > 0 && (cold || !base.cold) ? [x.ms / base.ms] : [];
      });
      if (ratios.length) {
        observeFactor(st.f, String(n), median(ratios), cold, solo);
        this.stretchVersion++;
      }
    }
    const f = this.stretchAt(suite, n);
    for (const x of units) {
      this.observeUnit({ suite, path: x.path }, x.ms / f, x.failed, cold);
      const s = this.data.units[unitId({ suite, path: x.path })];
      if (solo && !cold && !x.failed) s.solo = s.solo === undefined ? x.ms / f : ALPHA * (x.ms / f) + (1 - ALPHA) * s.solo;
    }
  }
  /**
   * f(n) for the suite: 1 at the anchor, linear between the n seen, flat beyond them, 1 if none.
   * The monotone fit is kept until the table changes (observeUnits, or a new table): the planner
   * asks for it for every unit of every plan it tries, and fitting it each time took a third of the
   * planning (§72).
   */
  stretchAt(suite: string, n: number): number {
    const st = this.data.stretch?.[suite];
    if (!st) return 1;
    let c = this.fits.get(suite);
    if (c?.st !== st || c.version !== this.stretchVersion)
      this.fits.set(suite, (c = { st, version: this.stretchVersion, fit: monotone(st.anchor, Object.entries(st.f).map(([x, v]) => [Number(x), v.f, v.n] as const)) }));
    return interpolate(c.fit, n);
  }
  /**
   * Units of a crowded batch, with n of the suite's workers at once, after the plain contention
   * correction: the sum of their times over the sum of solo * f(n), over the units that have a
   * solo duration.
   */
  soloRatio(suite: string, n: number, units: { path: string; ms: number; failed: boolean }[]): number | undefined {
    const f = this.stretchAt(suite, n);
    let num = 0;
    let den = 0;
    for (const x of units) {
      const solo = this.data.units[unitId({ suite, path: x.path })]?.solo;
      if (!solo || x.failed) continue;
      num += x.ms;
      den += solo * f;
    }
    return den > 0 ? num / den : undefined;
  }
  /**
   * A crowded batch of the suite whose units took rho times as long as alone after the plain
   * correction (soloRatio), with x the share of its life during which each suite it shares a
   * service with ran beside it.
   */
  observeInterference(suite: string, x: Record<string, number>, rho: number, _workers?: Record<string, number>) {
    if (!(rho > 0) || !Object.values(x).some((v) => v > 0)) return;
    const s = ((this.data.interference ??= {})[suite] ??= { obs: [], c: {} });
    s.obs.push({ x, rho });
    if (s.obs.length > MAX_OBS) s.obs.shift();
    s.c = fitInterference(s.obs);
  }
  /** How much longer the suite's units take with these suites beside it, for the shares of the time given (1 = all of it). */
  interferenceAt(suite: string, beside: Record<string, number>, _workers?: Record<string, number>): number {
    const c = this.data.interference?.[suite]?.c ?? {};
    return Object.entries(beside).reduce((a, [t, x]) => a * (c[t] ?? 1) ** x, 1);
  }
  /** A warm batch of the variant with k workers that ran alone, at progress rate r (s / s_alone). */
  observeSelfRate(variant: string, k: number, r: number) {
    const t = ((this.data.selfRates ??= {})[variant] ??= {});
    const e = t[String(k)];
    if (!e) t[String(k)] = { r, n: 1 };
    else {
      e.r = ALPHA * r + (1 - ALPHA) * e.r;
      e.n++;
    }
  }
  /** The variant's rate alone at k: linear between the k seen, flat beyond them, 1 if none. */
  selfRateAt(variant: string, k: number): number {
    const points = Object.entries(this.data.selfRates?.[variant] ?? {}).map(([x, v]) => [Number(x), v.r] as const);
    return points.length ? interpolate(points, k) : 1;
  }
  observeHeldRss(variant: string, mb: number) {
    const s = (this.data.heldRss ??= {})[variant];
    if (!s) this.data.heldRss[variant] = { mb, n: 1 };
    else {
      s.mb = ALPHA * mb + (1 - ALPHA) * s.mb;
      s.n++;
    }
  }
  heldRssMb(variant: string): number | undefined {
    return this.data.heldRss?.[variant]?.mb;
  }
  observeRunRss(variant: string, mbPerWorker: number) {
    const s = (this.data.runRss ??= {})[variant];
    if (!s) this.data.runRss[variant] = { mb: mbPerWorker, n: 1 };
    else {
      s.mb = ALPHA * mbPerWorker + (1 - ALPHA) * s.mb;
      s.n++;
    }
  }
  runRssMb(variant: string): number | undefined {
    return this.data.runRss?.[variant]?.mb;
  }
  observeService(name: string, ms: number, cold = false) {
    this.ewma(this.data.services, name, ms, false, cold);
  }
  /**
   * confidence in (0, 1]: scales the weight of the new observation in the EWMA.
   * The caller does not pass cold observations: disk stalls look like waiting
   * workers (w < 1), and unlike a unit's duration w has a sound prior (1).
   */
  /** a run's cores lost to the tests while the machine was saturated (steal and ppr itself), on a machine of cpus cores */
  observeLostCores(lost: number, cpus: number) {
    if (!(lost >= 0) || !(cpus > 0)) return;
    const m = this.data.machine;
    if (!m || m.cpus !== cpus) this.data.machine = { lostCores: lost, cpus, n: 1 };
    else {
      m.lostCores = ALPHA * lost + (1 - ALPHA) * m.lostCores;
      m.n++;
    }
  }
  observeWeight(variant: string, w: number, confidence = 1) {
    const s = (this.data.weights ??= {})[variant];
    if (!s) this.data.weights[variant] = { w, n: 1 };
    else {
      const a = ALPHA * Math.min(1, Math.max(0, confidence));
      s.w = a * w + (1 - a) * s.w;
      s.n++;
    }
  }
  /**
   * Solo observations outrank crowded ones, as warm ones outrank cold: a
   * crowded observation fills a gap but never overwrites a solo value, and the
   * first solo observation replaces crowded ones.
   */
  observeAloneShare(variant: string, share: number, solo = false) {
    const s = (this.data.aloneShares ??= {})[variant];
    if (!s) this.data.aloneShares[variant] = { s: share, n: 1, ...(solo ? { solo } : {}) };
    else if (!solo && s.solo) return;
    else {
      s.s = solo && !s.solo ? share : ALPHA * share + (1 - ALPHA) * s.s;
      if (solo) s.solo = true;
      s.n++;
    }
  }
  /** a run's ticks that ran as if alone, as [CPU of the tree, busy-worker ms] (src/cpu.ts, aloneDensityTicks) */
  observeAloneDensity(variant: string, ticks: [number, number, number][]) {
    const xs = densityTicks(ticks);
    if (!xs.length) return;
    const all = (this.data.aloneDensities ??= {});
    // ticks counted by the units' windows alone (§73) read another density: start again (§74)
    if (all[variant]?.busy !== BUSY) all[variant] = { ticks: [], n: 0, busy: BUSY };
    const s = all[variant];
    s.ticks.push(...xs);
    if (s.ticks.length > DENSITY_TICKS) s.ticks.splice(0, s.ticks.length - DENSITY_TICKS);
    s.n++;
  }
  /** a run's crowded ticks (src/cpu.ts, crowdedTicks): the suite's demand per busy worker, crowded */
  observeCrowdedDemand(variant: string, ticks: [number, number, number][]) {
    const w = demandOf(ticks);
    if (w === undefined) return;
    const all = (this.data.aloneDensities ??= {});
    if (all[variant]?.busy !== BUSY) all[variant] = { ticks: [], n: 0, busy: BUSY };
    const d = all[variant].demand?.of === DEMAND ? all[variant].demand : undefined;
    all[variant].demand = d ? { w: round3(ALPHA * w + (1 - ALPHA) * d.w), n: d.n + 1, of: DEMAND } : { w: round3(w), n: 1, of: DEMAND };
  }
  /**
   * The density alone, with this run's ticks if given. A suite whose crowded demand per busy worker
   * stays within ONE_THREAD_DEMAND runs a thread per worker, and its share reads its progress: its
   * demand is its density alone. Otherwise the density where the threads did not wait at all, from
   * the trend over the ticks that hardly waited (aloneDensities). Undefined below
   * MIN_DENSITY_SAMPLE_MS of busy time.
   */
  aloneDensity(variant: string, run: [number, number, number][] = [], crowded: [number, number, number][] = []): number | undefined {
    const kept = this.data.aloneDensities?.[variant];
    const keptW = kept?.busy === BUSY && kept.demand?.of === DEMAND ? kept.demand.w : undefined;
    const runW = demandOf(crowded);
    const w = runW === undefined ? keptW : keptW === undefined ? runW : ALPHA * runW + (1 - ALPHA) * keptW;
    if (w !== undefined && w <= ONE_THREAD_DEMAND) return w;
    const all = [...(kept?.busy === BUSY ? kept.ticks : []), ...densityTicks(run)];
    const [hiShare, loShare] = ALONE_TICK_SHARES;
    const hi = all.filter((x) => x[2] >= hiShare);
    const lo = all.filter((x) => x[2] >= loShare && x[2] < hiShare);
    const busy = (xs: [number, number, number][]) => xs.reduce((n, [, b]) => n + b, 0);
    const bh = busy(hi);
    const bl = busy(lo);
    if (!(bh + bl >= MIN_DENSITY_SAMPLE_MS)) return undefined;
    const density = (xs: [number, number, number][]) => weightedMedian(xs.map(([d, b]): [number, number] => [d, b]));
    if (bh < MIN_DENSITY_HALF_MS || bl < MIN_DENSITY_HALF_MS) return density(bh >= bl ? hi : lo);
    // d = rho * (1 - c * (1 - share)) with c from 0 (the share reads low: go) to 1 (it reads the progress: pytest)
    const dh = density(hi);
    const sh = weightedMedian(hi.map(([, b, x]): [number, number] => [Math.min(1, x), b]));
    const dl = density(lo);
    const sl = weightedMedian(lo.map(([, b, x]): [number, number] => [x, b]));
    const slope = sh > sl ? Math.max(0, (dh - dl) / (sh - sl)) : 0;
    const rho = dh + slope * (1 - sh);
    return slope > rho ? dh / sh : rho;
  }
  /** soloOnly: undefined unless learned from batches that ran alone */
  aloneShare(variant: string, soloOnly = false): number | undefined {
    const s = this.data.aloneShares?.[variant];
    return s && (!soloOnly || s.solo) ? s.s : undefined;
  }
  observeOverhead(variant: string, residualMs: number, units: number, workers: number, bPrior: number, cold = false) {
    const s = (this.data.overhead[variant] ??= { obs: [], a: 0, b: 0 });
    s.obs.push({ x: units / Math.max(1, workers), r: Math.max(0, residualMs), ...(cold ? { cold } : {}) });
    if (s.obs.length > MAX_OBS) s.obs.shift();
    const warm = s.obs.filter((o) => !o.cold);
    Object.assign(s, fitOverhead(warm.length ? warm : s.obs, bPrior));
  }

  /** flat: ignore the stretch f(k), as the planner did before it was learned (for comparison) */
  estimates(config: Config, variant: (suite: string) => string, bPrior: (suite: string) => number, flat = false): Estimates {
    // node-each starts one Node process per file. That cost is in b, not the launcher (§112).
    const launch = new Map(config.suites.map((s) => {
      const run = s.adapter === 'command' ? s.command?.run : undefined;
      return [s.name, run?.[0] === 'node' && run[1] === '{ppr}/src/node-each.mjs' ? 30 : OVERHEAD_PRIOR[s.adapter]];
    }));
    const serviceKind = new Map(config.services.map((s) => [s.name, s.kind]));
    // A unit never seen gets the median of its suite's known units (new files look like old ones).
    const medianMs = new Map<string, number>();
    for (const s of config.suites) {
      const xs = Object.entries(this.data.units)
        .filter(([k]) => k.startsWith(`${s.name}:`))
        .map(([, v]) => v.ms)
        .sort((a, b) => a - b);
      medianMs.set(s.name, xs.length ? xs[Math.floor(xs.length / 2)] : UNIT_PRIOR);
    }
    const ov = (suite: string) => this.data.overhead[variant(suite)];
    const specs = new Map(config.suites.map((s) => [s.name, s]));
    return {
      // the per-unit overhead b is fitted on the residual against n / k already, so it is not stretched
      unitMs: (u, k) => (this.data.units[unitId(u)]?.ms ?? medianMs.get(u.suite) ?? UNIT_PRIOR) * (flat ? 1 : this.stretchAt(u.suite, k)) + (ov(u.suite)?.b ?? bPrior(u.suite)),
      // broken: the share of its tests that fail when it fails, each as long as its failing tests took,
      // shrunk toward the suite's per-test timeout (else what the suite's failing tests took, else a
      // passing test's time)
      failCase: (u, k) => {
        const st = this.data.units[unitId(u)];
        const spec = specs.get(u.suite);
        const n = Math.max(1, u.tests?.length ?? st?.tests ?? 1);
        const passing = (st?.ms ?? medianMs.get(u.suite) ?? UNIT_PRIOR) / Math.max(1, st?.tests ?? n);
        const prior = spec?.testTimeoutMs ?? this.data.failTests?.[u.suite]?.ms ?? passing;
        const f = st?.failTests ? (st.failTests * st.failTestMs! + FAIL_PRIOR_WEIGHT * prior) / (st.failTests + FAIL_PRIOR_WEIGHT) : prior;
        const share = st?.failShare ?? this.data.failShares?.[u.suite] ?? FAIL_SHARE_PRIOR;
        return { tests: n, failing: Math.min(n, Math.max(1, Math.round(n * share))), testMs: f * (flat ? 1 : this.stretchAt(u.suite, k)), fixedMs: ov(u.suite)?.b ?? bPrior(u.suite) };
      },
      coFailure: this.coFailure(),
      stretch: (suite, n) => (flat ? 1 : this.stretchAt(suite, n)),
      selfRate: (suite, k) => this.selfRateAt(variant(suite), k),
      interference: (suite, beside) => this.interferenceAt(suite, Object.fromEntries(beside.map((t) => [t, 1]))),
      overheadMs: (suite) => ov(suite)?.a ?? launch.get(suite) ?? 1000,
      unitOverheadMs: (suite) => ov(suite)?.b ?? bPrior(suite),
      serviceStartMs: (name) => this.data.services[name]?.ms ?? SERVICE_PRIOR[serviceKind.get(name) ?? 'command'] ?? 1000,
      // unknown: one core per worker, the assumption the planner made before weights were learned
      cpuWeight: (suite) => this.data.weights?.[variant(suite)]?.w ?? 1,
      // of the config's cores: a config of fewer cores than the machine leaves ppr the rest
      lostCores: () => (this.data.machine ? Math.max(0, this.data.machine.lostCores - Math.max(0, this.data.machine.cpus - config.cores)) : 0),
    };
  }
}
