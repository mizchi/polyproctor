// How do a suite's unit durations change with its worker count k, alone?
// Runs the sequential plan (every batch alone) with every suite at k = 1..4, a few
// times, then compares each unit with itself at k = 1.
//
//   node probes/sweep-k.ts [reps=2] [kMax=4]        run, then summarize
//   node probes/sweep-k.ts --summarize <run dir>...  summarize recorded runs
//
// Does not learn (--no-learn). Writes .proctor/sweep-k-<time>.json with the summary.
//
// Columns: "raw" is the reported unit time against the same unit at k = 1;
// "corrected" is the same after the executor's contention correction (unit time
// x the unit's rate s / s_alone, with s_alone from the history at the time), so
// what is left of it is not waiting for a CPU; "model rate" is what the planner's
// demand model gives a batch alone at k, min(1, C / (k w)), with the w measured.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const med = (xs: number[]) => {
  const y = xs.filter(Number.isFinite).sort((a, b) => a - b);
  const m = y.length >> 1;
  return y.length ? (y.length % 2 ? y[m] : (y[m - 1] + y[m]) / 2) : NaN;
};

let dirs: string[];
if (process.argv[2] === '--summarize') dirs = process.argv.slice(3);
else {
  const reps = Number(process.argv[2] ?? 2);
  const kMax = Number(process.argv[3] ?? 4);
  const base = JSON.parse(readFileSync(join(root, 'proctor.config.json'), 'utf8'));
  const tmp = mkdtempSync(join(tmpdir(), 'proctor-sweep-'));
  dirs = [];
  for (let rep = 0; rep < reps; rep++)
    for (let k = 1; k <= kMax; k++) {
      // kept in a temporary directory: the project and its state are the repository's
      const cfg = { ...base, root, suites: base.suites.map((s: any) => ({ ...s, defaultWorkers: Math.min(k, s.maxWorkers ?? k) })) };
      const file = join(tmp, `k${k}.json`);
      writeFileSync(file, JSON.stringify(cfg));
      const before = new Set(readdirSync(join(root, '.proctor/runs')));
      execFileSync('node', [join(root, 'src/cli.ts'), 'run', '--strategy', 'sequential', '--no-learn', '--measure-cpu', '--quiet', '--config', file, '--state', join(root, '.proctor')], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
      const d = readdirSync(join(root, '.proctor/runs')).find((x) => !before.has(x))!;
      dirs.push(join(root, '.proctor/runs', d));
      console.error(`rep ${rep} k=${k}: ${d}`);
    }
}

type Row = { suite: string; k: number; unitMs: Record<string, number>; corrMs: Record<string, number>; share?: number; w?: number; wantedPerWorker?: number; cpuMs?: number; wallMs: number; cold?: boolean; solo?: boolean };
const rows: Row[] = [];
for (const d of dirs) {
  const r = JSON.parse(readFileSync(join(d, 'result.json'), 'utf8'));
  for (const b of r.batches) {
    const sh = b.cpu?.shareTicks;
    const wall = b.endMs - b.startMs;
    rows.push({
      suite: b.batch.suite,
      k: b.batch.workers,
      unitMs: Object.fromEntries(b.units.map((u: any) => [u.path, u.ms])),
      corrMs: Object.fromEntries(b.units.map((u: any, i: number) => [u.path, u.ms * (b.unitRates?.[i] ?? b.rate ?? 1)])),
      share: sh && sh.den > 0 ? sh.num / sh.den : undefined,
      w: b.cpu?.weight,
      wantedPerWorker: b.cpu?.demandCores !== undefined ? b.cpu.demandCores / b.batch.workers : undefined,
      cpuMs: b.cpu?.cpuMs !== undefined ? b.cpu.cpuMs + b.cpu.serviceCpuMs : undefined,
      wallMs: wall,
      cold: b.cold,
      solo: b.solo,
    });
  }
}

const suites = [...new Set(rows.map((r) => r.suite))];
const out: Record<string, unknown>[] = [];
const cores = JSON.parse(readFileSync(join(dirs[0], 'result.json'), 'utf8')).cores as number;
console.log('| suite | k | batches | unit time vs k=1, raw | corrected | share | w | model rate alone | wanted cores per worker | CPU (s) | wall (s) |');
console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const s of suites) {
  const warm = rows.filter((r) => r.suite === s && !r.cold);
  const refOf = (key: 'unitMs' | 'corrMs') => {
    const ref = new Map<string, number>();
    for (const [p, ms] of Object.entries(warm.filter((r) => r.k === 1).reduce((a, r) => { for (const [p, ms] of Object.entries(r[key])) (a[p] ??= []).push(ms); return a; }, {} as Record<string, number[]>)))
      ref.set(p, med(ms));
    return ref;
  };
  const ref = refOf('unitMs');
  const refC = refOf('corrMs');
  for (const k of [...new Set(warm.map((r) => r.k))].sort()) {
    const rs = warm.filter((r) => r.k === k);
    const ratios = rs.flatMap((r) => Object.entries(r.unitMs).filter(([p]) => ref.has(p)).map(([p, ms]) => ms / ref.get(p)!));
    const ratiosC = rs.flatMap((r) => Object.entries(r.corrMs).filter(([p]) => refC.has(p)).map(([p, ms]) => ms / refC.get(p)!));
    const w = med(rs.map((r) => r.w ?? NaN));
    const o = { suite: s, k, batches: rs.length, unitVsK1: med(ratios), correctedVsK1: med(ratiosC), modelRateAlone: Math.min(1, cores / (k * w)), share: med(rs.map((r) => r.share ?? NaN)), w: med(rs.map((r) => r.w ?? NaN)), wantedPerWorker: med(rs.map((r) => r.wantedPerWorker ?? NaN)), cpuS: med(rs.map((r) => (r.cpuMs ?? NaN) / 1000)), wallS: med(rs.map((r) => r.wallMs / 1000)) };
    out.push(o);
    const f = (x: number, n = 2) => (Number.isFinite(x) ? x.toFixed(n) : '-');
    console.log(`| ${s} | ${k} | ${o.batches} | ${f(o.unitVsK1)} | ${f(o.correctedVsK1)} | ${f(o.share)} | ${f(o.w)} | ${f(o.modelRateAlone)} | ${f(o.wantedPerWorker)} | ${f(o.cpuS, 1)} | ${f(o.wallS, 1)} |`);
  }
}
const cold = rows.filter((r) => r.cold);
if (cold.length) console.log(`\ncold batches left out: ${cold.map((r) => `${r.suite} k=${r.k}`).join(', ')}`);
const file = join(root, '.proctor', `sweep-k-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(file, JSON.stringify({ dirs, rows, summary: out }, null, 2));
console.error(`written ${file}`);
