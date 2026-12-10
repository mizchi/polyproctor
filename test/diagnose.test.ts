import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criticalChain, decisionsOf, grahamCertificate, slackOf } from '../src/diagnose.ts';
import type { BatchRun, RunResult } from '../src/executor.ts';
import { traceparent } from '../src/executor.ts';
import type { Plan } from '../src/model.ts';
import { toOtlp } from '../src/otlp.ts';

const batch = (id: string, suite: string, startMs: number, endMs: number, cpuMs: number): BatchRun => ({
  batch: { id, suite, units: [{ suite, path: `${id}.test` }], workers: 1, estMs: endMs - startMs },
  startMs, endMs, code: 0, residualMs: 100,
  units: [{ path: `${id}.test`, ms: endMs - startMs - 100, ok: true }],
  cpu: { cpuMs, serviceCpuMs: 0 } as BatchRun['cpu'],
});

// 2 cores: a and b start at once, c waits for the browser and then for cores, d waits for a's end
function run(busy: number): RunResult {
  return {
    strategy: 'optimized', cores: 2, wallMs: 5010, ok: true,
    services: [{ name: 'browser', startMs: 0, readyMs: 300, stopMs: 5005 }],
    batches: [batch('a', 'unit', 2, 2000, 2000), batch('b', 'unit2', 3, 3000, 3000), batch('c', 'e2e', 3004, 5000, 2000), batch('d', 'go', 2003, 2500, 500)],
    cpuSamples: Array.from({ length: 30 }, (_, i) => ({ t: i * 100 + 50, busyCores: busy, demand: {}, sched: {} })) as RunResult['cpuSamples'],
  };
}
const servicesOf = (s: string) => (s === 'e2e' ? ['browser'] : []);

test('decisions are inferred from the times: the latest end or ready event just before a start', () => {
  const d = decisionsOf(run(2), servicesOf);
  assert.deepEqual(d.get('c')!.clearedBy, ['b']);
  assert.equal(d.get('c')!.waitedFor, 'cores');
  assert.equal(d.get('c')!.eligibleMs, 300); // its service was ready at 300
  assert.deepEqual(d.get('d')!.clearedBy, ['a']);
  assert.deepEqual(d.get('a')!.clearedBy, []);
});

test('the critical chain goes back through what let each batch start', () => {
  const r = run(2);
  const chain = criticalChain(r, decisionsOf(r, servicesOf));
  assert.deepEqual(chain.map((c) => c.id), ['b', 'c']);
  const slack = slackOf(r, decisionsOf(r, servicesOf));
  assert.equal(Math.round(slack.get('c')!), 0);
  assert.equal(Math.round(slack.get('d')!), 2500); // could have ended at 5000
});

test("Graham's certificate holds when the machine was busy while the last batch waited, and counts the idle time when not", () => {
  const busy = grahamCertificate(run(2), decisionsOf(run(2), servicesOf));
  assert.equal(busy.last, 'c');
  assert.equal(busy.releaseMs, 300);
  assert.equal(Math.round(busy.waitMs), 2704);
  assert.equal(Math.round(busy.lostMs!), 0);
  const idle = grahamCertificate(run(1), decisionsOf(run(1), servicesOf));
  assert.equal(Math.round(idle.lostMs!), 1352); // half the cores idle during the wait
});

test('OTLP: one trace, the batch spans carry the ids the runners got in TRACEPARENT, waits are links', () => {
  const r = { ...run(2), traceId: 'ab'.repeat(16), rootSpanId: 'cd'.repeat(8), epochMs: 1_800_000_000_000 };
  r.batches.forEach((b, i) => (b.spanId = `${i}`.repeat(16)));
  const plan = { strategy: 'optimized', cores: 2, admitCores: 2, batches: [], schedule: [], estMakespanMs: 4000, lowerBound: { ms: 3000 } } as unknown as Plan;
  const doc = toOtlp(r, plan, { runId: 'x', decisions: decisionsOf(r, servicesOf) }) as { resourceSpans: { scopeSpans: { spans: { name: string; traceId: string; spanId: string; parentSpanId?: string; links?: { spanId: string }[]; startTimeUnixNano: string }[] }[] }[] };
  const spans = doc.resourceSpans[0].scopeSpans[0].spans;
  assert.ok(spans.every((s) => s.traceId === r.traceId && /^[0-9a-f]{16}$/.test(s.spanId)));
  const c = spans.find((s) => s.name === 'batch c')!;
  assert.equal(traceparent(r.traceId, c.spanId), `00-${'ab'.repeat(16)}-${'2'.repeat(16)}-01`);
  assert.equal(c.links![0].spanId, '1'.repeat(16)); // b let it start
  assert.equal(c.startTimeUnixNano, '1800000000300000000'); // the batch span starts when it was eligible (queued from then)
  assert.ok(spans.some((s) => s.name === 'queued' && s.parentSpanId === c.spanId));
  const ids = new Set(spans.map((s) => s.spanId));
  assert.ok(spans.every((s) => !s.parentSpanId || ids.has(s.parentSpanId)));
});
