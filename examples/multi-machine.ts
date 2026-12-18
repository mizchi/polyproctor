// Splitting one Playwright suite across CI machines.
//   node examples/multi-machine.ts
// A small Monte Carlo model, separate from src/planner.ts (which is one machine):
//   - 400 spec files in 20 directories. Directories differ in weight (some
//     areas are all slow) and files are named by directory, so slow files sit
//     next to each other in name order.
//   - each machine: setup S (checkout, install, cache restore; 60s, and 20% of
//     machines miss the cache and take 90s more), then one runner invocation
//     (a = 2.2s, the Playwright fixed cost measured in docs/results.md) with k = 4
//     workers that take the files in name order.
//   - the planner only knows last run's durations: actual x lognormal noise (sigma 0.3).

import { listMakespan, lognormal, normal, rng, s, sum } from './lib.ts';

const K = 4;
const A = 2200;
const FILES = 400;
const DIRS = 20;
const TRIALS = 200;

interface Trial {
  actual: number[];
  estimate: number[];
  setup: number[];
}

function trial(seed: number, machines: number, jitter = true): Trial {
  const r = rng(seed);
  const dirWeight = lognormal(DIRS, 1, 0.8, seed + 1);
  const actual = Array.from({ length: FILES }, (_, i) => Math.round(6000 * dirWeight[Math.floor(i / (FILES / DIRS))] * Math.exp(0.6 * normal(r))));
  const estimate = actual.map((d) => d * Math.exp(0.3 * normal(r)));
  const setup = Array.from({ length: machines }, () => 60_000 + (r() < 0.2 && jitter ? 90_000 : 0));
  return { actual, estimate, setup };
}

/** Machine j runs its files (in name order) after its setup; returns each machine's finish time. */
const runStatic = (t: Trial, shards: number[][]) =>
  shards.map((files, j) => t.setup[j] + (files.length ? A + listMakespan(files.sort((x, y) => x - y).map((i) => t.actual[i]), K) : 0));

/** Playwright --shard (file granularity): contiguous slices of equal count in name order. */
function countByName(t: Trial, n: number) {
  const idx = [...t.actual.keys()];
  return runStatic(t, Array.from({ length: n }, (_, j) => idx.slice(Math.floor((j * FILES) / n), Math.floor(((j + 1) * FILES) / n))));
}

/** Vitest --shard: sorted by a hash of the path, then equal counts. Same as a random split. */
function countByHash(t: Trial, n: number, seed: number) {
  const r = rng(seed);
  const idx = [...t.actual.keys()].map((i) => [r(), i] as const).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
  return runStatic(t, Array.from({ length: n }, (_, j) => idx.slice(Math.floor((j * FILES) / n), Math.floor(((j + 1) * FILES) / n))));
}

/** Static split by recorded timings (CircleCI --split-by=timings, Knapsack Pro regular mode): LPT on estimates. */
function lptByTimings(t: Trial, n: number) {
  const shards: number[][] = Array.from({ length: n }, () => []);
  const loads = Array.from({ length: n }, () => 0);
  for (const i of [...t.actual.keys()].sort((a, b) => t.estimate[b] - t.estimate[a])) {
    let j = 0;
    for (let x = 1; x < n; x++) if (loads[x] < loads[j]) j = x;
    shards[j].push(i);
    loads[j] += t.estimate[i] / K;
  }
  return runStatic(t, shards);
}

/**
 * Dynamic queue (Knapsack Pro queue mode, ci-queue): every worker slot (K per
 * machine) pulls the next `chunk` files in LPT order of the estimates once
 * it is free, and runs them as its own one-worker invocation (paying A again).
 * A machine is done when its last slot finds the queue empty.
 */
type Chunk = { files: number } | { ms: number };
function queue(t: Trial, n: number, chunk: Chunk) {
  const order = [...t.actual.keys()].sort((a, b) => t.estimate[b] - t.estimate[a]);
  const free = Array.from({ length: n * K }, (_, x) => t.setup[Math.floor(x / K)]);
  let next = 0;
  while (next < order.length) {
    let j = 0;
    for (let x = 1; x < free.length; x++) if (free[x] < free[j]) j = x;
    // a chunk is a number of files, or files until their estimated time reaches a target (at least one file)
    let end = next + 1;
    if ('files' in chunk) end = next + chunk.files;
    else for (let est = t.estimate[order[next]]; end < order.length && est + t.estimate[order[end]] <= chunk.ms; end++) est += t.estimate[order[end]];
    free[j] += A + sum(order.slice(next, end).map((i) => t.actual[i]));
    next = end;
  }
  return Array.from({ length: n }, (_, m) => Math.max(...free.slice(m * K, (m + 1) * K)));
}

