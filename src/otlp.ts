// A run as OTLP spans, in the OTLP/JSON encoding (stage 2 of the solver survey): the run is the
// root span; under it a span per service (its start-up as a "setup" child) and per batch, with a
// "queued" child for the time it could have started but waited (for cores, a resource, the previous
// batch) and a "run" child; the batch's units are spans under the batch. A batch that waited links
// to what let it start, with edge.type (ready: a service, order: the previous batch, capacity:
// cores or a resource) and edge.wait_ns. The trace id and the batches' span ids are the ones the
// executor put in each runner's TRACEPARENT, so spans a runner emits itself join this trace.
//
// Attributes: cicd.pipeline.* (semantic conventions, release candidate), test.* (development: the
// names may change), and this scheduler's own sched.*: sched.mode (m x k of the suite), the
// predicted duration (sched.predicted_duration_ms, the plan's estimate), the cores asked for, the
// measured progress rate, cold, and sched.provenance of a unit's estimate (solo: learned from runs
// alone; crowded: only from crowded runs; cold: only from cold runs; prior: never seen).
// Chrome trace (src/report.ts) stays the view to look at; this is the record to keep.

import type { BatchRun, RunResult } from './executor.ts';
import { newSpanId, newTraceId } from './executor.ts';
import type { Cleared } from './diagnose.ts';
import type { Plan } from './model.ts';
import { coresOf, unitId } from './model.ts';

type AnyValue = { stringValue: string } | { intValue: string } | { doubleValue: number } | { boolValue: boolean };
interface KeyValue { key: string; value: AnyValue }
export interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: KeyValue[];
  links?: { traceId: string; spanId: string; attributes: KeyValue[] }[];
  status?: { code: number; message?: string };
}

const SPAN_KIND_INTERNAL = 1;
const STATUS_OK = 1;
const STATUS_ERROR = 2;

function attrs(o: Record<string, string | number | boolean | undefined>): KeyValue[] {
  return Object.entries(o).flatMap(([key, v]): KeyValue[] => {
    if (v === undefined) return [];
    if (typeof v === 'string') return [{ key, value: { stringValue: v } }];
    if (typeof v === 'boolean') return [{ key, value: { boolValue: v } }];
    return [{ key, value: Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v } }];
  });
}

/** ms since the run's t = 0 -> unix ns as a decimal string (BigInt: 2^53 ns is only 104 days). */
const ns = (epochMs: number, ms: number) => (BigInt(Math.round(epochMs * 1000)) * 1000n + BigInt(Math.round(ms * 1e6))).toString();

export interface OtlpOptions {
  runId: string;
  /** why each batch started (src/diagnose.ts, decisionsOf) */
  decisions?: Map<string, Cleared>;
  /** provenance of each unit's estimate, by unit id */
  provenance?: (unit: string) => string | undefined;
  /** shape of each suite in the plan */
  mode?: (suite: string) => string | undefined;
}

