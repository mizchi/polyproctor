// Output: an ASCII Gantt for the terminal / README, and a Chrome trace
// (open in https://ui.perfetto.dev) with batches, services, units and a
// "cores requested" counter. Given the run's diagnostics (src/diagnose.ts), the trace also gets a
// "critical chain" track, flow arrows from what let a batch start to the batch, and its slack.

import type { ChainLink, Cleared } from './diagnose.ts';
import type { RunResult } from './executor.ts';
import type { Plan, ScheduledBatch } from './model.ts';
import { coresOf } from './model.ts';
import type { Shape } from './planner.ts';

const s1 = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

interface Row {
  label: string;
  start: number;
  end: number;
  ch: string;
  pre?: { start: number; end: number };
}

function gantt(rows: Row[], total: number, width = 64): string {
  const col = (t: number) => Math.min(width, Math.round((t / Math.max(total, 1)) * width));
  const w = Math.max(...rows.map((r) => r.label.length), 8);
  const lines = rows.map((r) => {
    const cells = Array<string>(width).fill(' ');
    if (r.pre) for (let i = col(r.pre.start); i < Math.max(col(r.pre.end), col(r.pre.start) + 1); i++) cells[i] = '·';
    for (let i = col(r.start); i < Math.max(col(r.end), col(r.start) + 1); i++) cells[i] = r.ch;
    return `${r.label.padEnd(w)} |${cells.join('')}| ${s1(r.end - r.start)}`;
  });
  lines.push(`${''.padEnd(w)}  0${' '.repeat(width - 1 - s1(total).length)}${s1(total)}`);
  return lines.join('\n');
}

export function planGantt(plan: Plan): string {
  const rows = [...plan.schedule]
    .sort((a, b) => a.startMs - b.startMs)
    .map((s: ScheduledBatch) => ({ label: `${s.batch.id} k=${s.batch.workers}`, start: s.startMs, end: s.endMs, ch: '█' }));
  return gantt(rows, plan.estMakespanMs);
}

export function runGantt(r: RunResult): string {
  const rows: Row[] = [
    ...r.services.map((s) => ({ label: `[svc] ${s.name}`, start: s.readyMs, end: s.stopMs, ch: '─', pre: { start: s.startMs, end: s.readyMs } })),
    ...[...r.batches]
      .sort((a, b) => a.startMs - b.startMs)
      .map((b) => ({ label: `${b.batch.id} k=${b.batch.workers}`, start: b.startMs, end: b.endMs, ch: b.code === 0 ? '█' : '▒' })),
  ];
  return gantt(rows, r.wallMs);
}

export interface TraceDiagnostics {
  decisions: Map<string, Cleared>;
  chain: ChainLink[];
  slack?: Map<string, number>;
}

