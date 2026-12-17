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
//
// The run writes it to otlp.json, and sends it (exportOtlp) where the OTEL_EXPORTER_OTLP_*
// variables give an endpoint, as an SDK's exporter takes them: http/protobuf (the spec's default,
// tracesToProtobuf), http/json or grpc (HTTP/2), through the proxy HTTPS_PROXY / HTTP_PROXY name
// (http, https or SOCKS5) unless NO_PROXY names the host.

import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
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
    name: `proctor ${r.strategy}`,
    startTimeUnixNano: ns(epoch, 0),
    endTimeUnixNano: ns(epoch, r.wallMs),
    attributes: attrs({
      'cicd.pipeline.name': 'proctor', 'cicd.pipeline.run.id': o.runId, 'sched.strategy': r.strategy, 'sched.cores': r.cores,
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
      resource: { attributes: attrs({ 'service.name': 'polyproctor' }) },
      scopeSpans: [{ scope: { name: 'proctor', version: '0' }, spans }],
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

// ---- the protobuf encoding (opentelemetry-proto: collector/trace/v1, trace/v1, common/v1) ---------

type Bytes = Uint8Array;

/**
 * A protobuf writer into one growing buffer: a message's length goes before it, so fork() keeps 5
 * bytes for it (the most a 32-bit length takes) and join() writes it and moves the message up to
 * it. Some 10 times faster than a buffer per field.
 */
class Writer {
  b = Buffer.allocUnsafe(1 << 16);
  n = 0;
  room(k: number) {
    if (this.n + k <= this.b.length) return;
    const b = Buffer.allocUnsafe(Math.max(this.b.length * 2, this.n + k));
    this.b.copy(b, 0, 0, this.n);
    this.b = b;
  }
  /** a varint of a number that is a whole number from 0 to 2^53 */
  varint(v: number) {
    this.room(10);
    while (v > 0x7f) {
      this.b[this.n++] = (v & 0x7f) | 0x80;
      v = Math.floor(v / 128);
    }
    this.b[this.n++] = v;
  }
  /** a varint of a 64-bit value (a negative one as its two's complement, ten bytes) */
  varint64(v: bigint) {
    let x = BigInt.asUintN(64, v);
    if (x <= 0x1fffffffffffffn) return this.varint(Number(x));
    this.room(10);
    while (x > 0x7fn) {
      this.b[this.n++] = Number(x & 0x7fn) | 0x80;
      x >>= 7n;
    }
    this.b[this.n++] = Number(x);
  }
  tag(n: number, wire: number) {
    this.varint(n * 8 + wire);
  }
  fork(n: number): number {
    this.tag(n, 2);
    this.room(5);
    this.n += 5;
    return this.n;
  }
  join(at: number) {
    const len = this.n - at;
    let k = 1;
    for (let x = len; x > 0x7f; x = Math.floor(x / 128)) k++;
    const n = this.n;
    this.n = at - 5;
    this.varint(len);
    if (k < 5) this.b.copyWithin(this.n, at, n);
    this.n = at - 5 + k + len;
  }
  /** a message (always written: a oneof's member, or what is present) */
  msg(n: number, body: () => void) {
    const at = this.fork(n);
    body();
    this.join(at);
  }
  bytes(n: number, x: Bytes) {
    this.tag(n, 2);
    this.varint(x.length);
    this.room(x.length);
    this.b.set(x, this.n);
    this.n += x.length;
  }
  /** a string, always (a oneof's member) */
  text(n: number, x: string) {
    this.tag(n, 2);
    const len = Buffer.byteLength(x, 'utf8');
    this.varint(len);
    this.room(len);
    this.n += this.b.write(x, this.n, 'utf8');
  }
  str(n: number, x?: string) {
    if (x) this.text(n, x);
  }
  hex(n: number, x?: string) {
    if (!x) return;
    // ids (8 or 16 bytes): written in place, their length a byte
    if (x.length < 256) {
      this.tag(n, 2);
      this.room(1 + (x.length >> 1));
      const k = this.b.write(x, this.n + 1, 'hex');
      this.b[this.n] = k;
      this.n += 1 + k;
    } else this.bytes(n, Buffer.from(x, 'hex'));
  }
  uint(n: number, x?: number | string) {
    if (!x) return;
    this.tag(n, 0);
    if (typeof x === 'number' && Number.isSafeInteger(x) && x >= 0) this.varint(x);
    else this.varint64(BigInt(x));
  }
  fixed64(n: number, x?: string | number) {
    if (!x) return;
    const v = BigInt(x);
    if (v === 0n) return;
    this.tag(n, 1);
    this.room(8);
    this.n = this.b.writeBigUInt64LE(BigInt.asUintN(64, v), this.n);
  }
  fixed32(n: number, x?: number) {
    if (!x) return;
    this.tag(n, 5);
    this.room(4);
    this.n = this.b.writeUInt32LE(x >>> 0, this.n);
  }
  double(n: number, x: number) {
    this.tag(n, 1);
    this.room(8);
    this.n = this.b.writeDoubleLE(x, this.n);
  }
  done(): Bytes {
    return this.b.subarray(0, this.n);
  }
}
interface JsonValue { stringValue?: string; boolValue?: boolean; intValue?: string | number; doubleValue?: number; arrayValue?: { values?: JsonValue[] }; kvlistValue?: { values?: JsonKv[] }; bytesValue?: string }
interface JsonKv { key: string; value?: JsonValue }
function anyValue(w: Writer, x: JsonValue = {}) {
  if (x.stringValue !== undefined) w.text(1, x.stringValue);
  else if (x.boolValue !== undefined) {
    w.tag(2, 0);
    w.varint(x.boolValue ? 1 : 0);
  } else if (x.intValue !== undefined) {
    w.tag(3, 0);
    w.varint64(BigInt(x.intValue));
  } else if (x.doubleValue !== undefined) w.double(4, x.doubleValue);
  else if (x.arrayValue) w.msg(5, () => (x.arrayValue!.values ?? []).forEach((v) => w.msg(1, () => anyValue(w, v))));
  else if (x.kvlistValue) w.msg(6, () => attributes(w, 1, x.kvlistValue!.values));
  else if (x.bytesValue !== undefined) w.bytes(7, Buffer.from(x.bytesValue, 'base64'));
}
function attributes(w: Writer, n: number, xs?: JsonKv[]) {
  for (const kv of xs ?? [])
    w.msg(n, () => {
      w.str(1, kv.key);
      w.msg(2, () => anyValue(w, kv.value));
    });
}
interface JsonSpan {
  traceId?: string; spanId?: string; traceState?: string; parentSpanId?: string; flags?: number; name?: string; kind?: number;
  startTimeUnixNano?: string; endTimeUnixNano?: string; attributes?: JsonKv[]; droppedAttributesCount?: number;
  events?: { timeUnixNano?: string; name?: string; attributes?: JsonKv[]; droppedAttributesCount?: number }[]; droppedEventsCount?: number;
  links?: { traceId?: string; spanId?: string; traceState?: string; attributes?: JsonKv[]; droppedAttributesCount?: number; flags?: number }[]; droppedLinksCount?: number;
  status?: { message?: string; code?: number };
}
function span(w: Writer, x: JsonSpan) {
  w.hex(1, x.traceId);
  w.hex(2, x.spanId);
  w.str(3, x.traceState);
  w.hex(4, x.parentSpanId);
  w.str(5, x.name);
  w.uint(6, x.kind);
  w.fixed64(7, x.startTimeUnixNano);
  w.fixed64(8, x.endTimeUnixNano);
  attributes(w, 9, x.attributes);
  w.uint(10, x.droppedAttributesCount);
  for (const e of x.events ?? [])
    w.msg(11, () => {
      w.fixed64(1, e.timeUnixNano);
      w.str(2, e.name);
      attributes(w, 3, e.attributes);
      w.uint(4, e.droppedAttributesCount);
    });
  w.uint(12, x.droppedEventsCount);
  for (const l of x.links ?? [])
    w.msg(13, () => {
      w.hex(1, l.traceId);
      w.hex(2, l.spanId);
      w.str(3, l.traceState);
      attributes(w, 4, l.attributes);
      w.uint(5, l.droppedAttributesCount);
      w.fixed32(6, l.flags);
    });
  w.uint(14, x.droppedLinksCount);
  if (x.status)
    w.msg(15, () => {
      w.str(2, x.status!.message);
      w.uint(3, x.status!.code);
    });
  w.fixed32(16, x.flags);
}
interface JsonTraces {
  resourceSpans?: {
    resource?: { attributes?: JsonKv[]; droppedAttributesCount?: number };
    scopeSpans?: { scope?: { name?: string; version?: string; attributes?: JsonKv[]; droppedAttributesCount?: number }; spans?: JsonSpan[]; schemaUrl?: string }[];
    schemaUrl?: string;
  }[];
}

/** An ExportTraceServiceRequest in OTLP/JSON (toOtlp's) as binary protobuf, what http/protobuf and grpc send. */
export function tracesToProtobuf(json: JsonTraces): Bytes {
  const w = new Writer();
  for (const rs of json.resourceSpans ?? [])
    w.msg(1, () => {
      if (rs.resource)
        w.msg(1, () => {
          attributes(w, 1, rs.resource!.attributes);
          w.uint(2, rs.resource!.droppedAttributesCount);
        });
      for (const ss of rs.scopeSpans ?? [])
        w.msg(2, () => {
          if (ss.scope)
            w.msg(1, () => {
              w.str(1, ss.scope!.name);
              w.str(2, ss.scope!.version);
              attributes(w, 3, ss.scope!.attributes);
              w.uint(4, ss.scope!.droppedAttributesCount);
            });
          for (const sp of ss.spans ?? []) w.msg(2, () => span(w, sp));
          w.str(3, ss.schemaUrl);
        });
      w.str(3, rs.schemaUrl);
    });
  return w.done();
}

/** a message's fields, as (number, wire type, value): a varint as a bigint, a length-delimited field as bytes */
export function protobufFields(b: Bytes): [number, number, bigint | Bytes][] {
  const out: [number, number, bigint | Bytes][] = [];
  let i = 0;
  const rv = () => {
    let x = 0n;
    for (let s = 0n; ; s += 7n) {
      if (i >= b.length) throw new Error('truncated');
      const c = b[i++];
      x |= BigInt(c & 0x7f) << s;
      if (!(c & 0x80)) return x;
    }
  };
  while (i < b.length) {
    const t = Number(rv());
    const n = t >>> 3;
    const w = t & 7;
    if (w === 0) out.push([n, w, rv()]);
    else if (w === 2) {
      const len = Number(rv());
      if (i + len > b.length) throw new Error('truncated');
      out.push([n, w, b.subarray(i, i + len)]);
      i += len;
    } else if (w === 1 || w === 5) {
      const len = w === 1 ? 8 : 4;
      out.push([n, w, b.subarray(i, i + len)]);
      i += len;
    } else throw new Error(`wire type ${w}`);
  }
  return out;
}

/** an ExportTraceServiceResponse's partial success (protobuf) */
function partialOf(b: Bytes): { rejectedSpans?: string; errorMessage?: string } | undefined {
  const p = protobufFields(b).find(([n, w]) => n === 1 && w === 2)?.[2] as Bytes | undefined;
  if (!p) return undefined;
  const f = protobufFields(p);
  const rejected = f.find(([n, w]) => n === 1 && w === 0)?.[2] as bigint | undefined;
  const message = f.find(([n, w]) => n === 2 && w === 2)?.[2] as Bytes | undefined;
  return { ...(rejected !== undefined ? { rejectedSpans: String(BigInt.asIntN(64, rejected)) } : {}), ...(message ? { errorMessage: Buffer.from(message).toString('utf8') } : {}) };
}

/**
 * the RetryInfo in a google.rpc.Status (grpc's grpc-status-details-bin): undefined without one, else
 * its retry_delay in ms (none when it gives no delay)
 */
export function retryInfoOf(b: Bytes): { ms?: number } | undefined {
  try {
    for (const [n, w, v] of protobufFields(b)) {
      if (n !== 3 || w !== 2) continue;
      const any = protobufFields(v as Bytes);
      const type = any.find(([k, t]) => k === 1 && t === 2)?.[2] as Bytes | undefined;
      if (!type || Buffer.from(type).toString() !== 'type.googleapis.com/google.rpc.RetryInfo') continue;
      const value = any.find(([k, t]) => k === 2 && t === 2)?.[2] as Bytes | undefined;
      const delay = value && (protobufFields(value).find(([k, t]) => k === 1 && t === 2)?.[2] as Bytes | undefined);
      if (!delay) return {};
      const d = protobufFields(delay);
      const secs = BigInt.asIntN(64, (d.find(([k, t]) => k === 1 && t === 0)?.[2] as bigint | undefined) ?? 0n);
      const nanos = BigInt.asIntN(32, (d.find(([k, t]) => k === 2 && t === 0)?.[2] as bigint | undefined) ?? 0n);
      return { ms: Math.max(0, Number(secs) * 1000 + Number(nanos) / 1e6) };
    }
  } catch {}
  return undefined;
}

/**
 * the RetryInfo of an OTLP/HTTP answer's body, the Status its 4xx and 5xx carry (protobuf, or JSON as
 * http/json gives it: details[].@type and retryDelay, "1.5s"): as retryInfoOf
 */
export function httpRetryInfoOf(body: Buffer, type: string | undefined): { ms?: number } | undefined {
  if (/protobuf/.test(type ?? '')) return retryInfoOf(body);
  if (!/json/.test(type ?? '')) return undefined;
  try {
    const details = (JSON.parse(body.toString()) as { details?: { '@type'?: string; retryDelay?: string }[] }).details;
    const d = details?.find((x) => x['@type'] === 'type.googleapis.com/google.rpc.RetryInfo');
    if (!d) return undefined;
    const m = /^(-?\d+(?:\.\d+)?)s$/.exec(d.retryDelay?.trim() ?? '');
    return m ? { ms: Math.max(0, Number(m[1]) * 1000) } : {};
  } catch {
    return undefined;
  }
}

// ---- sending -----------------------------------------------------------------------------------

const RETRYABLE = new Set([429, 502, 503, 504]);
// what the spec retries of grpc's codes: CANCELLED, DEADLINE_EXCEEDED, RESOURCE_EXHAUSTED (only with a
// RetryInfo: the server says it recovers), ABORTED, OUT_OF_RANGE, UNAVAILABLE, DATA_LOSS
const GRPC_RETRYABLE = new Set([1, 4, 8, 10, 11, 14, 15]);

interface Answer { status: number; retryAfter?: string; text: string; body: Buffer; type?: string; retry?: { ms?: number } }

type Request = (typeof import('node:http'))['request'];
type Tls = { ca?: Buffer; cert?: Buffer; key?: Buffer };
const builtin = <T>(id: string): T => (process as unknown as { getBuiltinModule: (id: string) => T }).getBuiltinModule(id);

/**
 * The proxy for a URL, as HTTPS_PROXY, HTTP_PROXY and NO_PROXY (or their small letters) say, as Go's
 * net/http reads them: none for localhost and loopback addresses, or a host NO_PROXY names (a
 * name and its subdomains, a .domain, an address, with or without a port; * for all).
 */
export function proxyFor(target: URL, env: NodeJS.ProcessEnv): URL | undefined {
  const get = (k: string) => env[k]?.trim() || env[k.toLowerCase()]?.trim() || undefined;
  const p = target.protocol === 'https:' ? get('HTTPS_PROXY') : get('HTTP_PROXY');
  if (!p) return undefined;
  const host = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.startsWith('127.') || host === '::1') return undefined;
  const port = target.port || (target.protocol === 'https:' ? '443' : '80');
  for (const raw of (get('NO_PROXY') ?? '').split(/[\s,]+/)) {
    const e = raw.toLowerCase();
    if (!e) continue;
    if (e === '*') return undefined;
    const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(e);
    if (!m) continue;
    const h = m[1].replace(/^\[|\]$/g, '').replace(/^\*?\./, '.');
    if (m[2] && m[2] !== port) continue;
    if (h.startsWith('.') ? host.endsWith(h) || host === h.slice(1) : host === h || host.endsWith(`.${h}`)) return undefined;
  }
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(p) ? p : `http://${p}`);
  } catch {
    return undefined;
  }
}

