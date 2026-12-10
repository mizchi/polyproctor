// Which contention correction recovers the solo duration of a unit, and the solo
// cores per busy worker, from a contended run? Offline, on the result.json of a
// bench's runs. Ground truth: the same units in the sequential runs of the same
// bench (each batch alone).
//
//   node probes/compare-corrections.ts <dir with run dirs> [from] [to] [method for the per-suite table]
//   tar xzf results/runs-2026-12-08-correction.tar.gz -C /tmp && node probes/compare-corrections.ts /tmp/runs-2026-12-08-correction
//
// A correction gives a rate r (solo time / observed time) per batch and per unit;
// a unit's solo estimate is ms * r, a batch's w is CPU / (r * busy).
// Candidates: none, the model's uniform rate (mean min(1, C / demand)), and
// share-based rates s / s_alone, with
//   s:       plain c / (c + q), or CPU-weighted (sum c_i^2 / (c_i + q_i) / sum c_i), each
//            with or without the services' threads (Svc)
//   s_alone: from the sequential runs (oracle, offline only), pooled over every
//            batch's uncontended ticks (pool), the batch's own uncontended ticks
//            (self), or 1 (one)
//   local:   the unit's own time window instead of the batch's life
// all of them summed over the sampler ticks, which weights each tick's share by the CPU the
// batch got in it; and tw, twSvc: the CPU-weighted share of each tick, averaged over the ticks
// by the time the batch wanted a CPU (what src/cpu.ts does now, see Share there), with
// s_alone from the sequential runs (oracle), or 1 (one), or from the ticks in which a batch ran
// as if alone under one of three rules (total, Others, Solo; see isAlone), taken from
//   pool:        every run of the bench, pooled
//   poolK:       the same, by suite and k
//   learned:     the learning runs, an EWMA over runs as the executor learns it
//   learnedPool: the learning runs, pooled
// and "stored": the rate the executor used, if the run recorded it.
// SHOW=method,method prints those methods besides the 10 best of each set.
import { readFileSync, readdirSync } from 'node:fs';

const [dir, from = '', to = '~', pick] = process.argv.slice(2);
type Run = { d: string; r: any };
const runs: Run[] = readdirSync(dir)
  .filter((d) => d >= from && d < to && !d.includes('driver'))
  .map((d) => ({ d, r: JSON.parse(readFileSync(`${dir}/${d}/result.json`, 'utf8')) }));
