// The watch over many runs (src/flaky.ts): with alpha per run (none, bonferroni) false alarms add up
// run after run; with alpha over the stream of watches (spend, lond) they do not. What that costs: how
// long a real break of a quarantined test takes to fail a run.
//
// m quarantined flakes (rates 0.1 to 0.5, 30 verdicts of history each, drawn in each replicate), N
// runs in a row. In each run, each test's code changes with probability c (new code for it until it
// passes once on it); with probability b one test breaks, with a change: every attempt fails, with the
// flake's reason or, half the time, a new one, until the watch fails it (then it is fixed, a change)
// or for 20 runs. Every correction sees the same changes, breaks and attempts (common random
// numbers). The triage is the real one (triageOf), with the stream carried from run to run as the
// results database carries it. With --periods, spend and lond also spread alpha over each period of
// that many runs (policy.period: alpha accrues by run, each watch takes half of what is left).
//
//
// With --concurrent c,c: c runs at once in each of the N rounds (the CI runs of c pull requests on
// the same code, each with a copy of the results database as the round began), merged after it; the
// stream is the database's rows (streamOf, mergeWatches). Each way to merge: none (as before lanes:
// a slot keeps one row, the other's is lost), repair (mergeWatches pays back what was spent twice),
// lanes (run k of a round in lane k of c, and repair). What the watches used of alpha (their shares,
// a watch c runs went on with c times) against what the rows account for (gamma of their slots, or
// a period's 1).
//
// With --bursts C: at most C runs at once, as many as a round has: C each round (steady), 1 to C
// (bursty), or 200 rounds of 1 and 200 of 1 to C in turn (phases). The runs are numbered in order
// (the CI's run number), and each way to take a lane is merged with repair: repair (no lanes), pr
// (a lane of C at random: by pull request number), lanes (run n in lane (n - 1) mod C + 1 of C),
// auto (W learned from which earlier runs each run's copy did not have: ciLaneOf; auto0: no run may
// share a lane with one at once). Watches per break: the watches opened on a broken test's code.
//
// With --d-by watches,breaks: LOND's D counted each way (streamOf's count: every alarm row, as before,
// or each break once: a test on its code, whatever lanes alarmed on it). FDR by breaks: the share of
// false ones among the breaks alarmed on (a test on a version of its code), not among the alarms.
// --merges and --corrections keep only those (repair,lanes; lond).
//
// With --calendar steady,growth,lumpy: runs at a time, a Poisson number each day (--per-day 5 on
// average; growth: from half that to twice it; lumpy: quarters of 0.4, 2, 1 and 0.6 times it) over
// --days 360, one after another. Spend and lond over periods of --period-days 90 of time
// (policy.span: alpha accrues by the time gone by) against periods of the runs such a period has on
// average (per-day x period-days: the number one would set from the usual traffic), and none. By each
// calendar quarter (period-days from the start): what the watches used of alpha, their false alarms.
//
//   node probes/watch-online-mc.ts [--m 10] [--runs 1000] [--reps 200] [--change 0.1] [--breaks 0,0.02] [--max-attempts 10] [--seed 1]
//     [--periods 1000,250] [--upfront 0.1] [--concurrent 1,2,4] [--bursts 4] [--d-by watches,breaks] [--merges repair,lanes] [--corrections lond]
//     [--calendar steady,growth,lumpy] [--per-day 5] [--days 360] [--period-days 90]
//     [--alpha 0.01] [--tag T]: writes results/watch-online-mc-<date>[-<tag>].{json,md}

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { CiRunRecord, Correction, RunWatch, TimeSpan, WatchPolicy, WatchProfile, WatchRecord, WatchStream } from '../src/flaky.ts';
import { ciLaneOf, DEFAULT_WATCH, gammaAt, mergeWatches, periodAt, streamOf, triageOf, wilsonUpper } from '../src/flaky.ts';
import { failureCluster } from '../src/resultdb.ts';
import type { TestCase } from '../src/results.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { values: a } = parseArgs({
  options: {
    m: { type: 'string', default: '10' },
    runs: { type: 'string', default: '1000' },
    reps: { type: 'string', default: '200' },
    change: { type: 'string', default: '0.1' },
    breaks: { type: 'string', default: '0,0.02' },
    seed: { type: 'string', default: '1' },
    'max-attempts': { type: 'string', default: String(DEFAULT_WATCH.maxAttempts) },
    // spend and lond over periods of these many runs too (each a method of its own)
    periods: { type: 'string', default: '' },
    // with a period, the share of its alpha there at its first run
    upfront: { type: 'string', default: '0.1' },
    // c runs at once per round, each value a table of its own (merged: none, repair, lanes)
    concurrent: { type: 'string', default: '' },
    // at most C runs at once, as many as a round has (steady, bursty, phases): the ways to take a lane
    bursts: { type: 'string', default: '' },
    // LOND's D: each alarm row (watches) or each break once (breaks); runs at once only
    'd-by': { type: 'string', default: 'breaks' },
    // only these ways to merge, and only these corrections (runs at once)
    merges: { type: 'string', default: '' },
    corrections: { type: 'string', default: '' },
    // runs at a time: the traffic patterns, its mean per day, the days, the period of time (days)
    calendar: { type: 'string', default: '' },
    'per-day': { type: 'string', default: '5' },
    days: { type: 'string', default: '360' },
    'period-days': { type: 'string', default: '90' },
    alpha: { type: 'string', default: String(DEFAULT_WATCH.alpha) },
    // results/watch-online-mc-<date>[-<tag>].{json,md}
    tag: { type: 'string', default: '' },
  },
});
const M = Number(a.m);
const N = Number(a.runs);
const REPS = Number(a.reps);
const CHANGE = Number(a.change);
const BREAKS = a.breaks!.split(',').map(Number);
const MAX = Number(a['max-attempts']);
const date = new Date().toISOString().slice(0, 10);
const PERIODS = a.periods ? a.periods.split(',').map(Number) : [];
const UPFRONT = Number(a.upfront);
const CONCURRENT = a.concurrent ? a.concurrent.split(',').map(Number) : [];
const BURSTS = a.bursts ? Number(a.bursts) : 0;
type DBy = 'watches' | 'breaks';
const D_BY = a['d-by']!.split(',') as DBy[];
const MERGES = a.merges ? a.merges.split(',') : undefined;
const CORRECTIONS_ONLY = a.corrections ? a.corrections.split(',') : undefined;
const ALPHA = Number(a.alpha);
/** the corrections, and spend and lond over each period */
interface Method {
  name: string;
  correction: Correction;
  period?: number;
  span?: TimeSpan;
}
const METHODS: Method[] = [
  ...(['none', 'bonferroni', 'spend', 'lond'] as Correction[]).map((c) => ({ name: c, correction: c })),
  ...PERIODS.flatMap((n) => (['spend', 'lond'] as Correction[]).map((c) => ({ name: `${c} / ${n} runs`, correction: c, period: n }))),
];
const RATES = [0.1, 0.15, 0.25, 0.3, 0.5];
const REASON = 'Error: the flake';
const NEW_REASON = 'Error: a reason it has not failed with';
const CLUSTER = failureCluster(REASON).id;
const NEW_CLUSTER = failureCluster(NEW_REASON).id;
const CHECKS = [100, 300, N].filter((x, i, xs) => x <= N && xs.indexOf(x) === i);

