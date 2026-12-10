// Replaying recorded runs with a model (stage 1 of the solver survey).
//
// probes/resimulate.ts re-plans a run: it rebuilds the batches from the shapes with the current
// history (another split of the units, other demands) and lets the simulator pick the order. That
// is not what the executor did: it took the plan's batches as recorded, in the plan's order, and
// admitted each when the plan's demands fitted under the cap. A run planned with the first model
// (a batch asks for k cores) could not be re-simulated at all, because the current model's demands
// would admit other batches. A replay keeps the recorded decisions (the batches with their units,
// the queue order, the admission costs the executor counted, the cap, sequential or all at once)
// and takes only the durations and the CPU the batches use from the model, so the error it leaves
// is the model's alone.

import type { BatchRun, RunResult } from './executor.ts';
import type { GraphResult } from './graph.ts';
import { simulateGraph } from './graph.ts';
import type { Batch, Config, Plan, Unit } from './model.ts';
import { coresOf } from './model.ts';
import type { PlanContext } from './planner.ts';
import { batchOf, planGraph, planRates } from './planner.ts';

/** What plan.json holds: the plan, with the search for optimized plans. */
export type RecordedPlan = Plan & { search?: { shapes: Record<string, { m: number; k: number }>; priority: string; admitFactor: number } };

/** The recorded plan's batches with the model's durations and demands; admission as recorded. */
export function replayGraph(ctx: PlanContext, plan: RecordedPlan) {
  const recorded = new Map(plan.batches.map((b) => [b.id, b]));
  const batches: Batch[] = plan.batches.map((b) => batchOf(ctx, ctx.config.suites.find((s) => s.name === b.suite)!, b.units, b.workers, b.id));
  const graph = planGraph(ctx, batches, { order: 'given', chain: plan.strategy === 'sequential', admitCost: (b) => coresOf(recorded.get(b.id)!) });
  const cap = plan.strategy === 'optimized' ? plan.admitCores : Infinity;
  return { graph, batches, cap };
}

export function replay(ctx: PlanContext, plan: RecordedPlan): GraphResult & { batches: Batch[] } {
  const { graph, batches, cap } = replayGraph(ctx, plan);
  return { ...simulateGraph(graph, { rates: planRates(ctx), admitCap: () => cap }), batches };
}

/** The units every batch of these plans ran, by suite (the units a bench saw). */
export function unitsOfPlans(plans: { batches: { suite: string; units: Unit[] }[] }[]): Map<string, Unit[]> {
  const units = new Map<string, Unit[]>();
  for (const p of plans)
    for (const b of p.batches) {
      const have = new Set((units.get(b.suite) ?? []).map((u) => u.path));
      units.set(b.suite, [...(units.get(b.suite) ?? []), ...b.units.filter((u) => !have.has(u.path))]);
    }
  return units;
}

/** Order in which the batches started, recorded and replayed: how many pairs are swapped (Kendall distance). */
export function swappedPairs(actual: BatchRun[], r: GraphResult): number {
  const ids = actual.map((b) => b.batch.id);
  const at = new Map(actual.map((b) => [b.batch.id, b.startMs]));
  const st = new Map(ids.map((id) => [id, r.timings.get(id)!.startMs]));
  let n = 0;
  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++) {
      const a = at.get(ids[i])! - at.get(ids[j])!;
      const s = st.get(ids[i])! - st.get(ids[j])!;
      // starts within 50 ms of each other count as the same moment (the executor starts a batch a few ms after the event)
      if (Math.abs(a) > 50 && Math.abs(s) > 50 && Math.sign(a) !== Math.sign(s)) n++;
    }
  return n;
}

/** A label for a recorded plan: the strategy, or the optimized plan's shapes, priority and cap (and the model it was planned with). */
export function planLabel(config: Config, plan: RecordedPlan): string {
  const s = plan.search;
  if (!s) return plan.strategy;
  const first = plan.batches.every((b) => b.cores === undefined || Math.abs(b.cores - b.workers) < 1e-9);
  return `${first ? 'first model: ' : ''}${config.suites.map((x) => `${x.name} ${s.shapes[x.name].m}x${s.shapes[x.name].k}`).join(', ')}; ${s.priority}, ${Number.isFinite(s.admitFactor) ? `${s.admitFactor}C` : 'unbounded'}`;
}

export type { RunResult };
