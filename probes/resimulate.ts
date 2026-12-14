// Re-simulate the planned runs of a bench with a history (usually the one the bench ended with,
// which its strategy runs were planned from) and compare with what they took: the same shapes,
// priority and admission cap (plan.json), with the planner's current model, and with parts of it
// turned off. The learning runs and the calibration are left out (planned from other histories), and so
// are plans made with the first model (--cpu-model workers), whose admission is not reproduced.
//
//   node probes/resimulate.ts <dir with run dirs of one bench> <history.json>
//   tar xzf results/runs-2026-12-08-interference.tar.gz -C /tmp && node probes/resimulate.ts /tmp/runs-2026-12-08-interference results/history-2026-12-08-interference.json
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { adapterFor } from '../src/adapters.ts';
import { History } from '../src/history.ts';
import type { Config, Estimates, Unit } from '../src/model.ts';
import { makeBatches, makespan, planParallel, planSequential, simulate } from '../src/planner.ts';
import type { PlanContext, Priority, Shape } from '../src/planner.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const [dir, historyPath] = process.argv.slice(2);
const config = JSON.parse(readFileSync(join(root, 'proctor.config.json'), 'utf8')) as Config;
const history = new History(historyPath);
// a history from before the rate alone was learned: learn it from the bench's own solo batches, in
// order, as the executor does (warm, measured, a second or more)
if (!history.data.selfRates) {
  for (const d of readdirSync(dir).filter((d) => !d.includes('-driver-') && existsSync(join(dir, d, 'result.json'))).sort()) {
    const r = JSON.parse(readFileSync(join(dir, d, 'result.json'), 'utf8'));
    for (const b of r.batches)
      if (b.solo && !b.cold && b.aloneShare !== undefined && b.endMs - b.startMs >= 1000) history.observeSelfRate(b.batch.suite, b.batch.workers, b.rate);
  }
  console.log(`(rates alone learned from the bench's solo batches: ${JSON.stringify(Object.fromEntries(Object.entries((history.data.selfRates ?? {}) as Record<string, Record<string, { r: number }>>).map(([v, t]) => [v, Object.fromEntries(Object.entries(t).map(([k, x]) => [k, Number(x.r.toFixed(2))]))])))})\n`);
}
const base = history.estimates(config, (s) => s, (s) => adapterFor(config.suites.find((x) => x.name === s)!.adapter, root).perUnitOverheadPriorMs);
const variants: Record<string, Estimates> = {
  model: base,
  'no selfRate': { ...base, selfRate: undefined },
  'no interference': { ...base, interference: undefined },
  'neither': { ...base, selfRate: undefined, interference: undefined },
};

const runs = readdirSync(dir)
  .filter((d) => !d.includes('-driver-') && !d.includes('calibrate') && !d.includes('learn') && existsSync(join(dir, d, 'plan.json')) && existsSync(join(dir, d, 'result.json')))
  .sort();
const units = new Map<string, Unit[]>();
for (const d of runs) for (const b of JSON.parse(readFileSync(join(dir, d, 'plan.json'), 'utf8')).batches as { suite: string; units: Unit[] }[]) {
  const have = new Set((units.get(b.suite) ?? []).map((u) => u.path));
  units.set(b.suite, [...(units.get(b.suite) ?? []), ...b.units.filter((u) => !have.has(u.path))]);
}

const median = (xs: number[]) => {
  const y = [...xs].sort((a, b) => a - b);
  const m = y.length >> 1;
  return y.length % 2 ? y[m] : (y[m - 1] + y[m]) / 2;
};
const groups = new Map<string, { actual: number[]; est: Record<string, number[]> }>();
const skipped = new Set<string>();
for (const d of runs) {
  const plan = JSON.parse(readFileSync(join(dir, d, 'plan.json'), 'utf8'));
  const wall = JSON.parse(readFileSync(join(dir, d, 'result.json'), 'utf8')).wallMs as number;
  const search = plan.search as { shapes: Record<string, Shape>; priority: Priority; admitFactor: number } | undefined;
  // planned with the first model (a batch asks for k cores): the executor admitted batches by those
  // demands, and the current model's would admit others, so the run is not reproduced
  if (search && (plan.batches as { workers: number; cores: number }[]).every((b) => b.cores === b.workers)) {
    skipped.add(`${config.suites.map((s) => `${s.name} ${search.shapes[s.name].m}x${search.shapes[s.name].k}`).join(', ')}; ${search.priority}, admit ${search.admitFactor}C`);
    continue;
  }
  const label = search
    ? `optimized ${config.suites.map((s) => `${s.name} ${search.shapes[s.name].m}x${search.shapes[s.name].k}`).join(', ')}; ${search.priority}, admit ${search.admitFactor}C`
    : plan.strategy;
  const g = groups.get(label) ?? { actual: [], est: {} };
  groups.set(label, g);
  g.actual.push(wall);
  for (const [name, est] of Object.entries(variants)) {
    const ctx: PlanContext = { config, units, est, demand: 'busy' };
    const ms = search
      ? makespan(simulate(ctx, config.suites.flatMap((s) => makeBatches(ctx, s, search.shapes[s.name])), search.priority, config.cores * search.admitFactor))
      : (plan.strategy === 'sequential' ? planSequential(ctx) : planParallel(ctx)).estMakespanMs;
    (g.est[name] ??= []).push(ms);
  }
}
const err = (e: number, a: number) => `${e >= a ? '+' : ''}${(((e - a) / a) * 100).toFixed(0)}%`;
console.log(`| plan | runs | actual | ${Object.keys(variants).join(' | ')} |\n|---|---:|---:|${Object.keys(variants).map(() => '---:').join('|')}|`);
for (const [label, g] of groups) {
  const a = median(g.actual);
  console.log(`| ${label} | ${g.actual.length} | ${(a / 1000).toFixed(1)}s | ${Object.keys(variants).map((n) => `${(median(g.est[n]) / 1000).toFixed(1)}s (${err(median(g.est[n]), a)})`).join(' | ')} |`);
}
for (const label of skipped) console.log(`\n(left out, planned with the first model: optimized ${label})`);
