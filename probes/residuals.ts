// Where the replay's error comes from (follows probes/costmodel-replay.ts, where no variant of the
// cost model did better). Every batch of the planned runs, replayed with the bench's relearned
// history: its duration and its start, actual over replayed, by suite and by how crowded the
// machine was while it ran (the model's CPU demand of every batch running at the time, measured
// timings, over the cores); and its CPU time, measured (own tree and its share of the services)
// over what the model gives it (cores x the estimate alone, the CPU it would use at any speed).
// If the CPU time grows with the crowd, the processor sharing misses work the contention adds;
// if only the durations grow, it misses slowdown without more work (waiting on memory, the disk,
// a service).
//
//   node probes/residuals.ts <bench dir> [<bench dir> ...] [--json out.json]
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { adapterFor } from '../src/adapters.ts';
import { loadRuns, relearn } from '../src/costmodel.ts';
import { History } from '../src/history.ts';
import type { Config } from '../src/model.ts';
import type { PlanContext } from '../src/planner.ts';
import { replay, unitsOfPlans } from '../src/replay.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const args = process.argv.slice(2);
const jsonOut = args.includes('--json') ? args.splice(args.indexOf('--json'), 2)[1] : undefined;
const config = JSON.parse(readFileSync(join(root, 'proctor.config.json'), 'utf8')) as Config;
const prior = (s: string) => adapterFor(config.suites.find((x) => x.name === s)!.adapter, root).perUnitOverheadPriorMs;
const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const y = [...xs].sort((a, b) => a - b);
  const m = y.length >> 1;
  return y.length % 2 ? y[m] : (y[m - 1] + y[m]) / 2;
};

interface Row {
  bench: string;
  run: string;
  batch: string;
  suite: string;
  workers: number;
  crowd: number;
  durRatio: number;
  startErrMs: number;
  cpuRatio?: number;
  overheadRatio?: number;
  last: boolean;
}
const rows: Row[] = [];
const makespan: { bench: string; run: string; errMs: number; lastStartErrMs: number; lastDurErrMs: number; otherMs: number; afterMs: number }[] = [];

for (const dir of args) {
  const bench = dir.split('/').filter(Boolean).pop()!;
  const names = readdirSync(dir).filter((d) => !d.includes('-driver-') && existsSync(join(dir, d, 'plan.json')) && existsSync(join(dir, d, 'result.json'))).sort();
  const runs = loadRuns(dir, names);
  const h = relearn(new History('/nonexistent/proctor-history.json'), runs, config, root);
  const ctx: PlanContext = { config, units: unitsOfPlans(runs.map((r) => r.plan)), est: h.estimates(config, (s) => s, prior), demand: 'busy' };
  for (const r of runs.filter((x) => x.plan.strategy === 'optimized' && !x.dir.includes('learn'))) {
    const rep = replay(ctx, r.plan);
    const model = new Map(rep.batches.map((b) => [b.id, b]));
    const lastActual = r.result.batches.reduce((a, b) => (b.endMs > a.endMs ? b : a));
    for (const b of r.result.batches) {
      const m = model.get(b.batch.id)!;
      const tm = rep.timings.get(b.batch.id)!;
      // crowd: the model's demand of every batch running, over the batch's actual life, time-weighted
      const cuts = [...new Set(r.result.batches.flatMap((x) => [x.startMs, x.endMs]).filter((t) => t >= b.startMs && t <= b.endMs))].sort((x, y) => x - y);
      let area = 0;
      for (let i = 0; i + 1 < cuts.length; i++) {
        const mid = (cuts[i] + cuts[i + 1]) / 2;
        const d = r.result.batches.filter((x) => x.startMs <= mid && x.endMs > mid).reduce((s, x) => s + model.get(x.batch.id)!.cores!, 0);
        area += d * (cuts[i + 1] - cuts[i]);
      }
      const crowd = area / Math.max(1, b.endMs - b.startMs) / config.cores;
      const cpu = b.cpu?.cpuMs !== undefined ? b.cpu.cpuMs + b.cpu.serviceCpuMs : undefined;
      const overhead = ctx.est.overheadMs(b.batch.suite);
      rows.push({
        bench,
        run: r.dir,
        batch: b.batch.id,
        suite: b.batch.suite,
        workers: b.batch.workers,
        crowd,
        durRatio: (b.endMs - b.startMs) / (tm.endMs - tm.startMs),
        startErrMs: b.startMs - tm.startMs,
        cpuRatio: cpu !== undefined ? cpu / (m.cores! * m.estMs) : undefined,
        overheadRatio: overhead > 200 ? b.residualMs / overhead : undefined,
        last: b === lastActual,
      });
    }
    const lt = rep.timings.get(lastActual.batch.id)!;
    makespan.push({
      bench,
      run: r.dir,
      errMs: r.result.wallMs - rep.makespanMs,
      lastStartErrMs: lastActual.startMs - lt.startMs,
      lastDurErrMs: lastActual.endMs - lastActual.startMs - (lt.endMs - lt.startMs),
      // the run's wall time goes on after its last batch: the learning, then the services stop
      afterMs: r.result.wallMs - lastActual.endMs,
      // in the replay, another batch may end after it
      otherMs: lt.endMs - rep.makespanMs,
    });
  }
}

