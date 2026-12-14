// Stage 1 check of the solver survey: the planner as a special case of the task graph, and
// replays of recorded runs (src/replay.ts).
//
// For each run of a bench (learning runs and the calibration left out, as in resimulate.ts):
//   - re-planned: what probes/resimulate.ts computes (the shapes rebuilt with the history, the
//     simulator's order), with the old simulator and with the graph, which must agree;
//   - replayed: the recorded batches, order, admission costs and cap, with the model's durations
//     and demands. This also covers the runs planned with the first model, which re-planning leaves
//     out.
// Errors are of the median of the runs of a plan against the median of what they took.
//
//   node probes/replay.ts <dir with the run dirs of one bench> <history.json> [--json out.json]
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { adapterFor } from '../src/adapters.ts';
import { History } from '../src/history.ts';
import type { Config } from '../src/model.ts';
import { makeBatches, makespan, planParallel, planSequential, simulate, simulateDirect } from '../src/planner.ts';
import type { PlanContext, Priority } from '../src/planner.ts';
import type { RecordedPlan, RunResult } from '../src/replay.ts';
import { planLabel, replay, swappedPairs, unitsOfPlans } from '../src/replay.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const args = process.argv.slice(2);
const [dir, historyPath] = args;
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
const config = JSON.parse(readFileSync(join(root, 'proctor.config.json'), 'utf8')) as Config;
const history = new History(historyPath);
// a history from before the rate alone was learned: learn it from the bench's own solo batches, as resimulate.ts does
if (!history.data.selfRates)
  for (const d of readdirSync(dir).filter((d) => !d.includes('-driver-') && existsSync(join(dir, d, 'result.json'))).sort())
    for (const b of (JSON.parse(readFileSync(join(dir, d, 'result.json'), 'utf8')) as RunResult).batches)
      if (b.solo && !b.cold && b.aloneShare !== undefined && b.endMs - b.startMs >= 1000) history.observeSelfRate(b.batch.suite, b.batch.workers, b.rate!);
const est = history.estimates(config, (s) => s, (s) => adapterFor(config.suites.find((x) => x.name === s)!.adapter, root).perUnitOverheadPriorMs);

const all = readdirSync(dir).filter((d) => !d.includes('-driver-') && existsSync(join(dir, d, 'plan.json')) && existsSync(join(dir, d, 'result.json'))).sort();
const load = (d: string) => ({ d, plan: JSON.parse(readFileSync(join(dir, d, 'plan.json'), 'utf8')) as RecordedPlan, result: JSON.parse(readFileSync(join(dir, d, 'result.json'), 'utf8')) as RunResult });
const runs = all.filter((d) => !d.includes('calibrate') && !d.includes('learn')).map(load);
const units = unitsOfPlans(all.map((d) => load(d).plan));
const ctx: PlanContext = { config, units, est, demand: 'busy' };

const median = (xs: number[]) => {
  const y = [...xs].sort((a, b) => a - b);
  const m = y.length >> 1;
  return y.length % 2 ? y[m] : (y[m - 1] + y[m]) / 2;
};
interface Group { actual: number[]; replanned: number[]; replayed: number[]; swapped: number[]; firstModel: boolean; strategy: string }
const groups = new Map<string, Group>();
let worstGraph = 0;
for (const { plan, result } of runs) {
  const label = planLabel(config, plan);
  const g = groups.get(label) ?? { actual: [], replanned: [], replayed: [], swapped: [], firstModel: label.startsWith('first model'), strategy: plan.strategy };
  groups.set(label, g);
  g.actual.push(result.wallMs);
  if (!g.firstModel) {
    const s = plan.search;
    if (s) {
      const batches = config.suites.flatMap((x) => makeBatches(ctx, x, s.shapes[x.name]));
      const a = simulateDirect(ctx, batches, s.priority as Priority, config.cores * s.admitFactor);
      const b = simulate(ctx, batches, s.priority as Priority, config.cores * s.admitFactor);
      worstGraph = Math.max(worstGraph, Math.abs(makespan(a) - makespan(b)));
      g.replanned.push(makespan(b));
    } else g.replanned.push((plan.strategy === 'sequential' ? planSequential(ctx) : planParallel(ctx)).estMakespanMs);
  }
  const r = replay(ctx, plan);
  g.replayed.push(r.makespanMs);
  g.swapped.push(swappedPairs(result.batches, r));
}
const err = (e: number, a: number) => (e - a) / a;
const pct = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(0)}%`;
console.log(`graph vs the old simulator on the re-planned runs: largest difference ${worstGraph.toFixed(4)}ms\n`);
console.log('| plan | runs | actual | re-planned | replayed | start order swapped (pairs, per run) |\n|---|---:|---:|---:|---:|---|');
const rows: Record<string, unknown>[] = [];
for (const [label, g] of groups) {
  const a = median(g.actual);
  const rp = g.replanned.length ? median(g.replanned) : undefined;
  const ry = median(g.replayed);
  rows.push({ label, strategy: g.strategy, firstModel: g.firstModel, runs: g.actual.length, actualMs: a, replannedMs: rp, replayedMs: ry, swapped: g.swapped });
  console.log(`| ${label} | ${g.actual.length} | ${(a / 1000).toFixed(1)}s | ${rp === undefined ? '—' : `${(rp / 1000).toFixed(1)}s (${pct(err(rp, a))})`} | ${(ry / 1000).toFixed(1)}s (${pct(err(ry, a))}) | ${g.swapped.join(', ')} |`);
}
const planned = rows.filter((r) => r.strategy === 'optimized');
for (const key of ['replannedMs', 'replayedMs'] as const) {
  const es = planned.filter((r) => r[key] !== undefined).map((r) => err(r[key] as number, r.actualMs as number));
  console.log(`\n${key === 'replannedMs' ? 're-planned' : 'replayed'}, the planned runs (${es.length} plans): mean ${pct(es.reduce((a, b) => a + b, 0) / es.length)}, mean of |error| ${(es.reduce((a, b) => a + Math.abs(b), 0) / es.length * 100).toFixed(1)}%`);
}
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ worstGraph, rows }, null, 2) + '\n');