// mulberry32
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** one replicate's world: the histories, and per run the changes, the break and the attempts' draws */
interface World {
  profiles: WatchProfile[];
  rates: number[];
  change: Uint8Array;
  u: Float64Array;
  brk: Int32Array;
  brkNew: Uint8Array;
}
function world(seed: number, b: number, N0 = N): World {
  const N = N0;
  const random = rng(seed);
  const rates = Array.from({ length: M }, (_, i) => RATES[i % RATES.length]);
  const profiles = rates.map((p, i) => {
    let failed = 0;
    for (let k = 0; k < DEFAULT_WATCH.window; k++) if (random() < p) failed++;
    const n = DEFAULT_WATCH.window;
    return { testId: `t${i}`, variantHash: 'v', since: 0, attempts: n, failed, pFlake: wilsonUpper(failed, n, DEFAULT_WATCH.z), clusters: new Set([CLUSTER]), pNovel: wilsonUpper(1, n, DEFAULT_WATCH.z), passedOn: new Set<string>(), failedOn: new Map() };
  });
  const change = new Uint8Array(N * M);
  const u = new Float64Array(N * M * MAX);
  const brk = new Int32Array(N).fill(-1);
  const brkNew = new Uint8Array(N);
  for (let r = 0; r < N; r++) {
    for (let i = 0; i < M; i++) change[r * M + i] = random() < CHANGE ? 1 : 0;
    for (let k = 0; k < M * MAX; k++) u[r * M * MAX + k] = random();
    if (random() < b) {
      brk[r] = Math.floor(random() * M);
      brkNew[r] = random() < 0.5 ? 1 : 0;
    }
  }
  return { profiles, rates, change, u, brk, brkNew };
}

interface Outcome {
  falseAlarms: number;
  /** false alarms by each of CHECKS runs */
  falseBy: number[];
  trueAlarms: number;
  breaks: number;
  /** per break: runs until the watch failed it (1: its first run), or null (fixed after 20 runs without); and whether it came with a new reason */
  delays: { runs: number | null; novel: boolean; early: boolean; quarter?: number }[];
  /** attempts past the first of watched tests (on new code or broken) */
  extraAttempts: number;
  /** slots the stream took */
  slots: number;
  /** the level of the last watch */
  lastLevel: number | null;
  /** the levels of the watches opened */
  levels: number[];
  /** with a period: the shares its watches took, per period */
  spent: number[];
  /** with the runs' times: by calendar quarter, the shares its watches took (gamma without a period), the false and true alarms, the runs */
  quarters?: { used: number[]; falseAlarms: number[]; trueAlarms: number[]; runs: number[] };
}
/** times: each run's (ms), in order; quarter: the calendar quarter of a time */
function simulate(w: World, method: Method, times?: number[], quarterOf?: (t: number) => number): Outcome {
  const P = method.period;
  const S = method.span;
  const n = times?.length ?? N;
  const policy: WatchPolicy = { ...DEFAULT_WATCH, alpha: ALPHA, correction: method.correction, maxAttempts: MAX, ...(P ? { period: P, upfront: UPFRONT } : {}), ...(S ? { span: S, upfront: UPFRONT } : {}) };
  const periodAlarms: number[] = [];
  // a break in the first 5% of its period (of the whole run without one; of time, by the time)
  const earlyAt = (r: number) => (S && times ? ((p) => (times[r] - p.start) / (p.end - p.start) < 0.05)(periodAt(S, times[r])) : r % (P ?? n) < (P ?? n) / 20);
  const qs = times && quarterOf ? { used: [] as number[], falseAlarms: [] as number[], trueAlarms: [] as number[], runs: [] as number[] } : undefined;
  const add = (xs: number[], q: number, x: number) => (xs[q] = (xs[q] ?? 0) + x);
  const version = Array.from({ length: M }, () => 0);
  const onNew = Array.from({ length: M }, () => false);
  const before: string[][] = Array.from({ length: M }, () => []);
  const broken = Array.from({ length: M }, (): number | null => null);
  const brokenNew = Array.from({ length: M }, () => false);
  const fixNext = Array.from({ length: M }, () => false);
  const stream: WatchStream = { last: 0, alarms: 0, open: new Map(), alarmed: new Map() };
  const o: Outcome = { falseAlarms: 0, falseBy: [], trueAlarms: 0, breaks: 0, delays: [], extraAttempts: 0, slots: 0, lastLevel: null, levels: [], spent: [], ...(qs ? { quarters: qs } : {}) };
  const newCode = (i: number) => {
    version[i]++;
    onNew[i] = true;
    before[i] = [];
  };
  for (let r = 0; r < n; r++) {
    for (let i = 0; i < M; i++) {
      if (fixNext[i]) {
        fixNext[i] = false;
        broken[i] = null;
        newCode(i);
      }
      if (w.change[r * M + i]) newCode(i);
    }
    const j = w.brk[r];
    if (j >= 0 && broken[j] === null) {
      broken[j] = r;
      brokenNew[j] = !!w.brkNew[r];
      o.breaks++;
      newCode(j);
    }
    const src = (i: number) => `v${version[i]}`;
    const profiles = new Map(
      w.profiles.map((p, i) => [p.testId, { ...p, passedOn: new Set(onNew[i] ? [] : [src(i)]), failedOn: new Map(onNew[i] ? [[src(i), before[i]]] : []) }]),
    );
    if (P) {
      const index = Math.floor(r / P);
      stream.period = { index, run: r - index * P + 1, spent: o.spent[index] ?? 0, alarms: periodAlarms[index] ?? 0 };
    }
    if (S && times) {
      const { index, start, end } = periodAt(S, times[r]);
      stream.period = { index, elapsed: (times[r] - start) / (end - start), start, end, spent: o.spent[index] ?? 0, alarms: periodAlarms[index] ?? 0 };
    }
    const q = qs ? quarterOf!(times![r]) : 0;
    if (qs) add(qs.runs, q, 1);
    const quarter = (r0: number) => (qs ? { quarter: quarterOf!(times![r0]) } : {});
    const t = triageOf(profiles, { key: (c) => c.name[0], sources: (c) => src(Number(c.name[0].slice(1))), policy, family: M, stream });
    const ended = new Map<string, 'alarm' | 'passed' | 'undecided'>();
    for (let i = 0; i < M; i++) {
      const isBroken = broken[i] !== null;
      // on code it passed on, the flake fails with its known reason: excused, nothing to watch
      if (!onNew[i] && !isBroken) continue;
      const reason = isBroken && brokenNew[i] ? NEW_REASON : REASON;
      const now: TestCase[] = [];
      let end: 'alarm' | 'passed' | 'undecided' = 'undecided';
      for (let k = 0; k < MAX; k++) {
        const fails = isBroken || w.u[(r * M + i) * MAX + k] < w.rates[i];
        if (!fails) {
          end = 'passed';
          if (k) o.extraAttempts += k;
          break;
        }
        now.push({ suite: 's', name: [`t${i}`], status: 'failed', message: reason, attempt: k });
        const d = t(now.at(-1)!, now);
        if (d === 'retry') continue;
        o.extraAttempts += k;
        if (d && 'fail' in d) {
          end = 'alarm';
          if (isBroken) {
            o.trueAlarms++;
            if (qs) add(qs.trueAlarms, q, 1);
            o.delays.push({ runs: r - broken[i]! + 1, novel: brokenNew[i], early: earlyAt(broken[i]!), ...quarter(broken[i]!) });
            fixNext[i] = true;
          } else {
            o.falseAlarms++;
            if (qs) add(qs.falseAlarms, q, 1);
          }
        }
        break;
      }
      if (end === 'passed' && !isBroken) {
        onNew[i] = false;
        before[i] = [];
      } else before[i].push(...now.map(() => (reason === REASON ? CLUSTER : NEW_CLUSTER)));
      ended.set(`t${i}`, end);
      // a break nobody caught in 20 runs is fixed anyway
      if (isBroken && end !== 'alarm' && r - broken[i]! + 1 >= 20) {
        o.delays.push({ runs: null, novel: brokenNew[i], early: earlyAt(broken[i]!), ...quarter(broken[i]!) });
        fixNext[i] = true;
      }
    }
    // the stream, as the results database keeps it
    for (const x of t.watches()) {
      const e = ended.get(x.testId) ?? 'undecided';
      const key = `${x.testId}\u0000${x.sources}`;
      if (e === 'alarm') stream.alarms++;
      if (e === 'alarm' && x.period !== null) periodAlarms[x.period] = (periodAlarms[x.period] ?? 0) + 1;
      if (e === 'alarm' && x.kind === 'code') stream.alarmed!.set(key, x.slot);
      if (e === 'undecided' && x.kind === 'code') stream.open.set(key, { slot: x.slot, alpha: x.alpha, skip: x.skip, alarms: x.alarms, share: x.share, period: x.period });
      else stream.open.delete(key);
      stream.last = Math.max(stream.last, x.slot);
      if (x.carried) continue;
      o.lastLevel = x.alpha;
      o.levels.push(x.alpha);
      if (x.period !== null) o.spent[x.period] = (o.spent[x.period] ?? 0) + x.share;
      if (qs) add(qs.used, q, x.share);
    }
    if (CHECKS.includes(r + 1)) o.falseBy.push(o.falseAlarms);
  }
  o.slots = stream.last;
  return o;
}