const isSocks = (proxy: URL) => proxy.protocol === 'socks5:' || proxy.protocol === 'socks5h:';

/** an IPv6 address's 16 bytes (as URL writes one: no IPv4 tail) */
function ipv6Bytes(h: string): Buffer {
  const [a, b] = h.split('::');
  const head = a ? a.split(':') : [];
  const tail = b ? b.split(':') : [];
  const groups = b === undefined ? head : [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail];
  const out = Buffer.alloc(16);
  groups.forEach((g, k) => out.writeUInt16BE(parseInt(g, 16), k * 2));
  return out;
}

/**
 * a connection to host:port through a SOCKS5 proxy (RFC 1928; with the URL's name and password, RFC
 * 1929): the host's name to the proxy (socks5 and socks5h alike, as Go's net/http does), an address as one
 */
function socks5(proxy: URL, target: URL, ms: number): Promise<import('node:net').Socket> {
  const net = builtin<typeof import('node:net')>('node:net');
  return new Promise((done, fail) => {
    const socket = net.connect({ host: proxy.hostname.replace(/^\[|\]$/g, ''), port: Number(proxy.port || 1080) });
    const timer = setTimeout(() => socket.destroy(Object.assign(new Error('timed out'), { name: 'TimeoutError' })), ms);
    const bad = (why: string) => {
      clearTimeout(timer);
      socket.destroy();
      fail(Object.assign(new Error(`the SOCKS5 proxy ${proxy.host} ${why}`), { code: 'EPROXY' }));
    };
    const user = Buffer.from(decodeURIComponent(proxy.username));
    const pass = Buffer.from(decodeURIComponent(proxy.password));
    const host = target.hostname.replace(/^\[|\]$/g, '');
    const port = Number(target.port || (target.protocol === 'https:' ? 443 : 80));
    const connect = () => {
      const v = net.isIP(host);
      const addr = v === 4 ? Buffer.from([1, ...host.split('.').map(Number)]) : v === 6 ? Buffer.concat([Buffer.from([4]), ipv6Bytes(host)]) : Buffer.concat([Buffer.from([3, Buffer.byteLength(host)]), Buffer.from(host)]);
      socket.write(Buffer.concat([Buffer.from([5, 1, 0]), addr, Buffer.from([port >> 8, port & 255])]));
      step = 2;
    };
    // the methods: none, and a name and password where the URL has them
    socket.write(Buffer.from(user.length ? [5, 2, 0, 2] : [5, 1, 0]));
    let step = 0;
    let buf = Buffer.alloc(0);
    const onData = (c: Buffer) => {
      buf = Buffer.concat([buf, c]);
      if (step === 0) {
        if (buf.length < 2) return;
        if (buf[0] !== 5) return bad('is not SOCKS5');
        const m = buf[1];
        buf = buf.subarray(2);
        if (m === 0) connect();
        else if (m === 2 && user.length) {
          socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]));
          step = 1;
        } else return bad(m === 0xff ? 'took none of the methods offered' : `asked for method ${m}`);
      }
      if (step === 1) {
        if (buf.length < 2) return;
        if (buf[1] !== 0) return bad('refused the name and password');
        buf = buf.subarray(2);
        connect();
      }
      if (buf.length < 5) return;
      if (buf[0] !== 5 || buf[1] !== 0) return bad(`answered CONNECT with ${buf[1]}`);
      const length = 6 + (buf[3] === 1 ? 4 : buf[3] === 4 ? 16 : 1 + buf[4]);
      if (buf.length < length) return;
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      // what came with the reply (an h2c server's SETTINGS): kept for the caller (http2 reads what the socket holds)
      if (buf.length > length) {
        socket.pause();
        socket.unshift(buf.subarray(length));
      }
      done(socket);
    };
    const onError = (e: Error) => {
      clearTimeout(timer);
      fail(e);
    };
    socket.on('data', onData);
    socket.on('error', onError);
  });
}

