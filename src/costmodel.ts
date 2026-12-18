// Cost-model variants (stage 4 of the solver survey), and the tools to test them on recorded
// benches without running anything:
//
//  - relearn: a bench's history rebuilt from its recorded runs, in order, with the executor's own
//    learning (learnFromRun) and the flags each run had (the calibration and the learning runs
//    learn everything; the sequential runs of the strategies, the share alone and the rate alone;
//    the rest, nothing). With a variant of History in place of History, the variant learns from the
//    same observations.
//  - ModelHistory: History with
//      units: 'log'      the EWMA of ln(ms) instead of ms, estimated as the log-normal mean
//                        exp(m + v / 2), with the exponentially weighted variance v;
//      stretch: 'usl'    f(n) from the universal scalability law, U(n) = 1 + a (n - 1) + b n (n - 1)
//                        (a, b >= 0) fitted on the f(n) seen, f(n) = U(n) / U(anchor), instead of
//                        linear between them and flat beyond;
//      interference: 'workers'   c per worker of a suite that shares a service: ln rho = sum over T of
//                                z_T ln c(S, T), z_T the workers of T beside the batch (averaged
//                                over its life), instead of the share of its life T ran;
//                    'factored'  over every pair, with two numbers per suite: ln rho = a_S sum over T
//                                of b_T z_T (how sensitive S is, how much T disturbs), fitted by
//                                alternating non-negative least squares;
//                    'none'      no interference.
//    It also keeps, whatever the variant, the spread the Monte Carlo needs: per unit the variance of
//    ln(ms), per suite the variance of a run's mean deviation (the units of one suite in one run
//    are slow or fast together), per suite the spread of the start-up residuals.
//  - monteCarlo: a recorded plan replayed with sampled durations, for p10 / p50 / p90.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { adapterFor } from './adapters.ts';
import type { RunResult } from './executor.ts';
import { learnFromRun } from './executor.ts';
import { fitInterference, History } from './history.ts';
import type { Config, Estimates, Unit } from './model.ts';
import { unitId } from './model.ts';
import type { PlanContext } from './planner.ts';
import type { RecordedPlan } from './replay.ts';
import { replay } from './replay.ts';

export interface ModelOptions {
  units?: 'linear' | 'log';
  stretch?: 'interpolate' | 'usl';
  interference?: 'presence' | 'workers' | 'factored' | 'none';
}

interface Spread {
  /** EW mean and variance of ln(ms at the anchor), per unit */
  units: Record<string, { m: number; v: number; n: number }>;
  /** EW variance of a run's mean deviation in ln, per suite */
  runs: Record<string, { v: number; n: number }>;
}

interface Crowded {
  /** crowded batches: the workers of each other suite beside, and rho */
  obs: Record<string, { z: Record<string, number>; rho: number }[]>;
  /** workers: c per worker of each partner, by suite */
  c: Record<string, Record<string, number>>;
  /** factored: sensitivity a_S and disturbance b_T */
  a: Record<string, number>;
  b: Record<string, number>;
}

const ALPHA = 0.5;
const MAX_OBS = 30;
const MAX_LN_RHO = Math.log(3);

export class ModelHistory extends History {
  opts: Required<ModelOptions>;
  spread: Spread = { units: {}, runs: {} };
  crowded: Crowded = { obs: {}, c: {}, a: {}, b: {} };
  partners: (suite: string) => string[] = () => [];
  private usl = new Map<string, { key: string; a: number; b: number }>();

  constructor(opts: ModelOptions = {}, path = '/nonexistent/proctor-history.json') {
    super(path);
    this.opts = { units: opts.units ?? 'linear', stretch: opts.stretch ?? 'interpolate', interference: opts.interference ?? 'presence' };
  }

