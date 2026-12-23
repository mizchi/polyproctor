// A wider search for the optimized plan (stage 3 of the solver survey). planOptimized in
// src/planner.ts starts every suite at one batch of k_max workers, descends coordinate by
// coordinate over the shapes, and orders the batches by one of three rules. This adds:
//
//  - starting points for the shapes from Perotin & Sun's allotment rule (ACM TOPC 2024): per suite,
//    the fastest shape among those whose area (core-ms) is at most alpha times the smallest, with at
//    most ceil(mu C) workers in all; mu 0.22-0.38 are their constants for the Amdahl and roofline
//    models. All k = 1 (the first model's plan in the bench of 11) is one of them for small mu.
//    Each starting point is followed by the same coordinate descent, and the best of them is kept;
//  - the remaining longest path as a priority (HEFT's upward rank: a node's estimate plus the
//    largest rank of what follows it; with only services before the batches it is LPT with ties
//    broken by area), next to the three rules;
//  - orders from a serial schedule-generation scheme with forward-backward improvement
//    (justification, Valls et al. 2005): batches as rigid jobs of their admission cost, placed one
//    by one at the earliest time they fit, right-justified, then left-justified again; the order of
//    the starts is a priority list for the executor's list scheduling;
//  - random keys around the rank (multi-start), and moves of single batches to other places in the
//    order (insertion), for the best shapes found.
//
// Every candidate is scored by the simulator (or a score passed in: the Monte Carlo of
// src/costmodel.ts): makespan, then core-time. The plan keeps its order explicitly (priority
// 'given'), which the executor follows as it follows any plan's order.

import type { Batch, Plan } from './model.ts';
import { coresOf } from './model.ts';
import type { PlanContext, Shape } from './planner.ts';
import { lowerBound, makeBatches, makespan, maxWorkers, orderWithinBatches, planGraph, planRates, releaseMs, scheduleOf, shapesFor } from './planner.ts';
import { simulateGraph } from './graph.ts';

export interface Score {
  ms: number;
  area: number;
}

/** The plan's order as given, under an admission cap: what the executor would do with these estimates. */
export type Scorer = (ctx: PlanContext, ordered: Batch[], admit: number) => Score;

export const simulatedScore: Scorer = (ctx, ordered, admit) => {
  const s = scheduleOf(ordered, simulateGraph(planGraph(ctx, ordered, { order: 'given' }), { rates: planRates(ctx), admitCap: () => admit }));
  return { ms: makespan(s), area: s.reduce((a, x) => a + (x.endMs - x.startMs) * coresOf(x.batch), 0) };
};

export interface SearchOptions {
  admitFactors?: number[];
  fixed?: Record<string, Shape>;
  /** most candidate evaluations (default 20000) */
  budget?: number;
  seed?: number;
  score?: Scorer;
  /** generators to use (default all): for measuring what each adds */
  generators?: Generator[];
  /**
   * keep the descent's plan unless another is better by more than this share of its makespan
   * (default 0.05, the mean error of the model on the planned runs it replays, docs/results.md §12). Inside
   * the model's error, the plan the other generators find is the one the model's errors favour
   * (the optimizer's curse): on this machine, an order 0.4% better on the model ran 6% slower,
   * and a plan 3.6% better ran 7% slower. 0 takes the best plan whatever its margin.
   */
  margin?: number;
}

export type Generator = 'descent' | 'perotin-sun' | 'rank' | 'sgs-fbi' | 'random-keys' | 'insertion';
const ALL: Generator[] = ['descent', 'perotin-sun', 'rank', 'sgs-fbi', 'random-keys', 'insertion'];

export interface SearchResult {
  shapes: Record<string, Shape>;
  priority: 'given';
  admitFactor: number;
  evaluations: number;
  /** which generator found the plan, and the best score each one reached */
  generator: string;
  best: Record<string, number>;
  /** the descent's plan was kept: the best other plan, within the margin */
  kept?: { otherMs: number; otherGenerator: string; margin: number };
}

const better = (a: Score, b: Score) => a.ms < b.ms - 0.5 || (Math.abs(a.ms - b.ms) <= 0.5 && a.area < b.area - 0.5);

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

