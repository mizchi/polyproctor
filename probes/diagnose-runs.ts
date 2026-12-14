// Stage 2 check of the solver survey: the gap of each run to the lower bound, and where it goes
// (src/diagnose.ts). For every run of a bench (the drivers experiment left out): the makespan, the
// model's lower bound with the bench's history, the busy share of the machine (CPU used over C x
// makespan, measured), the critical chain, and Graham's certificate for the batch that ended last:
// its release, how long it waited, the busy cores during the wait, and the idle core-time in it.
//
//   node probes/diagnose-runs.ts <dir with the run dirs of one bench> <history.json> [--json out.json] [--otlp <run dir name>]
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { adapterFor } from '../src/adapters.ts';
import { criticalChain, decisionsOf, grahamCertificate, slackOf } from '../src/diagnose.ts';
import { History } from '../src/history.ts';
import type { Config } from '../src/model.ts';
import { toOtlp } from '../src/otlp.ts';
import { lowerBound } from '../src/planner.ts';
import type { PlanContext } from '../src/planner.ts';
import type { RecordedPlan, RunResult } from '../src/replay.ts';
import { planLabel, unitsOfPlans } from '../src/replay.ts';
import { chromeTrace } from '../src/report.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const args = process.argv.slice(2);
const [dir, historyPath] = args;
const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const config = JSON.parse(readFileSync(join(root, 'proctor.config.json'), 'utf8')) as Config;
const history = new History(historyPath);
const est = history.estimates(config, (s) => s, (s) => adapterFor(config.suites.find((x) => x.name === s)!.adapter, root).perUnitOverheadPriorMs);
const dirs = readdirSync(dir).filter((d) => !d.includes('-driver-') && existsSync(join(dir, d, 'plan.json')) && existsSync(join(dir, d, 'result.json'))).sort();
const load = (d: string) => ({ d, plan: JSON.parse(readFileSync(join(dir, d, 'plan.json'), 'utf8')) as RecordedPlan, result: JSON.parse(readFileSync(join(dir, d, 'result.json'), 'utf8')) as RunResult });
const runs = dirs.map(load);
const units = unitsOfPlans(runs.map((r) => r.plan));
const ctx: PlanContext = { config, units, est, demand: 'busy' };
const lb = lowerBound(ctx);
const servicesOf = (suite: string) => config.suites.find((s) => s.name === suite)?.services ?? [];

const s1 = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const rows: Record<string, unknown>[] = [];
console.log(`lower bound with the bench's history: ${s1(lb.ms)} (${lb.binding})\n`);
console.log('| run | plan | makespan | gap to LB | busy share | chain | last batch: release / wait / run | busy in the wait | idle in the wait |\n|---|---|---:|---:|---:|---|---|---:|---:|');
for (const { d, plan, result } of runs) {
  if (!result.batches.length) continue;
  const dec = decisionsOf(result, servicesOf);
  const chain = criticalChain(result, dec);
  const cert = grahamCertificate(result, dec);
  const slack = slackOf(result, dec);
  const kind = d.includes('calibrate') ? 'calibrate' : d.includes('learn') ? 'learn' : plan.strategy;
  // the lower bound is for the whole config; the calibration runs at k != default cover some suites only
  const whole = result.batches.length && new Set(result.batches.map((b) => b.batch.suite)).size === config.suites.length;
  const gap = whole ? (result.wallMs - lb.ms) / lb.ms : undefined;
  rows.push({ run: d, kind, label: planLabel(config, plan), wallMs: result.wallMs, gap, cert, chain: chain.map((c) => `${c.id}${c.via ? ` (${c.via})` : ''}`), slack: Object.fromEntries(slack) });
  console.log(
    `| ${d.slice(11, 19)} ${kind} | ${planLabel(config, plan).slice(0, 60)} | ${s1(result.wallMs)} | ${gap === undefined ? '—' : `${(gap * 100).toFixed(0)}%`} | ${cert.busyShare === undefined ? '—' : `${(cert.busyShare * 100).toFixed(0)}%`} | ${chain.map((c) => c.id + (c.via ? `←${c.via}` : '')).join(' → ')} | ${cert.last}: ${s1(cert.releaseMs)} / ${s1(cert.waitMs)} / ${s1(cert.runMs)} | ${cert.busyDuringWait === undefined ? '—' : `${(cert.busyDuringWait * 100).toFixed(0)}%`} | ${cert.lostMs === undefined ? '—' : s1(cert.lostMs)} |`,
  );
}
// distribution by kind
const q = (xs: number[], p: number) => {
  const y = [...xs].sort((a, b) => a - b);
  return y[Math.min(y.length - 1, Math.max(0, Math.round(p * (y.length - 1))))];
};
console.log('\n| kind | runs | gap to LB (min / median / max) | busy share (median) | idle in the last batch\'s wait (median / max) | certificate holds |\n|---|---:|---|---:|---|---:|');
for (const kind of [...new Set(rows.map((r) => r.kind as string))]) {
  const rs = rows.filter((r) => r.kind === kind);
  const gaps = rs.flatMap((r) => (r.gap === undefined ? [] : [r.gap as number]));
  const busy = rs.flatMap((r) => ((r.cert as { busyShare?: number }).busyShare === undefined ? [] : [(r.cert as { busyShare: number }).busyShare]));
  const lost = rs.map((r) => (r.cert as { lostMs?: number }).lostMs ?? 0);
  const holds = rs.filter((r) => (r.cert as { holds?: boolean }).holds).length;
  console.log(
    `| ${kind} | ${rs.length} | ${gaps.length ? `${(q(gaps, 0) * 100).toFixed(0)}% / ${(q(gaps, 0.5) * 100).toFixed(0)}% / ${(q(gaps, 1) * 100).toFixed(0)}%` : '—'} | ${busy.length ? `${(q(busy, 0.5) * 100).toFixed(0)}%` : '—'} | ${s1(q(lost, 0.5))} / ${s1(q(lost, 1))} | ${holds}/${rs.length} |`,
  );
}
const json = opt('--json');
if (json) writeFileSync(json, JSON.stringify({ lowerBound: lb, rows }, null, 2) + '\n');
// one run as OTLP and as a Chrome trace with the diagnostics, for checking the formats
const one = opt('--otlp');
if (one) {
  const { plan, result } = load(one);
  const dec = decisionsOf(result, servicesOf);
  writeFileSync(join(dir, one, 'otlp.json'), JSON.stringify(toOtlp(result, plan, { runId: one, decisions: dec })));
  writeFileSync(join(dir, one, 'trace-diagnosed.json'), JSON.stringify(chromeTrace(result, result.epochMs ?? 0, { decisions: dec, chain: criticalChain(result, dec), slack: slackOf(result, dec) })));
  console.log(`\nwrote ${join(dir, one, 'otlp.json')} and trace-diagnosed.json`);
}