  override observeUnit(u: Unit, ms: number, failed: boolean, cold = false) {
    const id = unitId(u);
    const prev = this.data.units[id];
    const accepted = !(prev && cold && !prev.cold);
    const replaces = !!(prev && !cold && prev.cold);
    super.observeUnit(u, ms, failed, cold);
    if (!accepted || failed || !(ms > 0)) return;
    const x = Math.log(ms);
    const s = this.spread.units[id];
    if (!s || replaces) this.spread.units[id] = { m: x, v: 0, n: 1 };
    else {
      const d = x - s.m;
      s.m += ALPHA * d;
      s.v = (1 - ALPHA) * (s.v + ALPHA * d * d);
      s.n++;
    }
    if (this.opts.units === 'log') {
      const t = this.spread.units[id];
      this.data.units[id].ms = Math.exp(t.m + t.v / 2);
    }
  }

  override observeUnits(suite: string, n: number, units: { path: string; ms: number; failed: boolean; stretch?: boolean }[], cold = false, solo = false) {
    // the run's mean deviation from what was known, before learning from it
    const f = this.stretchAt(suite, n);
    const devs = units.flatMap((x) => {
      const s = this.data.units[unitId({ suite, path: x.path })];
      return s && !x.failed && s.ms > 0 && x.ms > 0 && !cold ? [Math.log(x.ms / f / s.ms)] : [];
    });
    if (devs.length) {
      const d = devs.reduce((a, b) => a + b, 0) / devs.length;
      const r = this.spread.runs[suite];
      if (!r) this.spread.runs[suite] = { v: d * d, n: 1 };
      else {
        r.v = ALPHA * d * d + (1 - ALPHA) * r.v;
        r.n++;
      }
    }
    super.observeUnits(suite, n, units, cold, solo);
  }

  override stretchAt(suite: string, n: number): number {
    if (this.opts.stretch !== 'usl') return super.stretchAt(suite, n);
    const st = this.data.stretch?.[suite];
    if (!st) return 1;
    const points = Object.entries(st.f).map(([x, v]) => [Number(x), v.f] as const);
    if (points.length < 1) return 1;
    const key = JSON.stringify([st.anchor, points]);
    let fit = this.usl.get(suite);
    if (!fit || fit.key !== key) {
      fit = { key, ...fitUsl(st.anchor, points) };
      this.usl.set(suite, fit);
    }
    const U = (x: number) => 1 + fit!.a * (x - 1) + fit!.b * x * (x - 1);
    return U(n) / U(st.anchor);
  }

  override observeInterference(suite: string, x: Record<string, number>, rho: number, workers?: Record<string, number>) {
    if (this.opts.interference === 'presence') return super.observeInterference(suite, x, rho, workers);
    if (this.opts.interference === 'none' || !workers || !(rho > 0)) return;
    const z = this.opts.interference === 'workers' ? Object.fromEntries(this.partners(suite).map((t) => [t, workers[t] ?? 0])) : workers;
    if (!Object.values(z).some((v) => v > 0)) return;
    const obs = (this.crowded.obs[suite] ??= []);
    obs.push({ z, rho });
    if (obs.length > MAX_OBS) obs.shift();
    if (this.opts.interference === 'workers') this.crowded.c[suite] = fitInterference(obs.map((o) => ({ x: o.z, rho: o.rho })));
    else this.fitFactored();
  }

  override interferenceAt(suite: string, beside: Record<string, number>, workers?: Record<string, number>): number {
    if (this.opts.interference === 'presence') return super.interferenceAt(suite, beside, workers);
    if (this.opts.interference === 'none' || !workers) return 1;
    return this.cWorkers(suite, workers);
  }

  private cWorkers(suite: string, workers: Record<string, number>): number {
    if (this.opts.interference === 'workers') {
      const c = this.crowded.c[suite] ?? {};
      return Object.entries(workers).reduce((p, [t, w]) => p * (c[t] ?? 1) ** w, 1);
    }
    const a = this.crowded.a[suite] ?? 0;
    const ln = a * Object.entries(workers).reduce((s, [t, w]) => s + (this.crowded.b[t] ?? 0) * w, 0);
    return Math.exp(Math.min(MAX_LN_RHO, Math.max(0, ln)));
  }