const quantile = (xs: number[], q: number) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(xs.length * q))] : NaN);
type Merge = 'none' | 'repair' | 'lanes' | 'pr' | 'auto' | 'auto0';
interface ConcurrentOutcome {
  /** runs, all rounds' */
  runs: number;
  /** with auto: the lanes, summed over rounds */
  laneSum: number;
  /** watches opened on a broken test's code */
  brokenWatches: number;
  /** the breaks alarmed on (a test on a version of its code): false ones (the flake), true ones */
  falseBreaks: number;
  trueBreaks: number;
  /** D at the end: the alarm rows, and the breaks they are */
  dRows: number;
  dBreaks: number;
  falseAlarms: number;
  trueAlarms: number;
  breaks: number;
  /** per break: rounds until a run failed it (1: its first round), or null */
  delays: { runs: number | null; novel: boolean }[];
  levels: number[];
  /** what the watches used of alpha: their shares, once for each run that opened or went on with one (per period with one) */
  used: number[];
  /** what the rows account for: gamma of their slots (without a period), the shares in each period (with one) */
  ledger: number[];
  /** what merges found spent twice */
  twice: number;
}
/** the world's draws for run k of round r: run 1 the world's own, the others their own stream */
const drawsOf = (w: World, seed: number, r: number, k: number) => {
  if (k === 1) return (i: number, j: number) => w.u[(r * M + i) * MAX + j];
  const random = rng((seed ^ Math.imul(r + 1, 0x9e3779b1) ^ Math.imul(k, 0x85ebca77)) >>> 0);
  const u = Float64Array.from({ length: M * MAX }, () => random());
  return (i: number, j: number) => u[i * MAX + j];
};
/** cs: the runs at once of each round; C: the most there are (the lanes of pr and lanes) */
function simulateConcurrent(w: World, seed: number, method: Method, cs: ArrayLike<number>, merge: Merge, C: number, dBy: DBy = 'breaks'): ConcurrentOutcome {
  const P = method.period;
  const policy: WatchPolicy = { ...DEFAULT_WATCH, alpha: ALPHA, correction: method.correction, maxAttempts: MAX, ...(P ? { period: P, upfront: UPFRONT } : {}) };
  const version = Array.from({ length: M }, () => 0);
  const onNew = Array.from({ length: M }, () => false);
  const before: string[][] = Array.from({ length: M }, () => []);
  const broken = Array.from({ length: M }, (): number | null => null);
  const brokenNew = Array.from({ length: M }, () => false);
  const fixNext = Array.from({ length: M }, () => false);
  // the results database: its watches, by slot, and the invocations it has
  const rows = new Map<number, WatchRecord>();
  const known = new Set<string>();
  let runs = 0;
  // the CI's runs as the database has them (the recent ones: lanes look at the last 50), by number
  let history: CiRunRecord[] = [];
  const present = new Set<number>();
  let numbered = 0;
  const pr = rng((seed ^ 0x51ed27) >>> 0);
  const o: ConcurrentOutcome = { runs: 0, laneSum: 0, brokenWatches: 0, falseBreaks: 0, trueBreaks: 0, dRows: 0, dBreaks: 0, falseAlarms: 0, trueAlarms: 0, breaks: 0, delays: [], levels: [], used: [], ledger: [], twice: 0 };
  const falseUnits = new Set<string>();
  const trueUnits = new Set<string>();
  const use = (x: RunWatch, k = 1) => {
    const b = x.period ?? 0;
    o.used[b] = (o.used[b] ?? 0) + k * x.share;
  };
  const newCode = (i: number) => {
    version[i]++;
    onNew[i] = true;
    before[i] = [];
  };
  for (let r = 0; r < N; r++) {
    const c = cs[r];
    for (let i = 0; i < M; i++) {
      if (fixNext[i]) {
        fixNext[i] = false;
        broken[i] = null;
        newCode(i);
      }
      if (w.change[r * M + i]) newCode(i);
    }
    const j = w.brk[r];
    if (j >= 0 && broken[j] === null) {
      broken[j] = r;
      brokenNew[j] = !!w.brkNew[r];
      o.breaks++;
      newCode(j);
    }
    const src = (i: number) => `v${version[i]}`;
    // keyed as the database keys a test: its id and variant
    const profiles = new Map(
      w.profiles.map((p, i) => [`${p.testId}\u0000v`, { ...p, passedOn: new Set(onNew[i] ? [] : [src(i)]), failedOn: new Map(onNew[i] ? [[src(i), before[i]]] : []) }]),
    );
    const snapshot = [...rows.values()];
    // the round's runs, each on its copy of the database as the round began
    const copies: WatchRecord[][] = [];
    const passed = Array.from({ length: M }, () => false);
    const failures: string[][] = Array.from({ length: M }, () => []);
    const caught = Array.from({ length: M }, () => false);
    const wentOn = new Map<number, { x: RunWatch; n: number }>();
    const round: CiRunRecord[] = [];
    for (let k = 1; k <= c; k++) {
      const inv = `r${r}.${k}`;
      const n = numbered + k;
      // the run's lane: by its number (lanes: of C; auto: of W learned from the database as the round began), or at random (pr)
      let lane: { index: number; count: number } | undefined;
      if (merge === 'lanes' && C > 1) lane = { index: ((n - 1) % C) + 1, count: C };
      if (merge === 'pr' && C > 1) lane = { index: 1 + Math.floor(pr() * C), count: C };
      if (merge === 'auto' || merge === 'auto0') {
        const got = ciLaneOf({ run: n, from: 'mc' }, history, present, merge === 'auto0' ? { tolerance: 0 } : {});
        lane = got.lane;
        round.push({ run: n, unseen: got.unseen });
        if (k === 1) o.laneSum += got.count;
      }
      const stream = streamOf(snapshot, { runs, ...(P ? { period: P } : {}), ...(lane ? { lane } : {}), count: dBy });
      const t = triageOf(profiles, { key: (x) => `${x.name[0]}\u0000v`, sources: (x) => src(Number(x.name[0].slice(1))), policy, family: M, stream });
      const u = drawsOf(w, seed, r, k);
      const ended = new Map<string, 'alarm' | 'passed' | 'undecided'>();
      for (let i = 0; i < M; i++) {
        const isBroken = broken[i] !== null;
        if (!onNew[i] && !isBroken) continue;
        const reason = isBroken && brokenNew[i] ? NEW_REASON : REASON;
        const now: TestCase[] = [];
        let end: 'alarm' | 'passed' | 'undecided' = 'undecided';
        for (let q = 0; q < MAX; q++) {
          if (!(isBroken || u(i, q) < w.rates[i])) {
            end = 'passed';
            break;
          }
          now.push({ suite: 's', name: [`t${i}`], status: 'failed', message: reason, attempt: q });
          const d = t(now.at(-1)!, now);
          if (d === 'retry') continue;
          if (d && 'fail' in d) {
            end = 'alarm';
            if (isBroken) {
              o.trueAlarms++;
              caught[i] = true;
            } else o.falseAlarms++;
            (isBroken ? trueUnits : falseUnits).add(`${i}.${version[i]}`);
          }
          break;
        }
        if (end === 'passed') passed[i] = true;
        failures[i].push(...now.map(() => (reason === REASON ? CLUSTER : NEW_CLUSTER)));
        ended.set(`t${i}`, end);
      }
      // the run's copy: the watches it opened, and those it went on with
      const copy: WatchRecord[] = [];
      for (const x of t.watches()) {
        const outcome = ended.get(x.testId) ?? 'undecided';
        if (x.carried) {
          const had = snapshot.find((y) => y.slot === x.slot)!;
          copy.push({ ...had, lastInvocation: inv, outcome });
          const g = wentOn.get(x.slot);
          if (g) {
            g.n++;
            use(x);
          } else wentOn.set(x.slot, { x, n: 1 });
          continue;
        }
        use(x);
        o.levels.push(x.alpha);
        if (broken[Number(x.testId.slice(1))] !== null) o.brokenWatches++;
        copy.push({
          slot: x.slot,
          testId: x.testId,
          variantHash: x.variantHash,
          sources: x.sources,
          kind: x.kind,
          alpha: x.alpha,
          alarms: x.alarms,
          skip: x.skip,
          outcome,
          share: x.share,
          period: x.period,
          lane: x.lane,
          lanes: x.lanes,
          openedInvocation: inv,
          lastInvocation: inv,
          movedFrom: null,
        });
      }
      copies.push(copy);
    }
    // the code's history, as the merged database has it
    for (let i = 0; i < M; i++) {
      const isBroken = broken[i] !== null;
      if (passed[i] && !isBroken) {
        onNew[i] = false;
        before[i] = [];
      } else before[i].push(...failures[i]);
      if (isBroken && caught[i]) {
        o.delays.push({ runs: r - broken[i]! + 1, novel: brokenNew[i] });
        fixNext[i] = true;
      } else if (isBroken && r - broken[i]! + 1 >= 20) {
        o.delays.push({ runs: null, novel: brokenNew[i] });
        fixNext[i] = true;
      }
    }
    // the copies into the database, one after another
    for (let k = 0; k < c; k++) {
      const inv = `r${r}.${k + 1}`;
      if (merge === 'none') {
        // as the merge did before: a slot keeps one row; a watch that ended takes the other's end
        for (const y of copies[k]) {
          const had = rows.get(y.slot);
          rows.set(y.slot, had ? { ...had, outcome: y.outcome === 'undecided' ? had.outcome : y.outcome, lastInvocation: y.lastInvocation } : y);
        }
      } else {
        // the copy has what the database had as the round began, and its own run
        const m = mergeWatches([...rows.values()], copies[k], { existing: known, incoming: { has: (x) => x === inv || (known.has(x) && !x.startsWith(`r${r}.`)) } });
        for (const y of m.rows) rows.set(y.slot, y);
        o.twice += m.twice.length;
      }
      known.add(inv);
    }
    runs += c;
    numbered += c;
    for (const h of round) present.add(h.run);
    history = [...history, ...round].slice(-100);
  }
  o.runs = runs;
  // what the rows account for
  for (const y of rows.values()) {
    const b = y.period ?? 0;
    o.ledger[b] = (o.ledger[b] ?? 0) + (y.period === null ? gammaAt(y.slot) : (y.share ?? 0));
  }
  o.falseBreaks = falseUnits.size;
  o.trueBreaks = trueUnits.size;
  const alarmRows = [...rows.values()].filter((y) => y.kind !== 'debt' && y.outcome === 'alarm');
  o.dRows = alarmRows.length;
  o.dBreaks = new Set(alarmRows.map((y) => `${y.testId}\u0000${y.sources}`)).size;
  return o;
}

