// The scheduling model.
//
// Machine: C identical cores. Services (browser, dev server) start at t=0 and
// a suite that needs them cannot start before they are ready (release time).
//
// A suite is a moldable job: the orchestrator chooses
//   m = how many runner invocations (batches) to split it into, and
//   k = how many workers each invocation gets.
// A batch over units U with k workers is modelled as a rigid job that holds
// k cores for
//   T = O_suite + L_k(U)
// where O is the fixed invocation overhead (process start, config load,
// transform, worker spawn) and L_k is the makespan of the runner's own
// file-level scheduling over k workers: runners pull files greedily in the
// order given, each to the first free worker (the list schedule), which is
// LPT's when the files come longest first, as makespan plans give them (§97).
//
// Splitting pays O again, raising k makes the batch shorter but holds more
// cores. The planner searches (m, k) per suite with coordinate descent and
// evaluates each candidate by list scheduling the batches.
//
// How many cores a batch asks for (its demand) depends on ctx.demand:
//   'workers' (default): k, one core per worker for the whole batch. This
//                         overstates batches whose workers sit idle at the
//                         start (runner start-up) and in the tail (LPT_k leaves
//                         workers without files near the end).
//   'busy':              w * (O + sum(d)) / T, the average number of busy
//                         workers times the cores a busy worker uses (w, the
//                         suite's CPU weight, learned from /proc by src/cpu.ts).
// Demand, admission, core-time and the area bound all use it.
//
// Order (ctx.order): 'makespan' (default) plans for the run's end. 'fail-first' plans for the
// expected time to the verdict: until the first failure is known if a unit fails (each unit's
// chance of failing is its risk, src/risk.ts), else the end:
//   E[V] = sum_i t_i p_i prod_{j<i} (1 - p_j) + T prod_j (1 - p_j)
// over the units in the order their results are known (t_i: when a runner that streams its
// results reports it, else its batch's end). One worker running in order of p/t minimizes it
// (Simon & Kadane's search rule; notes/patterns.md O1). Here the risky units (risk >= PROBE_MIN, or
// touched by the change however small their risk, §84) go first in each batch by p/t and the rest
// longest first, unless starting the long ones in time, or longest first, gives the batch a
// smaller E[V] plus end (batchOrder, §97: by p/t alone a 40s file of a little risk is the last to
// start, and the batch ends 30% later), a suite's riskiest units may go in a
// small batch of their own ahead of the rest (a probe: Playwright orders files itself, so only a
// batch of their own runs them first), and the queue may put batches by P(fails) / time.
//
// Where the change may break units, both orders also count what a break costs at the end
// (expectedEndMs): a broken unit's tests wait out their timeouts and run again as the retry rule
// says, units fail together as the history says, and the plan is simulated again for each such case.

import type { Graph, GraphEdge, GraphNode, RateModel } from './graph.ts';
import { cpuNow, simulateGraph } from './graph.ts';
import type { Batch, Config, Estimates, LowerBound, Plan, ScheduledBatch, SuiteSpec, Unit } from './model.ts';
import { coresOf } from './model.ts';

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const range = (lo: number, hi: number) => Array.from({ length: Math.max(0, hi - lo + 1) }, (_, i) => lo + i);

/** LPT: sort jobs longest first, give each to the least loaded machine. Returns the makespan. */
export function lptMakespan(durations: number[], k: number): number {
  return durations.length === 0 ? 0 : Math.max(...lptLoads(durations, k));
}

/** Each worker's load when LPT puts these durations on k workers (at most one worker per duration). */
export function lptLoads(durations: number[], k: number): number[] {
  return listLoads([...durations].sort((a, b) => b - a), k);
}

/**
 * Each worker's load when k workers take these durations in the order given, each to the first
 * free worker: what a runner that keeps its files' order does (src/node-each.mjs, node --test).
 */
export function listLoads(durations: number[], k: number): number[] {
  const loads = Array.from({ length: Math.max(1, Math.min(k, durations.length)) }, () => 0);
  for (const d of durations) {
    let i = 0;
    for (let j = 1; j < loads.length; j++) if (loads[j] < loads[i]) i = j;
    loads[i] += d;
  }
  return loads;
}

/** The makespan of listLoads: k workers taking the durations in the order given. */
export function listMakespan(durations: number[], k: number): number {
  return durations.length === 0 ? 0 : Math.max(...listLoads(durations, k));
}

/** Split units into m groups with LPT so the groups have similar total work. */
export function lptPartition<T>(items: T[], weight: (t: T) => number, m: number): T[][] {
  const groups: T[][] = Array.from({ length: Math.max(1, Math.min(m, items.length)) }, () => []);
  const loads = groups.map(() => 0);
  for (const it of [...items].sort((a, b) => weight(b) - weight(a))) {
    let i = 0;
    for (let j = 1; j < loads.length; j++) if (loads[j] < loads[i]) i = j;
    groups[i].push(it);
    loads[i] += weight(it);
  }
  return groups;
}

export interface Shape {
  /** number of batches */
  m: number;
  /** workers per batch */
  k: number;
  /** fail-first: this many of the riskiest units (by p/t) in a batch of their own, ahead of the m */
  probe?: number;
  /**
   * fail-first: the probe's units each in a batch of its own (one worker), so that a unit that fails
   * runs again as soon as it ends, not when the others of its batch do (§85)
   */
  apart?: boolean;
  /** --bail: leading detectors in the serial probe, together or one per invocation. */
  detectorProbe?: number;
}

/** a unit at least this likely to fail counts as risky in fail-first plans */
export const PROBE_MIN = 0.05;

export interface PlanContext {
  config: Config;
  units: Map<string, Unit[]>;
  est: Estimates;
  /** what a batch asks for: 'workers' = k cores, 'busy' = w x average busy workers. Default 'workers'. */
  demand?: 'workers' | 'busy';
  /** plan for the end ('makespan', default) or for the first failure ('fail-first', see above) */
  order?: 'makespan' | 'fail-first';
  /** Break fail-first ties with past detections, without changing risks or selecting units. */
  detectedMutation?: (unit: Unit) => boolean;
  /** Resolve optional reports after the search. The caller caches each suite across budget refits. */
  mutationSelection?: { load: (suite: string) => void; generatedSuites: string[]; cachedSuites?: string[]; selectionMs: number };
  /** whether a suite's runner reports each result as it comes (else at its batch's end) */
  live?: (suite: string) => boolean;
  /**
   * How many retries a unit's failing tests get when the change broke it, each taking testMs (the
   * retry rule of the run, src/retry.ts). Default: its suite's retries.
   */
  retriesWhenBroken?: (u: Unit, testMs: number) => number;
}

const riskOfUnit = (u: Unit) => u.risk ?? 0;
/** fail-first: a unit at least PROBE_MIN likely to fail, or one the change touches */
const isRisky = (u: Unit) => riskOfUnit(u) >= PROBE_MIN || u.touched === true;
// Compare only within a risk class. Use exactly the same score for tie diagnostics.
function orderScore(ctx: PlanContext, u: Unit, k: number): number {
  const t = Math.max(1, ctx.est.unitMs(u, k));
  return isRisky(u) ? riskOfUnit(u) / t : t;
}

/** Positions with the same fail-first score in the same risk class, even after inTime or LPT. */
function tieGroups(ctx: PlanContext, { units, workers }: Batch): number[][] {
  const risky = new Map<number, number[]>();
  const other = new Map<number, number[]>();
  units.forEach((u, i) => {
    const group = isRisky(u) ? risky : other;
    const score = orderScore(ctx, u, workers);
    const positions = group.get(score);
    if (positions) positions.push(i);
    else group.set(score, [i]);
  });
  return [...risky.values(), ...other.values()];
}

