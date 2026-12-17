// A task graph that does not know about suites or runners (stage 1 of the solver survey,
// reports/多言語テスト 依存グラフ solver 調査.md). The planner's model (src/planner.ts) is one
// special case: a service is a node whose start-up ends in a "ready" event, a batch is a node that
// waits for it (ready-start) and keeps it alive (contains), a resource of the config is a counting
// pool, and the planner's speeds (f(n), c(S, T), the rate alone) are a rate model plugged into the
// simulator (planRates). fromPlan builds that case; simulate in src/planner.ts goes through it.
//
// Nodes: action (build, codegen), service (a browser, a dev server), batch (one runner invocation),
// setup / teardown (a shared fixture). Edges: finish-start, ready-start (a service's ready event,
// or the end of any other node), contains (the source lives until the target ends), after (an order
// dependency between units of one process) and not-before (allowed when a cleaner runs between).
// The simulator enforces the first three, and after as a finish-start; that the two of an after
// share a process, and not-before, are about the order inside one process and are checked by
// validate against the order the runner will use. Resources: CPU (soft: processor sharing, the rate model
// decides the speeds), counting pools (an API rate limit, browser slots), read/write mutexes (a
// database, a port), tokens (one device id each), colocation (same process), capabilities of the
// machine, and a budget that is spent, not returned.
//
// Every admission is recorded with what held the node back until then (Decision): the constraint
// that cleared last and the nodes whose end cleared it. That is what a run's critical path is made
// of (src/diagnose.ts), and it lets a recorded run be replayed with other durations.

export type NodeKind = 'action' | 'service' | 'batch' | 'setup' | 'teardown';
export type EdgeKind = 'finish-start' | 'ready-start' | 'contains' | 'after' | 'not-before';
/** where a node's estimate, an edge or a constraint comes from */
export type Provenance = 'declared' | 'learned';

export interface GraphNode {
  id: string;
  kind: NodeKind;
  /** what rate models group by (the suite of a batch) */
  group?: string;
  /** time at full speed; for a service, its start-up */
  workMs: number;
  /** the part of workMs the unit-level slowdowns of a rate model leave alone (a runner's start-up) */
  fixedMs?: number;
  /** cores it keeps busy at full speed (on average, with a profile). A node with 0 does not use the CPU and is never slowed */
  cpu: number;
  /**
   * the cores it keeps busy as its work goes on: from atMs (ms of workMs done) on, cpu, in order of
   * atMs, the first at 0. Rate models that read cpuNow see the steps; admission still counts cpu
   */
  profile?: { atMs: number; cpu: number }[];
  /** what the admission controller counts for it (default: cpu). The executor counts the plan's demand, the machine sees the real one */
  admitCost?: number;
  /** workers, for rate models that count them */
  workers?: number;
  /** counting pools it holds while it runs: pool -> amount */
  pools?: Record<string, number>;
  mutex?: { resource: string; mode: 'read' | 'write' }[];
  /** distinct tokens it holds from each named set (one emulator id each) */
  tokens?: Record<string, number>;
  /** nodes with the same group run in the same process (validate) */
  colocate?: string;
  /** capabilities its machine must have */
  requires?: string[];
  /** the machine it runs on (default: the first) */
  machine?: string;
  /** higher first; ties keep the order of graph.nodes */
  priority?: number;
  provenance?: Provenance;
}

export interface GraphEdge {
  kind: EdgeKind;
  from: string;
  to: string;
  /** finish-start / ready-start: the target starts at least this long after the event */
  lagMs?: number;
  provenance?: Provenance;
  /** for learned edges: how sure (0..1) */
  confidence?: number;
  /** not-before: nodes any of which, run between the two, makes the order safe */
  cleaners?: string[];
}

export interface Machine {
  id: string;
  cores: number;
  /** when it can start work: the queue wait plus set-up of a CI runner */
  readyAtMs?: number;
  /** spent per ms it is held, from readyAt to its last node's end */
  costPerMs?: number;
  /** billing granularity: the held time is rounded up to this (GitHub bills by the minute) */
  billingQuantumMs?: number;
  caps?: string[];
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  machines: Machine[];
  /** capacity of each counting pool */
  pools?: Record<string, number>;
  /** ids of each token set */
  tokens?: Record<string, string[]>;
  /** most the machines may cost in all */
  budget?: number;
}