const CALENDAR = a.calendar ? a.calendar.split(',') : [];
if (CALENDAR.length) {
  const DAY = 86_400_000;
  const PER_DAY = Number(a['per-day']);
  const DAYS = Number(a.days);
  const PD = Number(a['period-days']);
  const T0 = Date.UTC(2026, 0, 1);
  // a period of runs as one would set it from the usual traffic: the runs a period of time has on average
  const nominal = Math.round(PER_DAY * PD);
  const span: TimeSpan = { ms: PD * DAY, origin: T0 };
  const quarterOf = (t: number) => Math.floor((t - T0) / (PD * DAY));
  const Q = Math.floor(DAYS / PD);
  // the traffic by day, times PER_DAY
  const factor: Record<string, (d: number) => number> = {
    steady: () => 1,
    growth: (d) => 0.5 + (1.5 * d) / DAYS,
    lumpy: (d) => [0.4, 2, 1, 0.6][Math.floor(d / PD) % 4],
  };
  for (const p of CALENDAR) if (!factor[p]) throw new Error(`--calendar: steady, growth or lumpy, not ${p}`);
  const busyness = (pattern: string, q: number) => {
    let f = 0;
    for (let d = q * PD; d < (q + 1) * PD; d++) f += factor[pattern](d);
    return f / PD;
  };
  const cs = (CORRECTIONS_ONLY ?? ['spend', 'lond']) as Correction[];
  const methods: Method[] = cs.flatMap((c) => [
    { name: c, correction: c },
    { name: `${c} / ${nominal} runs`, correction: c, period: nominal },
    { name: `${c} / ${PD} days`, correction: c, span },
  ]);
  const poisson = (random: () => number, lambda: number) => {
    const L = Math.exp(-lambda);
    let k = 0;
    let p = 1;
    do {
      k++;
      p *= random();
    } while (p > L);
    return k - 1;
  };
  const timesOf = (seed: number, pattern: string) => {
    const random = rng(seed);
    const ts: number[] = [];
    for (let d = 0; d < DAYS; d++) {
      const day = Array.from({ length: poisson(random, PER_DAY * factor[pattern](d)) }, () => T0 + (d + random()) * DAY).sort((x, y) => x - y);
      ts.push(...day);
    }
    return ts;
  };
  const rows: Record<string, unknown>[] = [];
  for (const pattern of CALENDAR)
    for (const b of BREAKS) {
      const outs = new Map<string, Outcome[]>(methods.map((m) => [m.name, []]));
      for (let rep = 0; rep < REPS; rep++) {
        const seed = (Number(a.seed) * 1_000_003 + rep * 7919 + Math.round(b * 1e6)) >>> 0;
        const times = timesOf((seed ^ 0x5bd1e995) >>> 0, pattern);
        const w = world(seed, b, times.length);
        for (const m of methods) outs.get(m.name)!.push(simulate(w, m, times, quarterOf));
      }
      const kinds = Array.from({ length: Q }, (_, q) => busyness(pattern, q));
      for (const m of methods) {
        const os = outs.get(m.name)!;
        // by whole quarter, over the replicates
        const per = (f: (qs: NonNullable<Outcome['quarters']>, q: number) => number) => os.flatMap((o) => Array.from({ length: Q }, (_, q) => f(o.quarters!, q)));
        const used = per((qs, q) => qs.used[q] ?? 0);
        const fa = per((qs, q) => qs.falseAlarms[q] ?? 0);
        const runs = per((qs, q) => qs.runs[q] ?? 0);
        const avg = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);
        const delays = (f: (d: Outcome['delays'][number]) => boolean) =>
          os
            .flatMap((o) => o.delays.filter((d) => !d.novel && (d.quarter ?? Q) < Q && f(d)).map((d) => d.runs ?? Infinity))
            .sort((x, y) => x - y);
        const same = delays(() => true);
        const first = (xs: number[]) => (xs.length ? +(xs.filter((d) => d === 1).length / xs.length).toFixed(3) : null);
        rows.push({
          pattern,
          breakRate: b,
          correction: m.name,
          runsPerQuarter: +avg(runs).toFixed(0),
          usedPerQuarter: { mean: +avg(used).toFixed(3), max: +Math.max(...used).toFixed(3), over1: +(used.filter((x) => x > 1 + 1e-9).length / used.length).toFixed(3) },
          falseAlarmsPerQuarter: +avg(fa).toFixed(4),
          anyFalseAlarmInAQuarter: +(fa.filter((x) => x > 0).length / fa.length).toFixed(4),
          fdr: +avg(os.map((o) => o.falseAlarms / Math.max(1, o.falseAlarms + o.trueAlarms))).toFixed(4),
          caught: same.length ? +(same.filter((d) => d !== Infinity).length / same.length).toFixed(3) : null,
          sameReason: same.length ? { median: quantile(same, 0.5), p90: quantile(same, 0.9), inFirstRun: first(same) } : null,
          // breaks in the quarters quieter than the mean traffic, and in the busier ones: in their first run
          quiet: first(delays((d) => kinds[d.quarter!] < 0.99)),
          busy: first(delays((d) => kinds[d.quarter!] > 1.01)),
          levelMedian: quantile(os.flatMap((o) => o.levels).sort((x, y) => x - y), 0.5),
        });
      }
    }
  const out = join(root, `results/watch-online-mc-${date}${a.tag ? `-${a.tag}` : ''}`);
  writeFileSync(`${out}.json`, JSON.stringify({ date, m: M, reps: REPS, change: CHANGE, alpha: ALPHA, maxAttempts: MAX, perDay: PER_DAY, days: DAYS, periodDays: PD, nominal, upfront: UPFRONT, rows }, null, 2) + '\n');
  const fmt = (x: number | null | undefined) => (x === null || x === undefined ? '-' : x === Infinity ? 'not in 20' : String(x));
  const pct = (x: number | null) => (x === null ? '-' : `${(x * 100).toFixed(0)}%`);
  type Row = { pattern: string; breakRate: number; correction: string; runsPerQuarter: number; usedPerQuarter: { mean: number; max: number; over1: number }; falseAlarmsPerQuarter: number; anyFalseAlarmInAQuarter: number; fdr: number; caught: number | null; sameReason: { median: number; p90: number; inFirstRun: number } | null; quiet: number | null; busy: number | null; levelMedian: number };
  const md = [
    `# watch-online-mc ${date} (runs at a time)`,
    '',
    `${M} quarantined flakes, runs over ${DAYS} days one after another, a Poisson number each day: ${PER_DAY} a day on average (steady), from half that to twice it (growth), or quarters of 0.4, 2, 1 and 0.6 times it (lumpy). ${REPS} replicates, alpha ${ALPHA}, up to ${MAX} attempts a run. Periods: none, ${nominal} runs (the runs ${PD} days have on average), or ${PD} days of time; ${UPFRONT} of a period's alpha at its start. Quarters: the ${Q} whole ${PD}-day stretches from the start. Used: the shares of alpha the watches opened in a quarter took (gamma without a period). Breaks with the flake's reason: delays in runs, and in their first run in the quarters quieter and busier than ${PER_DAY} a day.`,
    '',
    '| traffic | breaks per run | correction | runs per quarter | used per quarter: mean, max | quarters over 1 | false alarms per quarter | any false alarm in a quarter | FDR | caught | same reason: median, p90, in its first run | in its first run: quiet quarters, busy quarters | median level |',
    '|---|---:|---|---:|---|---:|---:|---:|---:|---:|---|---|---:|',
    ...(rows as Row[]).map(
      (r) =>
        `| ${r.pattern} | ${r.breakRate} | ${r.correction} | ${r.runsPerQuarter} | ${r.usedPerQuarter.mean}, ${r.usedPerQuarter.max} | ${pct(r.usedPerQuarter.over1)} | ${r.falseAlarmsPerQuarter} | ${r.anyFalseAlarmInAQuarter} | ${r.fdr} | ${fmt(r.caught)} | ${r.sameReason ? `${fmt(r.sameReason.median)}, ${fmt(r.sameReason.p90)}, ${pct(r.sameReason.inFirstRun)}` : '-'} | ${pct(r.quiet)}, ${pct(r.busy)} | ${r.levelMedian.toExponential(1)} |`,
    ),
  ];
  writeFileSync(`${out}.md`, md.join('\n') + '\n');
  console.log(md.join('\n'));
  process.exit(0);
}