const med = (xs: number[]) => {
  const y = xs.filter(Number.isFinite).sort((a, c) => a - c);
  const m = y.length >> 1;
  return y.length ? (y.length % 2 ? y[m] : (y[m - 1] + y[m]) / 2) : NaN;
};
const by = <T>(xs: T[], f: (x: T) => string) => {
  const g = new Map<string, T[]>();
  for (const x of xs) g.set(f(x), [...(g.get(f(x)) ?? []), x]);
  return g;
};
const pct = (x: number) => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${(x * 100).toFixed(0)}%` : '-');

type S6 = { c: number; q: number; cw: number; sc: number; sq: number; scw: number };
const EST: Record<string, (x: S6) => number> = {
  plain: (x) => x.c / (x.c + x.q),
  cw: (x) => x.cw / x.c,
  plainSvc: (x) => (x.c + x.sc) / (x.c + x.q + x.sc + x.sq),
  cwSvc: (x) => (x.cw + x.scw) / (x.c + x.sc),
};
const lifeOf = (b: any): S6 => ({ c: b.cpu.sched.c, q: b.cpu.sched.q, cw: b.cpu.sched.cw, sc: b.cpu.serviceSched.c, sq: b.cpu.serviceSched.q, scw: b.cpu.serviceSched.cw });
const aloneOfBatch = (b: any): S6 => ({ ...b.cpu.aloneSched, sc: b.cpu.aloneServiceSched?.c ?? 0, sq: b.cpu.aloneServiceSched?.q ?? 0, scw: b.cpu.aloneServiceSched?.cw ?? 0 });
function windowOf(r: any, id: string, t0: number, t1: number): S6 {
  const x = { c: 0, q: 0, cw: 0, sc: 0, sq: 0, scw: 0 };
  let prev = 0;
  for (const s of r.cpuSamples) {
    const a = prev;
    const z = s.t;
    prev = s.t;
    const v = s.sched?.[id];
    if (!v || z <= t0 || a >= t1 || z <= a) continue;
    const f = (Math.min(z, t1) - Math.max(a, t0)) / (z - a);
    x.c += f * v[0];
    x.q += f * v[1];
    x.cw += f * v[2];
    x.sc += f * v[3];
    x.sq += f * v[4];
    x.scw += f * v[5];
  }
  return x;
}
// time-weighted across ticks: within a tick, CPU-weighted across threads; across ticks, weighted by the
// time the batch wanted a CPU (c + q). Summing cw over ticks instead weights ticks by CPU, so the ticks
// in which the batch got a CPU count more, and the share comes out high when contention varies
function twOf(r: any, id: string, t0: number, t1: number, svc: boolean): { num: number; den: number } {
  let num = 0;
  let den = 0;
  let prev = 0;
  for (const s of r.cpuSamples) {
    const a = prev;
    const z = s.t;
    prev = s.t;
    const v = s.sched?.[id];
    if (!v || z <= t0 || a >= t1 || z <= a) continue;
    const f = (Math.min(z, t1) - Math.max(a, t0)) / (z - a);
    const c = v[0] + (svc ? v[3] : 0);
    const w = c + v[1] + (svc ? v[4] : 0);
    if (w <= 0) continue;
    num += f * w * (c > 0 ? (v[2] + (svc ? v[5] : 0)) / c : 0);
    den += f * w;
  }
  return { num, den };
}
const sum6 = (xs: S6[]) => xs.reduce((a, x) => ({ c: a.c + x.c, q: a.q + x.q, cw: a.cw + x.cw, sc: a.sc + x.sc, sq: a.sq + x.sq, scw: a.scw + x.scw }), { c: 0, q: 0, cw: 0, sc: 0, sq: 0, scw: 0 });

const seq = runs.filter((x) => x.d.includes('sequential'));
if (!seq.length) throw new Error('no sequential runs in range: they are the ground truth');
const seqK = new Map<string, number>(seq[0].r.batches.map((b: any) => [b.batch.suite, b.batch.workers]));
const unitTruth = new Map<string, number>();
const pairs = seq.flatMap((x) => x.r.batches.flatMap((b: any) => b.units.map((u: any) => [`${b.batch.suite}:${u.path}`, u.ms] as [string, number])));
for (const [k, v] of by(pairs, (p) => p[0])) unitTruth.set(k, med(v.map((p) => p[1])));
const seqBatches = seq.flatMap((x) => x.r.batches);
const wAlone = new Map([...by(seqBatches, (b: any) => b.batch.suite)].map(([s, bs]) => [s, med(bs.map((b: any) => b.cpu.weight))]));
const oracle = new Map([...by(seqBatches, (b: any) => b.batch.suite)].map(([s, bs]) => [s, Object.fromEntries(Object.entries(EST).map(([e, f]) => [e, med(bs.map((b: any) => f(lifeOf(b))))]))]));
const warm = runs.flatMap((x) => x.r.batches.filter((b: any) => !b.cold && b.cpu?.aloneSched));
const pool = new Map([...by(warm, (b: any) => b.batch.suite)].map(([s, bs]) => [s, sum6(bs.map(aloneOfBatch))]));
const twOracle = new Map<string, Record<string, number>>();
// When did a batch run as if alone? 'total': the machine was not oversubscribed (all batches together
// wanted at most the cores). 'others': the other batches wanted at most what the batch left free of
// the cores alone, C - min(own, C) (with a slack of ALONE_SLACK_CORES), so a batch that alone wants
// more than the cores (go's bursts at k=4) still counts as alone when nobody else wants a CPU.
const ALONE_SLACK_CORES = 0.1;
// 'solo': the other batches wanted next to nothing (at most the slack), whatever the batch wanted.
type Rule = 'total' | 'others' | 'solo';
const isAlone = (rule: Rule, own: number, all: number, cores: number, dt: number) =>
  rule === 'total' ? all <= cores * dt : rule === 'solo' ? all - own <= ALONE_SLACK_CORES * dt : all - own <= Math.max(cores * dt - Math.min(own, cores * dt), ALONE_SLACK_CORES * dt);
const ruleName = (rule: Rule, base: string) => (rule === 'total' ? base : `${base}${rule === 'others' ? 'Others' : 'Solo'}`);
/** per suite, the time-weighted share over a run's alone ticks */
function aloneOfRun(r: any, rule: Rule, svc: boolean, byK = false): Map<string, { num: number; den: number }> {
  const out = new Map<string, { num: number; den: number }>();
  const warmIds = new Set(r.batches.filter((b: any) => !b.cold).map((b: any) => b.batch.id));
  let prev = 0;
  for (const t of r.cpuSamples) {
    const dt = t.t - prev;
    prev = t.t;
    if (!(dt > 0)) continue;
    const entries = Object.entries(t.sched ?? {}) as [string, number[]][];
    const all = entries.reduce((a, [, x]) => a + x[0] + x[1] + x[3] + x[4], 0);
    for (const [id, x] of entries) {
      if (!warmIds.has(id) || !isAlone(rule, x[0] + x[1] + x[3] + x[4], all, r.cores, dt)) continue;
      const bb = r.batches.find((b: any) => b.batch.id === id).batch;
      const s = byK ? `${bb.suite}:${bb.workers}` : bb.suite;
      const c = x[0] + (svc ? x[3] : 0);
      const w = c + x[1] + (svc ? x[4] : 0);
      if (w <= 0) continue;
      const q = out.get(s) ?? { num: 0, den: 0 };
      q.num += w * (c > 0 ? (x[2] + (svc ? x[5] : 0)) / c : 0);
      q.den += w;
      out.set(s, q);
    }
  }
  return out;
}
// s_alone per suite: pooled over every run of the bench (pool), or learned as the executor does,
// an EWMA (0.5, the first observation replaces) over the learning runs, each pooled (at least 300 ms)
const twAlone = new Map<string, Map<string, number>>(); // method key -> suite -> share
const learnRuns = runs.filter((x) => x.d.includes('learn'));
for (const svc of [false, true]) {
  const e = svc ? 'twSvc' : 'tw';
  for (const [s, bs] of by(seq.flatMap((x) => x.r.batches.map((b: any) => ({ b, r: x.r }))), (y: any) => y.b.batch.suite)) {
    const o = twOracle.get(s) ?? {};
    o[e] = med(bs.map(({ b, r }: any) => { const x = twOf(r, b.batch.id, -Infinity, Infinity, svc); return x.num / x.den; }));
    twOracle.set(s, o);
  }
  for (const rule of ['total', 'others', 'solo'] as Rule[]) {
    const pooled = new Map<string, { num: number; den: number }>();
    for (const { r } of runs)
      for (const [s, x] of aloneOfRun(r, rule, svc)) {
        const q = pooled.get(s) ?? { num: 0, den: 0 };
        pooled.set(s, { num: q.num + x.num, den: q.den + x.den });
      }
    twAlone.set(`${e}/${ruleName(rule, 'pool')}`, new Map([...pooled].map(([s, x]) => [s, x.num / x.den])));
    const pooledK = new Map<string, { num: number; den: number }>();
    for (const { r } of runs)
      for (const [s, x] of aloneOfRun(r, rule, svc, true)) {
        const q = pooledK.get(s) ?? { num: 0, den: 0 };
        pooledK.set(s, { num: q.num + x.num, den: q.den + x.den });
      }
    // keyed suite:k; below 300 ms sampled the suite's pool stands in
    twAlone.set(`${e}/${ruleName(rule, 'pool')}K`, new Map([...pooledK].filter(([, x]) => x.den >= 300).map(([s, x]) => [s, x.num / x.den])));
    const learned = new Map<string, number>();
    for (const { r } of learnRuns)
      for (const [s, x] of aloneOfRun(r, rule, svc)) {
        if (x.den < 300) continue;
        const v = x.num / x.den;
        learned.set(s, learned.has(s) ? 0.5 * learned.get(s)! + 0.5 * v : v);
      }
    twAlone.set(`${e}/${ruleName(rule, 'learned')}`, new Map(learned));
    // the learning runs pooled: each run counts by the alone time it sampled, not as one observation
    const lp = new Map<string, { num: number; den: number }>();
    for (const { r } of learnRuns)
      for (const [s, x] of aloneOfRun(r, rule, svc)) {
        const q = lp.get(s) ?? { num: 0, den: 0 };
        lp.set(s, { num: q.num + x.num, den: q.den + x.den });
      }
    twAlone.set(`${e}/${ruleName(rule, 'learnedPool')}`, new Map([...lp].filter(([, x]) => x.den >= 300).map(([s, x]) => [s, x.num / x.den])));
  }
}
console.log('time-weighted share alone, oracle:', JSON.stringify(Object.fromEntries([...twOracle].map(([s, o]) => [s, Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +v.toFixed(2)]))]))));
for (const [k, m] of twAlone) console.log(`time-weighted share alone, ${k}:`, JSON.stringify(Object.fromEntries([...m].map(([s, v]) => [s, +v.toFixed(2)]))));
console.log('k in the sequential runs', Object.fromEntries(seqK));
console.log('share alone, oracle (sequential):', JSON.stringify(Object.fromEntries([...oracle].map(([s, o]) => [s, Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +v.toFixed(2)]))]))));
console.log('share alone, pooled uncontended ticks:', JSON.stringify(Object.fromEntries([...pool].map(([s, x]) => [s, { plain: +EST.plain(x).toFixed(2), cwSvc: +EST.cwSvc(x).toFixed(2), sampledS: +((x.c + x.q + x.sc + x.sq) / 1000).toFixed(1) }]))));

type Method = (b: any, r: any) => { batch: number; unit: (u: any, i: number) => number } | undefined;
const methods: Record<string, Method> = {
  none: () => ({ batch: 1, unit: () => 1 }),
  model: (b) => ({ batch: b.modelRate, unit: () => b.modelRate }),
  stored: (b) => (b.rate === undefined ? undefined : { batch: b.rate, unit: (_u, i) => b.unitRates?.[i] ?? b.rate }),
};
for (const e of Object.keys(EST))
  for (const al of ['oracle', 'pool', 'self', 'one'])
    for (const local of [false, true])
      methods[`${e}/${al}${local ? '/local' : ''}`] = (b, r) => {
        const s = b.batch.suite;
        const self = aloneOfBatch(b);
        const sa = al === 'one' ? 1 : al === 'oracle' ? oracle.get(s)![e] : al === 'self' && self.c + self.q >= 300 ? EST[e](self) : EST[e](pool.get(s)!);
        const batch = Math.min(1, EST[e](lifeOf(b)) / sa);
        return {
          batch,
          unit: (u) => {
            if (!local || u.startedAt === undefined) return batch;
            const t0 = u.startedAt - r.epochMs;
            const w = windowOf(r, b.batch.id, t0, t0 + u.ms);
            return w.c + w.q >= 50 ? Math.min(1, EST[e](w) / sa) : batch;
          },
        };
      };

for (const e of ['tw', 'twSvc'])
  for (const al of ['oracle', 'one', ...(['pool', 'learned', 'learnedPool'] as const).flatMap((b) => (['total', 'others', 'solo'] as Rule[]).map((r) => ruleName(r, b))), 'poolK', 'poolOthersK'])
    for (const local of [false, true])
      methods[`${e}/${al}${local ? '/local' : ''}`] = (b, r) => {
        const s = b.batch.suite;
        // with too little sampled under a rule, the same source under the 'total' rule stands in
        const fallback = twAlone.get(`${e}/${al.replace(/Others|Solo|K$/g, '')}`)?.get(s) ?? 1;
        const sa = al === 'one' ? 1 : al === 'oracle' ? twOracle.get(s)![e] : al.endsWith('K') ? (twAlone.get(`${e}/${al}`)!.get(`${s}:${b.batch.workers}`) ?? fallback) : (twAlone.get(`${e}/${al}`)!.get(s) ?? fallback);
        const life = twOf(r, b.batch.id, -Infinity, Infinity, e === 'twSvc');
        const batch = Math.min(1, life.num / life.den / sa);
        return {
          batch,
          unit: (u) => {
            if (!local || u.startedAt === undefined) return batch;
            const t0 = u.startedAt - r.epochMs;
            const w = twOf(r, b.batch.id, t0, t0 + u.ms, e === 'twSvc');
            return w.den >= 50 ? Math.min(1, w.num / w.den / sa) : batch;
          },
        };
      };

type Obs = { s: string; k: number; sameK: boolean; modelRate: number; w: Record<string, number>; err: Record<string, number[]> };
const obs: Obs[] = [];
for (const { d, r } of runs.filter((x) => !x.d.includes('sequential') && !x.d.includes('learn0')))
  for (const b of r.batches) {
    if (b.cold || !b.cpu?.weight || !b.cpu.sched || b.cpu.sched.c + b.cpu.sched.q < 100) continue;
    // busy worker-time, from what the executor stored: w = CPU / (rate * busy)
    const usedRate = b.rate ?? b.modelRate;
    const B = (b.cpu.cpuMs + b.cpu.serviceCpuMs) / (usedRate * b.cpu.weight);
    const o: Obs = { s: b.batch.suite, k: b.batch.workers, sameK: b.batch.workers === seqK.get(b.batch.suite), modelRate: b.modelRate, w: {}, err: {} };
    for (const [m, f] of Object.entries(methods)) {
      const res = f(b, r);
      if (!res) continue;
      o.w[m] = (b.cpu.cpuMs + b.cpu.serviceCpuMs) / (res.batch * B) / wAlone.get(o.s)!;
      o.err[m] = b.units
        .map((u: any, i: number) => [u, i])
        .filter(([u]: any) => unitTruth.has(`${o.s}:${u.path}`))
        .map(([u, i]: any) => Math.log((u.ms * res.unit(u, i)) / unitTruth.get(`${o.s}:${u.path}`)!));
    }
    obs.push(o);
    void d;
  }
const score = (os: Obs[], m: string) => {
  const e = os.flatMap((o) => o.err[m] ?? []);
  return { bias: Math.exp(med(e)) - 1, abs: Math.exp(med(e.map(Math.abs))) - 1, w: med(os.map((o) => o.w[m])) - 1, wAbs: med(os.map((o) => Math.abs(Math.log(o.w[m])))) };
};
const sets: Record<string, Obs[]> = {
  'all batches': obs,
  'same k as in the sequential runs': obs.filter((o) => o.sameK),
  'same k, model rate < 0.5': obs.filter((o) => o.sameK && o.modelRate < 0.5),
  'model rate 0.5-0.8': obs.filter((o) => o.modelRate >= 0.5 && o.modelRate < 0.8),
};
// always printed, besides the 10 best: SHOW=method,method to add some
const always = ['none', 'model', 'stored', ...(process.env.SHOW?.split(',') ?? [])];
for (const [name, os] of Object.entries(sets)) {
  console.log(`\n== ${name}: ${os.length} batches, ${os.reduce((a, o) => a + o.err.none.length, 0)} units`);
  const rows = Object.keys(methods)
    .filter((m) => os.some((o) => o.err[m]))
    .map((m) => [m, score(os, m)] as const)
    .sort((a, b) => a[1].abs - b[1].abs);
  console.log('method                     unit bias  unit |err|   w / w alone − 1   |log w ratio|');
  for (const [m, sc] of [...rows.filter(([m]) => !always.includes(m)).slice(0, 10), ...rows.filter(([m]) => always.includes(m))])
    console.log(m.padEnd(26), pct(sc.bias).padStart(8), pct(sc.abs).padStart(10), pct(sc.w).padStart(14), `${(sc.wAbs * 100).toFixed(0)}%`.padStart(14));
}
if (pick) {
  console.log(`\nper suite and k (* = the k of the sequential runs), ${pick} vs model: unit bias, w / w alone − 1`);
  for (const [key, g] of [...by(obs, (o) => `${o.s} k=${o.k}${o.sameK ? '*' : ''}`)].sort())
    console.log(key.padEnd(15), `n=${String(g.length).padStart(2)}`, `model rate ${med(g.map((o) => o.modelRate)).toFixed(2)}`, ` model ${pct(score(g, 'model').bias).padStart(5)} w ${pct(score(g, 'model').w).padStart(5)}`, ` | ${pick} ${pct(score(g, pick).bias).padStart(5)} w ${pct(score(g, pick).w).padStart(5)}`);
}
