// Shards: the units of a run split over n machines by what they cost, the way proctor learned it, instead of
// by count. Playwright's --shard=i/n cuts the test list into n equal counts (whole files unless
// fullyParallel); a shard that gets the slow files is the run's tail. Here every machine computes
// the same split from the same history (deterministic: ties go by id), or reads it from a file that
// `ppr shards` wrote, and runs only its part with its own planner.
//
// The split is LPT on work: units by estimated time, longest first, each to the shard where it adds
// the least: its time, plus the suite's fixed cost (the runner's start-up and its services) when the
// shard has nothing of that suite yet. That keeps a suite on few shards when its start-up is dear (a
// browser) and spreads it when its units are long. A suite that cannot be split ("splittable": false)
// goes whole.
//
// Work is not time on the shard's machine: a shard whose suite waits for a browser has that start-up
// on its critical path however little else it holds, and a suite's units spread over its workers.
// refineShards() then moves units off the shard whose cost (the planner's lower bound: area, longest
// suite with its services, resources) is the largest, while that lowers the largest one. It is
// deterministic too, so every machine still splits the same way.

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

/** work of a shard: its units at the suite's default workers, plus each suite's fixed cost */
export function workOf(x: ShardInput, sh: Record<string, Unit[]>): number {
  const suites = new Map(x.config.suites.map((s) => [s.name, s]));
  return Object.entries(sh).reduce((a, [suite, us]) => {
    if (!us.length) return a;
    const spec = suites.get(suite);
    const fixed = x.est.overheadMs(suite) + (spec?.services ?? []).reduce((t, sv) => t + x.est.serviceStartMs(sv), 0);
    return a + fixed + us.reduce((t, u) => t + x.est.unitMs(u, spec?.defaultWorkers ?? 1), 0);
  }, 0);
}

/** a digest of an assignment: the same on every machine that splits the same units the same way */
export const digestOf = (shards: Record<string, Unit[]>[]) =>
  createHash('sha256')
    .update(JSON.stringify(shards.map((sh) => Object.entries(sh).filter(([, us]) => us.length).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([s, us]) => [s, us.map((u) => [u.path, u.tests ?? null])]))))
    .digest('hex')
    .slice(0, 12);

/** A saved split must assign every currently discovered unit exactly once, across all machines. */
export function parseShardPlan(value: unknown, n: number, units: ReadonlyMap<string, Unit[]>): ShardSplit {
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!record(value) || !Array.isArray(value.shards) || !Array.isArray(value.workMs)) throw new Error('expected a split from shards');
  if (value.n !== n) throw new Error(`has ${value.n} shards, --shard says ${n}`);
  if (value.shards.length !== n || value.workMs.length !== n || !value.workMs.every((w) => Number.isFinite(w) && w >= 0))
    throw new Error('invalid shard count or work estimates');

  const missing = new Map([...units].map(([s, us]) => [s, new Set(us.map((u) => u.path))]));
  const shards = value.shards.map((sh: unknown) => {
    if (!record(sh)) throw new Error('invalid shard');
    return Object.fromEntries(Object.entries(sh).map(([suite, us]) => {
      const paths = missing.get(suite);
      if (!paths || !Array.isArray(us)) throw new Error(`invalid suite ${suite}`);
      const assigned = us.map((u: unknown) => {
        if (!record(u) || u.suite !== suite || typeof u.path !== 'string' || u.tests !== undefined)
          throw new Error(`invalid unit in ${suite}`);
        if (!paths.delete(u.path)) throw new Error(`unknown or repeated unit ${suite}:${u.path}`);
        return { suite, path: u.path };
      });
      return [suite, assigned];
    }));
  });
  for (const [suite, paths] of missing) if (paths.size) throw new Error(`missing unit ${suite}:${paths.values().next().value}`);
  const digest = digestOf(shards);
  if (value.digest !== digest) throw new Error('assignment digest mismatch');
  return { n, shards, workMs: value.workMs, digest };
}

const byPath = (a: Unit, b: Unit) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/**
 * Local search on a split: from the shard with the largest cost, the single move of one unit (or a
 * whole unsplittable suite) to another shard that lowers the largest cost the most; again until no
 * move helps or `rounds` moves are made. Ties go to the first in order (suites, then paths, then
 * shards), so the result is the same everywhere.
 */
export function refineShards(x: ShardInput, split: ShardSplit, cost: (sh: Record<string, Unit[]>) => number, rounds = 100): ShardSplit & { costMs: number[]; moves: number } {
  const n = split.n;
  const shards = split.shards.map((sh) => Object.fromEntries(Object.entries(sh).map(([s, us]) => [s, [...us]])) as Record<string, Unit[]>);
  const whole = new Set(x.config.suites.filter((s) => s.splittable === false).map((s) => s.name));
  const val = shards.map(cost);
  const without = (sh: Record<string, Unit[]>, suite: string, us: Unit[]) => {
    const rest = (sh[suite] ?? []).filter((u) => !us.includes(u));
    const o = { ...sh };
    if (rest.length) o[suite] = rest;
    else delete o[suite];
    return o;
  };
  const withUnits = (sh: Record<string, Unit[]>, suite: string, us: Unit[]) => ({ ...sh, [suite]: [...(sh[suite] ?? []), ...us].sort(byPath) });
  let moves = 0;
  for (; moves < rounds; moves++) {
    const top = Math.max(...val);
    const worst = val.indexOf(top);
    let best: { to: number; suite: string; us: Unit[]; a: number; b: number; max: number } | undefined;
    for (const suite of Object.keys(shards[worst]).sort()) {
      const items = whole.has(suite) ? [shards[worst][suite]] : shards[worst][suite].map((u) => [u]);
      for (const us of items) {
        const a = cost(without(shards[worst], suite, us));
        for (let to = 0; to < n; to++) {
          if (to === worst) continue;
          const b = cost(withUnits(shards[to], suite, us));
          const max = Math.max(a, b, ...val.filter((_, i) => i !== worst && i !== to));
          if (max < top - 1e-6 && (!best || max < best.max - 1e-9)) best = { to, suite, us, a, b, max };
        }
      }
    }
    if (!best) break;
    shards[worst] = without(shards[worst], best.suite, best.us);
    shards[best.to] = withUnits(shards[best.to], best.suite, best.us);
    val[worst] = best.a;
    val[best.to] = best.b;
  }
  return { n, shards, workMs: shards.map((sh) => workOf(x, sh)), digest: digestOf(shards), costMs: val, moves };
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
  const work = Array.from({ length: n }, () => 0);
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
  for (const sh of shards) for (const us of Object.values(sh)) us.sort(byPath);
  return { n, shards, workMs: work, digest: digestOf(shards) };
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
