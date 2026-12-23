/**
 * A run's KPIs (docs/kpi.md, §85): how soon it told (the first failure, the first failure for good,
 * the end), how far that was from what the plan expected, and how well the change's predicted impact
 * (the units the change touches, src/affected.ts) matched the tests that failed for good. One JSON
 * line per run in the state's kpi.jsonl (carried from run to run with the rest of the state, the CI's
 * cache too); `ppr kpi` sums them up, and scripts/ci-kpi.mjs adds what the CI's side took (the queue,
 * the setup, the end of the job).
 */
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { unitOfCase } from './adapters.ts';
import type { RunResult } from './executor.ts';
import { type Plan, unitId } from './model.ts';
import type { TestVerdict } from './verdict.ts';

export const KPI_FILE = 'kpi.jsonl';
/** the records kept (the oldest go first) */
export const KPI_KEEP = 2000;

export interface KpiRecord {
  v: 1;
  mutation?: Plan['mutation'];
  /** when ppr started and when it ended (epoch ms) */
  startedAt: number;
  endedAt: number;
  /** where: GITHUB_EVENT_NAME (push, pull_request), else local; GITHUB_REF, GITHUB_SHA, GITHUB_RUN_ID */
  event: string;
  ref?: string;
  sha?: string;
  runId?: string;
  /** PPR_KPI_TAG: what the run was for (a bench, a mutation; the part before a `:` groups `ppr kpi`'s table) */
  tag?: string;
  order: string;
  bail: boolean;
  affected: boolean;
  /** --scope: the run kept the tests that reach the scope (src/affected.ts, scopeChoice) */
  scoped?: boolean;
  /** the units planned, and the tests that got a verdict (not skipped) */
  units: number;
  tests: number;
  /** Whole suites that reported no cases. Absent on older records and interrupted runs. */
  silentSuites?: string[];
  // ---- how soon it told
  /** ppr's start (the process's) to the run's: node, the config, discovery, the map, the plan */
  startupMs: number;
  /** from the run's start: its end, the first failure seen, the first failure for good (after its retries) */
  wallMs: number;
  firstFailureMs?: number;
  /** Time from the first observed failure to that batch's first retry, if it retried. */
  firstRetryWaitMs?: number;
  verdictMs?: number;
  // ---- what the plan expected
  estWallMs: number;
  estVerdictMs?: number;
  /** E[V | a failure]: what a failing run's verdict is compared with (estVerdictMs also counts the end of the runs that pass) */
  estFailingVerdictMs?: number;
  estEndMs?: number;
  // ---- the change's impact: predicted (the units it touches, by the map) and what failed for good
  /** undefined: no coverage map to predict from */
  predicted?: { units: string[] };
  /** suite:file > name of each test that failed for good, and their units (suite:path) */
  failed: string[];
  failedUnits: string[];
  /** of those, the ones whose unit the prediction did not name */
  escaped: string[];
  /** the place of the first unit with a test that failed for good among the planned units: 1 + those the plan starts before it (1: nothing before it; units started together share a place) */
  firstFailRank?: number;
  /** --bail stopped the run: what failed is what was known by then */
  bailed: boolean;
  /** --resume: the units that passed in an earlier run of the same code, not run (src/checkpoint.ts) */
  carried?: number;
  /** --budget: the time the run had (ms, from ppr's start), the units it left out, whether its time ran out with batches running (§98) */
  budget?: { ms: number; left: number; cut: boolean };
  /** what the CI's side took (scripts/ci-kpi.mjs): the run created, the job started (epoch ms) */
  ci?: { createdAt?: number; jobStartedAt?: number };
}

/** where the run ran (the CI's variables; PPR_KPI_TAG what it was for) */
export function kpiEnv(env: NodeJS.ProcessEnv = process.env): Pick<KpiRecord, 'event' | 'ref' | 'sha' | 'runId' | 'tag'> {
  return {
    event: env.GITHUB_EVENT_NAME || (env.CI ? 'ci' : 'local'),
    ...(env.GITHUB_REF ? { ref: env.GITHUB_REF } : {}),
    ...(env.GITHUB_SHA ? { sha: env.GITHUB_SHA } : {}),
    ...(env.GITHUB_RUN_ID ? { runId: env.GITHUB_RUN_ID } : {}),
    ...(env.PPR_KPI_TAG ? { tag: env.PPR_KPI_TAG } : {}),
  };
}