/** Perotin & Sun's allotment per suite: the fastest shape with area <= alpha x the least, within ceil(mu C) workers. */
export function perotinSun(ctx: PlanContext, mu: number, alpha: number): Record<string, Shape> {
  const out: Record<string, Shape> = {};
  const cap = Math.max(1, Math.ceil(mu * ctx.config.cores));
  for (const s of ctx.config.suites) {
    if (!(ctx.units.get(s.name)?.length)) continue;
    const scored = shapesFor(ctx, s).map((sh) => {
      const bs = makeBatches(ctx, s, sh);
      return { sh, t: Math.max(...bs.map((b) => b.estMs)), a: bs.reduce((x, b) => x + b.estMs * coresOf(b), 0) };
    });
    const aMin = Math.min(...scored.map((x) => x.a));
    const ok = scored.filter((x) => x.sh.m * x.sh.k <= cap && x.a <= alpha * aMin + 1e-9);
    const pick = (ok.length ? ok : scored.filter((x) => x.a === aMin)).reduce((m, x) => (x.t < m.t - 1e-9 || (Math.abs(x.t - m.t) <= 1e-9 && x.a < m.a) ? x : m));
    out[s.name] = pick.sh;
  }
  return out;
}

/** Upward rank (remaining longest path) on the plan's graph, ties by area, then by release. */
export function rankOrder(ctx: PlanContext, batches: Batch[]): Batch[] {
  const g = planGraph(ctx, batches);
  const succ = new Map<string, string[]>();
  for (const e of g.edges) if (e.kind === 'finish-start') (succ.get(e.from) ?? succ.set(e.from, []).get(e.from)!).push(e.to);
  const est = new Map(batches.map((b) => [b.id, b.estMs]));
  const rank = new Map<string, number>();
  const up = (id: string): number => rank.get(id) ?? (rank.set(id, (est.get(id) ?? 0) + Math.max(0, ...(succ.get(id) ?? []).map(up))), rank.get(id)!);
  const release = (b: Batch) => releaseMs(ctx, ctx.config.suites.find((s) => s.name === b.suite)!);
  return [...batches].sort((a, b) => up(b.id) - up(a.id) || b.estMs * coresOf(b) - a.estMs * coresOf(a) || release(a) - release(b));
}

const RULES: Record<'lpt' | 'area' | 'release', (ctx: PlanContext, b: Batch) => number> = {
  lpt: (_, b) => b.estMs,
  area: (_, b) => b.estMs * coresOf(b),
  release: (ctx, b) => releaseMs(ctx, ctx.config.suites.find((s) => s.name === b.suite)!) + b.estMs,
};
const byRule = (ctx: PlanContext, batches: Batch[], rule: keyof typeof RULES) => [...batches].sort((a, b) => RULES[rule](ctx, b) - RULES[rule](ctx, a));

/**
 * Serial SGS: each batch in list order at the earliest time from its release at which its admission
 * cost (and its pools) fit under the cap for its whole estimate; a batch asking for more than the
 * cap waits until nothing else runs. Returns start times.
 */
export function serialSgs(ctx: PlanContext, list: Batch[], cap: number, release: (b: Batch) => number): Map<string, number> {
  const placed: { b: Batch; s: number; e: number }[] = [];
  const caps = new Map((ctx.config.resources ?? []).map((r) => [r.name, r.capacity]));
  const pools = (b: Batch) => Object.entries(ctx.config.suites.find((s) => s.name === b.suite)!.resources ?? {}).map(([r, m]) => [r, m === 'per-worker' ? b.workers : 1] as const);
  const fits = (b: Batch, s: number) => {
    const e = s + b.estMs;
    const over = placed.filter((p) => p.s < e - 1e-9 && p.e > s + 1e-9);
    // usage only changes at starts: check at s and at every start inside [s, e)
    const points = [s, ...over.map((p) => p.s).filter((t) => t > s)];
    return points.every((t) => {
      const here = over.filter((p) => p.s <= t + 1e-9 && p.e > t + 1e-9);
      const used = here.reduce((a, p) => a + coresOf(p.b), 0);
      if (!(used + coresOf(b) <= cap + 1e-9 || here.length === 0)) return false;
      return pools(b).every(([r, n]) => {
        const u = here.reduce((a, p) => a + (pools(p.b).find(([x]) => x === r)?.[1] ?? 0), 0);
        return u + n <= (caps.get(r) ?? Infinity) || u === 0;
      });
    });
  };
  for (const b of list) {
    const r = release(b);
    const candidates = [r, ...placed.map((p) => p.e).filter((t) => t > r)].sort((x, y) => x - y);
    const s = candidates.find((t) => fits(b, t)) ?? Math.max(r, ...placed.map((p) => p.e));
    placed.push({ b, s, e: s + b.estMs });
  }
  return new Map(placed.map((p) => [p.b.id, p.s]));
}

