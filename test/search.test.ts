import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Config, Estimates, Unit } from '../src/model.ts';
import { unitId } from '../src/model.ts';
import type { PlanContext } from '../src/planner.ts';
import { planOptimized } from '../src/planner.ts';
import { perotinSun, planSearch } from '../src/search.ts';

function ctxOf(durations: Record<string, number[]>, overhead: Record<string, number>, cores = 4): PlanContext {
  const config: Config = { cores, services: [], suites: Object.keys(durations).map((name) => ({ name, adapter: 'vitest', cwd: '.' })) };
  const units = new Map<string, Unit[]>();
  const ms = new Map<string, number>();
  for (const [suite, ds] of Object.entries(durations))
    units.set(suite, ds.map((d, i) => {
      const u = { suite, path: `f${i}` };
      ms.set(unitId(u), d);
      return u;
    }));
  const est: Estimates = { unitMs: (u) => ms.get(unitId(u))!, overheadMs: (s) => overhead[s] ?? 0, serviceStartMs: () => 0, cpuWeight: () => 1 };
  return { config, units, est };
}

const ctx = ctxOf({ a: [900, 800, 700, 600, 500, 400], b: [2000, 300, 300], c: [100, 100, 100, 100, 100, 100, 100, 100] }, { a: 300, b: 200, c: 600 });

test('the descent alone gives the old search\'s plan', () => {
  const old = planOptimized(ctx, { admitFactors: [1, 1.5] });
  const p = planSearch(ctx, { admitFactors: [1, 1.5], generators: ['descent'] });
  assert.deepEqual(p.search.shapes, old.search.shapes);
  assert.ok(Math.abs(p.estMakespanMs - old.estMakespanMs) < 1e-6);
});

test('more generators never give a worse simulated plan (margin 0), and the margin keeps the descent\'s plan on near ties', () => {
  const d = planSearch(ctx, { admitFactors: [1, 1.5], generators: ['descent'] });
  const all = planSearch(ctx, { admitFactors: [1, 1.5], margin: 0 });
  assert.ok(all.estMakespanMs <= d.estMakespanMs + 1e-6);
  const wide = planSearch(ctx, { admitFactors: [1, 1.5], margin: 1 });
  assert.deepEqual(wide.search.shapes, d.search.shapes);
  assert.equal(wide.estMakespanMs, d.estMakespanMs);
  if (all.estMakespanMs < d.estMakespanMs) assert.ok(wide.search.kept && wide.search.kept.otherMs === all.estMakespanMs);
});

test('Perotin-Sun: at most ceil(mu C) workers per suite, and a larger mu never gives a slower suite', () => {
  const longest = (sh: Record<string, { m: number; k: number }>) => sh;
  let prev: Record<string, { m: number; k: number }> | undefined;
  for (const mu of [0.22, 0.382, 0.5, 1]) {
    const sh = longest(perotinSun(ctx, mu, 2));
    for (const s of Object.values(sh)) assert.ok(s.m * s.k <= Math.ceil(mu * 4), `${mu}: ${JSON.stringify(sh)}`);
    if (prev) for (const [name, s] of Object.entries(sh)) assert.ok(s.m * s.k >= prev[name].m * prev[name].k, `${mu}: ${name}`);
    prev = sh;
  }
});