if (BURSTS) {
  // the runs at once of each round, by pattern (drawn per replicate, the same for every way to take a lane)
  const patterns: [string, (random: () => number) => Int32Array][] = [
    ['steady', () => new Int32Array(N).fill(BURSTS)],
    ['bursty', (random) => Int32Array.from({ length: N }, () => 1 + Math.floor(random() * BURSTS))],
    ['phases', (random) => Int32Array.from({ length: N }, (_, r) => (Math.floor(r / 200) % 2 ? 1 + Math.floor(random() * BURSTS) : 1))],
  ];
  const merges: Merge[] = ['repair', 'pr', 'lanes', 'auto', 'auto0'];
  const ms = METHODS.filter((m) => online(m.correction));
  const rows = BREAKS.flatMap((b) =>
    patterns.flatMap(([pattern, draw]) => {
      const outs = new Map<string, ConcurrentOutcome[]>();
      let atOnce = 0;
      for (let rep = 0; rep < REPS; rep++) {
        const seed = (Number(a.seed) * 1_000_003 + rep * 7919 + Math.round(b * 1e6)) >>> 0;
        const w = world(seed, b);
        const cs = draw(rng((seed ^ 0x2545f491) >>> 0));
        atOnce += cs.reduce((s, x) => s + x, 0) / N / REPS;
        for (const m of ms) for (const g of merges) (outs.get(`${m.name}\u0000${g}`) ?? outs.set(`${m.name}\u0000${g}`, []).get(`${m.name}\u0000${g}`)!).push(simulateConcurrent(w, seed, m, cs, g, BURSTS));
      }
      return [...outs].map(([key, os]) => {
        const [name, g] = key.split('\u0000');
        const m = ms.find((x) => x.name === name)!;
        const mean = (f: (o: ConcurrentOutcome) => number) => os.reduce((s, o) => s + f(o), 0) / os.length;
        const delays = os.flatMap((o) => o.delays.map((d) => d.runs ?? Infinity)).sort((x, y) => x - y);
        const same = os.flatMap((o) => o.delays.filter((d) => !d.novel).map((d) => d.runs ?? Infinity)).sort((x, y) => x - y);
        // the periods: whole ones only; without a period, the one stream
        const per = (o: ConcurrentOutcome, f: (k: number) => number) => Array.from({ length: m.period ? Math.floor(o.runs / m.period) : 1 }, (_, k) => f(k));
        const used = os.flatMap((o) => per(o, (k) => o.used[k] ?? 0));
        const over = os.flatMap((o) => per(o, (k) => (o.used[k] ?? 0) - (o.ledger[k] ?? 0)));
        return {
          breakRate: b,
          pattern,
          atOnce: +atOnce.toFixed(2),
          correction: name,
          merge: g,
          falseAlarmsPer1000Runs: +((mean((o) => o.falseAlarms) / mean((o) => o.runs)) * 1000).toFixed(3),
          anyFalseAlarm: +mean((o) => (o.falseAlarms ? 1 : 0)).toFixed(3),
          fdr: +mean((o) => o.falseAlarms / Math.max(1, o.falseAlarms + o.trueAlarms)).toFixed(4),
          caught: delays.length ? +(delays.filter((d) => d !== Infinity).length / delays.length).toFixed(3) : null,
          sameReason: same.length ? { median: quantile(same, 0.5), p90: quantile(same, 0.9), inFirstRun: +(same.filter((d) => d === 1).length / same.length).toFixed(3) } : null,
          levelMedian: quantile(os.flatMap((o) => o.levels).sort((x, y) => x - y), 0.5),
          usedMean: +(used.reduce((s, x) => s + x, 0) / used.length).toFixed(4),
          usedMax: +Math.max(...used).toFixed(4),
          overLedgerMax: +Math.max(...over).toFixed(4),
          twicePerRound: +(mean((o) => o.twice) / N).toFixed(4),
          // auto: the lanes, on average over rounds; the watches opened on a broken test's code, per break
          lanesMean: g.startsWith('auto') ? +(mean((o) => o.laneSum) / N).toFixed(2) : null,
          watchesPerBreak: +(mean((o) => o.brokenWatches) / Math.max(1e-9, mean((o) => o.breaks))).toFixed(2),
        };
      });
    }),
  );
  const out = join(root, `results/watch-online-mc-${date}-${a.tag || 'bursts'}`);
  writeFileSync(`${out}.json`, JSON.stringify({ date, m: M, rounds: N, reps: REPS, change: CHANGE, alpha: ALPHA, maxAttempts: MAX, periods: PERIODS, upfront: UPFRONT, bursts: BURSTS, rows }, null, 2) + '\n');
  const fmt = (x: number | null) => (x === null ? '-' : x === Infinity ? 'not in 20' : String(x));
  const md = [
    `# watch-online-mc ${date} (lanes from the run sequence)`,
    '',
    `${M} quarantined flakes, ${N} rounds of up to ${BURSTS} runs at once on the same code (steady: ${BURSTS} each round; bursty: 1 to ${BURSTS}; phases: 200 rounds of 1, 200 of 1 to ${BURSTS}, in turn), the runs numbered in order, each on a copy of the results database as the round began, merged after it with repair; ${REPS} replicates. alpha ${ALPHA}, up to ${MAX} attempts a run. Lanes: repair (none), pr (one of ${BURSTS} at random), lanes (run n in (n - 1) mod ${BURSTS} + 1), auto (W learned, at most 5% of the last 50 runs sharing a lane with one at once), auto0 (none sharing). Used, over the ledger, as in the runs-at-once table; lanes: auto's W on average; watches per break: watches opened on a broken test's code.`,
    '',
    '| breaks per round | pattern | runs at once (mean) | correction | lanes | false alarms per 1000 runs | FDR | caught | same reason: median, p90, in its first round | median level | used (mean) | used (max) | over the ledger (max) | found spent twice per round | lanes (auto) | watches per break |',
    '|---:|---|---:|---|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|',
    ...rows.map(
      (r) =>
        `| ${r.breakRate} | ${r.pattern} | ${r.atOnce} | ${r.correction} | ${r.merge} | ${r.falseAlarmsPer1000Runs} | ${r.fdr} | ${fmt(r.caught)} | ${r.sameReason ? `${fmt(r.sameReason.median)}, ${fmt(r.sameReason.p90)}, ${(r.sameReason.inFirstRun * 100).toFixed(0)}%` : '-'} | ${r.levelMedian.toExponential(1)} | ${r.usedMean} | ${r.usedMax} | ${r.overLedgerMax} | ${r.twicePerRound} | ${r.lanesMean ?? '-'} | ${r.breakRate ? r.watchesPerBreak : '-'} |`,
    ),
  ];
  writeFileSync(`${out}.md`, md.join('\n') + '\n');
  console.log(md.join('\n'));
  process.exit(0);
}