/**
 * Each planned unit with when the plan starts it: its batch's simulated start, then its wave in the
 * batch (the first k units at once, then the next k): units of batches that start together, in the
 * same wave, start together.
 */
export function plannedStarts(plan: Plan): { unit: string; at: [number, number] }[] {
  return [...plan.schedule]
    .sort((a, b) => a.startMs - b.startMs || plan.batches.indexOf(a.batch) - plan.batches.indexOf(b.batch))
    .flatMap((x) => x.batch.units.map((u, i) => ({ unit: unitId(u), at: [x.startMs, Math.floor(i / Math.max(1, x.batch.workers))] as [number, number] })));
}

/** 1 + the planned units that start before the first of these (ties share a place); undefined: none is planned */
export function firstPlace(starts: { unit: string; at: [number, number] }[], units: Set<string>): number | undefined {
  const first = starts.find((x) => units.has(x.unit));
  if (!first) return undefined;
  const before = (a: [number, number], b: [number, number]) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  return 1 + starts.filter((x) => before(x.at, first.at)).length;
}

export const testOfVerdict = (v: Pick<TestVerdict, 'suite' | 'file' | 'name'>) => `${v.suite}:${v.file ?? ''} > ${v.name.join(' > ')}`;

/**
 * One run's record. startedAt: when ppr started (performance.timeOrigin); predicted: the units the
 * change touches by the coverage map (undefined: no map), of any suite: only those the plan has count.
 */
export function kpiOfRun(o: {
  startedAt: number;
  endedAt: number;
  plan: Plan;
  result: RunResult;
  verdicts: TestVerdict[];
  predicted: string[] | undefined;
  order: string;
  bail: boolean;
  affected: boolean;
  scoped?: boolean;
  carried?: number;
  /** --budget: its time (ms) and the units it left out */
  budget?: { ms: number; left: number };
  env?: NodeJS.ProcessEnv;
}): KpiRecord {
  const starts = plannedStarts(o.plan);
  const order = starts.map((x) => x.unit);
  const planned = new Set(order);
  const predicted = o.predicted && [...new Set(o.predicted)].filter((u) => planned.has(u));
  const failedVs = o.verdicts.filter((v) => v.verdict === 'failed');
  const failed = failedVs.map(testOfVerdict);
  // a test's unit: its file when that is a unit (else as the adapters match a case to a unit)
  const paths = new Map<string, string[]>();
  for (const b of o.plan.batches) paths.set(b.suite, [...(paths.get(b.suite) ?? []), ...b.units.map((u) => u.path)]);
  const unitOfV = (v: TestVerdict) => `${v.suite}:${unitOfCase(v.file, paths.get(v.suite) ?? []) ?? v.file ?? ''}`;
  const failedUnits = new Set(failedVs.map(unitOfV));
  const named = new Set(predicted ?? []);
  // the first of them by when the plan starts it: units started together share a place
  const rank = firstPlace(starts, failedUnits);
  const first = o.result.firstFailureMs;
  const retry = first === undefined ? undefined : o.result.batches.find((b) => b.firstFailureMs === first)?.retries?.[0];
  const runAt = o.result.epochMs ?? o.endedAt - o.result.wallMs;
  return {
    v: 1,
    startedAt: Math.round(o.startedAt),
    endedAt: o.endedAt,
    ...kpiEnv(o.env),
    ...(o.plan.mutation ? { mutation: o.plan.mutation } : {}),
    order: o.order,
    bail: o.bail,
    affected: o.affected,
    ...(o.scoped ? { scoped: true } : {}),
    units: order.length,
    tests: o.verdicts.filter((v) => v.verdict !== 'skipped').length,
    startupMs: Math.max(0, Math.round(runAt - o.startedAt)),
    wallMs: Math.round(o.result.wallMs),
    ...(first !== undefined ? { firstFailureMs: Math.round(first) } : {}),
    ...(first !== undefined && retry ? { firstRetryWaitMs: Math.round(retry.startMs - first) } : {}),
    ...(o.result.verdictMs !== undefined ? { verdictMs: Math.round(o.result.verdictMs) } : {}),
    estWallMs: Math.round(o.plan.estMakespanMs),
    ...(o.plan.estVerdictMs !== undefined ? { estVerdictMs: Math.round(o.plan.estVerdictMs) } : {}),
    ...(o.plan.estFailingVerdictMs !== undefined ? { estFailingVerdictMs: Math.round(o.plan.estFailingVerdictMs) } : {}),
    ...(o.plan.estEndMs !== undefined ? { estEndMs: Math.round(o.plan.estEndMs) } : {}),
    ...(predicted ? { predicted: { units: predicted } } : {}),
    failed,
    failedUnits: [...failedUnits],
    escaped: predicted ? failedVs.filter((v) => !named.has(unitOfV(v))).map(testOfVerdict) : [],
    ...(rank !== undefined ? { firstFailRank: rank } : {}),
    bailed: !!o.result.bail,
    ...(o.carried ? { carried: o.carried } : {}),
    ...(o.budget ? { budget: { ...o.budget, cut: !!o.result.budget } } : {}),
  };
}

