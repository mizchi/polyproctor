import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Graph } from '../src/graph.ts';
import { cpm, simulateGraph, validate } from '../src/graph.ts';
import type { Config, Estimates, Unit } from '../src/model.ts';
import { unitId } from '../src/model.ts';
import { makeBatches, sequentialDirect, sequentialSchedule, simulate, simulateDirect } from '../src/planner.ts';
import type { PlanContext, Priority } from '../src/planner.ts';

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random instance with every part of the planner's model in it: services, resources, f(n), c(S, T), the rate alone, weights. */
function randomCtx(seed: number): { ctx: PlanContext; shapes: Record<string, { m: number; k: number }> } {
  const r = rng(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const cores = int(2, 8);
  const nSuites = int(1, 5);
  const services = ['browser', 'web'].slice(0, int(0, 2));
  const config: Config = {
    cores,
    services: services.map((name) => ({ name, kind: 'command' })),
    resources: r() < 0.5 ? [{ name: 'api', capacity: int(1, 3) }] : [],
    suites: Array.from({ length: nSuites }, (_, i) => ({
      name: `s${i}`,
      adapter: 'vitest' as const,
      cwd: '.',
      services: services.filter(() => r() < 0.5),
      ...(r() < 0.3 ? { resources: { api: r() < 0.5 ? ('per-worker' as const) : ('per-batch' as const) } } : {}),
      ...(r() < 0.2 ? { splittable: false } : {}),
    })),
  };
  const units = new Map<string, Unit[]>();
  const ms = new Map<string, number>();
  for (const s of config.suites) {
    const us = Array.from({ length: int(1, 12) }, (_, j) => ({ suite: s.name, path: `f${j}` }));
    for (const u of us) ms.set(unitId(u), 50 + r() * 3000);
    units.set(s.name, us);
  }
  const f = new Map(config.suites.map((s) => [s.name, [1, 1 + r() * 0.2, 1 + r() * 0.5, 1 + r() * 0.8]]));
  const c = new Map(config.suites.map((s) => [s.name, 1 + r() * 0.4]));
  const est: Estimates = {
    unitMs: (u, k) => ms.get(unitId(u))! * f.get(u.suite)![Math.min(3, k - 1)],
    stretch: (s, n) => f.get(s)![Math.min(3, n - 1)],
    selfRate: (s, n) => (n > 2 ? 0.8 + 0.2 * r() : 1),
    interference: (s, beside) => (beside.length ? c.get(s)! : 1),
    overheadMs: () => 200 + r() * 1500,
    serviceStartMs: (s) => (s === 'browser' ? 800 : 300),
    cpuWeight: () => 0.6 + r() * 0.8,
  };
  // a fixed draw per call would make the estimates differ between the two simulators: freeze them
  const frozen: Estimates = {
    ...est,
    selfRate: memo2(est.selfRate!),
    overheadMs: memo1(est.overheadMs),
    cpuWeight: memo1(est.cpuWeight!),
  };
  const ctx: PlanContext = { config, units, est: frozen, demand: r() < 0.7 ? 'busy' : 'workers' };
  const shapes = Object.fromEntries(config.suites.map((s) => [s.name, { m: s.splittable === false ? 1 : int(1, 3), k: int(1, cores) }]));
  return { ctx, shapes };
}
const memo1 = <T>(f: (a: string) => T) => { const m = new Map<string, T>(); return (a: string) => (m.has(a) ? m.get(a)! : (m.set(a, f(a)), m.get(a)!)); };
const memo2 = <T>(f: (a: string, b: number) => T) => { const m = new Map<string, T>(); return (a: string, b: number) => { const k = `${a}\0${b}`; return m.has(k) ? m.get(k)! : (m.set(k, f(a, b)), m.get(k)!); }; };

const byId = (s: { batch: { id: string }; startMs: number; endMs: number }[]) => new Map(s.map((x) => [x.batch.id, x]));

test('the task graph gives the schedules of the planner\'s own simulator (300 random instances)', () => {
  let worst = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const { ctx, shapes } = randomCtx(seed);
    const batches = ctx.config.suites.flatMap((s) => makeBatches(ctx, s, shapes[s.name]));
    for (const priority of ['lpt', 'area', 'release'] as Priority[])
      for (const admit of [ctx.config.cores, ctx.config.cores * 1.5, Infinity]) {
        const a = byId(simulateDirect(ctx, batches, priority, admit));
        const b = byId(simulate(ctx, batches, priority, admit));
        for (const [id, x] of a) {
          const y = b.get(id)!;
          worst = Math.max(worst, Math.abs(x.startMs - y.startMs), Math.abs(x.endMs - y.endMs));
        }
      }
    const a = byId(sequentialDirect(ctx, batches));
    const b = byId(sequentialSchedule(ctx, batches));
    for (const [id, x] of a) worst = Math.max(worst, Math.abs(x.startMs - b.get(id)!.startMs), Math.abs(x.endMs - b.get(id)!.endMs));
  }
  assert.ok(worst < 1e-3, `largest difference ${worst}ms`);
});

const node = (id: string, workMs: number, extra: Partial<Graph['nodes'][number]> = {}) => ({ id, kind: 'batch' as const, workMs, cpu: 1, ...extra });