/** a connection to host:port through an http (or https) proxy, by CONNECT, or a SOCKS5 one; then TLS on it for https */
async function tunnel(proxy: URL, target: URL, tls: Tls, ms: number, alpn?: string[]): Promise<import('node:net').Socket> {
  const socket = isSocks(proxy) ? await socks5(proxy, target, ms) : await connectTunnel(proxy, target, tls, ms);
  if (target.protocol !== 'https:') return socket;
  return new Promise((done, fail) => {
    const t = builtin<typeof import('node:tls')>('node:tls').connect({ socket, servername: target.hostname, ...tls, ...(alpn ? { ALPNProtocols: alpn } : {}) });
    // the tunnel goes with the TLS over it: a TLS socket ended leaves the socket under it open
    t.once('close', () => socket.destroy());
    t.once('secureConnect', () => done(t));
    t.once('error', fail);
  });
}

/** a connection to host:port through an http (or https) proxy, by CONNECT */
function connectTunnel(proxy: URL, target: URL, tls: Tls, ms: number): Promise<import('node:net').Socket> {
  return new Promise((done, fail) => {
    const port = target.port || (target.protocol === 'https:' ? '443' : '80');
    const authority = `${target.hostname}:${port}`;
    const headers: Record<string, string> = { host: authority };
    if (proxy.username) headers['proxy-authorization'] = `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`;
    const request = proxy.protocol === 'https:' ? (builtin<typeof import('node:https')>('node:https').request as Request) : builtin<typeof import('node:http')>('node:http').request;
    const req = request({ host: proxy.hostname, port: proxy.port || (proxy.protocol === 'https:' ? 443 : 80), method: 'CONNECT', path: authority, headers, ...(proxy.protocol === 'https:' ? tls : {}) });
    const timer = setTimeout(() => req.destroy(Object.assign(new Error('timed out'), { name: 'TimeoutError' })), ms);
    req.on('connect', (res, socket, head) => {
      clearTimeout(timer);
      if (res.statusCode !== 200) {
        socket.destroy();
        return fail(Object.assign(new Error(`the proxy ${proxy.host} answered CONNECT with ${res.statusCode}`), { code: 'EPROXY' }));
      }
      // what came with the answer (an h2c server's SETTINGS), as socks5 keeps it
      if (head.length) {
        socket.pause();
        socket.unshift(head);
      }
      done(socket);
    });
    req.on('error', (e) => {
      clearTimeout(timer);
      fail(e);
    });
    req.end();
  });
}