const f = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '—');
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const s = (ms: number) => `${ms >= 0 ? '+' : ''}${(ms / 1000).toFixed(1)}s`;
console.log(`## every batch of the planned runs (${rows.length} batches, ${makespan.length} runs)\n`);
console.log('| crowd (model demand / cores) | batches | duration, actual / replayed (median) | CPU, measured / model (median) | start-up, actual / model (median) |\n|---|---:|---:|---:|---:|');
const buckets: [string, (c: number) => boolean][] = [
  ['<= 0.8', (c) => c <= 0.8],
  ['0.8 - 1.0', (c) => c > 0.8 && c <= 1.0],
  ['1.0 - 1.2', (c) => c > 1.0 && c <= 1.2],
  ['> 1.2', (c) => c > 1.2],
];
for (const [label, p] of buckets) {
  const rs = rows.filter((r) => p(r.crowd));
  console.log(`| ${label} | ${rs.length} | ${f(median(rs.map((r) => r.durRatio)))} | ${f(median(rs.flatMap((r) => (r.cpuRatio !== undefined ? [r.cpuRatio] : []))))} | ${f(median(rs.flatMap((r) => (r.overheadRatio !== undefined ? [r.overheadRatio] : []))))} |`);
}
console.log('\n| suite | batches | duration, actual / replayed (median) | [min, max] | CPU, measured / model (median) | start-up, actual / model (median) |\n|---|---:|---:|---|---:|---:|');
for (const suite of config.suites.map((x) => x.name)) {
  const rs = rows.filter((r) => r.suite === suite);
  const d = rs.map((r) => r.durRatio);
  console.log(`| ${suite} | ${rs.length} | ${f(median(d))} | [${f(Math.min(...d))}, ${f(Math.max(...d))}] | ${f(median(rs.flatMap((r) => (r.cpuRatio !== undefined ? [r.cpuRatio] : []))))} | ${f(median(rs.flatMap((r) => (r.overheadRatio !== undefined ? [r.overheadRatio] : []))))} |`);
}
console.log('\n## the makespan error, split at the batch that ended last (means: the four parts add up to the error)\n');
console.log('| bench | runs | makespan, actual - replayed | its start, actual - replayed | its duration, actual - replayed | another batch ends the replay | wall time after it |\n|---|---:|---:|---:|---:|---:|---:|');
for (const bench of [...new Set(makespan.map((m) => m.bench))]) {
  const ms = makespan.filter((m) => m.bench === bench);
  console.log(`| ${bench} | ${ms.length} | ${s(mean(ms.map((m) => m.errMs)))} | ${s(mean(ms.map((m) => m.lastStartErrMs)))} | ${s(mean(ms.map((m) => m.lastDurErrMs)))} | ${s(mean(ms.map((m) => m.otherMs)))} | ${s(mean(ms.map((m) => m.afterMs)))} |`);
}
console.log(`| all | ${makespan.length} | ${s(mean(makespan.map((m) => m.errMs)))} | ${s(mean(makespan.map((m) => m.lastStartErrMs)))} | ${s(mean(makespan.map((m) => m.lastDurErrMs)))} | ${s(mean(makespan.map((m) => m.otherMs)))} | ${s(mean(makespan.map((m) => m.afterMs)))} |`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ rows, makespan }, null, 2) + '\n');