/** Forward-backward improvement: right-justify in the order of the ends, left-justify in the order of the starts, while the rigid makespan shrinks. */
export function fbiOrder(ctx: PlanContext, list: Batch[], cap: number): Batch[] {
  const release = (b: Batch) => releaseMs(ctx, ctx.config.suites.find((s) => s.name === b.suite)!);
  let starts = serialSgs(ctx, list, cap, release);
  const span = (st: Map<string, number>) => Math.max(...list.map((b) => st.get(b.id)! + b.estMs));
  let best = span(starts);
  for (let it = 0; it < 5; it++) {
    // backward: time reversed, the latest end first; releases do not bind going backward
    const byEnd = [...list].sort((a, b) => starts.get(b.id)! + b.estMs - (starts.get(a.id)! + a.estMs));
    const back = serialSgs(ctx, byEnd, cap, () => 0);
    const T = span(back);
    const right = new Map(list.map((b) => [b.id, T - back.get(b.id)! - b.estMs]));
    const byStart = [...list].sort((a, b) => right.get(a.id)! - right.get(b.id)!);
    const fwd = serialSgs(ctx, byStart, cap, release);
    const ms = span(fwd);
    if (ms >= best - 0.5) break;
    best = ms;
    starts = fwd;
  }
  return [...list].sort((a, b) => starts.get(a.id)! - starts.get(b.id)!);
}