export interface RunningNode {
  node: GraphNode;
  startMs: number;
  /** work left, in ms at full speed */
  leftMs: number;
}

/** Speeds of the nodes running on one machine (1 = full speed). */
export interface RateModel {
  speeds(running: RunningNode[], machine: Machine): number[];
}

const EPS = 1e-6;

/** The cores a running node keeps busy now: the step of its profile at the work it has done, else its cpu. */
export function cpuNow(r: RunningNode): number {
  const p = r.node.profile;
  if (!p?.length) return r.node.cpu;
  const done = r.node.workMs - r.leftMs;
  let c = p[0].cpu;
  for (const s of p) {
    if (s.atMs > done + EPS) break;
    c = s.cpu;
  }
  return c;
}

/** Work left (ms at full speed) until a running node's next profile step; Infinity without one. */
function toNextStep(r: RunningNode): number {
  const done = r.node.workMs - r.leftMs;
  for (const s of r.node.profile ?? []) if (s.atMs > done + EPS && s.atMs < r.node.workMs - EPS) return s.atMs - done;
  return Infinity;
}

/** Processor sharing: when the nodes ask for more cores than there are, each gets C / demand. */
export const processorSharing: RateModel = {
  speeds(running, machine) {
    const demand = running.reduce((a, r) => a + cpuNow(r), 0);
    const rate = demand <= machine.cores ? 1 : machine.cores / demand;
    return running.map((r) => (r.node.cpu === 0 ? 1 : rate));
  },
};

export interface WaitReason {
  kind: 'edge' | 'admission' | 'pool' | 'mutex' | 'token' | 'machine';
  /** the pool, mutex or token set */
  resource?: string;
}

export interface Decision {
  t: number;
  node: string;
  machine: string;
  /** the constraint that held it back last, undefined if it started as soon as it was looked at */
  waitedFor?: WaitReason;
  /** the nodes whose end (or ready event) at t cleared it */
  clearedBy: string[];
  /** admission cost on its machine after admitting it, and the cap */
  admitted: number;
  cap: number;
  /** the other nodes running on its machine at that moment */
  running: string[];
  /** tokens it got */
  tokens?: Record<string, string[]>;
}

export interface NodeTiming {
  id: string;
  machine: string;
  startMs: number;
  endMs: number;
  /** services: when the ready event came (= endMs of the start-up), and when it was stopped */
  readyMs?: number;
  stopMs?: number;
}

export interface GraphResult {
  timings: Map<string, NodeTiming>;
  decisions: Decision[];
  makespanMs: number;
  /** per machine: what it cost (costPerMs x held time, rounded up to the quantum) */
  cost: Record<string, number>;
  overBudget: boolean;
}

export interface SimulateOptions {
  rates?: RateModel;
  /** admission cap per machine (default: its cores). Infinity: admit everything that can start */
  admitCap?: (m: Machine) => number;
}

/**
 * Event-driven simulation: at every event, walk the pending nodes by priority and start each one
 * whose edges are satisfied and whose admission cost, pools, mutexes and tokens fit (greedy
 * backfilling, the rule the executor uses online). Running nodes progress at the speeds the rate
 * model gives them. A node that asks for more than the cap or a pool's capacity starts once nothing
 * else holds it, so that it cannot deadlock. Services skip admission: they start as soon as their
 * edges allow, their ready event is the end of their start-up, and they stop when every node they
 * contain has ended.
 */
