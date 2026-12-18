// Helpers shared by the example scenarios. Nothing here runs a test runner:
// every number comes from the planner's model (src/planner.ts) or from the
// small simulators in these files, with durations that the scenario assumes.

import type { Config, Estimates, SuiteSpec, Unit } from '../src/model.ts';
import { unitId } from '../src/model.ts';
import type { PlanContext } from '../src/planner.ts';
import { planOptimized, planParallel, planSequential } from '../src/planner.ts';

/** Deterministic PRNG (mulberry32), so every run of an example prints the same table. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal by Box-Muller. */
export const normal = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

/** Heavy-tailed durations in ms: lognormal with the given median and sigma, shuffled by the seed. */
export function lognormal(n: number, medianMs: number, sigma: number, seed: number): number[] {
  const r = rng(seed);
  return Array.from({ length: n }, () => Math.round(medianMs * Math.exp(sigma * normal(r))));
}

export const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
export const s = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
export const pct = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(0)}%`;

/**
 * The planner ignores the adapter; scenarios only describe durations and constraints.
 * cpuWeight: cores a busy worker uses (default 1).
 */
export type SuiteDef = Omit<SuiteSpec, 'adapter' | 'cwd'> & { units: number[]; overheadMs: number; cpuWeight?: number };

/**
 * Which demand model the examples use: 'busy' (a batch asks for its average busy
 * workers x w, the model the bench of 2026-12-08 validated) or 'workers' (k cores,
 * the model the first version of these tables used). PROCTOR_EXAMPLE_DEMAND=workers
 * reproduces the old tables.
 */
export const demandModel = (process.env.PROCTOR_EXAMPLE_DEMAND ?? 'busy') as 'busy' | 'workers';

export function context(cores: number, suites: SuiteDef[], services: Record<string, number> = {}, resources: Config['resources'] = []): PlanContext {
  const config: Config = {
    cores,
    services: Object.keys(services).map((name) => ({ name, kind: 'command' })),
    resources,
    suites: suites.map(({ units: _u, overheadMs: _o, cpuWeight: _w, ...rest }) => ({ ...rest, adapter: 'vitest', cwd: '.' })),
  };
  const units = new Map<string, Unit[]>();
  const ms = new Map<string, number>();
  for (const d of suites) {
    units.set(d.name, d.units.map((x, i) => {
      const u = { suite: d.name, path: `${d.name}/${String(i).padStart(3, '0')}` };
      ms.set(unitId(u), x);
      return u;
    }));
  }
  const overhead = Object.fromEntries(suites.map((d) => [d.name, d.overheadMs]));
  const weights = Object.fromEntries(suites.map((d) => [d.name, d.cpuWeight ?? 1]));
  const est: Estimates = {
    unitMs: (u) => ms.get(unitId(u))!,
    overheadMs: (x) => overhead[x] ?? 0,
    serviceStartMs: (x) => services[x] ?? 0,
    cpuWeight: (x) => weights[x] ?? 1,
  };
  return { config, units, est, demand: demandModel };
}

export interface Compared {
  sequential: number;
  parallel: number;
  rigid: number;
  searched: number;
  lb: number;
  binding: string;
  shapes: string;
  admit: string;
}

/** The four strategies of docs/results.md §1, on the model only. */
export function compare(ctx: PlanContext): Compared {
  const seq = planSequential(ctx);
  const par = planParallel(ctx);
  const rigid = planOptimized(ctx, { admitFactors: [1] });
  const searched = planOptimized(ctx, { admitFactors: [1, 1.5, 2, Infinity] });
  const lb = searched.lowerBound;
  return {
    sequential: seq.estMakespanMs,
    parallel: par.estMakespanMs,
    rigid: rigid.estMakespanMs,
    searched: searched.estMakespanMs,
    lb: lb.ms,
    binding: lb.binding === 'area' ? 'area' : lb.binding === 'resource' ? `resource (${lb.resource})` : `longest suite (${lb.longestSuite})`,
    shapes: Object.entries(searched.search.shapes).map(([k, v]) => `${k} ${v.m}x${v.k}`).join(', '),
    admit: Number.isFinite(searched.search.admitFactor) ? `${searched.search.admitFactor}C` : '∞',
  };
}

export function compareTable(rows: [string, Compared][]): string {
  const out = [
    '| case | sequential | all at once | optimized (rigid) | optimized (admit searched) | lower bound | binding | shapes, admit |',
    '|---|---:|---:|---:|---:|---:|---|---|',
  ];
  for (const [label, c] of rows) {
    out.push(`| ${label} | ${s(c.sequential)} | ${s(c.parallel)} | ${s(c.rigid)} | **${s(c.searched)}** | ${s(c.lb)} | ${c.binding} | ${c.shapes}; ${c.admit} |`);
  }
  return out.join('\n');
}

/** Greedy list scheduling in the given order on k identical workers. Returns the makespan. */
export function listMakespan(durations: number[], k: number): number {
  const loads = Array.from({ length: Math.max(1, k) }, () => 0);
  for (const d of durations) {
    let i = 0;
    for (let j = 1; j < loads.length; j++) if (loads[j] < loads[i]) i = j;
    loads[i] += d;
  }
  return Math.max(...loads);
}