/** Count a mixed tie once per score and risk class in a final batch, never per sort comparison. */
export function mutationStats(ctx: PlanContext, batches: Batch[]): Plan['mutation'] {
  const detected = ctx.detectedMutation;
  if (!detected || ctx.order !== 'fail-first') return undefined;
  let matchedUnits = 0;
  let mixedTies = 0;
  for (const batch of batches) {
    for (const positions of tieGroups(ctx, batch)) {
      const hits = positions.filter((i) => detected(batch.units[i])).length;
      matchedUnits += hits;
      if (hits && hits < positions.length) mixedTies++;
    }
  }
  const selection = ctx.mutationSelection;
  return { matchedUnits, mixedTies, ...(selection && { generatedSuites: [...selection.generatedSuites], selectionMs: selection.selectionMs }),
    ...(selection?.cachedSuites && { cachedSuites: [...selection.cachedSuites] }) };
}

/** Only after choosing batches: a different probe or shape also changes when retries can start. */
export function orderWithinBatches(ctx: PlanContext, batches: Batch[]): Batch[] {
  const detected = ctx.detectedMutation;
  if (!detected || ctx.order !== 'fail-first') return batches;
  // All k initial slots start together. Only a tie extending into the queue can advance a file.
  // Load before ordering any batch so the whole suite sees the same evidence.
  if (ctx.mutationSelection) {
    const needed = new Set<string>();
    for (const b of batches) {
      if (b.units.length <= b.workers || needed.has(b.suite)) continue;
      const canAdvance = tieGroups(ctx, b).some((positions) =>
        positions.at(-1)! >= b.workers && positions.some((i) => b.units[i].path !== b.units[positions[0]].path));
      if (canAdvance) needed.add(b.suite);
    }
    for (const suite of needed) ctx.mutationSelection.load(suite);
  }
  let changed = false;
  const result = batches.map((b) => {
    const units = [...b.units];
    for (const positions of tieGroups(ctx, b)) {
      if (positions.length < 2) continue;
      const tied = failFirstOrder(ctx, positions.map((i) => units[i]), b.workers);
      positions.forEach((i, j) => { units[i] = tied[j]; });
    }
    if (units.every((u, i) => u === b.units[i])) return b;
    // Equal p/t need not mean equal durations. Don't undo inTime's early start of a long unit.
    const reordered = batchOf(ctx, suiteOf(ctx, b.suite), units, b.workers, b.id);
    if (reordered.estMs > b.estMs) return b;
    changed = true;
    return reordered;
  });
  return changed ? result : batches;
}

/** fail-first: risky units by p/t, then the rest longest first */
export function failFirstOrder(ctx: PlanContext, units: Unit[], k: number): Unit[] {
  const detected = ctx.detectedMutation;
  return [...units].sort((a, b) => {
    const order = Number(isRisky(b)) - Number(isRisky(a)) || orderScore(ctx, b, k) - orderScore(ctx, a, k);
    if (order || !detected) return order;
    return Number(detected(b)) - Number(detected(a));
  });
}
/**
 * fail-first: the order a batch gives its units to a runner that takes them in order on k workers:
 * by p/t (failFirstOrder); the same with the long units started in time (inTime); or longest first.
 * The one with the least E[V] plus end for the batch alone (as knownTimes: results as they come when
 * its runner streams them, else at its end, and a unit its suite retries when it breaks at its
 * end, when the retries start), the score planOptimized gives plans. By p/t alone a long unit of
 * a little risk starts last, when the others are done, and the batch ends that much later: the
 * self suite's cargo.test.ts (40s, p 0.30) started at 33s of a run that took 65s instead of 53s
 * (§97); and where the suite retries, the order brings no failure in sooner. One worker ends at
 * the same time in any order: p/t.
 */
export function batchOrder(ctx: PlanContext, suite: SuiteSpec, units: Unit[], kWanted: number): Unit[] {
  const k = Math.min(kWanted, Math.max(1, units.length));
  const byRisk = failFirstOrder(ctx, units, k);
  if (k <= 1) return byRisk;
  const t = (u: Unit) => ctx.est.unitMs(u, k);
  const score = aloneScore(ctx, suite, k);
  let best = byRisk;
  let bestScore = score(byRisk);
  for (const c of [inTime(byRisk, t, k), [...units].sort((a, b) => t(b) - t(a))]) {
    const sc = score(c);
    if (sc < bestScore - 0.5) [best, bestScore] = [c, sc];
  }
  return best;
}

/**
 * This order, but a unit starts as soon as waiting for the next free worker would end it after
 * LPT's makespan of these units: whenever a worker frees, the unit next in the order goes, unless
 * one further on must start now to end in time (the longest such one goes instead).
 */
export function inTime(order: Unit[], t: (u: Unit) => number, k: number): Unit[] {
  const target = lptMakespan(order.map(t), k);
  const free = Array.from({ length: Math.max(1, Math.min(k, order.length)) }, () => 0);
  const left = [...order];
  const out: Unit[] = [];
  while (left.length) {
    let i = 0;
    for (let j = 1; j < free.length; j++) if (free[j] < free[i]) i = j;
    const others = Math.min(...free.filter((_, j) => j !== i));
    // the next chance for any other unit to start, if the one next in the order goes now
    const next = Math.min(others, free[i] + t(left[0]));
    let pick = 0;
    for (let j = 1; j < left.length; j++) if (target - t(left[j]) < next - 1e-9 && (pick === 0 || t(left[j]) > t(left[pick]))) pick = j;
    const [u] = left.splice(pick, 1);
    out.push(u);
    free[i] += t(u);
  }
  return out;
}

/** E[V] plus end of one batch by itself, its units in this order on k workers (batchOrder's score) */
function aloneScore(ctx: PlanContext, suite: SuiteSpec, k: number): (order: Unit[]) => number {
  const o = ctx.est.overheadMs(suite.name);
  const live = ctx.live?.(suite.name) ?? false;
  const fc = ctx.est.failCase;
  const retried = (u: Unit) => (fc ? (ctx.retriesWhenBroken?.(u, fc(u, k).testMs) ?? suite.retries ?? 0) : (suite.retries ?? 0)) > 0;
  return (order) => {
    const loads = Array.from({ length: Math.max(1, Math.min(k, order.length)) }, () => 0);
    const known: { p: number; ms: number; atEnd: boolean }[] = [];
    for (const u of order) {
      let i = 0;
      for (let j = 1; j < loads.length; j++) if (loads[j] < loads[i]) i = j;
      loads[i] += ctx.est.unitMs(u, k);
      known.push({ p: riskOfUnit(u), ms: o + loads[i], atEnd: !live || retried(u) });
    }
    const end = o + Math.max(...loads);
    let pass = 1;
    let ev = 0;
    for (const x of known.map((x) => (x.atEnd ? { ...x, ms: end } : x)).sort((a, b) => a.ms - b.ms)) {
      ev += pass * x.p * x.ms;
      pass *= 1 - x.p;
    }
    return ev + pass * end + end;
  };
}
const anyFails = (us: Unit[]) => 1 - us.reduce((a, u) => a * (1 - riskOfUnit(u)), 1);

const suiteOf = (ctx: PlanContext, name: string) => ctx.config.suites.find((s) => s.name === name)!;

export function releaseMs(ctx: PlanContext, suite: SuiteSpec): number {
  return Math.max(0, ...(suite.services ?? []).map((s) => ctx.est.serviceStartMs(s)));
}

export const weightOf = (ctx: PlanContext, suite: SuiteSpec) => (ctx.demand === 'busy' ? (ctx.est.cpuWeight?.(suite.name) ?? 1) : 1);

/** Workers the machine can keep busy for this suite: C / w when a worker uses less than a core. */
const workerBudget = (ctx: PlanContext, suite: SuiteSpec) => Math.max(1, Math.floor(ctx.config.cores / Math.min(1, weightOf(ctx, suite))));

export function maxWorkers(ctx: PlanContext, suite: SuiteSpec): number {
  // A per-worker resource (e.g. a model API rate limit) caps k as well.
  const caps = Object.entries(suite.resources ?? {})
    .filter(([, mode]) => mode === 'per-worker')
    .map(([r]) => ctx.config.resources?.find((x) => x.name === r)?.capacity ?? Infinity);
  return Math.max(1, Math.min(workerBudget(ctx, suite), suite.maxWorkers ?? Infinity, ...caps));
}