/** Chrome trace event format. ts/dur in microseconds. */
export function chromeTrace(r: RunResult, epochMs: number, diag?: TraceDiagnostics): object {
  const ev: object[] = [];
  const us = (ms: number) => Math.round(ms * 1000);
  ev.push({ ph: 'M', pid: 1, name: 'process_name', args: { name: `batches (${r.strategy}, ${r.cores} cores)` } });
  ev.push({ ph: 'M', pid: 2, name: 'process_name', args: { name: 'services (drivers)' } });
  r.services.forEach((s, i) => {
    ev.push({ ph: 'X', pid: 2, tid: i, name: `${s.name} startup`, ts: us(s.startMs), dur: us(s.readyMs - s.startMs) });
    ev.push({ ph: 'X', pid: 2, tid: i, name: `${s.name} alive`, ts: us(s.readyMs), dur: us(s.stopMs - s.readyMs) });
  });
  const sorted = [...r.batches].sort((a, b) => a.startMs - b.startMs);
  sorted.forEach((b, i) => {
    ev.push({
      ph: 'X', pid: 1, tid: i, name: `${b.batch.id} k=${b.batch.workers}`, ts: us(b.startMs), dur: us(b.endMs - b.startMs),
      args: {
        units: b.units.length, estMs: Math.round(b.batch.estMs), overheadMs: Math.round(b.residualMs), exit: b.code,
        planCores: +coresOf(b.batch).toFixed(2), planWeight: b.batch.weight ?? 1, cpuMs: b.cpu?.cpuMs, serviceCpuMs: b.cpu && Math.round(b.cpu.serviceCpuMs),
        cores: b.cpu?.demandCores && +b.cpu.demandCores.toFixed(2), perBusyWorker: b.cpu?.weight && +b.cpu.weight.toFixed(2),
        share: b.cpu?.share && +b.cpu.share.toFixed(2), modelRate: b.modelRate && +b.modelRate.toFixed(2),
        rate: b.rate && +b.rate.toFixed(2), aloneShare: b.aloneShare && +b.aloneShare.toFixed(2),
        ioStallMs: b.cpu?.ioStallMs && Math.round(b.cpu.ioStallMs), cold: b.cold,
        waitedFor: diag?.decisions.get(b.batch.id)?.waitedFor, slackMs: diag?.slack?.has(b.batch.id) ? Math.round(diag.slack.get(b.batch.id)!) : undefined,
      },
    });
    // units, packed into rows so that overlapping ones don't collide
    const pid = 10 + i;
    ev.push({ ph: 'M', pid, name: 'process_name', args: { name: `units of ${b.batch.id}` } });
    const rows: number[] = [];
    for (const u of [...b.units].filter((u) => u.startedAt !== undefined).sort((x, y) => x.startedAt! - y.startedAt!)) {
      const start = u.startedAt! - epochMs;
      let row = rows.findIndex((end) => end <= start);
      if (row < 0) row = rows.push(0) - 1;
      rows[row] = start + u.ms;
      ev.push({ ph: 'X', pid, tid: row, name: u.path, ts: us(start), dur: us(u.ms), args: { ok: u.ok } });
    }
  });
  if (diag) {
    // the critical chain on a track of its own, and arrows from what let each batch start
    ev.push({ ph: 'M', pid: 3, name: 'process_name', args: { name: 'critical chain' } });
    for (const c of diag.chain)
      ev.push({ ph: 'X', pid: 3, tid: 0, name: c.kind === 'service' ? `${c.id} setup` : c.id, ts: us(c.startMs), dur: us(c.endMs - c.startMs), args: { via: c.via } });
    const row = new Map(sorted.map((b, i) => [b.batch.id, i]));
    const svcRow = new Map(r.services.map((s, i) => [s.name, i]));
    let flow = 1;
    for (const b of sorted) {
      const d = diag.decisions.get(b.batch.id);
      for (const from of d?.clearedBy ?? []) {
        const src = r.batches.find((x) => x.batch.id === from);
        const svc = r.services.find((x) => x.name === from);
        if (!src && !svc) continue;
        const at = src ? src.endMs : svc!.readyMs;
        // the start of a flow sits inside its source slice, the end inside the target's
        ev.push({ ph: 's', id: flow, pid: src ? 1 : 2, tid: src ? row.get(from)! : svcRow.get(from)!, ts: Math.max(0, us(at) - 1), name: `let start (${d!.waitedFor})`, cat: 'sched' });
        ev.push({ ph: 'f', bp: 'e', id: flow, pid: 1, tid: row.get(b.batch.id)!, ts: us(b.startMs) + 1, name: `let start (${d!.waitedFor})`, cat: 'sched' });
        flow++;
      }
    }
  }
  // cores requested over time, as the plan saw them
  const points = sorted.flatMap((b) => [[b.startMs, coresOf(b.batch)], [b.endMs, -coresOf(b.batch)]] as const).sort((a, b) => a[0] - b[0]);
  let level = 0;
  for (const [t, d] of points) {
    level += d;
    ev.push({ ph: 'C', pid: 1, name: 'cores requested (plan)', ts: us(t), args: { cores: level, machine: r.cores } });
  }
  // measured: busy cores on the machine, and cores wanted (running or waiting for a CPU)
  for (const s of r.cpuSamples ?? []) {
    const wanted = Object.values(s.demand).reduce((a, b) => a + b, 0);
    ev.push({ ph: 'C', pid: 1, name: 'cores measured', ts: us(s.t), args: { busy: +s.busyCores.toFixed(2), wanted: +wanted.toFixed(2) } });
    if (s.ioStall !== undefined) ev.push({ ph: 'C', pid: 1, name: 'machine stalled on I/O (share)', ts: us(s.t), args: { stall: +s.ioStall.toFixed(2) } });
  }
  return { traceEvents: ev, displayTimeUnit: 'ms' };
}

