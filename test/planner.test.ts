import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Config, Estimates, Unit } from '../src/model.ts';
import { unitId } from '../src/model.ts';
import { capacityOf, listSchedule, lowerBound, lptMakespan, makeBatches, makespan, maxWorkers, planOptimized, planParallel, planSequential, profileOf, sequentialSchedule, simulate } from '../src/planner.ts';
import type { PlanContext } from '../src/planner.ts';

function ctxOf(
  config: Config,
  durations: Record<string, number[]>,
  overhead: Record<string, number>,
  services: Record<string, number> = {},
  weights: Record<string, number> = {},
): PlanContext {
  const units = new Map<string, Unit[]>();
  const ms = new Map<string, number>();
  for (const [suite, ds] of Object.entries(durations)) {
    units.set(suite, ds.map((d, i) => {
      const u = { suite, path: `f${i}` };
      ms.set(unitId(u), d);
      return u;
    }));
  }
  const est: Estimates = {
    unitMs: (u) => ms.get(unitId(u))!,
    overheadMs: (s) => overhead[s] ?? 0,
    serviceStartMs: (s) => services[s] ?? 0,
    cpuWeight: (s) => weights[s] ?? 1,
  };
  return { config, units, est };
}

test('LPT is within 4/3 of optimal on the classic bad instance', () => {
  // optimum is 9 ({5,4} / {3,3,3}); LPT gives 10
  assert.equal(lptMakespan([5, 4, 3, 3, 3], 2), 10);
  assert.ok(10 <= (4 / 3 - 1 / 6) * 9);
});

test('a sequential runner is split into batches when cores are idle', () => {
  const config: Config = { cores: 4, services: [], suites: [{ name: 'py', adapter: 'pytest', cwd: '.', maxWorkers: 1 }] };
  const ctx = ctxOf(config, { py: Array(8).fill(1000) }, { py: 100 });
  assert.equal(planSequential(ctx).estMakespanMs, 8100);
  const opt = planOptimized(ctx);
  assert.equal(opt.search.shapes.py.m, 4);
  assert.equal(opt.estMakespanMs, 2100);
  assert.equal(opt.lowerBound.ms, 2100); // O + 8000/4: provably optimal here
});

test('on a makespan tie the shape with less core-time wins', () => {
  const config: Config = { cores: 4, services: [], suites: [{ name: 'u', adapter: 'vitest', cwd: '.' }] };
  // the 1000ms file bounds the makespan at 1200 whatever we do; k=4 would waste cores
  const ctx = ctxOf(config, { u: [1000, 100, 100, 100] }, { u: 200 });
  const opt = planOptimized(ctx);
  assert.equal(opt.estMakespanMs, 1200);
  assert.deepEqual(opt.search.shapes.u, { m: 2, k: 1 }); // {1000} and {100,100,100}: 1200 + 500 core-ms
});

test('a suite waits for its service (release time)', () => {
  const config: Config = {
    cores: 2,
    services: [{ name: 'browser', kind: 'browser' }],
    suites: [{ name: 'pw', adapter: 'playwright', cwd: '.', services: ['browser'] }],
  };
  const ctx = ctxOf(config, { pw: [100, 100] }, { pw: 0 }, { browser: 700 });
  const s = listSchedule(ctx, makeBatches(ctx, config.suites[0], { m: 1, k: 2 }));
  assert.equal(s[0].startMs, 700);
  assert.equal(makespan(s), 800);
  assert.equal(lowerBound(ctx).ms, 800);
});

test('a per-worker resource caps concurrency across suites', () => {
  const config: Config = {
    cores: 8,
    services: [],
    resources: [{ name: 'model-api', capacity: 2 }],
    suites: [
      { name: 'a', adapter: 'e2e', cwd: '.', resources: { 'model-api': 'per-worker' } },
      { name: 'b', adapter: 'e2e', cwd: '.', resources: { 'model-api': 'per-worker' } },
    ],
  };
  const ctx = ctxOf(config, { a: Array(4).fill(1000), b: Array(4).fill(1000) }, {});
  const opt = planOptimized(ctx);
  // at any time at most 2 workers may hold the API
  for (const x of opt.schedule) {
    const overlapping = opt.schedule.filter((y) => y.startMs < x.endMs && x.startMs < y.endMs);
    const held = overlapping.reduce((n, y) => n + y.batch.workers, 0);
    assert.ok(held <= 2, `held ${held}`);
  }
  assert.equal(opt.estMakespanMs, 4000);
  // 8 unit-seconds through a capacity of 2: the bound sees the resource, not just the 8 cores
  assert.equal(opt.lowerBound.ms, 4000);
  assert.equal(opt.lowerBound.binding, 'resource');
});