export function shapesFor(ctx: PlanContext, suite: SuiteSpec): Shape[] {
  const units = ctx.units.get(suite.name) ?? [];
  const n = units.length;
  const kMax = maxWorkers(ctx, suite);
  const budget = workerBudget(ctx, suite);
  const mMax = suite.splittable === false ? 1 : Math.max(1, Math.min(budget, n));
  // fail-first: a probe of the j riskiest units, for a few j up to all the risky ones
  const risky = units.filter(isRisky).length;
  const probes = ctx.order === 'fail-first' && suite.splittable !== false ? [...new Set([1, 2, 3, 4, risky])].filter((j) => j <= risky && j < n) : [];
  const out: Shape[] = [];
  for (let m = 1; m <= mMax; m++)
    for (let k = 1; k <= kMax; k++) {
      if (m * k > budget) continue;
      out.push({ m, k });
      for (const probe of probes) if (m <= n - probe) out.push({ m, k, probe }, ...(probe > 1 || k > 1 ? [{ m, k, probe, apart: true }] : []));
    }
  return out;
}

export function makeBatches(ctx: PlanContext, suite: SuiteSpec, shape: Shape): Batch[] {
  // The shape search is independent of detection. Only a final serial split uses the tie order.
  if (ctx.detectedMutation && !shape.detectorProbe) ctx = { ...ctx, detectedMutation: undefined };
  let units = ctx.units.get(suite.name) ?? [];
  const failFirst = ctx.order === 'fail-first';
  const out: Batch[] = [];
  const probe = shape.probe ?? shape.detectorProbe;
  if (failFirst && probe) {
    // Serial batches start with the LPT order before breaking ties, as in the unsplit batch.
    if (shape.detectorProbe) units = lptPartition(units, (u) => ctx.est.unitMs(u, 1), 1)[0];
    const order = failFirstOrder(ctx, units, shape.k);
    if (shape.apart) order.slice(0, probe).forEach((u, i) => out.push(batchOf(ctx, suite, [u], 1, `${suite.name}#probe${i + 1}`)));
    else out.push(batchOf(ctx, suite, order.slice(0, probe), shape.k, `${suite.name}#probe`));
    units = order.slice(probe);
  }
  const groups = lptPartition(units, (u) => ctx.est.unitMs(u, shape.k), shape.m);
  const one = groups.length === 1 && !out.length;
  out.push(...groups.map((g, i) => batchOf(ctx, suite, failFirst ? batchOrder(ctx, suite, g, shape.k) : g, shape.k, one ? suite.name : `${suite.name}#${i + 1}`)));
  return out;
}

/**
 * One invocation of the suite over these units with (at most) k workers, estimated with the model:
 * its runner takes them in this order (listMakespan; LPT's for the longest-first groups of
 * lptPartition, §97).
 */
export function batchOf(ctx: PlanContext, suite: SuiteSpec, g: Unit[], kWanted: number, id: string): Batch {
  const overhead = ctx.est.overheadMs(suite.name);
  const weight = weightOf(ctx, suite);
  const k = Math.min(kWanted, Math.max(1, g.length));
  const ds = g.map((u) => ctx.est.unitMs(u, k));
  const estMs = overhead + listMakespan(ds, k);
  return {
    id,
    suite: suite.name,
    units: g,
    workers: k,
    estMs,
    weight,
    cores: ctx.demand === 'busy' && estMs > 0 ? (weight * (overhead + sum(ds))) / estMs : k,
  };
}

/** lpt: longest first; area: most core-time first; release: earliest possible end first; risk: P(fails) / time first */
export type Priority = 'lpt' | 'area' | 'release' | 'risk';

/** higher first; risk ties (nothing risky) go longest first */
const priorityKey = (p: Priority, b: Batch, release: (b: Batch) => number) =>
  p === 'lpt' ? b.estMs : p === 'area' ? b.estMs * coresOf(b) : p === 'risk' ? (anyFails(b.units) / Math.max(1, b.estMs)) * 1e9 + b.estMs * 1e-6 : release(b) + b.estMs;

/**
 * Admission-controlled simulation, the one simulator behind every strategy.
 *
 * At every event, walk the queue in priority order and admit each batch whose
 * services are up, whose resources fit, and whose cores (k * w) fit under the
 * admission cap (greedy backfilling, the same rule the executor uses online).
 * Admitted batches share the cores: when they ask for more cores than there
 * are, each progresses at C / demand (processor sharing, i.e. the OS).
 *
 * A suite's units also take longer with more of its workers running at once
 * (f(n), src/history.ts). A batch's estimate has its own k in it; while other
 * batches of the suite run beside it (n > k), its units progress f(k) / f(n)
 * as fast, its runner overhead at full speed. And while batches of suites it
 * interferes with run beside it (they share a browser), its units progress
 * 1 / c as fast (src/history.ts), its overhead at full speed. A suite whose
 * workers wait for each other (more of them than its runner's default) is
 * slowed by its rate alone at n, the suite's workers running at once in any
 * number of batches (selfRate), less what processor sharing already takes from
 * a suite that asks for more than C cores by itself.
 *
 *   admit = C  -> classic list scheduling of rigid jobs, never oversubscribed
 *   admit = ∞  -> everything at once, the OS time-slices (`a & b & c & wait`)
 *   between    -> bounded oversubscription, which pays off when batches do not
 *                 keep all their k cores busy (startup, tails, I/O)
 */
export function simulate(ctx: PlanContext, batches: Batch[], priority: Priority = 'lpt', admit = ctx.config.cores): ScheduledBatch[] {
  return scheduleOf(batches, simulateGraph(planGraph(ctx, batches, { priority }), { rates: planRates(ctx), admitCap: () => admit }));
}

/**
 * The simulator as it was before the task graph (src/graph.ts), kept as the reference the graph
 * must agree with (test/graph.test.ts, probes/graph-equivalence.ts). Same rules as simulate.
 */