export function simulateGraph(g: Graph, opts: SimulateOptions = {}): GraphResult {
  const rates = opts.rates ?? processorSharing;
  const machines = new Map(g.machines.map((m) => [m.id, m]));
  const defaultMachine = g.machines[0];
  if (!defaultMachine) throw new Error('graph has no machine');
  const machineOf = (n: GraphNode) => machines.get(n.machine ?? defaultMachine.id) ?? fail(`node ${n.id}: unknown machine ${n.machine}`);
  const cap = new Map(g.machines.map((m) => [m.id, opts.admitCap ? opts.admitCap(m) : m.cores]));
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  for (const e of g.edges) if (!byId.has(e.from) || !byId.has(e.to)) throw new Error(`edge ${e.from} -> ${e.to}: unknown node`);
  for (const n of g.nodes) {
    const caps = new Set(machineOf(n).caps ?? []);
    const missing = (n.requires ?? []).filter((c) => !caps.has(c));
    if (missing.length) throw new Error(`node ${n.id} needs ${missing.join(', ')}, machine ${machineOf(n).id} does not have it`);
  }
  const incoming = new Map<string, GraphEdge[]>();
  for (const e of g.edges) if (e.kind === 'finish-start' || e.kind === 'ready-start' || e.kind === 'after') (incoming.get(e.to) ?? incoming.set(e.to, []).get(e.to)!).push(e);
  const contained = new Map<string, Set<string>>();
  for (const e of g.edges) if (e.kind === 'contains') (contained.get(e.from) ?? contained.set(e.from, new Set()).get(e.from)!).add(e.to);

  const order = g.nodes.map((n, i) => ({ n, i })).sort((a, b) => (b.n.priority ?? 0) - (a.n.priority ?? 0) || a.i - b.i).map((x) => x.n);
  const pending = [...order];
  const running: RunningNode[] = [];
  const timings = new Map<string, NodeTiming>();
  const decisions: Decision[] = [];
  const readyAt = new Map<string, number>(); // ready event (services) or end (others)
  const endedAt = new Map<string, number>();
  const admitted = new Map(g.machines.map((m) => [m.id, 0]));
  const holders = new Map(g.machines.map((m) => [m.id, 0])); // running nodes that hold admission
  const poolUsed = new Map<string, number>();
  const mutexHeld = new Map<string, { readers: number; writer: boolean }>();
  const freeTokens = new Map(Object.entries(g.tokens ?? {}).map(([k, ids]) => [k, [...ids]]));
  const heldTokens = new Map<string, Record<string, string[]>>();
  const lastWait = new Map<string, WaitReason>();
  const aliveServices = new Set<string>();
  let justCleared: string[] = [];
  let t = 0;

  const eventTime = (e: GraphEdge) => {
    const at = e.kind === 'ready-start' ? readyAt.get(e.from) : endedAt.get(e.from);
    return at === undefined ? undefined : at + (e.lagMs ?? 0);
  };
  const edgesOk = (n: GraphNode) => (incoming.get(n.id) ?? []).every((e) => {
    const at = eventTime(e);
    return at !== undefined && at <= t + EPS;
  });
  const mutexOk = (n: GraphNode) => (n.mutex ?? []).every(({ resource, mode }) => {
    const h = mutexHeld.get(resource);
    return !h || (mode === 'read' ? !h.writer : !h.writer && h.readers === 0);
  });
  const tryStart = (n: GraphNode): WaitReason | undefined => {
    const m = machineOf(n);
    if ((m.readyAtMs ?? 0) > t + EPS) return { kind: 'machine' };
    if (!edgesOk(n)) return { kind: 'edge' };
    if (n.kind !== 'service') {
      const cost = n.admitCost ?? n.cpu;
      if (!(admitted.get(m.id)! + cost <= cap.get(m.id)! + 1e-9 || holders.get(m.id) === 0)) return { kind: 'admission' };
      for (const [p, amount] of Object.entries(n.pools ?? {})) {
        const used = poolUsed.get(p) ?? 0;
        if (!(used + amount <= (g.pools?.[p] ?? Infinity) || used === 0)) return { kind: 'pool', resource: p };
      }
      if (!mutexOk(n)) return { kind: 'mutex', resource: n.mutex!.find((x) => !mutexOk({ ...n, mutex: [x] }))!.resource };
      for (const [set, count] of Object.entries(n.tokens ?? {})) if ((freeTokens.get(set)?.length ?? 0) < count) return { kind: 'token', resource: set };
    }
    return undefined;
  };
  const start = (n: GraphNode) => {
    const m = machineOf(n);
    const others = running.filter((r) => machineOf(r.node).id === m.id).map((r) => r.node.id);
    running.push({ node: n, startMs: t, leftMs: n.workMs });
    timings.set(n.id, { id: n.id, machine: m.id, startMs: t, endMs: NaN });
    let got: Record<string, string[]> | undefined;
    if (n.kind !== 'service') {
      admitted.set(m.id, admitted.get(m.id)! + (n.admitCost ?? n.cpu));
      holders.set(m.id, holders.get(m.id)! + 1);
      for (const [p, amount] of Object.entries(n.pools ?? {})) poolUsed.set(p, (poolUsed.get(p) ?? 0) + amount);
      for (const { resource, mode } of n.mutex ?? []) {
        const h = mutexHeld.get(resource) ?? { readers: 0, writer: false };
        if (mode === 'read') h.readers++;
        else h.writer = true;
        mutexHeld.set(resource, h);
      }
      for (const [set, count] of Object.entries(n.tokens ?? {})) (got ??= {})[set] = freeTokens.get(set)!.splice(0, count);
      if (got) heldTokens.set(n.id, got);
    }
    const waited = lastWait.get(n.id);
    decisions.push({
      t, node: n.id, machine: m.id, waitedFor: waited, clearedBy: waited ? clearedFor(n, waited) : [],
      admitted: admitted.get(m.id)!, cap: cap.get(m.id)!, running: others, ...(got ? { tokens: got } : {}),
    });
  };
  // the nodes whose end or ready event at t let n start
  const clearedFor = (n: GraphNode, w: WaitReason) => {
    if (w.kind === 'edge') return (incoming.get(n.id) ?? []).filter((e) => Math.abs((eventTime(e) ?? -1) - t) <= 1e-3).map((e) => e.from);
    if (w.kind === 'machine') return [];
    return justCleared.filter((id) => byId.get(id)!.kind !== 'service' && machineOf(byId.get(id)!).id === machineOf(n).id);
  };
  const finish = (r: RunningNode) => {
    const n = r.node;
    const m = machineOf(n);
    const tm = timings.get(n.id)!;
    if (n.kind === 'service') {
      tm.readyMs = t;
      tm.endMs = t;
      readyAt.set(n.id, t);
      endedAt.set(n.id, t);
      aliveServices.add(n.id);
    } else {
      tm.endMs = t;
      readyAt.set(n.id, t);
      endedAt.set(n.id, t);
      admitted.set(m.id, admitted.get(m.id)! - (n.admitCost ?? n.cpu));
      holders.set(m.id, holders.get(m.id)! - 1);
      for (const [p, amount] of Object.entries(n.pools ?? {})) poolUsed.set(p, poolUsed.get(p)! - amount);
      for (const { resource, mode } of n.mutex ?? []) {
        const h = mutexHeld.get(resource)!;
        if (mode === 'read') h.readers--;
        else h.writer = false;
      }
      for (const [set, ids] of Object.entries(heldTokens.get(n.id) ?? {})) freeTokens.get(set)!.push(...ids);
    }
    justCleared.push(n.id);
  };
  const stopServices = () => {
    for (const s of aliveServices) {
      const users = contained.get(s);
      if (!users || [...users].every((u) => endedAt.has(u) && byId.get(u)!.kind !== 'service')) {
        timings.get(s)!.stopMs = users && users.size ? Math.max(...[...users].map((u) => endedAt.get(u)!)) : timings.get(s)!.readyMs;
        aliveServices.delete(s);
      }
    }
  };

  while (pending.length > 0 || running.length > 0) {
    for (let i = 0; i < pending.length; ) {
      const n = pending[i];
      const why = tryStart(n);
      if (!why) {
        pending.splice(i, 1);
        start(n);
      } else {
        lastWait.set(n.id, why);
        i++;
      }
    }
    justCleared = [];
    const speeds = new Map<RunningNode, number>();
    for (const m of g.machines) {
      const here = running.filter((r) => machineOf(r.node).id === m.id);
      if (!here.length) continue;
      rates.speeds(here, m).forEach((v, i) => speeds.set(here[i], v));
    }
    // a profile's step changes the speeds too
    const toFinish = Math.min(...running.map((r) => Math.min(r.leftMs, toNextStep(r)) / speeds.get(r)!));
    // edges with a lag, and machines that are not ready yet, release nodes at a time of their own
    const releases = pending.flatMap((n) => {
      const m = machineOf(n);
      const ts = (incoming.get(n.id) ?? []).map(eventTime);
      if (ts.some((x) => x === undefined)) return [];
      return [Math.max(m.readyAtMs ?? 0, ...(ts as number[]))];
    });
    const toRelease = Math.min(...releases.filter((x) => x > t + EPS)) - t;
    const dt = Math.min(toFinish, toRelease);
    if (!Number.isFinite(dt)) {
      if (pending.length) throw new Error(`deadlock at ${t.toFixed(0)}ms: ${pending.map((n) => `${n.id} (${lastWait.get(n.id)?.kind ?? '?'})`).join(', ')}`);
      break;
    }
    t += dt;
    for (let i = running.length - 1; i >= 0; i--) {
      const r = running[i];
      r.leftMs -= dt * speeds.get(r)!;
      if (r.leftMs <= EPS) {
        running.splice(i, 1);
        finish(r);
      }
    }
    stopServices();
  }
  stopServices();
  const makespanMs = Math.max(0, ...[...timings.values()].map((x) => Math.max(x.endMs, x.stopMs ?? 0)));
  const cost: Record<string, number> = {};
  for (const m of g.machines) {
    const ends = [...timings.values()].filter((x) => x.machine === m.id).map((x) => Math.max(x.endMs, x.stopMs ?? 0));
    if (!ends.length || !m.costPerMs) continue;
    const held = Math.max(...ends) - (m.readyAtMs ?? 0);
    const q = m.billingQuantumMs ?? 0;
    cost[m.id] = m.costPerMs * (q > 0 ? Math.ceil(held / q) * q : held);
  }
  const spent = Object.values(cost).reduce((a, b) => a + b, 0);
  return { timings, decisions, makespanMs, cost, overBudget: g.budget !== undefined && spent > g.budget + 1e-9 };
}