test('a per-batch resource of capacity 1 serialises the suite, and the bound knows it', () => {
  const config: Config = {
    cores: 4,
    services: [],
    resources: [{ name: 'postgres', capacity: 1 }],
    suites: [{ name: 'int', adapter: 'pytest', cwd: '.', maxWorkers: 1, resources: { postgres: 'per-batch' } }],
  };
  const ctx = ctxOf(config, { int: Array(4).fill(1000) }, { int: 100 });
  const opt = planOptimized(ctx);
  assert.equal(opt.estMakespanMs, 4100); // splitting only pays O again: one database, one batch at a time
  assert.equal(opt.lowerBound.ms, 4100);
});

test('optimized never loses to the naive strategies and respects the lower bound', () => {
  const config: Config = {
    cores: 4,
    services: [{ name: 'browser', kind: 'browser' }],
    suites: [
      { name: 'unit', adapter: 'vitest', cwd: '.', defaultWorkers: 3 },
      { name: 'pw', adapter: 'playwright', cwd: '.', services: ['browser'], defaultWorkers: 2 },
      { name: 'py', adapter: 'pytest', cwd: '.', maxWorkers: 1 },
    ],
  };
  const zipf = (n: number, top: number) => Array.from({ length: n }, (_, i) => Math.round(top / (i + 1)));
  const ctx = ctxOf(config, { unit: zipf(30, 2000), pw: zipf(10, 2500), py: zipf(12, 3000) }, { unit: 800, pw: 1500, py: 300 }, { browser: 400 });
  const opt = planOptimized(ctx);
  assert.ok(opt.estMakespanMs <= planSequential(ctx).estMakespanMs);
  assert.ok(opt.estMakespanMs <= planParallel(ctx).estMakespanMs + 1);
  assert.ok(opt.estMakespanMs >= opt.lowerBound.ms - 1e-6);
});

test('oversubscription slows a rigid job on the critical path; admission control avoids it', () => {
  const config: Config = {
    cores: 2,
    services: [],
    suites: [
      { name: 'long', adapter: 'pytest', cwd: '.', maxWorkers: 1, splittable: false },
      { name: 'short', adapter: 'pytest', cwd: '.', maxWorkers: 1 },
    ],
  };
  const ctx = ctxOf(config, { long: [10_000], short: [1000, 1000, 1000] }, {});
  const batches = [
    ...makeBatches(ctx, config.suites[0], { m: 1, k: 1 }),
    ...makeBatches(ctx, config.suites[1], { m: 3, k: 1 }),
  ];
  // rigid: long gets a core of its own from t=0
  assert.equal(makespan(simulate(ctx, batches, 'lpt', 2)), 10_000);
  // everything at once: 4 jobs share 2 cores, long only gets half a core for 2s
  assert.equal(makespan(simulate(ctx, batches, 'lpt', Infinity)), 11_000);
  const opt = planOptimized(ctx, { admitFactors: [1, Infinity] });
  assert.equal(opt.estMakespanMs, 10_000);
});

test('admission above the core count helps when rigid shapes leave cores idle', () => {
  const config: Config = { cores: 4, services: [], suites: [{ name: 'a', adapter: 'vitest', cwd: '.', maxWorkers: 3, splittable: false }, { name: 'b', adapter: 'vitest', cwd: '.', maxWorkers: 3, splittable: false }] };
  const ctx = ctxOf(config, { a: [3000, 3000, 3000], b: [3000, 3000, 3000] }, {});
  const batches = [...makeBatches(ctx, config.suites[0], { m: 1, k: 3 }), ...makeBatches(ctx, config.suites[1], { m: 1, k: 3 })];
  // two k=3 batches do not fit in 4 cores side by side: 6s rigid, 4.5s shared
  assert.equal(makespan(simulate(ctx, batches, 'lpt', 4)), 6000);
  assert.equal(makespan(simulate(ctx, batches, 'lpt', Infinity)), 4500);
});