/** one POST with node:http or node:https (fetch's undici takes some 14ms to load); an error without a response has a code */
async function post(url: URL, headers: Record<string, string>, data: string | Uint8Array, ms: number, tls: Tls, proxy?: URL): Promise<Answer> {
  const https = url.protocol === 'https:';
  // (https brings tls and crypto): loaded only to send, as a builtin: a first import() is some 20ms
  // http through a proxy: the request to the proxy, with the URL whole (over TLS to an https:// proxy); https, or a SOCKS5 proxy: a tunnel
  const socks = !!proxy && isSocks(proxy);
  const whole = !!proxy && !https && !socks;
  const toTls = https || (whole && proxy.protocol === 'https:');
  const request = toTls ? (builtin<typeof import('node:https')>('node:https').request as Request) : builtin<typeof import('node:http')>('node:http').request;
  const started = Date.now();
  const socket = proxy && !whole ? await tunnel(proxy, url, tls, ms) : undefined;
  return new Promise((done, fail) => {
    const opts = {
      method: 'POST',
      headers: { ...headers, 'content-length': String(Buffer.byteLength(data)), ...(whole && proxy.username ? { 'proxy-authorization': `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}` } : {}) },
      ...tls,
      ...(socket ? { createConnection: () => socket } : {}),
    };
    const req = whole
      ? request({ ...opts, host: proxy.hostname, port: proxy.port || (proxy.protocol === 'https:' ? 443 : 80), path: url.href, headers: { ...opts.headers, host: url.host } }, onRes)
      : request(url, opts, onRes);
    function onRes(res: import('node:http').IncomingMessage) {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        clearTimeout(timer);
        const ra = res.headers['retry-after'];
        const b = Buffer.concat(chunks);
        socket?.destroy();
        done({ status: res.statusCode ?? 0, retryAfter: Array.isArray(ra) ? ra[0] : ra, text: b.toString(), body: b, type: res.headers['content-type'] });
      });
      res.on('error', fail);
    }
    const timer = setTimeout(() => req.destroy(Object.assign(new Error('timed out'), { name: 'TimeoutError' })), Math.max(1, ms - (Date.now() - started)));
    req.on('error', (e) => {
      clearTimeout(timer);
      socket?.destroy();
      fail(e);
    });
    req.end(data);
  });
}

