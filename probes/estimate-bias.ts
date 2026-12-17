// How far the plan's estimate is from the run: from an empty state, --learn runs that learn (as a CI
// does, no calibration), then --reps runs that do not (the same plan each time). Per run: the
// estimate (optimized), the run's time (its clock: first batch start to last batch end) and the
// process's wall time, the cores the tests did not get while the machine was saturated (the
// hypervisor's steal and ppr itself, src/cpu.ts), and the CPU the plan counted against the CPU
// the batches used.
//
//   node probes/estimate-bias.ts [--config proctor.generic.json] [--learn 8] [--reps 3] [--state DIR] [--label L]
//     writes results/estimate-bias-<date>[-L].{json,md}

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: a } = parseArgs({ options: { config: { type: 'string', default: 'proctor.generic.json' }, learn: { type: 'string', default: '8' }, reps: { type: 'string', default: '3' }, state: { type: 'string' }, label: { type: 'string' } } });
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const config = join(root, a.config!);
const state = a.state ?? mkdtempSync(join(tmpdir(), 'ppr-bias-'));
const date = new Date().toISOString().slice(0, 10);

const failedOf = (res: { batches: { batch: { id: string }; units: { path: string; ok: boolean }[] }[] }) =>
  res.batches.flatMap((b) => b.units.filter((u) => !u.ok).map((u) => `${b.batch.id} ${u.path}`));
type Row = { run: number; learn: boolean; estMs: number; runMs: number; wallMs: number; lostCores?: number; planCpuMs: number; cpuMs: number; shapes: string; failed?: string[] };
const rows: Row[] = [];
const total = Number(a.learn) + Number(a.reps);
for (let i = 1; i <= total; i++) {
  const learn = i <= Number(a.learn);
  const before = new Set(safeList(join(state, 'runs')));
  const t0 = performance.now();
  const p = spawnSync(process.execPath, [join(root, 'bin/ppr.mjs'), 'run', '--config', config, '--state', state, '--no-record', ...(learn ? [] : ['--no-learn', '--measure-cpu'])], { cwd: root, encoding: 'utf8', timeout: 600_000 });
  const wallMs = performance.now() - t0;
  const dir = safeList(join(state, 'runs')).find((d) => !before.has(d));
  // a run whose tests fail (a fixture's timeout under heavy crowding) still timed its batches: kept, marked
  if (!dir || (p.status !== 0 && p.status !== 1)) throw new Error(`run ${i}: exit ${p.status}\n${p.stderr.slice(-2000)}`);
  const plan = JSON.parse(readFileSync(join(state, 'runs', dir, 'plan.json'), 'utf8'));
  const res = JSON.parse(readFileSync(join(state, 'runs', dir, 'result.json'), 'utf8'));
  const runMs = Math.max(...res.batches.map((b: { endMs: number }) => b.endMs));
  let sat = 0;
  let lost = 0;
  for (let j = 1; j < res.cpuSamples.length; j++) {
    const x = res.cpuSamples[j];
    if (!x.saturated || x.lost === undefined) continue;
    const dt = x.t - res.cpuSamples[j - 1].t;
    sat += dt;
    lost += x.lost * dt;
  }
  const planCpuMs = res.batches.reduce((s: number, b: { batch: { estMs: number; cores: number } }) => s + b.batch.estMs * b.batch.cores, 0);
  const cpuMs = res.batches.reduce((s: number, b: { cpu?: { cpuMs?: number; serviceCpuMs?: number } }) => s + (b.cpu?.cpuMs ?? 0) + (b.cpu?.serviceCpuMs ?? 0), 0);
  const shapes = Object.entries(plan.search?.shapes ?? {}).map(([s, x]) => `${s}=${(x as { m: number }).m}x${(x as { k: number }).k}`).join(' ');
  const row: Row = { run: i, learn, estMs: plan.estMakespanMs, runMs, wallMs, ...(sat >= 1000 ? { lostCores: lost / sat } : {}), planCpuMs, cpuMs, shapes, ...(failedOf(res).length ? { failed: failedOf(res) } : {}) };
  rows.push(row);
  console.error(`run ${i}${learn ? ' learn' : ''}: est ${(plan.estMakespanMs / 1000).toFixed(2)}s run ${(runMs / 1000).toFixed(2)}s (${pct(plan.estMakespanMs, runMs)}) wall ${(wallMs / 1000).toFixed(2)}s lost ${row.lostCores?.toFixed(2) ?? '-'} cpu plan ${(planCpuMs / 1000).toFixed(1)} used ${(cpuMs / 1000).toFixed(1)} ${shapes}`);
}

function safeList(d: string): string[] {
  try {
    return readdirSync(d).sort();
  } catch {
    return [];
  }
}
function pct(est: number, actual: number) {
  const x = (est / actual - 1) * 100;
  return `${x >= 0 ? '+' : ''}${x.toFixed(0)}%`;
}
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);
// the first run is cold (builds, caches) and learns from priors: left out of the means
const warm = rows.filter((r) => r.run > 1);
const errOf = (rs: Row[]) => mean(rs.map((r) => r.estMs / r.runMs - 1));
const summary = {
  learnRuns: errOf(warm.filter((r) => r.learn)),
  lastLearnRuns: errOf(warm.filter((r) => r.learn).slice(-4)),
  fixedPlan: errOf(rows.filter((r) => !r.learn)),
  lostCores: mean(rows.flatMap((r) => (r.lostCores !== undefined ? [r.lostCores] : []))),
  runMs: mean(warm.map((r) => r.runMs)),
};
const label = a.label ? `-${a.label}` : '';
const json = join(root, `results/estimate-bias-${date}${label}.json`);
writeFileSync(json, JSON.stringify({ date, config: basename(config), state, summary, rows }, null, 2) + '\n');
const s = (ms: number) => `${(ms / 1000).toFixed(2)}s`;
const f = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
const md = [
  `# estimate-bias ${date}${label} (${basename(config)})`,
  '',
  `Estimate over the run's time, less 1 (negative: optimistic). Warm learning runs ${f(summary.learnRuns)} (last 4: ${f(summary.lastLearnRuns)}), the fixed plan ${f(summary.fixedPlan)}; lost cores ${summary.lostCores.toFixed(2)}; mean run ${s(summary.runMs)}.`,
  '',
  '| run | learns | estimate | run | error | wall | lost cores | plan CPU | used CPU | shapes |',
  '|---:|---|---:|---:|---:|---:|---:|---:|---:|---|',
  ...rows.map((r) => `| ${r.run} | ${r.learn ? 'yes' : 'no'} | ${s(r.estMs)} | ${s(r.runMs)} | ${pct(r.estMs, r.runMs)} | ${s(r.wallMs)} | ${r.lostCores?.toFixed(2) ?? '-'} | ${(r.planCpuMs / 1000).toFixed(1)} | ${(r.cpuMs / 1000).toFixed(1)} | ${r.shapes}${r.failed ? ` (failed: ${r.failed.join(', ')})` : ''} |`),
];
writeFileSync(json.replace(/\.json$/, '.md'), md.join('\n') + '\n');
console.log(md.join('\n'));
