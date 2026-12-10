// The unit durations a history learned, summed by suite, against the same units in the
// sequential runs of a bench (each batch alone at the runner's default k, which is the
// anchor of f(n) after the calibration): the stored durations (ms) and the solo
// reference (solo, learned from batches that ran alone only).
//
//   node probes/learned-vs-sequential.ts <dir with run dirs> <history.json>
import { readFileSync, readdirSync } from 'node:fs';

const [dir, historyPath] = process.argv.slice(2);
const h = JSON.parse(readFileSync(historyPath, 'utf8')) as { units: Record<string, { ms: number; solo?: number }> };
const med = (xs: number[]) => {
  const y = [...xs].sort((a, b) => a - b);
  const m = y.length >> 1;
  return y.length % 2 ? y[m] : (y[m - 1] + y[m]) / 2;
};
const truth = new Map<string, number[]>();
for (const d of readdirSync(dir).filter((d) => /-sequential-rep\d+$/.test(d))) {
  const r = JSON.parse(readFileSync(`${dir}/${d}/result.json`, 'utf8'));
  for (const b of r.batches) for (const u of b.units) {
    const k = `${b.batch.suite}:${u.path}`;
    truth.set(k, [...(truth.get(k) ?? []), u.ms]);
  }
}
const per = new Map<string, { ms: number; solo: number; act: number; n: number }>();
for (const [k, v] of truth) {
  const hu = h.units[k];
  if (!hu) continue;
  const s = k.slice(0, k.indexOf(':'));
  const e = per.get(s) ?? { ms: 0, solo: 0, act: 0, n: 0 };
  e.ms += hu.ms;
  e.solo += hu.solo ?? NaN;
  e.act += med(v);
  e.n++;
  per.set(s, e);
}
const pct = (a: number, b: number) => `${a >= b ? '+' : ''}${((a / b - 1) * 100).toFixed(0)}%`;
console.log('| suite | units | sequential | stored | | solo | |\n|---|---:|---:|---:|---:|---:|---:|');
for (const [s, e] of per)
  console.log(`| ${s} | ${e.n} | ${(e.act / 1000).toFixed(1)}s | ${(e.ms / 1000).toFixed(1)}s | ${pct(e.ms, e.act)} | ${(e.solo / 1000).toFixed(1)}s | ${pct(e.solo, e.act)} |`);