  /** ln rho_S = a_S sum_T b_T z_T, alternating non-negative least squares, mean b = 1. */
  private fitFactored() {
    const all = Object.entries(this.crowded.obs).flatMap(([s, os]) => os.map((o) => ({ s, z: o.z, y: Math.log(o.rho) })));
    const suites = [...new Set(all.flatMap((o) => [o.s, ...Object.keys(o.z)]))];
    const a: Record<string, number> = Object.fromEntries(suites.map((s) => [s, 0.05]));
    let b: Record<string, number> = Object.fromEntries(suites.map((s) => [s, 1]));
    for (let it = 0; it < 30; it++) {
      for (const s of suites) {
        const os = all.filter((o) => o.s === s);
        const u = os.map((o) => Object.entries(o.z).reduce((x, [t, w]) => x + b[t] * w, 0));
        const den = u.reduce((x, v) => x + v * v, 0);
        a[s] = den > 1e-9 ? Math.max(0, os.reduce((x, o, i) => x + o.y * u[i], 0) / den) : 0;
      }
      const X = all.map((o) => suites.map((t) => a[o.s] * (o.z[t] ?? 0)));
      b = Object.fromEntries(suites.map((t, i) => [t, nnls(X, all.map((o) => o.y))[i]]));
      const mean = suites.reduce((x, t) => x + b[t], 0) / suites.length;
      if (mean > 1e-9) for (const t of suites) {
        b[t] /= mean;
      }
      for (const s of suites) a[s] *= mean;
    }
    this.crowded.a = a;
    this.crowded.b = b;
  }

  override estimates(config: Config, variant: (suite: string) => string, bPrior: (suite: string) => number, flat = false): Estimates {
    const est = super.estimates(config, variant, bPrior, flat);
    if (this.opts.interference === 'presence') return est;
    if (this.opts.interference === 'none') return { ...est, interference: undefined };
    return { ...est, interference: undefined, interferenceWorkers: (suite, w) => this.cWorkers(suite, w) };
  }

  /** sigma of ln(ms) for a unit: its own variance, pooled with its suite's while it has few observations */
  unitSigma(id: string): number {
    const suite = id.slice(0, id.indexOf(':'));
    const mine = Object.entries(this.spread.units).filter(([k]) => k.startsWith(`${suite}:`)).map(([, v]) => v);
    const pooled = mine.length ? mine.reduce((x, v) => x + v.v, 0) / mine.length : 0;
    const s = this.spread.units[id];
    const n0 = 2;
    return Math.sqrt(s ? (s.n * s.v + n0 * pooled) / (s.n + n0) : pooled);
  }
  suiteSigma(suite: string): number {
    return Math.sqrt(this.spread.runs[suite]?.v ?? 0);
  }
  /** spread of the start-up residuals around the fit a + b x, in ln */
  overheadSigma(variant: string): number {
    const ov = this.data.overhead[variant];
    if (!ov) return 0;
    const warm = ov.obs.filter((o) => !o.cold && o.r > 0);
    const ds = warm.map((o) => Math.log(o.r / Math.max(1, ov.a + ov.b * o.x)));
    if (ds.length < 2) return 0;
    const m = ds.reduce((x, v) => x + v, 0) / ds.length;
    return Math.sqrt(ds.reduce((x, v) => x + (v - m) ** 2, 0) / (ds.length - 1));
  }
}

/** USL through the anchor: least squares for a, b >= 0 in f_i U(anchor) = U(n_i). */
export function fitUsl(anchor: number, points: (readonly [number, number])[]): { a: number; b: number } {
  // f U(n0) - U(n) = 0  ->  a [f (n0 - 1) - (n - 1)] + b [f n0 (n0 - 1) - n (n - 1)] = 1 - f
  const X = points.map(([n, f]) => [f * (anchor - 1) - (n - 1), f * anchor * (anchor - 1) - n * (n - 1)]);
  const y = points.map(([, f]) => 1 - f);
  const [a, b] = nnls(X, y);
  return { a, b };
}