const sec = (ms: number | undefined) => (ms === undefined ? '-' : `${(ms / 1000).toFixed(1)}s`);

/** the run's KPIs on one line (the run's summary) */
export function kpiLine(r: KpiRecord): string {
  const parts = [`startup ${sec(r.startupMs)}`];
  if (r.firstRetryWaitMs !== undefined) parts.push(`first retry waited ${r.firstRetryWaitMs} ms`);
  if (r.failed.length) parts.push(`first failure for good ${sec(r.verdictMs)} (expected ${sec(r.estFailingVerdictMs)} when one fails)`);
  parts.push(`${r.bailed ? 'bailed' : r.budget?.cut ? 'cut at the budget' : 'ran'} ${sec(r.wallMs)} (estimated ${sec(r.estWallMs)})${r.carried ? `, resumed: ${r.carried} units passed before` : ''}${r.budget ? `, budget ${sec(r.budget.ms)}: ${r.budget.left} units left out` : ''}`);
  if (r.predicted) parts.push(`predicted ${r.predicted.units.length} of ${r.units} units`);
  if (r.failed.length) parts.push(`${r.failed.length} failed${r.predicted ? `, ${r.escaped.length} outside the prediction` : ''}, the first failing unit ${r.firstFailRank === undefined ? '-' : `#${r.firstFailRank}`} in the plan`);
  return `kpi: ${parts.join('; ')}`;
}

/** one line more (after a line a killed run tore, on a line of its own); past KPI_KEEP, the newest whole lines, written anew */
export function appendKpi(file: string, r: KpiRecord): void {
  const old = existsSync(file) ? readFileSync(file, 'utf8') : '';
  appendFileSync(file, `${old && !old.endsWith('\n') ? '\n' : ''}${JSON.stringify(r)}\n`);
  const lines = `${old}\n`.split('\n').filter((l) => l.trim());
  if (lines.length + 1 <= KPI_KEEP) return;
  const whole = [...lines.filter(parses), JSON.stringify(r)].slice(-KPI_KEEP);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${whole.join('\n')}\n`);
  renameSync(tmp, file);
}

const parses = (l: string) => {
  try {
    JSON.parse(l);
    return true;
  } catch {
    return false;
  }
};

export function readKpis(file: string): KpiRecord[] {
  if (!existsSync(file)) return [];
  const out: KpiRecord[] = [];
  for (const l of readFileSync(file, 'utf8').split('\n')) if (l.trim() && parses(l)) out.push(JSON.parse(l) as KpiRecord);
  return out;
}

/** the q-quantile, between the two nearest values (the median of two is their mean) */
export const quantile = (xs: number[], q: number) => {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const at = q * (s.length - 1);
  const lo = Math.floor(at);
  return lo + 1 < s.length ? s[lo] + (s[lo + 1] - s[lo]) * (at - lo) : s[lo];
};

export interface KpiGroup {
  key: string;
  runs: number;
  // speed (ms, median and p90)
  startup: [number | undefined, number | undefined];
  wall: [number | undefined, number | undefined];
  /** the runs that failed: the first failure for good, from the first batch's start */
  verdict: [number | undefined, number | undefined];
  /** Runs where the batch reporting the first failure retried, even if the retry passed. */
  firstRetryWait: [number | undefined, number | undefined];
  /** from the CI's run created to ppr's verdict (a failing run) or end (a passing one), where scripts/ci-kpi.mjs said when it was created */
  ciToVerdict: [number | undefined, number | undefined];
  ciToEnd: [number | undefined, number | undefined];
  /** the setup before ppr: the job's start to ppr's */
  ciSetup: [number | undefined, number | undefined];
  ciQueue: [number | undefined, number | undefined];
  // estimates: (actual - estimated) / estimated, median and median of the absolute; runs that ran to the end
  wallErr: [number | undefined, number | undefined];
  verdictErr: [number | undefined, number | undefined];
  // impact
  /** runs with a test that failed for good, and of those tests: how many the prediction named */
  failingRuns: number;
  failedTests: number;
  /** of the failed tests of the runs that predicted (a coverage map to predict from): those the prediction did not name */
  escapedTests: number;
  /** recall: failed tests in a predicted unit / failed tests, over the runs that predicted (undefined: none failed there) */
  recall?: number;
  /** precision: predicted units with a test that failed for good / predicted units, over the failing runs */
  precision?: number;
  /** the predicted units' share of the planned ones, median over the runs that predicted */
  predictedShare?: number;
  /** where the first failing unit started among the planned ones, median (1: first) */
  firstFailRank?: number;
}

const both = (xs: number[]): [number | undefined, number | undefined] => [quantile(xs, 0.5), quantile(xs, 0.9)];
const isNum = (x: number | undefined): x is number => typeof x === 'number' && Number.isFinite(x);

/** the records summed up by where they ran and how (event, order, bail) */
export function kpiGroups(rs: KpiRecord[]): KpiGroup[] {
  const groups = new Map<string, KpiRecord[]>();
  for (const r of rs) {
    const key = `${r.event}${r.tag ? ` [${r.tag.replace(/:.*/, '')}]` : ''} ${r.order}${r.bail ? '+bail' : ''}${r.affected ? '+affected' : ''}${r.scoped ? '+scoped' : ''}${r.carried ? '+resumed' : ''}${r.budget ? '+budget' : ''}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups].map(([key, g]) => {
    const failing = g.filter((r) => r.failed.length);
    const failedTests = failing.reduce((a, r) => a + r.failed.length, 0);
    const predictedFailing = failing.filter((r) => r.predicted);
    const predictedFailed = predictedFailing.reduce((a, r) => a + r.failed.length, 0);
    const escapedTests = predictedFailing.reduce((a, r) => a + r.escaped.length, 0);
    const hit = predictedFailing.reduce((a, r) => a + r.predicted!.units.filter((u) => r.failedUnits.includes(u)).length, 0);
    const predictedUnits = predictedFailing.reduce((a, r) => a + r.predicted!.units.length, 0);
    const shares = g.filter((r) => r.predicted && r.units > 0).map((r) => r.predicted!.units.length / r.units);
    const ended = g.filter((r) => !r.bailed && !r.budget?.cut);
    const ci = (r: KpiRecord, at: number) => (r.ci?.createdAt !== undefined ? at - r.ci.createdAt : undefined);
    const runAt = (r: KpiRecord) => r.startedAt + r.startupMs;
    return {
      key,
      runs: g.length,
      startup: both(g.map((r) => r.startupMs)),
      wall: both(ended.map((r) => r.wallMs)),
      verdict: both(failing.map((r) => r.verdictMs).filter(isNum)),
      firstRetryWait: both(g.map((r) => r.firstRetryWaitMs).filter(isNum)),
      ciToVerdict: both(failing.map((r) => (r.verdictMs !== undefined ? ci(r, runAt(r) + r.verdictMs) : undefined)).filter(isNum)),
      ciToEnd: both(g.filter((r) => !r.failed.length).map((r) => ci(r, r.endedAt)).filter(isNum)),
      ciSetup: both(g.map((r) => (r.ci?.jobStartedAt !== undefined ? r.startedAt - r.ci.jobStartedAt : undefined)).filter(isNum)),
      ciQueue: both(g.map((r) => (r.ci?.jobStartedAt !== undefined && r.ci.createdAt !== undefined ? r.ci.jobStartedAt - r.ci.createdAt : undefined)).filter(isNum)),
      wallErr: errs(ended.filter((r) => !r.failed.length).map((r) => [r.wallMs, r.estWallMs])),
      verdictErr: errs(failing.flatMap((r) => (r.verdictMs !== undefined && r.estFailingVerdictMs !== undefined ? [[r.verdictMs, r.estFailingVerdictMs] as [number, number]] : []))),
      failingRuns: failing.length,
      failedTests,
      escapedTests,
      ...(predictedFailed ? { recall: (predictedFailed - escapedTests) / predictedFailed } : {}),
      ...(predictedUnits ? { precision: hit / predictedUnits } : {}),
      ...(shares.length ? { predictedShare: quantile(shares, 0.5) } : {}),
      ...(failing.some((r) => r.firstFailRank !== undefined) ? { firstFailRank: quantile(failing.map((r) => r.firstFailRank).filter(isNum), 0.5) } : {}),
    };
  });
}