test('contention correction: a batch that shared the cores learns its standalone time', async () => {
  const { contentionRates } = await import('../src/executor.ts');
  const mk = (workers: number, startMs: number, endMs: number) => ({ batch: { id: 'x', suite: 's', units: [], workers, estMs: 0 }, startMs, endMs, code: 0, units: [], residualMs: 0 });
  const a = mk(2, 0, 4000); // alone for 2s, then shares 2 cores with b (demand 4) for 2s
  const b = mk(2, 2000, 4000);
  const r = contentionRates([a, b], 2);
  assert.equal(r.get(a), 0.75);
  assert.equal(r.get(b), 0.5);
});

const busy = (ctx: PlanContext): PlanContext => ({ ...ctx, demand: 'busy' });

test('a busy worker that uses more than a core slows its own batch', () => {
  const config: Config = { cores: 4, services: [], suites: [{ name: 'pw', adapter: 'playwright', cwd: '.', defaultWorkers: 4 }] };
  // 4 busy workers x 1.5 cores = 6 cores wanted on 4: everything runs at 4/6
  const ctx = busy(ctxOf(config, { pw: [3000, 3000, 3000, 3000] }, {}, {}, { pw: 1.5 }));
  const batches = makeBatches(ctx, config.suites[0], { m: 1, k: 4 });
  assert.equal(batches[0].cores, 6);
  assert.equal(makespan(simulate(ctx, batches, 'lpt', Infinity)), 4500);
  assert.equal(planSequential(ctx).estMakespanMs, 4500);
  // area: 1.5 x 12000 core-ms over 4 cores
  assert.equal(lowerBound(ctx).ms, 4500);
});

test('a batch asks for its average busy workers, not k', () => {
  const config: Config = {
    cores: 4,
    services: [],
    suites: [
      { name: 'tail', adapter: 'go', cwd: '.', splittable: false },
      { name: 'flat', adapter: 'go', cwd: '.', splittable: false },
    ],
  };
  // tail: k=4 over {3000, 1000, 1000, 1000} keeps 6000 / 3000 = 2 workers busy on average
  const durations = { tail: [3000, 1000, 1000, 1000], flat: [3000, 3000] };
  const batches = (ctx: PlanContext) => [...makeBatches(ctx, config.suites[0], { m: 1, k: 4 }), ...makeBatches(ctx, config.suites[1], { m: 1, k: 2 })];
  const old = ctxOf(config, durations, {});
  const util = busy(old);
  assert.equal(batches(util)[0].cores, 2);
  // 4 + 2 cores asked on 4: the old model thinks both run at 2/3 and finish at 4500
  assert.equal(makespan(simulate(old, batches(old), 'lpt', Infinity)), 4500);
  // 2 + 2 on average, but tail asks for 4 while its four workers run (its first 1000 ms) and for 1
  // in its tail: 6 on 4 for 1000 ms of work (1500 ms), then 1 + 2 fit, 2000 ms more each
  assert.deepEqual(profileOf(util, batches(util)[0]), [{ atMs: 0, cpu: 4 }, { atMs: 1000, cpu: 1 }]);
  assert.equal(makespan(simulate(util, batches(util), 'lpt', Infinity)), 3500);
});

test('admission counts the cores a batch asks for', () => {
  const config: Config = {
    cores: 4,
    services: [],
    suites: [
      { name: 'a', adapter: 'e2e', cwd: '.', maxWorkers: 2, splittable: false },
      { name: 'b', adapter: 'e2e', cwd: '.', maxWorkers: 2, splittable: false },
    ],
  };
  const durations = { a: [1000, 1000], b: [1000, 1000] };
  const batches = (ctx: PlanContext) => config.suites.flatMap((s) => makeBatches(ctx, s, { m: 1, k: 2 }));
  const light = busy(ctxOf(config, durations, {}));
  assert.equal(makespan(simulate(light, batches(light), 'lpt', 4)), 1000); // 2 + 2 cores fit side by side
  const heavy = busy(ctxOf(config, durations, {}, {}, { a: 2, b: 2 }));
  assert.equal(makespan(simulate(heavy, batches(heavy), 'lpt', 4)), 2000); // 4 + 4 cores: one after the other
});

