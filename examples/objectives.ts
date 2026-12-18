// Objectives other than the makespan, on small models.
//   node examples/objectives.ts
//
// 1. Fail fast: in which order should tests run when the build stops at the
//    first failure (`--bail`, `--max-failures 1`)? On one worker, the expected
//    time until the run stops, sum_i t_i * prod_{j<i} (1 - p_j), is minimised
//    by sorting on p/t descending (the classic sequential-testing result: swap
//    two neighbours and compare). On several workers it is a heuristic.
// 2. Bimodal durations: agentic E2E journeys either replay from the cache
//    (seconds) or call the model (a minute). LPT on an average of past runs
//    misorders them; knowing which cache entries are still valid fixes it.

import { listMakespan, lognormal, rng, s, sum } from './lib.ts';

// ---- 1. fail fast
const N = 60;
const t = lognormal(N, 3000, 1.0, 21);
const p = t.map(() => 0.002);
for (const i of [3, 17, 29, 41, 52, 58]) p[i] = 0.15; // files touched by the change (what a selector like PTS would flag)
for (const i of [8, 33]) p[i] = 0.3; // failed in the last run
const idx = [...t.keys()];

const orders: [string, number[]][] = [
  ['name order', idx],
  ['LPT (longest first)', [...idx].sort((a, b) => t[b] - t[a])],
  ['shortest first', [...idx].sort((a, b) => t[a] - t[b])],
  ['failed last time first, then LPT (Vitest / Jest default)', [...idx].sort((a, b) => Number(p[b] === 0.3) - Number(p[a] === 0.3) || t[b] - t[a])],
  ['p/t descending', [...idx].sort((a, b) => p[b] / t[b] - p[a] / t[a])],
  ['p >= 0.1 by p/t, then the rest by LPT', [...idx].sort((a, b) => Number(p[b] >= 0.1) - Number(p[a] >= 0.1) || (p[a] >= 0.1 ? p[b] / t[b] - p[a] / t[a] : t[b] - t[a]))],
];

/** One worker, stop at the first failure: exact expectations. */
function oneWorker(order: number[]) {
  let pass = 1; // P(no failure so far)
  let clock = 0;
  let stop = 0;
  let firstFail = 0;
  for (const i of order) {
    stop += pass * t[i];
    clock += t[i];
    firstFail += pass * p[i] * clock;
    pass *= 1 - p[i];
  }
  return { stop, firstFailGivenFail: firstFail / (1 - pass), pAnyFail: 1 - pass };
}

/** k workers taking files in order; Monte Carlo over which files fail. */
function kWorkers(order: number[], k: number, trials = 4000) {
  const r = rng(22);
  const loads = (o: number[]) => {
    const free = Array.from({ length: k }, () => 0);
    const end = new Map<number, number>();
    for (const i of o) {
      let j = 0;
      for (let x = 1; x < k; x++) if (free[x] < free[j]) j = x;
      free[j] += t[i];
      end.set(i, free[j]);
    }
    return end;
  };
  const end = loads(order);
  let sumFirst = 0;
  let fails = 0;
  for (let n = 0; n < trials; n++) {
    let first = Infinity;
    for (const i of order) if (r() < p[i]) first = Math.min(first, end.get(i)!);
    if (Number.isFinite(first)) [sumFirst, fails] = [sumFirst + first, fails + 1];
  }
  return { firstFailGivenFail: sumFirst / fails, makespan: listMakespan(order.map((i) => t[i]), k) };
}

const one = oneWorker(idx);
console.log(`### 1. fail fast: ${N} files, ${s(sum(t))} of work, P(some file fails) = ${(one.pAnyFail * 100).toFixed(0)}%\n`);
console.log('| order | 1 worker: expected time until the run stops | 1 worker: first failure, given one | 4 workers: first failure, given one | 4 workers: makespan when all pass |');
console.log('|---|---:|---:|---:|---:|');
for (const [label, o] of orders) {
  const a = oneWorker(o);
  const b = kWorkers(o, 4);
  console.log(`| ${label} | ${s(a.stop)} | ${s(a.firstFailGivenFail)} | ${s(b.firstFailGivenFail)} | ${s(b.makespan)} |`);
}

// ---- 2. bimodal durations (replay cache)
const J = 24;
const K = 3; // concurrent agent sessions the model API allows
const TRIALS = 500;
const r = rng(23);
const missMs = lognormal(J, 60_000, 0.3, 24);
const hitMs = missMs.map((ms) => Math.round(ms / 10));
const rows = { ewma: [] as number[], aware: [] as number[], lb: [] as number[], ewmaErr: [] as number[] };
for (let n = 0; n < TRIALS; n++) {
  // history: each journey replayed in ~70% of past runs, EWMA with weight 0.5 over the last 6 runs
  const ewma = missMs.map((m, i) => {
    let e = m;
    for (let run = 0; run < 6; run++) e = 0.5 * e + 0.5 * (r() < 0.7 ? hitMs[i] : m);
    return e;
  });
  // this run: the change invalidates the cache of ~30% of the journeys (their pages or prompts changed)
  const miss = missMs.map(() => r() < 0.3);
  const actual = miss.map((m, i) => (m ? missMs[i] : hitMs[i]));
  const aware = miss.map((m, i) => (m ? missMs[i] : hitMs[i]) * Math.exp(0.2 * (r() - 0.5))); // knows which entries are valid, not the exact time
  const by = (est: number[]) => listMakespan([...actual.keys()].sort((a, b) => est[b] - est[a]).map((i) => actual[i]), K);
  rows.ewma.push(by(ewma));
  rows.aware.push(by(aware));
  rows.lb.push(Math.max(Math.max(...actual), sum(actual) / K));
  rows.ewmaErr.push(sum(ewma) / sum(actual) - 1);
}
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const ratio = (xs: number[]) => med(xs.map((x, i) => x / rows.lb[i] - 1));
console.log(`\n### 2. agentic journeys with a replay cache: ${J} journeys, ${K} concurrent sessions, ${TRIALS} trials\n`);
console.log('| order the runner gets (`e2e run --timings`) | makespan p50 | gap to bound (p50) |\n|---|---:|---:|');
console.log(`| LPT on the EWMA of past runs | ${s(med(rows.ewma))} | +${(ratio(rows.ewma) * 100).toFixed(0)}% |`);
console.log(`| LPT knowing which cache entries are valid | ${s(med(rows.aware))} | +${(ratio(rows.aware) * 100).toFixed(0)}% |`);
console.log(`| lower bound max(longest, work / ${K}) | ${s(med(rows.lb))} | |`);
console.log(`\nthe EWMA also misjudges the total: p50 error ${(med(rows.ewmaErr) * 100).toFixed(0)}% of the actual work (and of the model bill)`);