export function toOtlp(r: RunResult, plan: Plan, o: OtlpOptions): object {
  const epoch = r.epochMs ?? 0;
  const traceId = r.traceId ?? newTraceId();
  const root = r.rootSpanId ?? newSpanId();
  const spans: OtlpSpan[] = [];
  const span = (s: Omit<OtlpSpan, 'traceId' | 'kind'>): OtlpSpan => {
    const x = { traceId, kind: SPAN_KIND_INTERNAL, ...s };
    spans.push(x);
    return x;
  };
  span({
    spanId: root,
    name: `pts ${r.strategy}`,
    startTimeUnixNano: ns(epoch, 0),
    endTimeUnixNano: ns(epoch, r.wallMs),
    attributes: attrs({
      'cicd.pipeline.name': 'pts', 'cicd.pipeline.run.id': o.runId, 'sched.strategy': r.strategy, 'sched.cores': r.cores,
      'sched.admit_cap': Number.isFinite(plan.admitCores) ? plan.admitCores : undefined, 'sched.predicted_duration_ms': plan.estMakespanMs, 'sched.lower_bound_ms': plan.lowerBound.ms,
    }),
    status: { code: r.ok ? STATUS_OK : STATUS_ERROR },
  });
  const serviceSpan = new Map<string, string>();
  for (const s of r.services) {
    const id = newSpanId();
    serviceSpan.set(s.name, id);
    span({ spanId: id, parentSpanId: root, name: `service ${s.name}`, startTimeUnixNano: ns(epoch, s.startMs), endTimeUnixNano: ns(epoch, s.stopMs), attributes: attrs({ 'sched.track': `service:${s.name}`, 'sched.cold': s.cold }) });
    span({ spanId: newSpanId(), parentSpanId: id, name: 'setup', startTimeUnixNano: ns(epoch, s.startMs), endTimeUnixNano: ns(epoch, s.readyMs), attributes: attrs({ 'sched.phase': 'setup' }) });
  }
  const batchSpan = new Map(r.batches.map((b) => [b.batch.id, b.spanId ?? newSpanId()]));
  const edgeType = (w?: string) => (w === 'services' ? 'ready' : w === 'previous' ? 'order' : 'capacity');
  for (const b of r.batches) {
    const id = batchSpan.get(b.batch.id)!;
    const d = o.decisions?.get(b.batch.id);
    const queuedFrom = d ? Math.min(b.startMs, d.eligibleMs) : b.startMs;
    const links = (d?.clearedBy ?? []).flatMap((c) => {
      const to = batchSpan.get(c) ?? serviceSpan.get(c);
      return to ? [{ traceId, spanId: to, attributes: attrs({ 'edge.type': edgeType(d!.waitedFor), 'edge.wait_ns': Math.round((b.startMs - queuedFrom) * 1e6), 'edge.inferred': d!.inferred }) }] : [];
    });
    span({
      spanId: id,
      parentSpanId: root,
      name: `batch ${b.batch.id}`,
      startTimeUnixNano: ns(epoch, queuedFrom),
      endTimeUnixNano: ns(epoch, b.endMs),
      attributes: attrs({
        'test.suite.name': b.batch.suite, 'sched.batch.id': b.batch.id, 'sched.mode': o.mode?.(b.batch.suite), 'sched.workers': b.batch.workers,
        'sched.units': b.units.length, 'sched.predicted_duration_ms': b.batch.estMs, 'sched.cores': coresOf(b.batch), 'sched.rate': b.rate,
        'sched.cold': b.cold, 'sched.solo': b.solo, 'sched.waited_for': d?.waitedFor, 'process.exit.code': b.code,
      }),
      ...(links.length ? { links } : {}),
      status: { code: b.code === 0 && !b.error ? STATUS_OK : STATUS_ERROR, ...(b.error ? { message: b.error.slice(0, 200) } : {}) },
    });
    if (b.startMs - queuedFrom > 0.5)
      span({ spanId: newSpanId(), parentSpanId: id, name: 'queued', startTimeUnixNano: ns(epoch, queuedFrom), endTimeUnixNano: ns(epoch, b.startMs), attributes: attrs({ 'sched.phase': 'queued', 'sched.waited_for': d?.waitedFor }) });
    span({ spanId: newSpanId(), parentSpanId: id, name: 'run', startTimeUnixNano: ns(epoch, b.startMs), endTimeUnixNano: ns(epoch, b.endMs), attributes: attrs({ 'sched.phase': 'run', 'sched.overhead_ms': b.residualMs }) });
    unitSpans(b, epoch, id, o, span);
  }
  return {
    resourceSpans: [{
      resource: { attributes: attrs({ 'service.name': 'polyglot-test-scheduler' }) },
      scopeSpans: [{ scope: { name: 'pts', version: '0' }, spans }],
    }],
  };
}

/** Units under their batch. A runner that gives no start times (pytest) gets them laid end to end after its start-up, marked approximate. */
function unitSpans(b: BatchRun, epoch: number, parent: string, o: OtlpOptions, span: (s: Omit<OtlpSpan, 'traceId' | 'kind'>) => OtlpSpan) {
  let t = b.startMs + Math.max(0, b.residualMs);
  for (const u of b.units) {
    const start = u.startedAt !== undefined ? u.startedAt - epoch : t;
    t = start + u.ms;
    const id = unitId({ suite: b.batch.suite, path: u.path });
    span({
      spanId: newSpanId(),
      parentSpanId: parent,
      name: `test ${u.path}`,
      startTimeUnixNano: ns(epoch, start),
      endTimeUnixNano: ns(epoch, start + u.ms),
      attributes: attrs({
        'test.suite.name': b.batch.suite, 'test.case.name': u.path, 'test.case.result.status': u.ok ? 'pass' : 'fail', 'sched.unit.id': id,
        'sched.provenance': o.provenance?.(id), 'sched.time_approximate': u.startedAt === undefined ? true : undefined,
      }),
      status: { code: u.ok ? STATUS_OK : STATUS_ERROR },
    });
  }
}