test('a worker that mostly waits may get more workers than there are cores', () => {
  const config: Config = {
    cores: 4,
    services: [],
    resources: [{ name: 'model-api', capacity: 6 }],
    suites: [
      { name: 'agent', adapter: 'e2e', cwd: '.' },
      { name: 'capped', adapter: 'e2e', cwd: '.', resources: { 'model-api': 'per-worker' } },
    ],
  };
  const ctx = busy(ctxOf(config, { agent: Array(16).fill(10_000), capped: Array(16).fill(10_000) }, {}, {}, { agent: 0.25, capped: 0.25 }));
  assert.equal(maxWorkers(ctx, config.suites[0]), 16);
  assert.equal(maxWorkers(ctx, config.suites[1]), 6);
  // without the busy model the weight is ignored: one core per worker
  assert.equal(maxWorkers({ ...ctx, demand: 'workers' }, config.suites[0]), 4);
  // 16 workers x 0.25 cores = 4 cores: one wave of 10s
  const only: Config = { ...config, suites: [config.suites[0]] };
  const opt = planOptimized({ ...ctx, config: only });
  assert.equal(opt.estMakespanMs, 10_000);
  assert.equal(opt.lowerBound.ms, 10_000);
});

test('contention correction counts the cores each batch asked for', async () => {
  const { contentionRates } = await import('../src/executor.ts');
  const mk = (workers: number, cores: number) => ({ batch: { id: 'x', suite: 's', units: [], workers, estMs: 0, cores }, startMs: 0, endMs: 1000, code: 0, units: [], residualMs: 0 });
  const a = mk(2, 3);
  const b = mk(2, 1);
  assert.equal(contentionRates([a, b], 4).get(a), 1); // 4 cores wanted on 4
  assert.equal(contentionRates([a, b], 2).get(a), 0.5);
  // the executor passes the measured demand instead of the planned one
  assert.equal(contentionRates([a, b], 4, () => 4).get(a), 0.5);
});

test('batches of a suite that slows with its concurrent workers are slowed while they run side by side', () => {
  const config: Config = { cores: 4, services: [], suites: [{ name: 'e', adapter: 'e2e', cwd: '.' }] };
  const ctx = ctxOf(config, { e: [1000, 1000] }, { e: 0 });
  const f = (n: number) => 1 + 0.5 * (n - 1); // 1, 1.5, 2
  ctx.est = { ...ctx.est, unitMs: (u, k) => 1000 * f(k), stretch: (_s, n) => f(n) };
  const split = makeBatches(ctx, config.suites[0], { m: 2, k: 1 });
  assert.equal(split[0].estMs, 1000); // each alone at k=1
  // side by side, n = 2: both progress at f(1) / f(2)
  assert.equal(makespan(simulate(ctx, split, 'lpt', 4)), 1500);
  // one batch at k=2 has the stretch in its estimate already: the same
  const one = makeBatches(ctx, config.suites[0], { m: 1, k: 2 });
  assert.equal(makespan(simulate(ctx, one, 'lpt', 4)), 1500);
  // without a stretch, splitting looked free
  const flat = { ...ctx, est: { ...ctx.est, stretch: undefined } };
  assert.equal(makespan(simulate(flat, split, 'lpt', 4)), 1000);
});

test('a batch beside a suite it interferes with is slowed by c, its start-up is not', () => {
  const config: Config = { cores: 4, services: [], suites: [{ name: 'a', adapter: 'playwright', cwd: '.' }, { name: 'b', adapter: 'e2e', cwd: '.' }] };
  const ctx = ctxOf(config, { a: [1000], b: [1000] }, { a: 0, b: 0 });
  const batches = [...makeBatches(ctx, config.suites[0], { m: 1, k: 1 }), ...makeBatches(ctx, config.suites[1], { m: 1, k: 1 })];
  assert.equal(makespan(simulate(ctx, batches, 'lpt', 4)), 1000); // the cores suffice: no slowdown
  // a takes twice as long beside b: 500 done by t = 1000, the rest alone
  ctx.est = { ...ctx.est, interference: (s, beside) => (s === 'a' && beside.includes('b') ? 2 : 1) };
  const s = simulate(ctx, batches, 'lpt', 4);
  assert.equal(s.find((x) => x.batch.suite === 'b')!.endMs, 1000);
  assert.equal(makespan(s), 1500);
  // with start-up, only the units: a = 500 overhead + 500 units, speed 1 / (0.5 + 0.5 * 2)
  const withOverhead = ctxOf(config, { a: [500], b: [1000] }, { a: 500, b: 0 });
  withOverhead.est = { ...withOverhead.est, interference: ctx.est.interference };
  const both = [...makeBatches(withOverhead, config.suites[0], { m: 1, k: 1 }), ...makeBatches(withOverhead, config.suites[1], { m: 1, k: 1 })];
  assert.ok(Math.abs(makespan(simulate(withOverhead, both, 'lpt', 4)) - (1000 + 1000 - (1000 * 2) / 3)) < 1e-6);
});