if (CONCURRENT.length) {
  const merges = (['none', 'repair', 'lanes'] as Merge[]).filter((g) => !MERGES || MERGES.includes(g));
  const ms = METHODS.filter((m) => online(m.correction) && (!CORRECTIONS_ONLY || CORRECTIONS_ONLY.includes(m.correction)));
  const rows = BREAKS.flatMap((b) =>
    CONCURRENT.flatMap((c) => {
      const outs = new Map<string, ConcurrentOutcome[]>();
      for (let rep = 0; rep < REPS; rep++) {
        const seed = (Number(a.seed) * 1_000_003 + rep * 7919 + Math.round(b * 1e6)) >>> 0;
        const w = world(seed, b);
        const cs = new Int32Array(N).fill(c);
        for (const m of ms)
          for (const g of c === 1 ? (['none'] as Merge[]) : merges)
            for (const d of m.correction === 'lond' ? D_BY : D_BY.slice(0, 1)) {
              const k = `${m.name}\u0000${g}\u0000${d}`;
              (outs.get(k) ?? outs.set(k, []).get(k)!).push(simulateConcurrent(w, seed, m, cs, g, c, d));
            }
      }
      return [...outs].map(([key, os]) => {
        const [name, g, dBy] = key.split('\u0000');
        const m = ms.find((x) => x.name === name)!;
        const mean = (f: (o: ConcurrentOutcome) => number) => os.reduce((s, o) => s + f(o), 0) / os.length;
        const delays = os.flatMap((o) => o.delays.map((d) => d.runs ?? Infinity)).sort((x, y) => x - y);
        const same = os.flatMap((o) => o.delays.filter((d) => !d.novel).map((d) => d.runs ?? Infinity)).sort((x, y) => x - y);
        // the periods: whole ones only; without a period, the one stream
        const periods = m.period ? Math.floor((N * c) / m.period) : 1;
        const per = (o: ConcurrentOutcome, f: (k: number) => number) => Array.from({ length: periods }, (_, k) => f(k));
        const used = os.flatMap((o) => per(o, (k) => o.used[k] ?? 0));
        const over = os.flatMap((o) => per(o, (k) => (o.used[k] ?? 0) - (o.ledger[k] ?? 0)));
        return {
          breakRate: b,
          concurrent: c,
          correction: name,
          merge: c === 1 ? '-' : g,
          dBy: m.correction === 'lond' ? dBy : '-',
          falseAlarmsPer1000Runs: +((mean((o) => o.falseAlarms) / (N * c)) * 1000).toFixed(3),
          anyFalseAlarm: +mean((o) => (o.falseAlarms ? 1 : 0)).toFixed(3),
          fdr: +mean((o) => o.falseAlarms / Math.max(1, o.falseAlarms + o.trueAlarms)).toFixed(4),
          // among the breaks alarmed on, not the alarms; the false ones per replicate; D at the end
          fdrBreaks: +mean((o) => o.falseBreaks / Math.max(1, o.falseBreaks + o.trueBreaks)).toFixed(4),
          falseBreaks: +mean((o) => o.falseBreaks).toFixed(3),
          dRows: +mean((o) => o.dRows).toFixed(1),
          dBreaks: +mean((o) => o.dBreaks).toFixed(1),
          caught: delays.length ? +(delays.filter((d) => d !== Infinity).length / delays.length).toFixed(3) : null,
          sameReason: same.length ? { median: quantile(same, 0.5), p90: quantile(same, 0.9), inFirstRun: +(same.filter((d) => d === 1).length / same.length).toFixed(3) } : null,
          levelMedian: quantile(os.flatMap((o) => o.levels).sort((x, y) => x - y), 0.5),
          // what the watches used (of 1: the stream's, or a period's), the largest, and over what the rows account for
          usedMean: +(used.reduce((s, x) => s + x, 0) / used.length).toFixed(4),
          usedMax: +Math.max(...used).toFixed(4),
          overLedgerMax: +Math.max(...over).toFixed(4),
          twicePerRound: +(mean((o) => o.twice) / N).toFixed(4),
        };
      });
    }),
  );
  const out = join(root, `results/watch-online-mc-${date}-${a.tag || 'concurrent'}`);
  writeFileSync(`${out}.json`, JSON.stringify({ date, m: M, rounds: N, reps: REPS, change: CHANGE, alpha: ALPHA, maxAttempts: MAX, periods: PERIODS, upfront: UPFRONT, concurrent: CONCURRENT, rows }, null, 2) + '\n');
  const fmt = (x: number | null) => (x === null ? '-' : x === Infinity ? 'not in 20' : String(x));
  const md = [
    `# watch-online-mc ${date} (runs at once)`,
    '',
    `${M} quarantined flakes, ${N} rounds of c runs at once on the same code (each on a copy of the results database as the round began, merged after it), ${REPS} replicates. alpha ${ALPHA}, up to ${MAX} attempts a run. Used: the shares of alpha the watches used (a watch c runs went on with, c times), of the stream's 1 (no period) or of each period's 1; over the ledger: used minus what the rows account for (gamma of their slots, or the period's shares), the largest over periods and replicates (> 0: spent and not accounted for). Delays in rounds. D by: how LOND counts its discoveries (watches: each alarm row; breaks: a test on its code once). FDR: false alarms among the alarms, per replicate; by breaks: false breaks (a test on a version of its code) among the breaks alarmed on.`,
    '',
    '| breaks per round | c | correction | merge | D by | false alarms per 1000 runs | any false alarm | FDR | FDR by breaks | false breaks | D at the end: alarm rows, breaks | caught | same reason: median, p90, in its first round | median level | used (mean) | used (max) | over the ledger (max) | found spent twice per round |',
    '|---:|---:|---|---|---|---:|---:|---:|---:|---:|---|---:|---|---:|---:|---:|---:|---:|',
    ...rows.map(
      (r) =>
        `| ${r.breakRate} | ${r.concurrent} | ${r.correction} | ${r.merge} | ${r.dBy} | ${r.falseAlarmsPer1000Runs} | ${r.anyFalseAlarm} | ${r.fdr} | ${r.fdrBreaks} | ${r.falseBreaks} | ${r.dRows}, ${r.dBreaks} | ${fmt(r.caught)} | ${r.sameReason ? `${fmt(r.sameReason.median)}, ${fmt(r.sameReason.p90)}, ${(r.sameReason.inFirstRun * 100).toFixed(0)}%` : '-'} | ${r.levelMedian.toExponential(1)} | ${r.usedMean} | ${r.usedMax} | ${r.overLedgerMax} | ${r.twicePerRound} |`,
    ),
  ];
  writeFileSync(`${out}.md`, md.join('\n') + '\n');
  console.log(md.join('\n'));
  process.exit(0);
}

