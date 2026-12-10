// Shards: the units of a run split over n machines by what they cost, the way pts learned it, instead of
// by count. Playwright's --shard=i/n cuts the test list into n equal counts (whole files unless
// fullyParallel); a shard that gets the slow files is the run's tail. Here every machine computes
// the same split from the same history (deterministic: ties go by id), or reads it from a file that
// `pts shards` wrote, and runs only its part with its own planner.
//
// The split is LPT on work: units by estimated time, longest first, each to the shard where it adds
// the least: its time, plus the suite's fixed cost (the runner's start-up and its services) when the
// shard has nothing of that suite yet. That keeps a suite on few shards when its start-up is dear (a
// browser) and spreads it when its units are long. A suite that cannot be split ("splittable": false)
// goes whole.

import { createHash } from 'node:crypto';
import type { Config, Estimates, Unit } from './model.ts';
import { unitId } from './model.ts';

export interface ShardSplit {
  n: number;
  /** per shard (index 0 = shard 1/n), the units per suite */
  shards: Record<string, Unit[]>[];
  /** estimated work per shard, ms (unit times at the suite's default workers, plus fixed costs) */
  workMs: number[];
  /** a digest of the assignment: the same on every machine that splits the same units the same way */
  digest: string;
}

export interface ShardInput {
  config: Config;
  units: Map<string, Unit[]>;
  est: Estimates;
}

export function splitShards(n: number, x: ShardInput): ShardSplit {
  if (!Number.isInteger(n) || n < 1) throw new Error(`shards: n must be a positive integer, got ${n}`);
  const suites = new Map(x.config.suites.map((s) => [s.name, s]));
  const k = (suite: string) => suites.get(suite)?.defaultWorkers ?? 1;
  const fixed = (suite: string) => x.est.overheadMs(suite) + (suites.get(suite)?.services ?? []).reduce((a, sv) => a + x.est.serviceStartMs(sv), 0);
  // items: a unit, or a whole suite that cannot be split
  const items: { id: string; suite: string; units: Unit[]; ms: number }[] = [];
  for (const [suite, us] of [...x.units].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!us.length) continue;
    const ms = (u: Unit) => x.est.unitMs(u, k(suite));
    if (suites.get(suite)?.splittable === false) items.push({ id: suite, suite, units: us, ms: us.reduce((a, u) => a + ms(u), 0) });
    else for (const u of us) items.push({ id: unitId(u), suite, units: [u], ms: ms(u) });
  }
  items.sort((a, b) => b.ms - a.ms || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const shards: Record<string, Unit[]>[] = Array.from({ length: n }, () => ({}));
  const work = new Array<number>(n).fill(0);
  for (const it of items) {
    let best = 0;
    let bestCost = Infinity;
    for (let s = 0; s < n; s++) {
      const cost = work[s] + it.ms + (shards[s][it.suite] ? 0 : fixed(it.suite));
      if (cost < bestCost - 1e-9) {
        best = s;
        bestCost = cost;
      }
    }
    work[best] = bestCost;
    (shards[best][it.suite] ??= []).push(...it.units);
  }
  for (const sh of shards) for (const us of Object.values(sh)) us.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const digest = createHash('sha256')
    .update(JSON.stringify(shards.map((sh) => Object.entries(sh).map(([s, us]) => [s, us.map((u) => [u.path, u.tests ?? null])]))))
    .digest('hex')
    .slice(0, 12);
  return { n, shards, workMs: work, digest };
}

/**
 * The count split, for comparison: Playwright's --shard on whole files, each suite's units in order
 * cut into n runs of equal count (the first ones one longer).
 */
export function splitByCount(n: number, units: Map<string, Unit[]>): Record<string, Unit[]>[] {
  const shards: Record<string, Unit[]>[] = Array.from({ length: n }, () => ({}));
  for (const [suite, us] of units) {
    const per = Math.floor(us.length / n);
    const extra = us.length % n;
    let i = 0;
    for (let s = 0; s < n; s++) {
      const take = per + (s < extra ? 1 : 0);
      if (take) shards[s][suite] = us.slice(i, i + take);
      i += take;
    }
  }
  return shards;
}

/** "i/n" (1-based) */
export function parseShard(spec: string): { i: number; n: number } {
  const m = /^(\d+)\/(\d+)$/.exec(spec);
  if (!m) throw new Error(`--shard: expected i/n, got ${spec}`);
  const i = Number(m[1]);
  const n = Number(m[2]);
  if (i < 1 || i > n) throw new Error(`--shard ${spec}: i must be between 1 and n`);
  return { i, n };
}