export function planSearch(ctx: PlanContext, opts: SearchOptions = {}): Plan & { search: SearchResult } {
  const gens = new Set(opts.generators ?? ALL);
  const score = opts.score ?? simulatedScore;
  const budget = opts.budget ?? 20000;
  const admitFactors = opts.admitFactors ?? [1];
  const random = rng(opts.seed ?? 1);
  const suites = ctx.config.suites.filter((s) => (ctx.units.get(s.name)?.length ?? 0) > 0);
  const fixed = opts.fixed ?? {};
  let evaluations = 0;
  const bestBy: Record<string, number> = {};
  type Cand = Score & { order: Batch[]; admitFactor: number; shapes: Record<string, Shape>; generator: string };
  let best: Cand | undefined;
  const consider = (shapes: Record<string, Shape>, order: Batch[], generator: string): Cand => {
    let local: Cand | undefined;
    for (const f of admitFactors) {
      evaluations++;
      const c = { ...score(ctx, order, ctx.config.cores * f), order, admitFactor: f, shapes, generator };
      if (!local || better(c, local)) local = c;
    }
    bestBy[generator] = Math.min(bestBy[generator] ?? Infinity, local!.ms);
    if (!best || better(local!, best)) best = local;
    return local!;
  };
  const batchesOf = (shapes: Record<string, Shape>) => suites.flatMap((s) => makeBatches(ctx, s, shapes[s.name]));
  // a shape assignment scored by the cheap orders: the three rules, and the rank
  const quick = (shapes: Record<string, Shape>, generator: string) => {
    const bs = batchesOf(shapes);
    let local: Cand | undefined;
    const orders: [string, Batch[]][] = [['lpt', byRule(ctx, bs, 'lpt')], ['area', byRule(ctx, bs, 'area')], ['release', byRule(ctx, bs, 'release')]];
    if (gens.has('rank')) orders.push(['rank', rankOrder(ctx, bs)]);
    for (const [rule, o] of orders) {
      const c = consider(shapes, o, rule === 'rank' ? 'rank' : generator);
      if (!local || better(c, local)) local = c;
    }
    return local!;
  };
  const descend = (start: Record<string, Shape>, generator: string) => {
    const shapes = { ...start, ...fixed };
    let current = quick(shapes, generator);
    for (let iter = 0; iter < 50 && evaluations < budget; iter++) {
      let improved = false;
      for (const s of suites) {
        if (fixed[s.name]) continue;
        for (const sh of shapesFor(ctx, s)) {
          const trial = { ...shapes, [s.name]: sh };
          const c = quick(trial, generator);
          if (better(c, current)) {
            current = c;
            shapes[s.name] = sh;
            improved = true;
          }
        }
      }
      if (!improved) break;
    }
    return current;
  };

  // 1. shapes: the old starting point, then Perotin-Sun's
  const starts: [string, Record<string, Shape>][] = [];
  if (gens.has('descent')) starts.push(['descent', Object.fromEntries(suites.map((s) => [s.name, { m: 1, k: maxWorkers(ctx, s) }]))]);
  if (gens.has('perotin-sun'))
    for (const mu of [0.22, 0.382, 0.5]) for (const alpha of [1.25, 1.5, 2]) starts.push(['perotin-sun', perotinSun(ctx, mu, alpha)]);
  const seen = new Set<string>();
  const finals: Cand[] = [];
  for (const [g, st] of starts) {
    const key = JSON.stringify(st);
    if (seen.has(key)) continue;
    seen.add(key);
    finals.push(descend(st, g));
  }
  const incumbent = gens.has('descent') ? finals[0] : undefined;
  // 2. orders, for the few best shape assignments
  const distinct = [...new Map(finals.sort((a, b) => a.ms - b.ms).map((c) => [JSON.stringify(c.shapes), c])).values()].slice(0, 3);
  for (const top of distinct) {
    const bs = batchesOf(top.shapes);
    if (gens.has('sgs-fbi'))
      for (const f of admitFactors) for (const o of [rankOrder(ctx, bs), byRule(ctx, bs, 'lpt'), byRule(ctx, bs, 'area'), byRule(ctx, bs, 'release')]) consider(top.shapes, fbiOrder(ctx, o, Number.isFinite(f) ? ctx.config.cores * f : 1e9), 'sgs-fbi');
    if (gens.has('random-keys')) {
      const base = rankOrder(ctx, bs);
      const pos = new Map(base.map((b, i) => [b.id, base.length - i]));
      for (let i = 0; i < 60 && evaluations < budget; i++) {
        const key = new Map(base.map((b) => [b.id, pos.get(b.id)! * Math.exp(0.4 * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random()))]));
        consider(top.shapes, [...base].sort((a, b) => key.get(b.id)! - key.get(a.id)!), 'random-keys');
      }
    }
  }
  if (gens.has('insertion') && best) {
    // move single batches of the best order to other places while it improves
    for (let round = 0; round < 3 && evaluations < budget; round++) {
      const start: Cand = best;
      const o = start.order;
      for (let i = 0; i < o.length && evaluations < budget; i++)
        for (let j = 0; j < o.length && evaluations < budget; j++) {
          if (i === j) continue;
          const trial = [...o];
          const [x] = trial.splice(i, 1);
          trial.splice(j, 0, x);
          consider(start.shapes, trial, 'insertion');
        }
      if (best === start) break;
    }
  }
  const margin = opts.margin ?? 0.05;
  let b = best!;
  let kept: SearchResult['kept'];
  if (incumbent && b !== incumbent && b.ms > incumbent.ms * (1 - margin)) {
    kept = { otherMs: b.ms, otherGenerator: b.generator, margin };
    b = incumbent;
  }
  const order = orderWithinBatches(ctx, b.order);
  const schedule = scheduleOf(order, simulateGraph(planGraph(ctx, order, { order: 'given' }), { rates: planRates(ctx), admitCap: () => ctx.config.cores * b.admitFactor }));
  return {
    strategy: 'optimized',
    cores: ctx.config.cores,
    admitCores: ctx.config.cores * b.admitFactor,
    batches: order,
    schedule,
    estMakespanMs: order === b.order ? b.ms : score(ctx, order, ctx.config.cores * b.admitFactor).ms,
    lowerBound: lowerBound(ctx),
    search: { shapes: b.shapes, priority: 'given', admitFactor: b.admitFactor, evaluations, generator: b.generator, best: bestBy, ...(kept ? { kept } : {}) },
  };
}