/**
 * one unary call of TraceService/Export over HTTP/2 (node:http2): its grpc-status (in the trailers,
 * or the headers of a trailers-only answer) as status, its message as text, the answer's message
 */
async function grpcCall(url: URL, headers: Record<string, string>, frame: Uint8Array, ms: number, tls: Tls, proxy?: URL): Promise<Answer> {
  const http2 = builtin<typeof import('node:http2')>('node:http2');
  const started = Date.now();
  const socket = proxy ? await tunnel(proxy, url, tls, ms, url.protocol === 'https:' ? ['h2'] : undefined) : undefined;
  return new Promise((done, fail) => {
    const client = http2.connect(url.origin, { ...tls, ...(socket ? { createConnection: () => socket } : {}) });
    const left = Math.max(1, ms - (Date.now() - started));
    const timer = setTimeout(() => {
      client.destroy();
      fail(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    }, left);
    const end = (e?: Error, a?: Answer) => {
      clearTimeout(timer);
      client.close();
      if (e) fail(e);
      else done(a!);
    };
    client.on('error', (e) => end(e));
    const req = client.request({ ':method': 'POST', ':path': '/opentelemetry.proto.collector.trace.v1.TraceService/Export', 'content-type': 'application/grpc', te: 'trailers', 'grpc-timeout': `${left}m`, ...headers });
    let status: number | undefined;
    let message = '';
    let retry: { ms?: number } | undefined;
    let http = 0;
    const chunks: Buffer[] = [];
    const take = (h: import('node:http2').IncomingHttpHeaders) => {
      if (h['grpc-status'] !== undefined) status = Number(h['grpc-status']);
      if (h['grpc-message'] !== undefined) message = decodeURIComponent(String(h['grpc-message']));
      // the status's details (base64), a RetryInfo among them
      const details = h['grpc-status-details-bin'];
      if (details !== undefined) retry = retryInfoOf(Buffer.from(String(details), 'base64'));
    };
    req.on('response', (h) => {
      http = Number(h[':status'] ?? 0);
      take(h);
    });
    req.on('trailers', take);
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('error', (e) => end(e));
    req.on('end', () => {
      const b = Buffer.concat(chunks);
      // the answer's message after its 5 bytes (not compressed: none was asked for)
      const body = b.length >= 5 && b[0] === 0 ? b.subarray(5, 5 + b.readUInt32BE(1)) : Buffer.alloc(0);
      if (status === undefined) end(undefined, { status: -1, text: `HTTP ${http} without a grpc-status`, body });
      else end(undefined, { status, text: message, body, ...(retry ? { retry } : {}) });
    });
    req.end(frame);
  });
}

/**
 * The traces (toOtlp's, as JSON) to the OTLP receiver the exporter's variables name, as an SDK's
 * exporter sends them. The protocol (OTEL_EXPORTER_OTLP_TRACES_PROTOCOL, else _PROTOCOL):
 * http/protobuf (the default), http/json or grpc. For HTTP, OTEL_EXPORTER_OTLP_TRACES_ENDPOINT as it
 * is, else OTEL_EXPORTER_OTLP_ENDPOINT with v1/traces; for grpc, either as it is (its scheme says
 * TLS; without one, _INSECURE=true says no TLS). The headers of OTEL_EXPORTER_OTLP_HEADERS and of
 * _TRACES_HEADERS (key=value,..., percent-encoded; the traces' win), the timeout (_TIMEOUT, ms, 10s by
 * default) for the whole export, gzip where _COMPRESSION says so, and for TLS the CA (_CERTIFICATE)
 * and the client's certificate and key (_CLIENT_CERTIFICATE, _CLIENT_KEY), PEM files. Through the
 * proxy HTTPS_PROXY or HTTP_PROXY names, unless NO_PROXY names the host (proxyFor). It retries what
 * the spec retries (429, 502, 503, 504, grpc's UNAVAILABLE and the like, and no response), at the
 * Retry-After the server gives (else its Status's RetryInfo; grpc: that alone), else backing off, up to 5 times within
 * the timeout. The proxy may be https:// (TLS to it, with the CA and certificates the receiver's), or
 * socks5:// or socks5h:// (the host's name to it; a name and password from the URL). Nothing is sent
 * without an endpoint, with OTEL_SDK_DISABLED=true or OTEL_TRACES_EXPORTER=none. What it says is
 * undefined when the spans were taken, or why not.
 */
export async function exportOtlp(body: string, env: NodeJS.ProcessEnv = process.env, wait = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<string | undefined> {
  const v = (k: string) => env[`OTEL_EXPORTER_OTLP_TRACES_${k}`]?.trim() || env[`OTEL_EXPORTER_OTLP_${k}`]?.trim() || undefined;
  if (env.OTEL_SDK_DISABLED?.trim().toLowerCase() === 'true') return undefined;
  if (env.OTEL_TRACES_EXPORTER?.split(',').some((x) => x.trim() === 'none')) return undefined;
  const protocol = (v('PROTOCOL') ?? 'http/protobuf').toLowerCase();
  const grpc = protocol === 'grpc';
  const base = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  const given = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim() || (base && !grpc ? `${base}${base.endsWith('/') ? '' : '/'}v1/traces` : base);
  if (!given) return undefined;
  const url = grpc && !/^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? `${v('INSECURE')?.toLowerCase() === 'true' ? 'http' : 'https'}://${given}` : given;
  if (!['http/protobuf', 'http/json', 'grpc'].includes(protocol)) return `OTLP not sent to ${url}: the protocol ${protocol} is not http/protobuf, http/json or grpc`;
  let target: URL;
  const tls: Tls = {};
  let data: Uint8Array | string;
  try {
    target = new URL(url);
    if (target.protocol !== 'https:' && target.protocol !== 'http:') throw new Error('not an http or https URL');
    for (const [k, f] of [['ca', 'CERTIFICATE'], ['cert', 'CLIENT_CERTIFICATE'], ['key', 'CLIENT_KEY']] as const) {
      const file = v(f);
      if (file) tls[k] = readFileSync(file);
    }
    data = protocol === 'http/json' ? body : tracesToProtobuf(JSON.parse(body) as JsonTraces);
  } catch (e) {
    return `OTLP not sent to ${url}: ${(e as Error).message}`;
  }
  const headers: Record<string, string> = grpc ? {} : { 'content-type': protocol === 'http/json' ? 'application/json' : 'application/x-protobuf' };
  for (const h of [env.OTEL_EXPORTER_OTLP_HEADERS, env.OTEL_EXPORTER_OTLP_TRACES_HEADERS])
    for (const kv of (h ?? '').split(',')) {
      const eq = kv.indexOf('=');
      if (eq <= 0) continue;
      try {
        headers[decodeURIComponent(kv.slice(0, eq).trim()).toLowerCase()] = decodeURIComponent(kv.slice(eq + 1).trim());
      } catch {}
    }
  const gzip = v('COMPRESSION') === 'gzip';
  if (gzip) {
    data = gzipSync(data);
    headers[grpc ? 'grpc-encoding' : 'content-encoding'] = 'gzip';
  }
  // grpc's length-prefixed message: compressed or not, its length, the message
  if (grpc) {
    const prefix = Buffer.alloc(5);
    prefix[0] = gzip ? 1 : 0;
    prefix.writeUInt32BE(data.length, 1);
    data = Buffer.concat([prefix, data as Uint8Array]);
  }
  const proxy = proxyFor(target, env);
  if (proxy && !['http:', 'https:'].includes(proxy.protocol) && !isSocks(proxy)) return `OTLP not sent to ${url}: the proxy ${proxy.href} is not http, https, socks5 or socks5h`;
  const timeout = Number(v('TIMEOUT'));
  const deadline = Date.now() + (Number.isFinite(timeout) && timeout > 0 ? timeout : 10_000);
  let why = '';
  for (let i = 0; i < 5; i++) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    let after: number | undefined;
    try {
      const r = grpc ? await grpcCall(target, headers, data as Uint8Array, left, tls, proxy) : await post(target, headers, data, left, tls, proxy);
      if (grpc ? r.status === 0 : r.status >= 200 && r.status < 300) {
        let partial: { rejectedSpans?: string | number; errorMessage?: string } | undefined;
        try {
          partial = grpc || /protobuf/.test(r.type ?? '') ? partialOf(r.body) : JSON.parse(r.text)?.partialSuccess;
        } catch {}
        const rejected = Number(partial?.rejectedSpans ?? 0);
        return rejected || partial?.errorMessage ? `OTLP sent to ${url}: ${rejected} spans rejected${partial?.errorMessage ? `: ${partial.errorMessage}` : ''}` : undefined;
      }
      if (grpc) {
        why = r.status < 0 ? r.text : `grpc status ${r.status}${r.text ? `: ${r.text.slice(0, 200)}` : ''}`;
        if (!GRPC_RETRYABLE.has(r.status) || (r.status === 8 && !r.retry)) break;
        after = r.retry?.ms;
      } else {
        why = `HTTP ${r.status}${r.text && !/protobuf/.test(r.type ?? '') ? `: ${r.text.slice(0, 200)}` : ''}`;
        if (!RETRYABLE.has(r.status)) break;
        const ra = r.retryAfter?.trim();
        if (ra) after = /^\d+$/.test(ra) ? Number(ra) * 1000 : Math.max(0, Date.parse(ra) - Date.now()) || undefined;
        // else the delay the answer's Status gives, as grpc's (its RetryInfo)
        else after = httpRetryInfoOf(r.body, r.type)?.ms;
      }
    } catch (e) {
      const err = e as Error & { code?: string };
      why = err.message;
      // no response (a refused or reset connection) is retried; a timeout, or a TLS or URL error, is not
      if (err.name === 'TimeoutError' || err.code === 'EPROXY' || !/^E[A-Z]+$/.test(err.code ?? '')) break;
    }
    const pause = after ?? 1000 * 1.5 ** i * (0.8 + 0.4 * Math.random());
    if (i === 4 || Date.now() + pause >= deadline) break;
    await wait(pause);
  }
  return `OTLP not sent to ${url}: ${why}`;
}