export function simulateDirect(ctx: PlanContext, batches: Batch[], priority: Priority = 'lpt', admit = ctx.config.cores): ScheduledBatch[] {
  const cores = capacityOf(ctx, ctx.config.cores);
  const caps = new Map((ctx.config.resources ?? []).map((r) => [r.name, r.capacity]));
  const release = (b: Batch) => releaseMs(ctx, suiteOf(ctx, b.suite));
  const key = (b: Batch) => priorityKey(priority, b, release);
  const queue = [...batches].sort((a, b) => key(b) - key(a));
  const usage = (b: Batch) => {
    const s = suiteOf(ctx, b.suite);
    return Object.entries(s.resources ?? {}).map(([r, mode]) => [r, mode === 'per-worker' ? b.workers : 1] as const);
  };
  type Run = { b: Batch; start: number; left: number };
  const profiles = new Map(batches.map((b) => [b, profileOf(ctx, b)]));
  // the cores a running batch keeps busy now, and the work left to its profile's next step
  const now = (r: Run) => cpuNow({ node: { id: r.b.id, kind: 'batch', workMs: r.b.estMs, cpu: coresOf(r.b), profile: profiles.get(r.b) }, startMs: r.start, leftMs: r.left });
  const toStep = (r: Run) => {
    const done = r.b.estMs - r.left;
    for (const x of profiles.get(r.b) ?? []) if (x.atMs > done + 1e-6 && x.atMs < r.b.estMs - 1e-6) return x.atMs - done;
    return Infinity;
  };
  // the share of a batch's estimate that its units take, for the stretch
  const unitShare = new Map(batches.map((b) => [b, b.estMs > 0 ? Math.max(0, 1 - ctx.est.overheadMs(b.suite) / b.estMs) : 0]));
  // start-up progresses at the rate, units slower by f(n) / f(k) while n > k and by c while
  // suites that interfere with it run beside it
  const speed = (r: Run, rate: number) => {
    const n = running.reduce((a, x) => a + (x.b.suite === r.b.suite ? x.b.workers : 0), 0);
    const stretch = ctx.est.stretch && n > r.b.workers ? ctx.est.stretch(r.b.suite, n) / ctx.est.stretch(r.b.suite, r.b.workers) : 1;
    const beside = [...new Set(running.filter((x) => x.b.suite !== r.b.suite).map((x) => x.b.suite))];
    const c = ctx.est.interference && beside.length ? ctx.est.interference(r.b.suite, beside) : 1;
    if (stretch === 1 && c === 1) return rate;
    const u = unitShare.get(r.b)!;
    return rate / (1 - u + u * stretch * c);
  };
  const running: Run[] = [];
  const done: ScheduledBatch[] = [];
  const used = new Map<string, number>();
  let t = 0;
  let demand = 0;
  while (queue.length > 0 || running.length > 0) {
    for (let i = 0; i < queue.length; ) {
      const b = queue[i];
      const fitsCores = demand + coresOf(b) <= admit + 1e-9 || running.length === 0; // never deadlock on k * w > cap
      const fitsRes = usage(b).every(([r, n]) => (used.get(r) ?? 0) + n <= (caps.get(r) ?? Infinity) || (used.get(r) ?? 0) === 0);
      if (release(b) <= t && fitsCores && fitsRes) {
        queue.splice(i, 1);
        running.push({ b, start: t, left: b.estMs });
        demand += coresOf(b);
        for (const [r, n] of usage(b)) used.set(r, (used.get(r) ?? 0) + n);
      } else i++;
    }
    const busy = sum(running.map(now));
    const rate = busy <= cores ? 1 : cores / busy;
    const speeds = running.map((r) => {
      const mine = running.filter((x) => x.b.suite === r.b.suite);
      return speed(r, rate * selfFactor(ctx, r.b.suite, sum(mine.map((x) => x.b.workers)), sum(mine.map(now))));
    });
    const toFinish = Math.min(...running.map((r, i) => Math.min(r.left, toStep(r)) / speeds[i]));
    const toRelease = Math.min(...queue.map(release).filter((r) => r > t)) - t;
    const dt = Math.min(toFinish, toRelease);
    if (!Number.isFinite(dt)) break;
    t += dt;
    for (let i = running.length - 1; i >= 0; i--) {
      const r = running[i];
      r.left -= dt * speeds[i];
      if (r.left <= 1e-6) {
        running.splice(i, 1);
        demand -= coresOf(r.b);
        for (const [res, n] of usage(r.b)) used.set(res, (used.get(res) ?? 0) - n);
        done.push({ batch: r.b, startMs: r.start, endMs: t });
      }
    }
  }
  return done.sort((a, b) => a.startMs - b.startMs);
}

export const serviceNode = (name: string) => `service:${name}`;

/**
 * The planner's model as a task graph on one machine of C cores: each service a node whose
 * start-up ends in its ready event; each batch a node that waits for its suite's services
 * (ready-start) and keeps them alive (contains), holds its suite's resources as pools (k units
 * per-worker, 1 per-batch), and asks for coresOf(b) cores. Priority as simulate's rules, or the
 * order given (order: 'given', the executor's queue). chain: each batch after the previous one ends
 * (sequential). admitCost: what admission counts for a batch if not its cores (a recorded plan
 * replayed with another model: the executor counted the plan's demands).
 */
export function planGraph(
  ctx: PlanContext,
  batches: Batch[],
  o: { priority?: Priority; order?: 'priority' | 'given'; chain?: boolean; admitCost?: (b: Batch) => number } = {},
): Graph {
  const priority = o.priority ?? 'lpt';
  const release = (b: Batch) => releaseMs(ctx, suiteOf(ctx, b.suite));
  const key = (b: Batch) => priorityKey(priority, b, release);
  const services = [...new Set(batches.flatMap((b) => suiteOf(ctx, b.suite).services ?? []))];
  const nodes: GraphNode[] = [
    ...services.map((s): GraphNode => ({ id: serviceNode(s), kind: 'service', workMs: ctx.est.serviceStartMs(s), cpu: 0, provenance: 'learned' })),
    ...batches.map((b, i): GraphNode => {
      const s = suiteOf(ctx, b.suite);
      const profile = profileOf(ctx, b);
      const pools = Object.fromEntries(Object.entries(s.resources ?? {}).map(([r, mode]) => [r, mode === 'per-worker' ? b.workers : 1]));
      return {
        id: b.id,
        kind: 'batch',
        group: b.suite,
        workMs: b.estMs,
        fixedMs: ctx.est.overheadMs(b.suite),
        cpu: coresOf(b),
        ...(profile ? { profile } : {}),
        ...(o.admitCost ? { admitCost: o.admitCost(b) } : {}),
        workers: b.workers,
        ...(Object.keys(pools).length ? { pools } : {}),
        priority: o.order === 'given' ? -i : key(b),
        provenance: 'learned',
      };
    }),
  ];
  const edges: GraphEdge[] = batches.flatMap((b) => (suiteOf(ctx, b.suite).services ?? []).flatMap((s): GraphEdge[] => [
    { kind: 'ready-start', from: serviceNode(s), to: b.id, provenance: 'declared' },
    { kind: 'contains', from: serviceNode(s), to: b.id, provenance: 'declared' },
  ]));
  if (o.chain) batches.slice(1).forEach((b, i) => edges.push({ kind: 'finish-start', from: batches[i].id, to: b.id, provenance: 'declared' }));
  return {
    nodes,
    edges,
    machines: [{ id: 'local', cores: ctx.config.cores }],
    pools: Object.fromEntries((ctx.config.resources ?? []).map((r) => [r.name, r.capacity])),
  };
}

/**
 * The cores a batch keeps busy as its work goes on, with demand 'busy': one process on its runner's
 * start-up, then each of its k workers still busy as its runner takes its units in order, scaled so that
 * its length is its estimate and its mean coresOf(b). The mean alone hides that a batch asks for
 * most while all its workers run and for less in its tail: beside other batches, its longest
 * worker is slowed by the burst, not by the mean (§72). Undefined when the demand is flat (one
 * worker, one unit, demand 'workers').
 */
export function profileOf(ctx: PlanContext, b: Batch): { atMs: number; cpu: number }[] | undefined {
  if (ctx.demand !== 'busy' || b.workers <= 1 || b.units.length <= 1 || !(b.estMs > 0)) return undefined;
  const o = ctx.est.overheadMs(b.suite);
  const loads = listLoads(b.units.map((u) => ctx.est.unitMs(u, b.workers)), b.workers).sort((x, y) => y - x);
  const span = o + loads[0];
  const area = o + sum(loads);
  if (!(span > 0) || !(area > 0) || loads.length <= 1) return undefined;
  const scale = b.estMs / span;
  const level = (coresOf(b) * span) / area; // cores per busy worker, so that the mean is coresOf(b)
  const out = [{ atMs: 0, cpu: level * (o > 0 ? 1 : loads.length) }];
  if (o > 0) out.push({ atMs: o * scale, cpu: level * loads.length });
  for (let j = loads.length - 1; j >= 1; j--) if (loads[j] < loads[j - 1]) out.push({ atMs: (o + loads[j]) * scale, cpu: level * j });
  return out;
}

/**
 * The planner's speeds as a rate model: processor sharing (C / demand when the cores asked for
 * exceed C), times the suite's rate alone at n, its workers running at once (selfFactor), and the
 * units' part slowed by f(n) / f(k) while other batches of the suite run beside it and by c while
 * suites it interferes with run beside it (see simulateDirect).
 */
