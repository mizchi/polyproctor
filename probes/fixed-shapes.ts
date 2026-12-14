// Run plans with pinned shapes and compare the actual makespan with the estimate,
// with the stretch f(n) and without it (estFlatMs in plan.json).
//
//   node probes/fixed-shapes.ts [reps=3] '<label>|<shapes>|<admit>' ...
//   e.g. 'rigid k=4|vitest=1x3,playwright=1x4,e2e=1x3,pytest=1x1,go=1x4|1'
//
// Does not learn (--no-learn). Interleaves the plans. Writes .proctor/fixed-shapes-<time>.json.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const reps = Number(process.argv[2] ?? 3);
const plans = process.argv.slice(3).map((x) => {
  const [label, shapes, admit] = x.split('|');
  return { label, shapes, admit };
});
const med = (xs: number[]) => {
  const y = [...xs].sort((a, b) => a - b);
  const m = y.length >> 1;
  return y.length % 2 ? y[m] : (y[m - 1] + y[m]) / 2;
};
const rows: { label: string; rep: number; dir: string; wallMs: number; estMs: number; estFlatMs: number; ok: boolean }[] = [];
for (let rep = 0; rep < reps; rep++)
  for (const p of plans) {
    const before = new Set(readdirSync(join(root, '.proctor/runs')));
    execFileSync('node', [join(root, 'src/cli.ts'), 'run', '--strategy', 'optimized', '--shapes', p.shapes, '--admit', p.admit, '--no-learn', '--quiet'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
    const d = join(root, '.proctor/runs', readdirSync(join(root, '.proctor/runs')).find((x) => !before.has(x))!);
    const plan = JSON.parse(readFileSync(join(d, 'plan.json'), 'utf8'));
    const r = JSON.parse(readFileSync(join(d, 'result.json'), 'utf8'));
    rows.push({ label: p.label, rep, dir: d, wallMs: r.wallMs, estMs: plan.estMakespanMs, estFlatMs: plan.estFlatMs, ok: r.ok });
    console.error(`rep ${rep} ${p.label}: actual ${(r.wallMs / 1000).toFixed(1)}s est ${(plan.estMakespanMs / 1000).toFixed(1)}s flat ${(plan.estFlatMs / 1000).toFixed(1)}s ok=${r.ok}`);
  }
const s = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const err = (e: number, a: number) => `${e >= a ? '+' : ''}${(((e - a) / a) * 100).toFixed(0)}%`;
console.log('| plan | shapes, admit | actual (median) | runs | with f(n) | error | flat | error |\n|---|---|---:|---|---:|---:|---:|---:|');
for (const p of plans) {
  const rs = rows.filter((r) => r.label === p.label);
  const a = med(rs.map((r) => r.wallMs));
  const e = med(rs.map((r) => r.estMs));
  const f = med(rs.map((r) => r.estFlatMs));
  console.log(`| ${p.label} | ${p.shapes}, ${p.admit}C | ${s(a)} | ${rs.map((r) => s(r.wallMs)).join(' / ')} | ${s(e)} | ${err(e, a)} | ${s(f)} | ${err(f, a)} |`);
}
const file = join(root, '.proctor', `fixed-shapes-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(file, JSON.stringify({ plans, rows }, null, 2));
console.error(`written ${file}`);