const rows = BREAKS.flatMap((b) => {
  const outs = new Map<string, Outcome[]>(METHODS.map((m) => [m.name, []]));
  for (let rep = 0; rep < REPS; rep++) {
    const w = world((Number(a.seed) * 1_000_003 + rep * 7919 + Math.round(b * 1e6)) >>> 0, b);
    for (const m of METHODS) outs.get(m.name)!.push(simulate(w, m));
  }
  return METHODS.map((m) => {
    const c = m.correction;
    const os = outs.get(m.name)!;
    const delaysOf = (f: (d: { novel: boolean; early: boolean }) => boolean) =>
      os
        .flatMap((o) => o.delays.filter(f).map((d) => d.runs ?? Infinity))
        .sort((x, y) => x - y);
    const delays = delaysOf(() => true);
    const same = delaysOf((d) => !d.novel);
    const novel = delaysOf((d) => d.novel);
    const early = delaysOf((d) => d.early);
    const mean = (f: (o: Outcome) => number) => os.reduce((s, o) => s + f(o), 0) / os.length;
    return {
      breakRate: b,
      correction: m.name,
      falseAlarmsBy: Object.fromEntries(CHECKS.map((n, k) => [n, +mean((o) => o.falseBy[k]).toFixed(3)])),
      anyFalseAlarm: +mean((o) => (o.falseAlarms ? 1 : 0)).toFixed(3),
      fdr: +mean((o) => o.falseAlarms / Math.max(1, o.falseAlarms + o.trueAlarms)).toFixed(4),
      breaks: +mean((o) => o.breaks).toFixed(1),
      caught: delays.length ? +(delays.filter((d) => d !== Infinity).length / delays.length).toFixed(3) : null,
      delayMedian: delays.length ? quantile(delays, 0.5) : null,
      delayP90: delays.length ? quantile(delays, 0.9) : null,
      // a break with the flake's reason, and with a new one
      sameReason: same.length ? { median: quantile(same, 0.5), p90: quantile(same, 0.9), inFirstRun: +(same.filter((d) => d === 1).length / same.length).toFixed(3) } : null,
      newReason: novel.length ? { median: quantile(novel, 0.5), p90: quantile(novel, 0.9), inFirstRun: +(novel.filter((d) => d === 1).length / novel.length).toFixed(3) } : null,
      // breaks early in their period, any reason
      early: early.length ? { median: quantile(early, 0.5), p90: quantile(early, 0.9), inFirstRun: +(early.filter((d) => d === 1).length / early.length).toFixed(3) } : null,
      extraAttemptsPerRun: +(mean((o) => o.extraAttempts) / N).toFixed(3),
      slots: +mean((o) => o.slots).toFixed(1),
      lastLevel: online(c) ? mean((o) => o.lastLevel ?? 0) : null,
      // the median level of the watches opened, over all replicates
      levelMedian: online(c) ? quantile(os.flatMap((o) => o.levels).sort((x, y) => x - y), 0.5) : null,
      // with a period: the share of a period's alpha its watches took (the whole periods only)
      spentPerPeriod: m.period && N >= m.period ? +mean((o) => o.spent.slice(0, Math.floor(N / m.period!)).reduce((s, x) => s + (x ?? 0), 0) / Math.floor(N / m.period!)).toFixed(3) : null,
    };
  });
});
function online(c: Correction) {
  return c === 'spend' || c === 'lond';
}