export function planRates(ctx: PlanContext): RateModel {
  return {
    speeds(running, machine) {
      const demand = sum(running.map(cpuNow));
      const cap = capacityOf(ctx, machine.cores);
      const rate = demand <= cap ? 1 : cap / demand;
      const work = running.filter((r) => r.node.kind === 'batch');
      return running.map((r) => {
        if (r.node.cpu === 0) return 1;
        if (r.node.kind !== 'batch') return rate;
        const suite = r.node.group!;
        const mine = work.filter((x) => x.node.group === suite);
        const n = sum(mine.map((x) => x.node.workers ?? 1));
        const base = rate * selfFactor(ctx, suite, n, sum(mine.map(cpuNow)));
        const k = r.node.workers ?? 1;
        const stretch = ctx.est.stretch && n > k ? ctx.est.stretch(suite, n) / ctx.est.stretch(suite, k) : 1;
        const others = work.filter((x) => x.node.group !== suite);
        let c = 1;
        if (ctx.est.interferenceWorkers && others.length) {
          const w: Record<string, number> = {};
          for (const x of others) w[x.node.group!] = (w[x.node.group!] ?? 0) + (x.node.workers ?? 1);
          c = ctx.est.interferenceWorkers(suite, w);
        } else if (ctx.est.interference && others.length) c = ctx.est.interference(suite, [...new Set(others.map((x) => x.node.group!))]);
        if (stretch === 1 && c === 1) return base;
        const u = r.node.workMs > 0 ? Math.max(0, 1 - (r.node.fixedMs ?? 0) / r.node.workMs) : 0;
        return base / (1 - u + u * stretch * c);
      });
    },
  };
}

