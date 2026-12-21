// --budget: a run that has this long, from ppr's start to its tests' end (§98). It runs the units
// most likely to fail for their time, as many as the estimates fit in the budget, and stops at
// the budget whatever is still running.
//
// Which units: the chance that a run catches a failure among the units it runs is 1 - prod(1 - p),
// for units that fail apart (src/risk.ts gives each unit's p). Taking a set of units of most
// sum(-ln(1 - p)) for the time there is is a knapsack: greedily, by -ln(1 - p) per millisecond of
// the unit, each one taken while the run's estimated end with it is within the budget (one that
// does not fit is passed over: a shorter one after it may). The run's end, quickly: each suite's
// units on its workers longest first, after its services and start-up, and no less than all the
// work on all the cores. The plan of what was taken is then checked against the time that is left
// (src/cli.ts), and a plan over it takes fewer units. Both use the estimates as this machine's runs
// have borne them out: the recent runs' actual time over their estimate (estimateBias).

import { type KpiRecord, quantile } from './kpi.ts';
import { lptMakespan } from './planner.ts';
import type { Unit } from './model.ts';

/** a duration: 90, 90s, 1.5m, 1m30s, 500ms, 1h (a bare number is seconds); undefined when it is not one */
export function parseDuration(text: string): number | undefined {
  const t = text.trim();
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t) * 1000;
  const unit: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };
  let ms = 0;
  let rest = t;
  if (!rest) return undefined;
  while (rest) {
    const m = /^(\d+(?:\.\d+)?)(ms|s|m|h)/.exec(rest);
    if (!m) return undefined;
    ms += Number(m[1]) * unit[m[2]];
    rest = rest.slice(m[0].length);
  }
  return ms;
}

/**
 * a unit to choose: its suite's, how long it takes on its suite's workers, its chance to fail. A unit
 * whose tests a change touches unevenly comes as two (§99): its part, the tests likeliest to fail
 * (bestPart; the unit with them), and the rest of it (restOf: that part), taken only after the
 * part, and then run with it as the unit whole.
 */
export interface BudgetCandidate {
  unit: Unit;
  ms: number;
  p: number;
  restOf?: BudgetCandidate;
}

/** what a suite's units take besides their own times, and how many run at once */
export interface BudgetSuite {
  /** its services' start (the planner's releaseMs) */
  releaseMs: number;
  /** its runner's start-up and end, once per batch */
  overheadMs: number;
  /** how many of its units run at once (its batches' workers together) */
  workers: number;
}

export interface BudgetPick {
  keep: BudgetCandidate[];
  left: BudgetCandidate[];
  /** the run's end, estimated quickly, with what is kept */
  estMs: number;
  /** the chance a failure is among the kept units (1 - prod(1 - p)), and among all of them */
  catchKept: number;
  catchAll: number;
}

const weightOf = (p: number) => -Math.log(1 - Math.min(0.999, Math.max(0, p)));

/** the quick estimate of a run's end: each suite longest first on its workers, and all the work on the cores */
export function quickEndMs(keep: BudgetCandidate[], suites: (name: string) => BudgetSuite, cores: number): number {
  // a part and its rest, both kept: one unit
  const whole = new Map<BudgetCandidate, number>();
  const kept = new Set(keep);
  for (const c of keep) {
    const head = c.restOf && kept.has(c.restOf) ? c.restOf : c;
    whole.set(head, (whole.get(head) ?? 0) + c.ms);
  }
  const by = new Map<string, number[]>();
  for (const [c, ms] of whole) by.set(c.unit.suite, [...(by.get(c.unit.suite) ?? []), ms]);
  let end = 0;
  let work = 0;
  let least = Infinity;
  for (const [name, ms] of by) {
    const s = suites(name);
    end = Math.max(end, s.releaseMs + s.overheadMs + lptMakespan(ms, Math.max(1, Math.min(s.workers, ms.length))));
    work += ms.reduce((a, x) => a + x, 0);
    least = Math.min(least, s.releaseMs + s.overheadMs);
  }
  return by.size ? Math.max(end, least + work / Math.max(1, cores)) : 0;
}

/** the recent runs it learns the estimates' bias from */
export const BIAS_RUNS = 20;

/**
 * How much longer than estimated a run takes here: the median of actual / estimated over the last
 * BIAS_RUNS runs that ran to the end and passed (kpi.jsonl; a run --bail or --budget stopped, or one
 * that failed, is no measure of it), at least 1 and at most 2; 1 with fewer than 3 such runs.
 */
