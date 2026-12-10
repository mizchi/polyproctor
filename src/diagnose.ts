// Diagnostics of a run (stage 2 of the solver survey): why it took as long as it did.
//
//  - Decisions: why each batch started when it did. Recorded by the executor since the task graph
//    (RunResult.decisions); for older runs inferred from the times: the latest batch end or service
//    ready event in the 200 ms before the start (the executor starts a batch a few ms after it).
//  - Critical chain: from the batch that ended last, back through what let each start (the batch
//    whose end freed the cores, the previous batch of a sequential run, the service it waited for).
//    Shortening anything off the chain does not end the run sooner under the same decisions.
//  - Slack: on the graph of those decisions with the measured durations (CPM), how much later each
//    batch could have ended without delaying the run.
//  - Graham's certificate: the last batch j waited from its release (its services ready, or the
//    previous batch) to its start. Greedy admission only lets a batch wait while the machine is
//    full, so if the machine was busy all that time, makespan <= release + (work of the others) / C
//    + T_j, the argument of Graham's 2 - 1/m bound. Measured here as the busy cores (from /proc)
//    during the wait; the idle core-time during it is what the admission cap cost (a cap counts the
//    plan's demands, the machine runs on real ones).

import type { BatchRun, RunResult } from './executor.ts';
import { cpm } from './graph.ts';

export interface Cleared {
  batch: string;
  /** what held it back: services, cores (or a resource), the previous batch (sequential), or nothing */
  waitedFor?: string;
  clearedBy: string[];
  /** when it could have started but for the admission (its services ready, or 0) */
  eligibleMs: number;
  inferred: boolean;
}

const WINDOW_MS = 200;
const MIN_WAIT_MS = 300;

/** The services each suite waits for (from the config). */
export type ServicesOf = (suite: string) => string[];

/** Why each batch started when it did: as recorded, else inferred from the times. */
export function decisionsOf(r: RunResult, servicesOf: ServicesOf): Map<string, Cleared> {
  const ready = new Map(r.services.map((s) => [s.name, s.readyMs]));
  const svcOf = (b: BatchRun) => servicesOf(b.batch.suite);
  const eligible = (b: BatchRun, svcs: string[]) => Math.max(0, ...svcs.map((s) => ready.get(s) ?? 0));
  const out = new Map<string, Cleared>();
  if (r.decisions?.length) {
    for (const d of r.decisions) {
      const b = r.batches.find((x) => x.batch.id === d.batch)!;
      const prev = d.waitedFor === 'previous' ? r.batches.find((x) => x.batch.id === d.clearedBy[0]) : undefined;
      out.set(d.batch, { batch: d.batch, waitedFor: d.waitedFor, clearedBy: d.clearedBy, eligibleMs: prev ? prev.endMs : eligible(b, svcOf(b)), inferred: false });
    }
    return out;
  }
  const events = [
    ...r.batches.map((b) => ({ id: b.batch.id, t: b.endMs, service: false })),
    ...r.services.map((s) => ({ id: s.name, t: s.readyMs, service: true })),
  ];
  for (const b of r.batches) {
    const mine = new Set(svcOf(b));
    const near = events.filter((e) => e.id !== b.batch.id && e.t <= b.startMs + 1 && e.t >= b.startMs - WINDOW_MS && (!e.service || mine.has(e.id)));
    const last = near.reduce<(typeof near)[number] | undefined>((m, e) => (!m || e.t > m.t ? e : m), undefined);
    const el = r.strategy === 'sequential' && last && !last.service ? last.t : eligible(b, [...mine]);
    const waitedFor = !last ? undefined : last.service ? 'services' : r.strategy === 'sequential' ? 'previous' : 'cores';
    out.set(b.batch.id, { batch: b.batch.id, ...(waitedFor ? { waitedFor } : {}), clearedBy: last ? [last.id] : [], eligibleMs: el, inferred: true });
  }
  return out;
}

export interface ChainLink {
  id: string;
  kind: 'batch' | 'service';
  startMs: number;
  endMs: number;
  /** how it is joined to the previous link: the next one waited for this one's end (cores, previous) or ready event (services) */
  via?: string;
}