/** Non-negative least squares by projected coordinate descent (small problems). */
export function nnls(X: number[][], y: number[]): number[] {
  const m = X[0]?.length ?? 0;
  const x = Array.from({ length: m }, () => 0);
  const col = (j: number) => X.map((r) => r[j]);
  const norms = Array.from({ length: m }, (_, j) => col(j).reduce((a, v) => a + v * v, 0));
  for (let it = 0; it < 500; it++) {
    let moved = 0;
    for (let j = 0; j < m; j++) {
      if (norms[j] < 1e-12) continue;
      const r = X.map((row, i) => y[i] - row.reduce((a, v, k) => a + v * x[k], 0) + row[j] * x[j]);
      const nx = Math.max(0, X.reduce((a, row, i) => a + row[j] * r[i], 0) / norms[j]);
      moved = Math.max(moved, Math.abs(nx - x[j]));
      x[j] = nx;
    }
    if (moved < 1e-10) break;
  }
  return x;
}

export interface RecordedRun {
  dir: string;
  plan: RecordedPlan;
  result: RunResult;
}

/** The flags the bench ran each run with, from its directory name (src/cli.ts, bench and calibrate). */
export function learnFlags(dir: string, strategy: string) {
  if (dir.includes('-calibrate-k')) return { learn: true, learnAloneShare: false };
  if (dir.includes('-calibrate') || dir.includes('-learn')) return { learn: true };
  if (dir.includes('-rep') && strategy === 'sequential') return { learn: false, learnAlone: true };
  return { learn: false };
}

/** A bench's history rebuilt from its recorded runs (see the top of the file). */
export function relearn(h: History, runs: RecordedRun[], config: Config, root: string) {
  const prior = (suite: string) => adapterFor(config.suites.find((s) => s.name === suite)!, root).perUnitOverheadPriorMs;
  if (h instanceof ModelHistory) {
    const services = new Map(config.suites.map((s) => [s.name, new Set(s.services ?? [])]));
    h.partners = (suite) => config.suites.filter((s) => s.name !== suite && [...(services.get(s.name) ?? [])].some((x) => services.get(suite)!.has(x))).map((s) => s.name);
  }
  for (const r of [...runs].sort((a, b) => a.dir.localeCompare(b.dir))) {
    const flags = learnFlags(r.dir, r.plan.strategy);
    if (!flags.learn && !flags.learnAlone) continue;
    const result = structuredClone(r.result);
    if (flags.learn) for (const s of result.services) h.observeService(s.name, s.readyMs - s.startMs, s.cold);
    learnFromRun({ config, history: h, variant: (s) => s, perUnitPrior: prior, ...flags }, result.batches, result.cpuSamples ?? [], result.epochMs ?? 0);
  }
  return h;
}

export function loadRuns(dir: string, names: string[]): RecordedRun[] {
  return names.map((d) => ({ dir: d, plan: JSON.parse(readFileSync(join(dir, d, 'plan.json'), 'utf8')), result: JSON.parse(readFileSync(join(dir, d, 'result.json'), 'utf8')) }));
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

export interface Spreads {
  unit: (id: string) => number;
  suite: (suite: string) => number;
  overhead: (suite: string) => number;
}

/**
 * Makespans of a recorded plan replayed with sampled durations: each unit's time times a
 * mean-preserving log-normal factor (its own sigma), times one factor per suite per sample (a run's
 * units of a suite go slow or fast together), each start-up times its own.
 */
export function monteCarlo(ctx: PlanContext, plan: RecordedPlan, sp: Spreads, n = 200, seed = 1): number[] {
  const r = rng(seed);
  const factor = (s: number) => Math.exp(s * gauss(r) - (s * s) / 2);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const fu = new Map<string, number>();
    const fs = new Map(ctx.config.suites.map((s) => [s.name, factor(sp.suite(s.name))]));
    const fo = new Map(ctx.config.suites.map((s) => [s.name, factor(sp.overhead(s.name))]));
    const est: Estimates = {
      ...ctx.est,
      unitMs: (u, k) => {
        const id = unitId(u);
        if (!fu.has(id)) fu.set(id, factor(sp.unit(id)));
        return ctx.est.unitMs(u, k) * fu.get(id)! * fs.get(u.suite)!;
      },
      overheadMs: (s) => ctx.est.overheadMs(s) * fo.get(s)!,
    };
    out.push(replay({ ...ctx, est }, plan).makespanMs);
  }
  return out.sort((a, b) => a - b);
}

export const quantile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];
