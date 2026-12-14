// Stage 4 check of the solver survey: do the cost-model variants (src/costmodel.ts) predict the
// planned runs better? For each bench, the history is rebuilt from its recorded runs with each
// variant (relearn: the calibration and the learning runs, in order, as the bench learned them),
// and every planned run is replayed with it (src/replay.ts: the recorded batches, order, admission
// costs and cap). The planned runs do not teach the units, f or c, so this is out of sample, as the
// figures of docs/results.md §12 are. "saved history" is the bench's own history file; "relearned" must be close
// to it (the runs of the older benches were learned by older code). The Monte Carlo replays each
// plan 200 times with the spreads the default model keeps: p50, and how many of the runs fall in
// [p10, p90].
//
//   node probes/costmodel-replay.ts <bench dir> <history.json> [<bench dir> <history.json> ...] [--json out.json]
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { adapterFor } from '../src/adapters.ts';
import type { ModelOptions } from '../src/costmodel.ts';
import { loadRuns, ModelHistory, monteCarlo, quantile, relearn } from '../src/costmodel.ts';
import { History } from '../src/history.ts';
import type { Config } from '../src/model.ts';
import { unitId } from '../src/model.ts';
import type { PlanContext } from '../src/planner.ts';
import { planLabel, replay, unitsOfPlans } from '../src/replay.ts';
import { readFileSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const args = process.argv.slice(2);
const jsonOut = args.includes('--json') ? args.splice(args.indexOf('--json'), 2)[1] : undefined;
const config = JSON.parse(readFileSync(join(root, 'proctor.config.json'), 'utf8')) as Config;
const prior = (s: string) => adapterFor(config.suites.find((x) => x.name === s)!.adapter, root).perUnitOverheadPriorMs;

const variants: [string, ModelOptions][] = [
  ['relearned', {}],
  ['log units', { units: 'log' }],
  ['USL f', { stretch: 'usl' }],
  ['c per worker', { interference: 'workers' }],
  ['c factored', { interference: 'factored' }],
  ['no c', { interference: 'none' }],
  ['log + USL + c per worker', { units: 'log', stretch: 'usl', interference: 'workers' }],
];
const median = (xs: number[]) => {
  const y = [...xs].sort((a, b) => a - b);
  const m = y.length >> 1;
  return y.length % 2 ? y[m] : (y[m - 1] + y[m]) / 2;
};
const pct = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(0)}%`;
const all: { bench: string; label: string; strategy: string; actual: number[]; est: Record<string, number>; mc?: { p10: number; p50: number; p90: number; inside: number } }[] = [];

for (let i = 0; i + 1 < args.length; i += 2) {
  const [dir, historyPath] = [args[i], args[i + 1]];
  const bench = dir.split('/').filter(Boolean).pop()!;
  const names = readdirSync(dir).filter((d) => !d.includes('-driver-') && existsSync(join(dir, d, 'plan.json')) && existsSync(join(dir, d, 'result.json'))).sort();
  const runs = loadRuns(dir, names);
  const units = unitsOfPlans(runs.map((r) => r.plan));
  const saved = new History(historyPath);
  if (!saved.data.selfRates)
    for (const r of runs) for (const b of r.result.batches) if (b.solo && !b.cold && b.aloneShare !== undefined && b.endMs - b.startMs >= 1000) saved.observeSelfRate(b.batch.suite, b.batch.workers, b.rate!);
  const models: [string, History][] = [['saved history', saved], ...variants.map(([n, o]) => [n, relearn(new ModelHistory(o), runs, config, root)] as [string, History])];
  const ctxOf = (h: History): PlanContext => ({ config, units, est: h.estimates(config, (s) => s, prior), demand: 'busy' });
  const ctxs = models.map(([n, h]) => [n, ctxOf(h)] as const);
  const base = models[1][1] as ModelHistory;
  const sp = { unit: (id: string) => base.unitSigma(id), suite: (s: string) => base.suiteSigma(s), overhead: (s: string) => base.overheadSigma(s) };
  const planned = runs.filter((r) => !r.dir.includes('calibrate') && !r.dir.includes('learn'));
  const groups = new Map<string, typeof planned>();
  for (const r of planned) groups.set(planLabel(config, r.plan), [...(groups.get(planLabel(config, r.plan)) ?? []), r]);
  console.log(`\n## ${bench}\n`);
  console.log(`| plan | runs | actual | ${models.map(([n]) => n).join(' | ')} | Monte Carlo p50 [p10, p90] (runs inside) |\n|---|---:|---:|${models.map(() => '---:').join('|')}|---|`);
  for (const [label, rs] of groups) {
    const actual = rs.map((r) => r.result.wallMs);
    const a = median(actual);
    const est = Object.fromEntries(ctxs.map(([n, ctx]) => [n, median(rs.map((r) => replay(ctx, r.plan).makespanMs))]));
    const mc = monteCarlo(ctxs[1][1], rs[0].plan, sp, 200, 7);
    const m = { p10: quantile(mc, 0.1), p50: quantile(mc, 0.5), p90: quantile(mc, 0.9) };
    const inside = actual.filter((x) => x >= m.p10 && x <= m.p90).length;
    all.push({ bench, label, strategy: rs[0].plan.strategy, actual, est, mc: { ...m, inside } });
    console.log(`| ${label} | ${rs.length} | ${(a / 1000).toFixed(1)}s | ${models.map(([n]) => `${(est[n] / 1000).toFixed(1)}s (${pct((est[n] - a) / a)})`).join(' | ')} | ${(m.p50 / 1000).toFixed(1)}s (${pct((m.p50 - a) / a)}) [${(m.p10 / 1000).toFixed(1)}, ${(m.p90 / 1000).toFixed(1)}] (${inside}/${actual.length}) |`);
  }
  // how close the relearned history is to the saved one
  const diff = (x: Record<string, { ms: number }>, y: Record<string, { ms: number }>) => {
    const ks = Object.keys(x).filter((k) => y[k]);
    return median(ks.map((k) => Math.abs(x[k].ms / y[k].ms - 1)));
  };
  console.log(`\nrelearned vs saved: units (median |ratio - 1|) ${(diff(base.data.units, saved.data.units) * 100).toFixed(1)}%; f ${JSON.stringify(Object.fromEntries(Object.entries(base.data.stretch ?? {}).map(([s, v]) => [s, Object.fromEntries(Object.entries(v.f).map(([k, f]) => [k, +f.f.toFixed(2)]))])))} vs ${JSON.stringify(Object.fromEntries(Object.entries(saved.data.stretch ?? {}).map(([s, v]) => [s, Object.fromEntries(Object.entries(v.f).map(([k, f]) => [k, +f.f.toFixed(2)]))])))}`);
  console.log(`c (presence): relearned ${JSON.stringify(Object.fromEntries(Object.entries(base.data.interference ?? {}).map(([s, v]) => [s, Object.fromEntries(Object.entries(v.c).map(([t, c]) => [t, +c.toFixed(2)]))])))}, saved ${JSON.stringify(Object.fromEntries(Object.entries(saved.data.interference ?? {}).map(([s, v]) => [s, Object.fromEntries(Object.entries(v.c).map(([t, c]) => [t, +c.toFixed(2)]))])))}`);
  const w = models.find(([n]) => n === 'c per worker')![1] as ModelHistory;
  const fa = models.find(([n]) => n === 'c factored')![1] as ModelHistory;
  console.log(`c per worker: ${JSON.stringify(Object.fromEntries(Object.entries(w.crowded.c).map(([s, v]) => [s, Object.fromEntries(Object.entries(v).map(([t, c]) => [t, +c.toFixed(3)]))])))}; factored a ${JSON.stringify(Object.fromEntries(Object.entries(fa.crowded.a).map(([s, v]) => [s, +v.toFixed(3)])))} b ${JSON.stringify(Object.fromEntries(Object.entries(fa.crowded.b).map(([s, v]) => [s, +v.toFixed(2)])))}`);
  console.log(`spreads: unit sigma (median) ${Object.fromEntries(config.suites.map((s) => [s.name, +median((units.get(s.name) ?? []).map((u) => base.unitSigma(unitId(u)))).toFixed(3)])) && JSON.stringify(Object.fromEntries(config.suites.map((s) => [s.name, +median((units.get(s.name) ?? []).map((u) => base.unitSigma(unitId(u)))).toFixed(3)])))}, run ${JSON.stringify(Object.fromEntries(config.suites.map((s) => [s.name, +base.suiteSigma(s.name).toFixed(3)])))}, start-up ${JSON.stringify(Object.fromEntries(config.suites.map((s) => [s.name, +base.overheadSigma(s.name).toFixed(3)])))}`);
}

