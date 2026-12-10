// How long are a suite's units, after the contention correction, against the
// same units in a calibration run (sequential, each suite alone at its default k),
// by the k of the batch and its measured rate? Tells the stretch f(k) apart from
// what the correction leaves behind at low rates.
//
//   node probes/stretch-by-rate.ts <calibration run dir> <run dir>...
//
// Corrected = reported unit time x the unit's rate (as the executor learns it).
// Rows: suite, k, rate bucket; median over batches of the median over units.
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const [cal, ...dirs] = process.argv.slice(2);
const med = (xs: number[]) => {
  const y = [...xs].sort((a, b) => a - b);
  const m = y.length >> 1;
  return y.length % 2 ? y[m] : (y[m - 1] + y[m]) / 2;
};
const read = (d: string) => JSON.parse(readFileSync(join(d, 'result.json'), 'utf8'));
const corrected = (b: any) => new Map<string, number>(b.units.map((u: any, i: number) => [u.path, u.ms * (b.unitRates?.[i] ?? b.rate ?? 1)]));
const base = new Map<string, number>();
const anchorK = new Map<string, number>();
for (const b of read(cal).batches) {
  anchorK.set(b.batch.suite, b.batch.workers);
  for (const [p, ms] of corrected(b)) base.set(`${b.batch.suite}:${p}`, ms);
}
const buckets = [[0.75, 1.01], [0.5, 0.75], [0, 0.5]];
const rows: { suite: string; k: number; bucket: number; solo: boolean; corr: number; raw: number; run: string }[] = [];
for (const d of dirs) {
  for (const b of read(d).batches) {
    const s = b.batch.suite;
    const c = [...corrected(b)].flatMap(([p, ms]) => (base.has(`${s}:${p}`) ? [ms / base.get(`${s}:${p}`)!] : []));
    const r = b.units.flatMap((u: any) => (base.has(`${s}:${u.path}`) ? [u.ms / base.get(`${s}:${u.path}`)!] : []));
    if (!c.length || b.rate === undefined) continue;
    rows.push({ suite: s, k: b.batch.workers, bucket: buckets.findIndex(([lo, hi]) => b.rate >= lo && b.rate < hi), solo: !!b.solo, corr: med(c), raw: med(r), run: basename(d) });
  }
}
console.log('| suite | k (anchor) | rate | batches | corrected / anchor (median, range) | raw / anchor |\n|---|---|---|---:|---|---:|');
for (const s of [...anchorK.keys()])
  for (const k of [...new Set(rows.filter((r) => r.suite === s).map((r) => r.k))].sort())
    for (const solo of [true, false])
      buckets.forEach(([lo, hi], i) => {
        const rs = rows.filter((r) => r.suite === s && r.k === k && r.bucket === i && r.solo === solo);
        if (!rs.length) return;
        const cs = rs.map((r) => r.corr);
        console.log(`| ${s} | ${k} (${anchorK.get(s)}) | ${solo ? 'alone' : `${lo}–${hi > 1 ? 1 : hi}`} | ${rs.length} | ${med(cs).toFixed(2)} (${Math.min(...cs).toFixed(2)}–${Math.max(...cs).toFixed(2)}) | ${med(rs.map((r) => r.raw)).toFixed(2)} |`);
      });