function fail(msg: string): never {
  throw new Error(msg);
}

/**
 * The order constraints the simulator does not enforce, against the order of nodes inside each
 * process (sequences: colocation group -> node ids in run order):
 *  - colocate: nodes of one group must all be in that group's sequence;
 *  - after(p, d): d runs in the same process as p, later;
 *  - not-before(n, d): if n runs after d in the same process, a cleaner runs between them.
 * Returns the violations as text.
 */
export function validate(g: Graph, sequences: Record<string, string[]>): string[] {
  const out: string[] = [];
  const where = new Map<string, { group: string; pos: number }>();
  for (const [group, ids] of Object.entries(sequences)) ids.forEach((id, pos) => where.set(id, { group, pos }));
  for (const n of g.nodes) if (n.colocate && where.get(n.id)?.group !== n.colocate) out.push(`${n.id} is not in process ${n.colocate}`);
  for (const e of g.edges) {
    const a = where.get(e.from);
    const b = where.get(e.to);
    if (e.kind === 'after' && (!a || !b || a.group !== b.group || a.pos >= b.pos)) out.push(`${e.to} must run after ${e.from} in the same process`);
    if (e.kind === 'not-before' && a && b && a.group === b.group && b.pos > a.pos) {
      const between = sequences[a.group].slice(a.pos + 1, b.pos);
      if (!(e.cleaners ?? []).some((c) => between.includes(c))) out.push(`${e.to} runs after ${e.from} with no cleaner between`);
    }
  }
  return out;
}