console.log('\n## all benches: the planned runs (optimized)\n');
const opt = all.filter((r) => r.strategy === 'optimized');
const names = Object.keys(opt[0].est);
console.log(`| model | plans | mean error | mean of |error| | worst |\n|---|---:|---:|---:|---:|`);
for (const n of [...names, 'Monte Carlo p50']) {
  const es = opt.map((r) => ((n === 'Monte Carlo p50' ? r.mc!.p50 : r.est[n]) - median(r.actual)) / median(r.actual));
  console.log(`| ${n} | ${es.length} | ${pct(es.reduce((a, b) => a + b, 0) / es.length)} | ${((es.reduce((a, b) => a + Math.abs(b), 0) / es.length) * 100).toFixed(1)}% | ${pct(es.reduce((m, e) => (Math.abs(e) > Math.abs(m) ? e : m), 0))} |`);
}
const runsIn = opt.reduce((a, r) => a + r.mc!.inside, 0);
const runsAll = opt.reduce((a, r) => a + r.actual.length, 0);
console.log(`\nMonte Carlo: ${runsIn} of ${runsAll} planned runs inside [p10, p90] (80% expected if the spread were right)`);
const seqpar = all.filter((r) => r.strategy !== 'optimized');
console.log(`sequential and parallel (${seqpar.length} plans): ${names.map((n) => `${n} ${pct(seqpar.reduce((a, r) => a + (r.est[n] - median(r.actual)) / median(r.actual), 0) / seqpar.length)}`).join(', ')}`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(all, null, 2) + '\n');