const out = join(root, `results/watch-online-mc-${date}${a.tag ? `-${a.tag}` : ''}`);
writeFileSync(`${out}.json`, JSON.stringify({ date, m: M, runs: N, reps: REPS, change: CHANGE, alpha: DEFAULT_WATCH.alpha, maxAttempts: MAX, periods: PERIODS, upfront: UPFRONT, rows }, null, 2) + '\n');
const fmt = (x: number | null) => (x === null ? '-' : x === Infinity ? 'not in 20' : String(x));
const br = (x: { median: number; p90: number; inFirstRun: number } | null) => (x ? `${fmt(x.median)}, ${fmt(x.p90)}, ${(x.inFirstRun * 100).toFixed(0)}%` : '-');
const md = [
  `# watch-online-mc ${date}`,
  '',
  `${M} quarantined flakes (rates ${RATES.join(', ')}), ${N} runs in a row, ${REPS} replicates. Each run, each test's code changes with probability ${CHANGE}; with the break rate, one test breaks (half with its flake's reason, half with a new one) until the watch fails it or for 20 runs. alpha ${DEFAULT_WATCH.alpha}, up to ${MAX} attempts a run${PERIODS.length ? `; with a period, ${UPFRONT} of its alpha at once, the rest by run` : ''}. Delay: runs from the break to the run the watch fails (1 = its first run).`,
  '',
  `| breaks per run | correction | ${CHECKS.map((n) => `false alarms by run ${n}`).join(' | ')} | any false alarm in ${N} runs | FDR | breaks | caught | delay median | delay p90 | same reason: median, p90, in its first run | new reason: median, p90, in its first run | early in its period: median, p90, in its first run | extra attempts per run | slots | last level | median level | spent per period |`,
  `|---:|---|${CHECKS.map(() => '---:').join('|')}|---:|---:|---:|---:|---:|---:|---|---|---|---:|---:|---:|---:|---:|`,
  ...rows.map(
    (r) =>
      `| ${r.breakRate} | ${r.correction} | ${CHECKS.map((n) => r.falseAlarmsBy[n]).join(' | ')} | ${r.anyFalseAlarm} | ${r.fdr} | ${r.breaks} | ${fmt(r.caught)} | ${fmt(r.delayMedian)} | ${fmt(r.delayP90)} | ${br(r.sameReason)} | ${br(r.newReason)} | ${br(r.early)} | ${r.extraAttemptsPerRun} | ${r.slots || '-'} | ${r.lastLevel === null ? '-' : r.lastLevel.toExponential(1)} | ${r.levelMedian === null ? '-' : r.levelMedian.toExponential(1)} | ${fmt(r.spentPerPeriod)} |`,
  ),
];
writeFileSync(`${out}.md`, md.join('\n') + '\n');
console.log(md.join('\n'));