test("a batch is slowed by its rate alone, less what processor sharing takes from it already", () => {
  const config: Config = { cores: 4, services: [], suites: [{ name: 'e', adapter: 'e2e', cwd: '.' }, { name: 'v', adapter: 'vitest', cwd: '.' }] };
  const ctx = ctxOf(config, { e: [1000, 1000, 1000, 1000], v: [1000, 1000, 1000, 1000] }, { e: 0, v: 0 });
  const [e] = makeBatches(ctx, config.suites[0], { m: 1, k: 4 });
  assert.equal(makespan(simulate(ctx, [e])), 1000);
  ctx.est = { ...ctx.est, selfRate: (s, k) => (s === 'e' && k === 4 ? 0.8 : 1) };
  assert.equal(makespan(simulate(ctx, [e])), 1250); // alone: its own threads wait
  assert.equal(makespan(sequentialSchedule(ctx, [e])), 1250);
  // a batch that asks for 5 cores alone is already at 4/5 under processor sharing: 0.8 adds nothing
  const big = { ...e, cores: 5 };
  assert.equal(makespan(simulate(ctx, [big])), 1250);
  assert.equal(makespan(sequentialSchedule(ctx, [big])), 1250);
  ctx.est = { ...ctx.est, selfRate: (s, k) => (s === 'e' && k === 4 ? 0.7 : 1) };
  assert.ok(Math.abs(makespan(simulate(ctx, [big])) - 1000 / 0.7) < 1e-6); // below that, the rest
  // crowded: both at 0.5 under processor sharing, e at 0.5 * 0.7 as well
  const [v] = makeBatches(ctx, config.suites[1], { m: 1, k: 4 });
  const s = simulate(ctx, [e, v], 'lpt', Infinity);
  assert.equal(s.find((x) => x.batch.suite === 'v')!.endMs, 2000);
  // by t = 2000, e has done 2000 * 0.35 = 700; the rest alone at 0.7
  assert.ok(Math.abs(s.find((x) => x.batch.suite === 'e')!.endMs - (2000 + 300 / 0.7)) < 1e-6);
});

test("the rate alone is taken at the suite's workers running at once, in any number of batches", () => {
  const config: Config = { cores: 4, services: [], suites: [{ name: 'e', adapter: 'e2e', cwd: '.' }] };
  const ctx = ctxOf(config, { e: [1000, 1000, 1000, 1000] }, { e: 0 });
  ctx.est = { ...ctx.est, selfRate: (_s, n) => (n >= 4 ? 0.8 : 1) };
  const two = makeBatches(ctx, config.suites[0], { m: 2, k: 2 });
  assert.equal(makespan(simulate(ctx, two, 'lpt', 4)), 1250); // 4 workers at once: 0.8, like one batch of 4
  assert.equal(makespan(simulate(ctx, [two[0]], 'lpt', 4)), 1000); // one of them alone: 2 workers, 1
});

test('the batches share the cores less those lost to steal and ppr; admission still counts all of them', () => {
  const config: Config = { cores: 4, services: [], suites: [{ name: 'a', adapter: 'go', cwd: '.', splittable: false }, { name: 'b', adapter: 'go', cwd: '.', splittable: false }] };
  const durations = { a: [3000, 3000], b: [3000, 3000] };
  const base = busy(ctxOf(config, durations, {}));
  const lossy: PlanContext = { ...base, est: { ...base.est, lostCores: () => 0.5 } };
  const batches = (ctx: PlanContext) => config.suites.flatMap((s) => makeBatches(ctx, s, { m: 1, k: 2 }));
  assert.equal(makespan(simulate(base, batches(base), 'lpt', 4)), 3000);
  // 2 + 2 cores asked, both admitted, on 3.5: 3000 * 4 / 3.5
  assert.ok(Math.abs(makespan(simulate(lossy, batches(lossy), 'lpt', 4)) - 3000 * (4 / 3.5)) < 1e-6);
  assert.equal(capacityOf(lossy, 4), 3.5);
  // a batch alone that asks for no more than the capacity keeps its time
  assert.equal(planSequential(lossy).estMakespanMs, 6000);
  // never below half the cores
  assert.equal(capacityOf({ ...base, est: { ...base.est, lostCores: () => 3 } }, 4), 2);
});
