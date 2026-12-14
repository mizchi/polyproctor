import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitUsl, ModelHistory, monteCarlo, nnls, quantile } from '../src/costmodel.ts';
import { History } from '../src/history.ts';
import type { Config, Estimates, Plan, Unit } from '../src/model.ts';
import { unitId } from '../src/model.ts';
import type { PlanContext } from '../src/planner.ts';
import { replay } from '../src/replay.ts';

test('nnls: solves an exact system, and clamps a coefficient that wants to be negative at 0', () => {
  const x = nnls([[1, 0], [0, 2], [1, 1]], [3, 4, 5]);
  assert.ok(Math.abs(x[0] - 3) < 1e-6 && Math.abs(x[1] - 2) < 1e-6);
  // y = 2 x1 - x2 on these points: the best with x2 >= 0 drops x2
  const y = nnls([[1, 1], [2, 1], [3, 1]], [1, 3, 5]);
  assert.ok(y[1] === 0 && y[0] > 0);
});

test('fitUsl recovers a and b of a USL curve through the anchor', () => {
  const U = (n: number) => 1 + 0.1 * (n - 1) + 0.02 * n * (n - 1);
  const points = [1, 2, 3, 4].map((n) => [n, U(n) / U(2)] as const);
  const { a, b } = fitUsl(2, points);
  assert.ok(Math.abs(a - 0.1) < 1e-4, `a ${a}`);
  assert.ok(Math.abs(b - 0.02) < 1e-4, `b ${b}`);
});

test('ModelHistory with the defaults learns what History learns', () => {
  const h = new History('/nonexistent/h.json');
  const m = new ModelHistory();
  for (const [ms, n] of [[100, 1], [140, 1], [260, 2], [90, 1]] as const) {
    const units = [{ path: 'a', ms, failed: false }, { path: 'b', ms: ms * 2, failed: false }];
    h.observeUnits('s', n, units);
    m.observeUnits('s', n, units);
  }
  assert.deepEqual(m.data.units, h.data.units);
  assert.equal(m.stretchAt('s', 2), h.stretchAt('s', 2));
});

test('log units: the estimate is the log-normal mean exp(m + v / 2)', () => {
  const m = new ModelHistory({ units: 'log' });
  const u: Unit = { suite: 's', path: 'a' };
  for (const ms of [100, 200, 100, 200]) m.observeUnit(u, ms, false);
  const s = m.spread.units[unitId(u)];
  assert.ok(s.v > 0);
  assert.ok(Math.abs(m.data.units[unitId(u)].ms - Math.exp(s.m + s.v / 2)) < 1e-9);
  assert.ok(m.unitSigma(unitId(u)) > 0);
});

test('factored interference: ln rho = a_S b_T z_T is learned from crowded batches', () => {
  const m = new ModelHistory({ interference: 'factored' });
  const truth = (s: string, z: Record<string, number>) => Math.exp(({ x: 0.1, y: 0.05 } as Record<string, number>)[s] * Object.entries(z).reduce((a, [t, w]) => a + ({ x: 1, y: 2 } as Record<string, number>)[t] * w, 0));
  const obs: [string, Record<string, number>][] = [['x', { y: 1 }], ['x', { y: 2 }], ['y', { x: 1 }], ['y', { x: 3 }], ['x', { y: 3 }], ['y', { x: 2 }]];
  for (const [s, z] of obs) m.observeInterference(s, {}, truth(s, z), z);
  for (const [s, z] of [['x', { y: 4 }], ['y', { x: 4 }]] as const) {
    const got = m.interferenceAt(s, {}, z);
    assert.ok(Math.abs(Math.log(got) / Math.log(truth(s, z)) - 1) < 0.02, `${s}: ${got} vs ${truth(s, z)}`);
  }
});

test('Monte Carlo: no spread gives the replay; with spread, the replay lies between p10 and p90', () => {
  const config: Config = { cores: 2, services: [], suites: [{ name: 'a', adapter: 'vitest', cwd: '.' }, { name: 'b', adapter: 'go', cwd: '.' }] };
  const units = new Map<string, Unit[]>([['a', [0, 1, 2].map((i) => ({ suite: 'a', path: `a${i}` }))], ['b', [0, 1].map((i) => ({ suite: 'b', path: `b${i}` }))]]);
  const est: Estimates = { unitMs: () => 1000, overheadMs: () => 200, serviceStartMs: () => 0, cpuWeight: () => 1 };
  const ctx: PlanContext = { config, units, est };
  const plan: Plan = {
    strategy: 'optimized',
    admitCores: 2,
    batches: [
      { id: 'a0', suite: 'a', units: units.get('a')!, workers: 1, estMs: 3200 },
      { id: 'b0', suite: 'b', units: units.get('b')!, workers: 1, estMs: 2200 },
    ],
  } as Plan;
  const zero = monteCarlo(ctx, plan, { unit: () => 0, suite: () => 0, overhead: () => 0 }, 20, 3);
  const base = replay(ctx, plan).makespanMs;
  assert.ok(zero.every((x) => Math.abs(x - base) < 1e-6));
  const mc = monteCarlo(ctx, plan, { unit: () => 0.2, suite: () => 0.1, overhead: () => 0.3 }, 400, 3);
  assert.ok(quantile(mc, 0.1) < base && base < quantile(mc, 0.9));
  assert.ok(Math.abs(quantile(mc, 0.5) / base - 1) < 0.1);
});