/** The batches' places in a graph simulation, by start. */
export function scheduleOf(batches: Batch[], r: ReturnType<typeof simulateGraph>): ScheduledBatch[] {
  return batches
    .map((b) => ({ batch: b, startMs: r.timings.get(b.id)!.startMs, endMs: r.timings.get(b.id)!.endMs }))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

/** Rigid list scheduling: never more workers than cores. */
export const listSchedule = (ctx: PlanContext, batches: Batch[], priority: Priority = 'lpt') => simulate(ctx, batches, priority, ctx.config.cores);

/** Everything as soon as its services are up; the OS shares the cores. */
export const processorSharing = (ctx: PlanContext, batches: Batch[]) => simulate(ctx, batches, 'release', Infinity);

/**
 * What a suite's own threads take from its speed beyond processor sharing, with n of its workers
 * running at once and asking for that many cores: its rate alone at n, over the rate processor
 * sharing gives it alone (a suite asking for more than C cores shares them with itself), at most 1.
 */
export function selfFactor(ctx: PlanContext, suite: string, n: number, cores: number): number {
  if (!ctx.est.selfRate) return 1;
  return Math.min(1, ctx.est.selfRate(suite, n) / Math.min(1, capacityOf(ctx, ctx.config.cores) / cores));
}

/**
 * The cores the batches share on a machine of these: less what the tests do not get when they
 * want them all (the hypervisor's steal, ppr itself: ctx.est.lostCores), at least half. Admission
 * still counts all of them; only the sharing has fewer. A batch alone that asks for more than these
 * shares them with itself the same way, so selfFactor divides by the same share and its time alone
 * stays what was learned alone.
 */
export const capacityOf = (ctx: PlanContext, cores: number) => Math.max(cores / 2, cores - (ctx.est.lostCores?.() ?? 0));

export function sequentialSchedule(ctx: PlanContext, batches: Batch[]): ScheduledBatch[] {
  return scheduleOf(batches, simulateGraph(planGraph(ctx, batches, { order: 'given', chain: true }), { rates: planRates(ctx), admitCap: () => Infinity }));
}

/** sequentialSchedule before the task graph: the reference it must agree with. */
export function sequentialDirect(ctx: PlanContext, batches: Batch[]): ScheduledBatch[] {
  let t = 0;
  return batches.map((b) => {
    const start = Math.max(t, releaseMs(ctx, suiteOf(ctx, b.suite)));
    // alone, but a batch asking for more than C cores still shares them with itself, and its
    // threads may wait for each other (selfFactor), step by step of its profile
    const cap = capacityOf(ctx, ctx.config.cores);
    const steps = profileOf(ctx, b) ?? [{ atMs: 0, cpu: coresOf(b) }];
    t = start;
    steps.forEach((x, i) => {
      const len = Math.min(b.estMs, steps[i + 1]?.atMs ?? b.estMs) - Math.min(b.estMs, x.atMs);
      if (len > 0) t += (len * Math.max(1, x.cpu / cap)) / selfFactor(ctx, b.suite, b.workers, x.cpu);
    });
    return { batch: b, startMs: start, endMs: t };
  });
}

export const makespan = (s: ScheduledBatch[]) => Math.max(0, ...s.map((x) => x.endMs));

/**
 * When each unit's failure would be known for good in a schedule. A unit its suite retries when it
 * breaks (ctx.retriesWhenBroken, else the suite's retries) is known when its last retry ends: the
 * retries follow its batch's attempt, every unit of it (src/executor.ts runBatch), so its batch's
 * length when it fails (batchMsWhen; a unit less likely than PROBE_MIN to fail, the batch's estimate
 * and its retries; without failing times, the batch's end). Else a runner that
 * streams results reports a unit when it ends (its batch's units in order on k workers, scaled to
 * the batch's simulated length), any other at its batch's end.
 */
export function knownTimes(ctx: PlanContext, s: ScheduledBatch[]): { unit: Unit; ms: number }[] {
  const out: { unit: Unit; ms: number }[] = [];
  for (const x of s) {
    const b = x.batch;
    const scale = b.estMs > 0 ? (x.endMs - x.startMs) / b.estMs : 1;
    const suite = suiteOf(ctx, b.suite);
    const fc = ctx.est.failCase;
    const retried = (u: Unit) => (fc ? (ctx.retriesWhenBroken?.(u, fc(u, b.workers).testMs) ?? suite.retries ?? 0) : (suite.retries ?? 0)) > 0;
    const live = ctx.live?.(b.suite);
    const o = ctx.est.overheadMs(b.suite);
    const loads = Array.from({ length: Math.max(1, b.workers) }, () => 0);
    // (each unit's time once: the batch's length when one of them fails asks for all of them)
    const ms = new Map(b.units.map((u) => [u, ctx.est.unitMs(u, b.workers)]));
    const msOf = (u: Unit) => ms.get(u)!;
    for (const u of b.units) {
      let i = 0;
      for (let j = 1; j < loads.length; j++) if (loads[j] < loads[i]) i = j;
      loads[i] += msOf(u);
      // (the attempt worked out again only for a unit likely enough to fail to count: E[V] weighs each by its chance)
      if (retried(u)) out.push({ unit: u, ms: x.startMs + (!fc ? b.estMs : riskOfUnit(u) >= PROBE_MIN ? batchMsWhen(ctx, b, (v) => v === u, msOf) : b.estMs + retriesMsOf(ctx, b, u)) * scale });
      else out.push({ unit: u, ms: live ? x.startMs + (o + loads[i]) * scale : x.endMs });
    }
  }
  return out.sort((a, b) => a.ms - b.ms);
}

/** E[time to the verdict]: the first failure known, or the end if nothing fails (independent risks). */
export function expectedVerdictMs(ctx: PlanContext, s: ScheduledBatch[]): number {
  const { failing, pass } = verdictParts(ctx, s);
  return failing + pass * makespan(s);
}

/**
 * E[V | a failure]: when the first failure is known for good, in a run that has one (undefined: no
 * unit with a risk). What a failing run's verdict is to be compared with (src/kpi.ts, §85): E[V]
 * also counts the end of the runs that pass.
 */
export function expectedFailingVerdictMs(ctx: PlanContext, s: ScheduledBatch[]): number | undefined {
  const { failing, pass } = verdictParts(ctx, s);
  return pass < 1 - 1e-9 ? failing / (1 - pass) : undefined;
}

/** Σ t_i p_i Π_{j<i}(1 − p_j), in the order the units are known, and the chance that none fails */
function verdictParts(ctx: PlanContext, s: ScheduledBatch[]): { failing: number; pass: number } {
  let pass = 1;
  let failing = 0;
  for (const { unit, ms } of knownTimes(ctx, s)) {
    const p = riskOfUnit(unit);
    failing += pass * p * ms;
    pass *= 1 - p;
  }
  return { failing, pass };
}

/**
 * A batch's length when these of its units fail (the rest as estimated): a failing unit's failing
 * tests take their failing time and its other tests their share of its passing time
 * (Estimates.failCase), and the failing tests run again as often as the retry rule lets them
 * (ctx.retriesWhenBroken, else the suite's retries), each retry a new invocation over them on as
 * many workers as there are tests (at most k), right after the attempt before: a batch holds its
 * cores through its retries (src/executor.ts, retryOf). A runner that spreads a file's tests over
 * its workers (parallelTests) has the failing tests as items of their own in the batch's order
 * (the attempt's list schedule, as batchOf's; the retries' by LPT), any other the unit's tests one
 * after another. Without failing times, the estimate.
 */
export function batchMsWhen(ctx: PlanContext, b: Batch, failing: (u: Unit) => boolean, unitMs = (u: Unit) => ctx.est.unitMs(u, b.workers)): number {
  const fc = ctx.est.failCase;
  if (!fc || !b.units.some(failing)) return b.estMs;
  const suite = suiteOf(ctx, b.suite);
  const overhead = ctx.est.overheadMs(b.suite);
  const items = (c: FailItems, passingMs = 0) => failItems(suite, c, passingMs);
  const broken: { u: Unit; failing: number; retries: number }[] = [];
  const first: number[] = [];
  for (const u of b.units) {
    if (!failing(u)) {
      first.push(unitMs(u));
      continue;
    }
    const c = fc(u, b.workers);
    first.push(...items(c, (unitMs(u) * (c.tests - c.failing)) / c.tests));
    broken.push({ u, failing: c.failing, retries: ctx.retriesWhenBroken?.(u, c.testMs) ?? suite.retries ?? 0 });
  }
  let ms = overhead + listMakespan(first, b.workers);
  for (let i = 1; ; i++) {
    const again = broken.filter((x) => x.retries >= i);
    if (!again.length) break;
    const k = Math.max(1, Math.min(b.workers, sum(again.map((x) => x.failing))));
    ms += overhead + lptMakespan(again.flatMap((x) => items(fc(x.u, k))), k);
  }
  return ms;
}

type FailItems = { failing: number; testMs: number; fixedMs: number };
/** a failing unit's items in a batch's schedule: its failing tests (apart where the runner spreads a file's tests), and its passing ones' time */
const failItems = (suite: SuiteSpec, c: FailItems, passingMs = 0) =>
  suite.parallelTests ? [c.fixedMs + c.testMs, ...Array.from({ length: c.failing - 1 }, () => c.testMs), ...(passingMs > 0 ? [passingMs] : [])] : [c.fixedMs + c.failing * c.testMs + passingMs];

/** the retries of one broken unit after its batch's attempt (batchMsWhen's, for that unit alone) */
function retriesMsOf(ctx: PlanContext, b: Batch, u: Unit): number {
  const fc = ctx.est.failCase;
  if (!fc) return 0;
  const suite = suiteOf(ctx, b.suite);
  const c = fc(u, b.workers);
  const retries = ctx.retriesWhenBroken?.(u, c.testMs) ?? suite.retries ?? 0;
  if (!retries) return 0;
  const k = Math.max(1, Math.min(b.workers, c.failing));
  return retries * (ctx.est.overheadMs(b.suite) + lptMakespan(failItems(suite, fc(u, k)), k));
}

/** the schedule again, in the order given (the executor's queue: the plan's batches by start), under an admission cap */
export const simulateGiven = (ctx: PlanContext, batches: Batch[], admit = ctx.config.cores): ScheduledBatch[] =>
  scheduleOf(batches, simulateGraph(planGraph(ctx, batches, { order: 'given' }), { rates: planRates(ctx), admitCap: () => admit }));

/** a unit with p at least this fails in the most likely case, the one expectedEndMs expands around */
const LIKELY = 0.5;
/** at most this many cases of each part of expectedEndMs are simulated again; the rest as below */
export const CASES_MAX = 4;

/**
 * E[time to the end] when the change may break units. Which units fail together comes from a mixture
 * of two joint distributions, each keeping every unit's risk as its chance of failing:
 *  - with weight rho (Estimates.coFailure, learned from the runs in which units failed), one break
 *    takes them down together: one uniform U for the run, and every unit with risk above it fails
 *    (comonotone: a unit fails only when every riskier one does). Its cases are the j riskiest
 *    units, j = 1..n, the j-th with chance p_(j) - p_(j+1).
 *  - with weight 1 - rho, each fails on its own (independent). Its 2^n cases are expanded around the
 *    most likely one S0 (the units with risk >= LIKELY failing): T(S0) plus, for each unit, its
 *    chance of being otherwise (p, or 1 - p for one in S0) times what that alone changes. Exact
 *    while at most one unit is otherwise; with small risks the first-order sum of each unit failing.
 * A case's end comes from simulating the plan again in its order (resim, default simulateGiven), the
 * failing units' batches longer by their failing time and retries (batchMsWhen), so that a batch
 * waiting for the cores a longer one holds starts later too. At most CASES_MAX cases of each part
 * are simulated: of the first, all units failing and the likeliest others, a case left out taking
 * the end of the next one simulated (more units failing); of the second, the units whose case moves
 * their batch's end most (chance times how much), the others taking their batch's later end alone.
 * The expectation is the schedule's end plus each case's chance times how much later it ends than
 * the plan simulated again with nothing failing. Without failing times, or nothing risky, the end.
 */
export function expectedEndMs(ctx: PlanContext, s: ScheduledBatch[], resim?: (batches: Batch[]) => ScheduledBatch[], casesMax = CASES_MAX): number {
  const end = makespan(s);
  if (!ctx.est.failCase) return end;
  const risky = s.flatMap((x) => x.batch.units).filter((u) => riskOfUnit(u) > 0);
  if (!risky.length) return end;
  const order = [...s].sort((a, b) => a.startMs - b.startMs).map((x) => x.batch);
  const again = resim ?? ((bs: Batch[]) => simulateGiven(ctx, bs));
  const index = new Map(risky.map((u, i) => [u, i]));
  const batchOfUnit = new Map(order.flatMap((b) => b.units.map((u) => [u, b] as const)));
  const lengths = new Map<string, number>();
  const lengthWhen = (b: Batch, failing: Set<Unit>) => {
    const key = `${b.id}\0${b.units.filter((u) => failing.has(u)).map((u) => index.get(u)).join(',')}`;
    let ms = lengths.get(key);
    if (ms === undefined) lengths.set(key, (ms = batchMsWhen(ctx, b, (u) => failing.has(u))));
    return ms;
  };
  const cases = new Map<string, ScheduledBatch[]>();
  const scheduleWhen = (failing: Set<Unit>) => {
    const key = [...failing].map((u) => index.get(u)!).sort((a, b) => a - b).join(',');
    let x = cases.get(key);
    if (x === undefined) cases.set(key, (x = again(order.map((b) => (b.units.some((u) => failing.has(u)) ? { ...b, estMs: lengthWhen(b, failing) } : b)))));
    return x;
  };
  const endWhen = (failing: Set<Unit>) => makespan(scheduleWhen(failing));
  const t0 = endWhen(new Set());
  const rho = Math.min(1, Math.max(0, ctx.est.coFailure ?? 0));

  let together = 0;
  if (rho > 0) {
    const byRisk = [...risky].sort((a, b) => riskOfUnit(b) - riskOfUnit(a));
    const chance = byRisk.map((u, j) => riskOfUnit(u) - (j + 1 < byRisk.length ? riskOfUnit(byRisk[j + 1]) : 0));
    const n = byRisk.length;
    const simulated = new Set([n - 1, ...chance.map((p, j) => ({ p, j })).filter((x) => x.p > 0 && x.j < n - 1).sort((a, b) => b.p - a.p).slice(0, casesMax - 1).map((x) => x.j)]);
    let next = Infinity;
    for (let j = n - 1; j >= 0; j--) {
      if (simulated.has(j)) next = endWhen(new Set(byRisk.slice(0, j + 1)));
      if (chance[j] > 0) together += chance[j] * (next - t0);
    }
  }

  let apart = 0;
  if (rho < 1) {
    const likely = new Set(risky.filter((u) => riskOfUnit(u) >= LIKELY));
    const sl = scheduleWhen(likely);
    const tl = makespan(sl);
    // a case not simulated: its batch's end alone moves
    const alone = (b: Batch, longer: number) => Math.max(...sl.map((x) => x.endMs + (x.batch.id === b.id ? longer : 0))) - tl;
    apart = tl - t0;
    const others = risky.map((u) => {
      const other = new Set(likely);
      if (likely.has(u)) other.delete(u);
      else other.add(u);
      const b = batchOfUnit.get(u)!;
      const longer = lengthWhen(b, other) - lengthWhen(b, likely);
      return { other, p: likely.has(u) ? 1 - riskOfUnit(u) : riskOfUnit(u), longer, alone: alone(b, longer) };
    });
    const ranked = [...others].sort((a, b) => b.p * Math.abs(b.longer) - a.p * Math.abs(a.longer));
    const simulated = new Set(ranked.slice(0, casesMax));
    for (const o of others) apart += o.p * (simulated.has(o) ? endWhen(o.other) - tl : o.alone);
  }
  return end + rho * together + (1 - rho) * apart;
}
const area = (s: ScheduledBatch[]) => sum(s.map((x) => (x.endMs - x.startMs) * coresOf(x.batch)));

/**
 * Lower bound on any schedule within the model, with every unit duration d
 * taken at the k where the suite's units are shortest (they depend on k):
 *  - area: every suite needs at least w * (O + sum(d)) core-ms (one batch, one
 *    worker is the cheapest shape), and the batches share C cores less those
 *    lost to steal and ppr (capacityOf);
 *  - longest suite: a suite cannot finish before its services are up, plus O,
 *    plus max(its longest unit, its work spread over every slot it can use).
 *    Slots are C / w (the workers the cores keep at full speed), or at most
 *    k_max if the suite cannot be split, and never
 *    more than its resources allow (a per-worker resource of capacity c
 *    admits c workers, a per-batch one c batches of k_max workers);
 *  - resource: a resource of capacity c is held for at least O + sum(d)
 *    worker-ms by a per-worker suite (k workers for O + sum(d)/k), and for
 *    at least O + sum(d)/k_max ms by a per-batch suite, so its users need
 *    their summed holding time over c.
 */
export function lowerBound(ctx: PlanContext): LowerBound {
  const caps = new Map((ctx.config.resources ?? []).map((r) => [r.name, r.capacity]));
  const held = new Map<string, number>();
  let areaWork = 0;
  let longestSuiteMs = 0;
  let longestSuite = '';
  for (const s of ctx.config.suites) {
    const kMax = maxWorkers(ctx, s);
    // the k at which the units are shortest: f(k) scales them all alike
    const ds = range(1, kMax)
      .map((k) => (ctx.units.get(s.name) ?? []).map((u) => ctx.est.unitMs(u, k)))
      .reduce((a, b) => (sum(b) < sum(a) ? b : a));
    if (ds.length === 0) continue;
    const o = ctx.est.overheadMs(s.name);
    const w = weightOf(ctx, s);
    areaWork += w * (o + sum(ds));
    let slots = s.splittable === false ? Math.min(kMax, ctx.config.cores / w) : ctx.config.cores / w;
    for (const [r, mode] of Object.entries(s.resources ?? {})) {
      const cap = caps.get(r) ?? Infinity;
      slots = Math.min(slots, mode === 'per-worker' ? cap : cap * kMax);
      held.set(r, (held.get(r) ?? 0) + (mode === 'per-worker' ? o + sum(ds) : o + sum(ds) / kMax));
    }
    const lb = releaseMs(ctx, s) + o + Math.max(Math.max(...ds), sum(ds) / slots);
    if (lb > longestSuiteMs) [longestSuiteMs, longestSuite] = [lb, s.name];
  }
  let resourceMs = 0;
  let resource = '';
  for (const [r, t] of held) {
    const ms = t / (caps.get(r) ?? Infinity);
    if (ms > resourceMs) [resourceMs, resource] = [ms, r];
  }
  const areaMs = areaWork / capacityOf(ctx, ctx.config.cores);
  const ms = Math.max(areaMs, longestSuiteMs, resourceMs);
  return {
    ms,
    binding: ms === areaMs ? 'area' : ms === longestSuiteMs ? 'longest-suite' : 'resource',
    areaMs,
    longestSuiteMs,
    longestSuite,
    resourceMs,
    resource,
  };
}

const defaultWorkers = (ctx: PlanContext, s: SuiteSpec) =>
  Math.max(1, Math.min(s.defaultWorkers ?? ctx.config.cores, maxWorkers(ctx, s)));

/** `npm test` style: one runner after the other, each with its own default parallelism. */
export function planSequential(ctx: PlanContext): Plan {
  let batches = ctx.config.suites.flatMap((s) => makeBatches(ctx, s, { m: 1, k: defaultWorkers(ctx, s) }));
  // fail-first: one after the other by P(fails) / time (the sequential search rule)
  if (ctx.order === 'fail-first') batches = [...batches].sort((a, b) => priorityKey('risk', b, () => 0) - priorityKey('risk', a, () => 0));
  batches = orderWithinBatches(ctx, batches);
  const schedule = sequentialSchedule(ctx, batches);
  return { strategy: 'sequential', cores: ctx.config.cores, admitCores: ctx.config.cores, batches, schedule, estMakespanMs: makespan(schedule), ...verdictOf(ctx, schedule, (bs) => sequentialSchedule(ctx, bs)), lowerBound: lowerBound(ctx) };
}

const hasRisk = (ctx: PlanContext) => [...ctx.units.values()].some((us) => us.some((u) => riskOfUnit(u) > 0));
const failingVerdictOf = (ctx: PlanContext, schedule: ScheduledBatch[]) => ((ms) => (ms === undefined ? {} : { estFailingVerdictMs: ms }))(expectedFailingVerdictMs(ctx, schedule));
const verdictOf = (ctx: PlanContext, schedule: ScheduledBatch[], resim: (bs: Batch[]) => ScheduledBatch[], cached?: { verdict: number; end: number }) => ({
  ...(ctx.order === 'fail-first' ? { estVerdictMs: cached?.verdict ?? expectedVerdictMs(ctx, schedule) } : {}),
  ...(hasRisk(ctx) ? failingVerdictOf(ctx, schedule) : {}),
  ...(hasRisk(ctx) && ctx.est.failCase ? { estEndMs: cached?.end ?? expectedEndMs(ctx, schedule, resim) } : {}),
});

/** Every runner at once with its own default parallelism, the OS shares the cores. */
export function planParallel(ctx: PlanContext): Plan {
  const batches = orderWithinBatches(ctx, ctx.config.suites.flatMap((s) => makeBatches(ctx, s, { m: 1, k: defaultWorkers(ctx, s) })));
  const schedule = processorSharing(ctx, batches);
  return { strategy: 'parallel', cores: ctx.config.cores, admitCores: Infinity, batches, schedule, estMakespanMs: makespan(schedule), ...verdictOf(ctx, schedule, (bs) => simulateGiven(ctx, bs, Infinity)), lowerBound: lowerBound(ctx) };
}

export interface SearchTrace {
  shapes: Record<string, Shape>;
  priority: Priority;
  /** admission cap as a multiple of the core count (Infinity = no cap) */
  admitFactor: number;
  evaluations: number;
}

export interface OptimizeOptions {
  /** A confirmed failure ends the run: a shorter verdict can pay for an extra batch. */
  bail?: boolean;
  /** Admission caps to consider, as multiples of the core count. [1] = rigid, never oversubscribe. */
  admitFactors?: number[];
  /** Shapes to keep as given instead of searching them, by suite. */
  fixed?: Record<string, Shape>;
}

/** A boundary inside a tie. The leading files can retry before the rest start. */
function detectorPrefix(ctx: PlanContext, suite: SuiteSpec, units: Unit[]): number {
  const n = units.findIndex((u) => !ctx.detectedMutation?.(u));
  if (n <= 0) return 0;
  const left = units[n - 1];
  const right = units[n];
  if (isRisky(left) !== isRisky(right) || orderScore(ctx, left, 1) !== orderScore(ctx, right, 1)) return 0;
  const retried = units.slice(0, n).some((u) => {
    const testMs = ctx.est.failCase?.(u, 1).testMs ?? ctx.est.unitMs(u, 1);
    return (ctx.retriesWhenBroken?.(u, testMs) ?? suite.retries ?? 0) > 0;
  });
  return retried ? n : 0;
}

/**
 * Coordinate descent over per-suite shapes, scored by simulation: the end (the expected end when
 * the change may break units: expectedEndMs), then core-time; or, fail-first, the expected time to
 * the verdict plus the expected end, then the end (the shapes include probes, the priorities
 * P(fails) / time). The verdict ends the wait to start on a fix, the end the wait for every failure
 * and the machine: a plan that brings the first failure in sooner but runs the tests a change
 * breaks one after another (three 30s timeouts in a batch of one worker) loses on the second.
 */
export function planOptimized(ctx: PlanContext, opts: OptimizeOptions = {}): Plan & { search: SearchTrace } {
  const suites = ctx.config.suites.filter((s) => (ctx.units.get(s.name)?.length ?? 0) > 0);
  const fixed = opts.fixed ?? {};
  const shapes = new Map<string, Shape>(suites.map((s) => [s.name, fixed[s.name] ?? { m: 1, k: maxWorkers(ctx, s) }]));
  const failFirst = ctx.order === 'fail-first';
  const priorities: Priority[] = failFirst ? ['risk', 'lpt', 'area', 'release'] : ['lpt', 'area', 'release'];
  const admitFactors = opts.admitFactors ?? [1];
  let evaluations = 0;
  const risky = hasRisk(ctx);
  type Cand = { ms: number; end: number; area: number; verdict: number; priority: Priority; admitFactor: number; schedule: ScheduledBatch[]; batches: Batch[] };
  // the order and the admission cap of a shape for the verdict and the end with nothing failing;
  // the shapes with their expected end (each is some 15 simulations: once a shape)
  const evaluate = (sh: Map<string, Shape>) => {
    const batches = suites.flatMap((s) => makeBatches(ctx, s, sh.get(s.name)!));
    let best: Cand | undefined;
    for (const f of admitFactors)
      for (const p of priorities) {
        evaluations++;
        const schedule = simulate(ctx, batches, p, ctx.config.cores * f);
        const ms = makespan(schedule);
        const cand = { ms, end: ms, area: area(schedule), verdict: failFirst ? expectedVerdictMs(ctx, schedule) : 0, priority: p, admitFactor: f, schedule, batches };
        if (!best || better(cand, best)) best = cand;
      }
    if (risky) best!.end = expectedEndMs(ctx, best!.schedule, (bs) => simulateGiven(ctx, bs, ctx.config.cores * best!.admitFactor));
    return best!;
  };
  const byEnd = (a: Cand, b: Cand) => a.end < b.end - 0.5 || (Math.abs(a.end - b.end) <= 0.5 && a.area < b.area - 0.5);
  const score = (c: Cand) => (failFirst ? c.verdict : 0) + c.end;
  const better = (a: Cand, b: Cand) => (failFirst ? score(a) < score(b) - 0.5 || (Math.abs(score(a) - score(b)) <= 0.5 && byEnd(a, b)) : byEnd(a, b));

  let current = evaluate(shapes);
  for (let iter = 0; iter < 50; iter++) {
    let improved = false;
    for (const s of suites) {
      if (fixed[s.name]) continue;
      for (const shape of shapesFor(ctx, s)) {
        const trial = new Map(shapes);
        trial.set(s.name, shape);
        const cand = evaluate(trial);
        if (better(cand, current)) {
          current = cand;
          shapes.set(s.name, shape);
          improved = true;
        }
      }
    }
    if (!improved) break;
  }
  const chosen = [...current.schedule].sort((a, b) => a.startMs - b.startMs).map((s) => s.batch);
  let order = orderWithinBatches(ctx, chosen);
  const admitCores = ctx.config.cores * current.admitFactor;
  const resim = (bs: Batch[]) => simulateGiven(ctx, bs, admitCores);
  let schedule = order === chosen ? current.schedule : resim(order);
  // Only a run that stops at the verdict saves the tail. Compare E[V] including the
  // extra launch on green runs, keeping the order, workers and other suites in place.
  if (opts.bail && failFirst && ctx.detectedMutation) {
    for (const suite of suites) {
      const name = suite.name;
      const shape = shapes.get(name)!;
      if (fixed[name] || suite.splittable === false || shape.m !== 1 || shape.k !== 1) continue;
      let units = order.find((b) => b.suite === name)!.units;
      if (shape.probe) {
        // Do not move work across concurrent batches. A wholly tied serial run
        // can already have one-file probes, even with no ties left inside them.
        if (suites.length !== 1 || ctx.config.cores !== 1) continue;
        const all = ctx.units.get(name)!;
        if (!all.every((u) => riskOfUnit(u) === riskOfUnit(all[0]) && isRisky(u) === isRisky(all[0])
          && ctx.est.unitMs(u, 1) === ctx.est.unitMs(all[0], 1)) || !all.some((u) => u.path !== all[0].path)) continue;
        const selection = ctx.mutationSelection;
        if (selection && !selection.generatedSuites.includes(name) && !selection.cachedSuites?.includes(name)) selection.load(name);
        units = failFirstOrder(ctx, all, 1);
      }
      const detectorProbe = detectorPrefix(ctx, suite, units);
      if (!detectorProbe) continue;
      const split = { m: 1, k: 1, detectorProbe };
      const candidates: Shape[] = [split];
      if (detectorProbe > 1) candidates.push({ ...split, apart: true });
      if (shape.apart && shape.probe && shape.probe > detectorProbe) candidates.push({ ...shape, detectorProbe });
      for (const option of candidates) {
        const batches = makeBatches(ctx, suite, option);
        const candidate = shape.probe ? batches : order.flatMap((b) => b.suite === name ? batches : [b]);
        const trial = resim(candidate);
        evaluations++;
        const gain = expectedVerdictMs(ctx, schedule) - expectedVerdictMs(ctx, trial);
        // Equal estimates: prefer the same one-file probes with detectors first.
        if (gain > 0.5 || (gain >= 0 && shape.apart && option.apart && (option.probe ?? detectorProbe) === shape.probe)) {
          shapes.set(name, option);
          order = candidate;
          schedule = trial;
        }
      }
    }
  }
  return {
    strategy: 'optimized',
    cores: ctx.config.cores,
    admitCores,
    batches: order,
    schedule,
    estMakespanMs: makespan(schedule),
    ...verdictOf(ctx, schedule, resim, order === chosen ? current : undefined),
    lowerBound: lowerBound(ctx),
    search: { shapes: Object.fromEntries(shapes), priority: current.priority, admitFactor: current.admitFactor, evaluations },
  };
}

export function plan(ctx: PlanContext, strategy: Plan['strategy'], opts: OptimizeOptions = {}): Plan {
  if (strategy === 'sequential') return planSequential(ctx);
  if (strategy === 'parallel') return planParallel(ctx);
  return planOptimized(ctx, opts);
}