/**
 * Critical-path quantities of a DAG with fixed durations (only finish-start and ready-start edges,
 * lags included): earliest start, latest start that does not delay the end, and slack.
 */
export function cpm(nodes: { id: string; ms: number }[], edges: { from: string; to: string; lagMs?: number }[]) {
  const succ = new Map<string, { to: string; lag: number }[]>();
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  for (const e of edges) {
    (succ.get(e.from) ?? succ.set(e.from, []).get(e.from)!).push({ to: e.to, lag: e.lagMs ?? 0 });
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }
  const dur = new Map(nodes.map((n) => [n.id, n.ms]));
  const topo: string[] = [];
  const q = nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  while (q.length) {
    const id = q.shift()!;
    topo.push(id);
    for (const s of succ.get(id) ?? []) {
      indeg.set(s.to, indeg.get(s.to)! - 1);
      if (indeg.get(s.to) === 0) q.push(s.to);
    }
  }
  if (topo.length !== nodes.length) throw new Error('cycle in the graph');
  const es = new Map(nodes.map((n) => [n.id, 0]));
  for (const id of topo) for (const s of succ.get(id) ?? []) es.set(s.to, Math.max(es.get(s.to)!, es.get(id)! + dur.get(id)! + s.lag));
  const end = Math.max(0, ...nodes.map((n) => es.get(n.id)! + n.ms));
  const ls = new Map(nodes.map((n) => [n.id, end - n.ms]));
  for (const id of [...topo].reverse()) for (const s of succ.get(id) ?? []) ls.set(id, Math.min(ls.get(id)!, ls.get(s.to)! - s.lag - dur.get(id)!));
  return { endMs: end, es, ls, slack: new Map(nodes.map((n) => [n.id, ls.get(n.id)! - es.get(n.id)!])) };
}