function lowerBound(t: Trial) {
  const n = t.setup.length;
  return Math.max(Math.min(...t.setup) + A + Math.max(...t.actual), sum(t.setup) / n + A + sum(t.actual) / (n * K));
}

function stats(fn: (t: Trial, seed: number) => number[], n: number, jitter = true) {
  const ms: number[] = [];
  const cost: number[] = [];
  const gap: number[] = [];
  for (let i = 0; i < TRIALS; i++) {
    const t = trial(1000 + i, n, jitter);
    const finish = fn(t, 5000 + i);
    const m = Math.max(...finish);
    ms.push(m);
    cost.push(sum(finish));
    gap.push(m / lowerBound(t) - 1);
  }
  const q = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.floor(p * (xs.length - 1))];
  return { p50: q(ms, 0.5), p90: q(ms, 0.9), cost: q(cost, 0.5), gap: q(gap, 0.5) };
}

const strategies: [string, (t: Trial, seed: number, n: number) => number[]][] = [
  ['count, name order (Playwright --shard)', (t, _s, n) => countByName(t, n)],
  ['count, hash order (Vitest --shard)', (t, seed, n) => countByHash(t, n, seed)],
  ['LPT on last timings, static', (t, _s, n) => lptByTimings(t, n)],
  ['queue, 2 files per chunk', (t, _s, n) => queue(t, n, { files: 2 })],
  ['queue, 8 files per chunk', (t, _s, n) => queue(t, n, { files: 8 })],
  ['queue, chunks of ~30s estimated', (t, _s, n) => queue(t, n, { ms: 30_000 })],
];

const work = sum(trial(1000, 1).actual);
console.log(`work ${s(work)} in ${FILES} files (one trial), k=${K} per machine, ${TRIALS} trials\n`);

console.log('### 8 machines\n');
console.log('| split | p50, every setup 60s | p50 | p90 | gap to bound (p50) | machine time (p50) |\n|---|---:|---:|---:|---:|---:|');
for (const [label, fn] of strategies) {
  const even = stats((t, seed) => fn(t, seed, 8), 8, false);
  const r = stats((t, seed) => fn(t, seed, 8), 8);
  console.log(`| ${label} | ${s(even.p50)} | ${s(r.p50)} | ${s(r.p90)} | +${(r.gap * 100).toFixed(0)}% | ${(r.cost / 60_000).toFixed(1)} min |`);
}
console.log('\n### queue chunk size, 8 machines\n');
console.log('| chunk | makespan p50 | p90 | machine time (p50) |\n|---|---:|---:|---:|');
const chunks: [string, Chunk][] = [
  ...[1, 2, 4, 8].map((f) => [`${f} file${f > 1 ? 's' : ''}`, { files: f }] as [string, Chunk]),
  ...[10, 30, 60, 120].map((x) => [`~${x}s estimated`, { ms: x * 1000 }] as [string, Chunk]),
];
for (const [label, c] of chunks) {
  const r = stats((t) => queue(t, 8, c), 8);
  console.log(`| ${label} | ${s(r.p50)} | ${s(r.p90)} | ${(r.cost / 60_000).toFixed(1)} min |`);
}
console.log('\n### how many machines (queue, chunks of ~30s estimated)\n');
console.log('| machines | makespan p50 | p90 | machine time (p50) | gap to bound (p50) |\n|---:|---:|---:|---:|---:|');
for (const n of [1, 2, 4, 8, 16, 32]) {
  const r = stats((t) => queue(t, n, { ms: 30_000 }), n);
  console.log(`| ${n} | ${s(r.p50)} | ${s(r.p90)} | ${(r.cost / 60_000).toFixed(1)} min | +${(r.gap * 100).toFixed(0)}% |`);
}