/** (actual - estimated) / estimated: the median, and the median of its absolute */
function errs(pairs: [number, number][]): [number | undefined, number | undefined] {
  const e = pairs.filter(([, est]) => est > 0).map(([a, est]) => (a - est) / est);
  return [quantile(e, 0.5), quantile(e.map(Math.abs), 0.5)];
}

const s = (ms: number | undefined) => (ms === undefined ? '-' : `${(ms / 1000).toFixed(1)}s`);
const pct = (x: number | undefined, sign = false) => (x === undefined ? '-' : `${sign && x > 0 ? '+' : ''}${(x * 100).toFixed(0)}%`);
const pair = ([a, b]: [number | undefined, number | undefined]) => (a === undefined ? '-' : `${s(a)} (p90 ${s(b)})`);

/** the groups as lines of text (`ppr kpi`), or as a Markdown table (the CI's step summary) */
export function kpiText(gs: KpiGroup[], markdown = false): string {
  const rows: [string, (g: KpiGroup) => string][] = [
    ['runs', (g) => String(g.runs)],
    ['CI: queue (run created → job started)', (g) => pair(g.ciQueue)],
    ['CI: setup (job started → ppr started)', (g) => pair(g.ciSetup)],
    ['CI: run created → first failure for good', (g) => pair(g.ciToVerdict)],
    ['CI: run created → ppr ends (passing)', (g) => pair(g.ciToEnd)],
    ['ppr: start → run starts', (g) => pair(g.startup)],
    ['ppr: first failure for good (failing runs)', (g) => pair(g.verdict)],
    ['ppr: first failure → retry (same batch)', (g) => pair(g.firstRetryWait)],
    ['ppr: run (to the end)', (g) => pair(g.wall)],
    ['estimate: run (median; median of the absolute)', (g) => (g.wallErr[0] === undefined ? '-' : `${pct(g.wallErr[0], true)}, ${pct(g.wallErr[1])}`)],
    ['estimate: verdict when one fails (median; median of the absolute)', (g) => (g.verdictErr[0] === undefined ? '-' : `${pct(g.verdictErr[0], true)}, ${pct(g.verdictErr[1])}`)],
    ['impact: failing runs, failed tests', (g) => `${g.failingRuns}, ${g.failedTests}`],
    ['impact: recall (failed tests the prediction named)', (g) => (g.recall === undefined ? '-' : `${pct(g.recall)} (${g.escapedTests} escaped)`)],
    ['impact: precision (predicted units that failed)', (g) => pct(g.precision)],
    ['impact: predicted units / planned (median)', (g) => pct(g.predictedShare)],
    ['impact: first failing unit, place in the plan (median)', (g) => (g.firstFailRank === undefined ? '-' : String(g.firstFailRank))],
  ];
  if (!gs.length) return 'no KPI records';
  if (markdown) {
    const head = `| KPI | ${gs.map((g) => g.key).join(' | ')} |\n|---|${gs.map(() => '---').join('|')}|`;
    return `${head}\n${rows.map(([n, f]) => `| ${n} | ${gs.map(f).join(' | ')} |`).join('\n')}`;
  }
  const w = Math.max(...rows.map(([n]) => n.length));
  return gs.map((g) => `${g.key}\n${rows.map(([n, f]) => `  ${n.padEnd(w)}  ${f(g)}`).join('\n')}`).join('\n\n');
}