test('a write lock excludes everything, read locks share', () => {
  const g: Graph = {
    machines: [{ id: 'm', cores: 8 }],
    nodes: [
      node('r1', 1000, { mutex: [{ resource: 'db', mode: 'read' }] }),
      node('r2', 1000, { mutex: [{ resource: 'db', mode: 'read' }] }),
      node('w', 500, { mutex: [{ resource: 'db', mode: 'write' }] }),
    ],
    edges: [],
  };
  const r = simulateGraph(g);
  assert.equal(r.timings.get('r2')!.startMs, 0);
  assert.equal(r.timings.get('w')!.startMs, 1000);
  assert.deepEqual(r.decisions.find((d) => d.node === 'w')!.waitedFor, { kind: 'mutex', resource: 'db' });
  assert.deepEqual(r.decisions.find((d) => d.node === 'w')!.clearedBy.sort(), ['r1', 'r2']);
});

test('tokens are distinct ids handed back at the end', () => {
  const g: Graph = {
    machines: [{ id: 'm', cores: 8 }],
    tokens: { emulator: ['e0', 'e1'] },
    nodes: [node('a', 1000, { tokens: { emulator: 1 } }), node('b', 1000, { tokens: { emulator: 1 } }), node('c', 1000, { tokens: { emulator: 2 } })],
    edges: [],
  };
  const r = simulateGraph(g);
  const got = (id: string) => r.decisions.find((d) => d.node === id)!.tokens!.emulator;
  assert.notDeepEqual(got('a'), got('b'));
  assert.equal(r.timings.get('c')!.startMs, 1000);
  assert.deepEqual(got('c').sort(), ['e0', 'e1']);
});

test('a service is ready at the end of its start-up and stops after its last user', () => {
  const g: Graph = {
    machines: [{ id: 'm', cores: 2 }],
    nodes: [{ id: 'svc', kind: 'service', workMs: 300, cpu: 0 }, node('a', 1000), node('b', 2000)],
    edges: [
      { kind: 'ready-start', from: 'svc', to: 'a' },
      { kind: 'contains', from: 'svc', to: 'a' },
      { kind: 'contains', from: 'svc', to: 'b' },
    ],
  };
  const r = simulateGraph(g);
  assert.equal(r.timings.get('a')!.startMs, 300);
  assert.equal(r.timings.get('b')!.startMs, 0);
  assert.equal(r.timings.get('svc')!.stopMs, 2000);
  assert.equal(r.decisions.find((d) => d.node === 'a')!.waitedFor!.kind, 'edge');
  assert.deepEqual(r.decisions.find((d) => d.node === 'a')!.clearedBy, ['svc']);
});

test('machines: each shares its own cores, starts when ready, costs by the quantum, and must have the capabilities', () => {
  const g: Graph = {
    machines: [{ id: 'a', cores: 1 }, { id: 'b', cores: 1, readyAtMs: 5000, costPerMs: 1, billingQuantumMs: 60_000, caps: ['gpu'] }],
    nodes: [node('x', 1000, { machine: 'a' }), node('y', 1000, { machine: 'a' }), node('z', 1000, { machine: 'b', requires: ['gpu'] })],
    edges: [],
    budget: 50_000,
  };
  const r = simulateGraph(g, { admitCap: () => Infinity });
  assert.equal(r.timings.get('x')!.endMs, 2000); // processor sharing on a: both at half speed
  assert.equal(r.timings.get('z')!.startMs, 5000);
  assert.equal(r.cost.b, 60_000);
  assert.equal(r.overBudget, true);
  assert.throws(() => simulateGraph({ ...g, nodes: [node('z', 1000, { machine: 'a', requires: ['gpu'] })] }), /needs gpu/);
});

test('validate: colocation, after in the same process, not-before needs a cleaner', () => {
  const g: Graph = {
    machines: [{ id: 'm', cores: 1 }],
    nodes: [node('p', 1, { colocate: 'w1' }), node('d', 1, { colocate: 'w1' }), node('v', 1), node('clean', 1)],
    edges: [{ kind: 'after', from: 'p', to: 'd' }, { kind: 'not-before', from: 'p', to: 'v', cleaners: ['clean'] }],
  };
  assert.deepEqual(validate(g, { w1: ['p', 'd', 'clean', 'v'] }), []);
  assert.equal(validate(g, { w1: ['d', 'p', 'v'] }).length, 2);
});

test('cpm: slack is zero on the critical path', () => {
  const r = cpm(
    [{ id: 'build', ms: 100 }, { id: 'unit', ms: 50 }, { id: 'e2e', ms: 300 }],
    [{ from: 'build', to: 'unit' }, { from: 'build', to: 'e2e', lagMs: 10 }],
  );
  assert.equal(r.endMs, 410);
  assert.equal(r.slack.get('e2e'), 0);
  assert.equal(r.slack.get('unit'), 260);
});

test('a node with a profile asks for its cores step by step of its work; admission counts its mean', () => {
  // a bursts to 4 cores for its first 1000 ms of work, then 1 for 2000 (mean 2); b asks for 2
  const g: Graph = {
    machines: [{ id: 'm', cores: 4 }],
    edges: [],
    nodes: [node('a', 3000, { cpu: 2, profile: [{ atMs: 0, cpu: 4 }, { atMs: 1000, cpu: 1 }] }), node('b', 3000, { cpu: 2 })],
  };
  const r = simulateGraph(g);
  // 6 on 4 until a has done 1000 (1500 ms), then 3 on 4: 2000 more each
  assert.equal(r.timings.get('a')!.endMs, 3500);
  assert.equal(r.timings.get('b')!.endMs, 3500);
  // flat, the means fit side by side
  const flat = simulateGraph({ ...g, nodes: g.nodes.map((n) => ({ ...n, profile: undefined })) });
  assert.equal(flat.makespanMs, 3000);
  // admitted on the mean: a cap of 4 lets both start at 0
  assert.equal(simulateGraph(g, { admitCap: () => 4 }).timings.get('b')!.startMs, 0);
});