export function summarizePlan(plan: Plan & { search?: { shapes: Record<string, Shape>; priority: string; admitFactor: number } }): string {
  const lb = plan.lowerBound;
  const lines = [
    `strategy ${plan.strategy}: estimated ${s1(plan.estMakespanMs)} on ${plan.cores} cores`,
    `lower bound ${s1(lb.ms)} (${lb.binding}: area ${s1(lb.areaMs)}, longest suite ${lb.longestSuite} ${s1(lb.longestSuiteMs)}${lb.resource ? `, resource ${lb.resource} ${s1(lb.resourceMs)}` : ''})`,
    `gap to lower bound ${(((plan.estMakespanMs - lb.ms) / lb.ms) * 100).toFixed(1)}%`,
  ];
  if (plan.mutation) {
    const { matchedUnits, mixedTies, generatedSuites, cachedSuites, selectionMs } = plan.mutation;
    if (cachedSuites?.length) lines.push(`mutator cache hit: ${cachedSuites.join(', ')} (${selectionMs} ms total selection)`);
    if (generatedSuites && !cachedSuites?.length) lines.push(generatedSuites.length
      ? `mutator select-tests: ${generatedSuites.join(', ')} in ${selectionMs} ms`
      : 'mutator select-tests: skipped');
    else if (generatedSuites?.length) lines.push(`mutator select-tests: ${generatedSuites.join(', ')}`);
    lines.push(`mutation detections: ${matchedUnits} matched unit${matchedUnits === 1 ? '' : 's'}, ${mixedTies} mixed tie${mixedTies === 1 ? '' : 's'}`);
  }
  if (plan.estEndMs !== undefined) lines.push(`expected end ${s1(plan.estEndMs)} (the units the change may break failing, together or apart, with their retries)`);
  if (plan.estVerdictMs !== undefined) lines.push(`expected verdict ${s1(plan.estVerdictMs)} (fail-first: the first failure known for good, after its retries, or the end)`);
  if (plan.batches.some((b) => b.cores !== undefined && Math.abs(b.cores - b.workers) > 1e-9))
    lines.push(`cores asked (per busy worker): ${plan.batches.map((b) => `${b.id}=${coresOf(b).toFixed(1)}/${b.workers} (${(b.weight ?? 1).toFixed(2)})`).join(' ')}`);
  if (plan.search) {
    const f = plan.search.admitFactor;
    for (const [name, shape] of Object.entries(plan.search.shapes)) {
      if (shape.detectorProbe) lines.push(`mutation probe: ${name} starts ${shape.detectorProbe} unit${shape.detectorProbe === 1 ? '' : 's'} ${shape.apart ? 'in individual batches' : 'in a separate batch'}`);
    }
    lines.push(`shapes: ${Object.entries(plan.search.shapes).map(([s, sh]) => `${s}=${sh.m}x${sh.k}`).join(' ')} (batches x workers), priority=${plan.search.priority}, admit=${Number.isFinite(f) ? `${f}xC` : 'unbounded'}`);
  }
  return lines.join('\n');
}
