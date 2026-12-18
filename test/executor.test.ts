import { test } from 'node:test';
import assert from 'node:assert/strict';
import { besideShares, concurrentWorkers, learnFromRun, partnersOf, ranAlone } from '../src/executor.ts';
import type { BatchRun } from '../src/executor.ts';
import type { CpuSample } from '../src/cpu.ts';
import { History } from '../src/history.ts';
import type { Config } from '../src/model.ts';

test('a batch ran alone if no other batch ran at any time during its life', () => {
  // back to back (a sequential run), then two that overlap, then one after them
  const b = [
    { startMs: 0, endMs: 10 },
    { startMs: 10, endMs: 20 },
    { startMs: 20, endMs: 30 },
    { startMs: 25, endMs: 40 },
    { startMs: 40, endMs: 45 },
  ];
  assert.deepEqual(ranAlone(b), [true, true, false, false, true]);
});

test("a batch's concurrent workers are its k plus the suite's other workers, by overlap", () => {
  const b = (suite: string, workers: number, startMs: number, endMs: number) => ({ batch: { suite, workers }, startMs, endMs });
  const runs = [b('e2e', 1, 0, 10), b('e2e', 1, 0, 10), b('e2e', 1, 5, 10), b('playwright', 4, 0, 10), b('e2e', 2, 20, 30)];
  assert.equal(concurrentWorkers(runs, 0), 3); // 1 + 1 + 1 * 0.5 = 2.5, rounded
  assert.equal(concurrentWorkers(runs, 2), 3); // 1 + 1 + 1, Playwright does not count
  assert.equal(concurrentWorkers(runs, 4), 2); // alone: its k
});

test('suites that share a service interfere; beside shares are the union of their batches over the life', () => {
  const config = { suites: [{ name: 'pw', services: ['browser', 'web'] }, { name: 'e2e', services: ['browser'] }, { name: 'go' }, { name: 'docs', services: ['web'] }] };
  assert.deepEqual(partnersOf(config, 'pw'), ['e2e', 'docs']);
  assert.deepEqual(partnersOf(config, 'e2e'), ['pw']);
  assert.deepEqual(partnersOf(config, 'go'), []);
  const b = { batch: { suite: 'pw' }, startMs: 0, endMs: 100 };
  const batches = [
    b,
    { batch: { suite: 'e2e' }, startMs: -50, endMs: 30 }, // 0-30
    { batch: { suite: 'e2e' }, startMs: 20, endMs: 50 }, // overlaps the first: 30-50 more
    { batch: { suite: 'e2e' }, startMs: 90, endMs: 200 }, // 90-100
    { batch: { suite: 'docs' }, startMs: 100, endMs: 120 }, // after it
  ];
  assert.deepEqual(besideShares(batches, b, ['e2e', 'docs']), { e2e: 0.6, docs: 0 });
});

test("a unit's rate is the larger of its share's and its CPU density's, against the density alone (§73)", () => {
  const config: Config = { cores: 4, services: [], suites: [{ name: 'go', adapter: 'go', cwd: '.' }, { name: 'other', adapter: 'vitest', cwd: '.' }] };
  const epochMs = 1_000_000;
  // go p01 alone for 1s (a core's CPU), then p02 for 2s beside another batch, at half the CPU: its
  // threads read a share of 0.4 (the goroutine's threads waiting for each other too)
  const runs = (): BatchRun[] => [
    {
      batch: { id: 'go', suite: 'go', units: [{ suite: 'go', path: 'p01' }, { suite: 'go', path: 'p02' }], workers: 1, estMs: 3000 },
      startMs: 0, endMs: 3000, code: 0, residualMs: 0,
      units: [{ path: 'p01', ms: 1000, ok: true, startedAt: epochMs }, { path: 'p02', ms: 2000, ok: true, startedAt: epochMs + 1000 }],
      cpu: { cpuMs: 2000, serviceCpuMs: 0, sampledCpuMs: 2000, sampledWaitMs: 1500, shareTicks: { num: 1000 + 0.4 * 2500, den: 3500 }, aloneShareTicks: { num: 1000, den: 1000 } },
    },
    { batch: { id: 'x', suite: 'other', units: [{ suite: 'other', path: 'a' }], workers: 4, estMs: 2000 }, startMs: 1000, endMs: 3000, code: 0, residualMs: 0, units: [{ path: 'a', ms: 2000, ok: true }] },
  ];
  const samples = (cpu: boolean): CpuSample[] =>
    Array.from({ length: 15 }, (_, i) => {
      const t = 200 * (i + 1);
      const alone = t <= 1000;
      return { t, busyCores: 4, demand: {}, sched: { go: alone ? [200, 0, 200, 0, 0, 0] : [100, 150, 40, 0, 0, 0] }, ...(cpu ? { cpu: { go: alone ? 200 : 100 } } : {}), ...(alone ? {} : { saturated: true }) } as CpuSample;
    });
  const learn = (cpu: boolean) => {
    const history = new History('/nonexistent/h.json');
    const results = runs();
    learnFromRun({ config, history, variant: (s) => s, perUnitPrior: () => 100, learn: false, learnAlone: true }, results, samples(cpu), epochMs);
    return { history, rates: results[0].unitRates! };
  };
  const withCpu = learn(true);
  assert.equal(withCpu.history.aloneDensity('go'), 1);
  assert.ok(Math.abs(withCpu.rates[0] - 1) < 1e-9 && Math.abs(withCpu.rates[1] - 0.5) < 1e-9, `${withCpu.rates}`);
  // the share alone of the batch's whole life (go's build and link wait) does not lift the rate any more:
  // over s_alone = 0.5 the share would say 0.8
  const lifted = (() => {
    const history = new History('/nonexistent/h.json');
    const results = runs();
    results[0].cpu!.aloneShareTicks = { num: 500, den: 1000 };
    learnFromRun({ config, history, variant: (s) => s, perUnitPrior: () => 100, learn: false, learnAlone: true }, results, samples(true), epochMs);
    return results[0].unitRates!;
  })();
  assert.ok(Math.abs(lifted[1] - 0.5) < 1e-9, `${lifted}`);
  // without the tree's CPU in the samples (runs before §73): the share's rate, as before
  const without = learn(false);
  assert.equal(without.history.aloneDensity('go'), undefined);
  assert.ok(Math.abs(without.rates[1] - 0.4) < 1e-9, `${without.rates}`);
});