/** The critical chain: from the batch that ended last back through what let each start. */
export function criticalChain(r: RunResult, dec: Map<string, Cleared>): ChainLink[] {
  if (!r.batches.length) return [];
  const byId = new Map(r.batches.map((b) => [b.batch.id, b]));
  const svc = new Map(r.services.map((s) => [s.name, s]));
  let cur = r.batches.reduce((m, b) => (b.endMs > m.endMs ? b : m));
  const chain: ChainLink[] = [];
  const seen = new Set<string>();
  for (;;) {
    seen.add(cur.batch.id);
    const d = dec.get(cur.batch.id);
    chain.unshift({ id: cur.batch.id, kind: 'batch', startMs: cur.startMs, endMs: cur.endMs, via: d?.waitedFor });
    const from = (d?.clearedBy ?? []).map((id) => byId.get(id) ?? svc.get(id)).filter((x) => x !== undefined);
    if (!from.length) break;
    const p = from.reduce((m, x) => (endOf(x) > endOf(m) ? x : m));
    if ('batch' in p) {
      if (seen.has(p.batch.id)) break;
      cur = p;
    } else {
      chain.unshift({ id: p.name, kind: 'service', startMs: p.startMs, endMs: p.readyMs });
      break;
    }
  }
  return chain;
}
const endOf = (x: BatchRun | { readyMs: number }) => ('batch' in x ? x.endMs : x.readyMs);

/** Slack of each batch on the graph of the run's decisions, with the measured durations. */
export function slackOf(r: RunResult, dec: Map<string, Cleared>): Map<string, number> {
  const nodes = [
    ...r.services.map((s) => ({ id: `service:${s.name}`, ms: s.readyMs - s.startMs })),
    ...r.batches.map((b) => ({ id: b.batch.id, ms: b.endMs - b.startMs })),
  ];
  const known = new Set(nodes.map((n) => n.id));
  const end = new Map<string, number>([...r.services.map((s) => [`service:${s.name}`, s.readyMs] as const), ...r.batches.map((b) => [b.batch.id, b.endMs] as const)]);
  const edges = r.batches.flatMap((b) =>
    (dec.get(b.batch.id)?.clearedBy ?? [])
      .map((id) => (known.has(id) ? id : `service:${id}`))
      .filter((id) => known.has(id))
      // lag: the executor's own delay between the event and the start, as measured
      .map((from) => ({ from, to: b.batch.id, lagMs: Math.max(0, b.startMs - end.get(from)!) })),
  );
  // a batch that waited for nothing starts at its measured start: an edge from a zero node with that lag
  const roots = r.batches.filter((b) => !(dec.get(b.batch.id)?.clearedBy ?? []).length);
  const c = cpm([...nodes, { id: '<start>', ms: 0 }], [...edges, ...roots.map((b) => ({ from: '<start>', to: b.batch.id, lagMs: b.startMs }))]);
  return new Map(r.batches.map((b) => [b.batch.id, c.slack.get(b.batch.id)!]));
}

export interface Certificate {
  /** the batch that ended last */
  last: string;
  releaseMs: number;
  waitMs: number;
  runMs: number;
  /** after the last batch: stopping services, the executor's bookkeeping */
  tailMs: number;
  /** mean busy cores over the wait, as a share of C (undefined without CPU samples or without a wait) */
  busyDuringWait?: number;
  /** idle core-time during the wait, over C: what the run could have saved at most by admitting the last batch sooner */
  lostMs?: number;
  /** busy share over the whole run: total CPU used / (C x makespan) */
  busyShare?: number;
  /** makespan <= release + (CPU of the others) / C + T_j + tail, with the CPU measured */
  holds?: boolean;
}

/** Graham's argument applied to the measured run (see the top of the file). */
export function grahamCertificate(r: RunResult, dec: Map<string, Cleared>): Certificate {
  const last = r.batches.reduce((m, b) => (b.endMs > m.endMs ? b : m));
  const d = dec.get(last.batch.id);
  const releaseMs = Math.min(last.startMs, d?.eligibleMs ?? 0);
  const waitMs = last.startMs - releaseMs;
  const runMs = last.endMs - last.startMs;
  const tailMs = Math.max(0, r.wallMs - last.endMs);
  const samples = r.cpuSamples ?? [];
  // a wait shorter than a couple of sampler ticks says nothing about how busy the machine was
  const inWait = waitMs >= MIN_WAIT_MS ? samples.filter((s) => s.t > releaseMs && s.t <= last.startMs) : [];
  const busyDuringWait = inWait.length ? inWait.reduce((a, s) => a + Math.min(1, s.busyCores / r.cores), 0) / inWait.length : undefined;
  const cpu = (b: BatchRun) => (b.cpu?.cpuMs ?? 0) + (b.cpu?.serviceCpuMs ?? 0);
  const total = r.batches.reduce((a, b) => a + cpu(b), 0);
  const others = total - cpu(last);
  const hasCpu = r.batches.every((b) => b.cpu?.cpuMs !== undefined);
  return {
    last: last.batch.id,
    releaseMs,
    waitMs,
    runMs,
    tailMs,
    ...(busyDuringWait !== undefined ? { busyDuringWait, lostMs: waitMs * (1 - busyDuringWait) } : {}),
    ...(hasCpu ? { busyShare: total / (r.cores * r.wallMs), holds: r.wallMs <= releaseMs + others / r.cores + runMs + tailMs + 1 } : {}),
  };
}