export function estimateBias(rs: KpiRecord[]): { ratio: number; runs: number } {
  const ended = rs.filter((r) => !r.bailed && !r.budget?.cut && !r.failed.length && r.estWallMs > 0 && r.wallMs > 0).slice(-BIAS_RUNS);
  if (ended.length < 3) return { ratio: 1, runs: ended.length };
  return { ratio: Math.min(2, Math.max(1, quantile(ended.map((r) => r.wallMs / r.estWallMs), 0.5)!)), runs: ended.length };
}

/** of a unit's time (its per-unit overhead in it), what a share of its tests takes: the overhead whole, the rest in share */
export const partMs = (ms: number, overheadMs: number, share: number) => (share >= 1 ? ms : Math.min(ms, overheadMs) + Math.max(0, ms - overheadMs) * share);

/** a test of a unit that a change touches: its name, its learned time, its chance to fail */
export interface PartTest {
  name: string[];
  ms: number;
  p: number;
}

/**
 * Of a unit's tests a change touches, the ones to take apart from the rest of it (§99): the likeliest
 * to fail, those as likely together (taken as independent), the ones of them most likely to fail for
 * the time they take (the unit's overhead whole, then their share of the rest of its time: partMs).
 * Tests are told apart by their chances alone, not by their times: as likely, the shorter of them
 * would be no likelier to fail, and a unit whose tests are all as likely is not taken apart. None
 * (undefined) either when the part is no likelier for its time than the unit whole: all its tests,
 * the touched ones and the others (restIdle: their own rates together; all: how many it has).
 */
export function bestPart(tests: PartTest[], all: number, unitMs: number, overheadMs: number, wholeMs: number, restIdle: number) {
  if (!tests.length || !(wholeMs > 0) || !(unitMs > 0)) return undefined;
  const w = (t: PartTest) => weightOf(t.p);
  const by = [...tests].sort((a, b) => w(b) - w(a) || a.ms - b.ms);
  const total = by.reduce((a, t) => a + w(t), 0);
  const whole = (total + weightOf(restIdle)) / unitMs;
  let best: { n: number; ms: number; weight: number; share: number; v: number } | undefined;
  let sum = 0;
  let weight = 0;
  for (let n = 1; n <= by.length && n < all; n++) {
    sum += by[n - 1].ms;
    weight += w(by[n - 1]);
    // a part ends where the chances do: those as likely as the last go with it
    if (n < by.length && w(by[n]) >= w(by[n - 1]) * (1 - 1e-9)) continue;
    const share = Math.min(1, Math.max(0.05, sum / wholeMs));
    const ms = partMs(unitMs, overheadMs, share);
    const v = weight / Math.max(1, ms);
    if (!best || v > best.v) best = { n, ms, weight, share, v };
  }
  if (!best || best.v <= whole) return undefined;
  const chance = (x: number) => 1 - Math.exp(-x);
  return { tests: by.slice(0, best.n).map((t) => t.name), ms: best.ms, p: chance(best.weight), share: best.share, restP: chance(total - best.weight + weightOf(restIdle)) };
}

const catchOf = (cs: BudgetCandidate[]) => 1 - cs.reduce((a, c) => a * (1 - Math.min(1, Math.max(0, c.p))), 1);

/**
 * The units to run in availMs: by -ln(1 - p) per ms, each taken while the quick estimate of the end
 * stays within availMs. Equal weights per ms: the shorter first. A unit that cannot fit is left. A
 * unit's rest comes after its part (when it would come first, it waits for it); a part left out
 * leaves its rest out.
 */
export function budgetPick(cands: BudgetCandidate[], availMs: number, suites: (name: string) => BudgetSuite, cores: number): BudgetPick {
  const dens = (c: BudgetCandidate) => weightOf(c.p) / Math.max(1, c.ms);
  const order = [...cands].sort((a, b) => dens(b) - dens(a) || a.ms - b.ms || a.unit.path.localeCompare(b.unit.path));
  const keep: BudgetCandidate[] = [];
  const left: BudgetCandidate[] = [];
  const seen = new Set<BudgetCandidate>();
  const waiting = new Map<BudgetCandidate, BudgetCandidate>();
  let estMs = 0;
  const consider = (c: BudgetCandidate): void => {
    seen.add(c);
    if (c.restOf && !seen.has(c.restOf)) {
      waiting.set(c.restOf, c);
      return;
    }
    const e = c.restOf && !keep.includes(c.restOf) ? Infinity : quickEndMs([...keep, c], suites, cores);
    if (e <= availMs) {
      keep.push(c);
      estMs = e;
    } else left.push(c);
    const rest = waiting.get(c);
    if (rest) {
      waiting.delete(c);
      consider(rest);
    }
  };
  for (const c of order) consider(c);
  left.push(...waiting.values());
  return { keep, left, estMs, catchKept: catchOf(keep), catchAll: catchOf(cands) };
}
