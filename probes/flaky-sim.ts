// Does the flaky detection (src/flaky.ts) find what fixtures/flaky/truth.json says is flaky, how
// soon, and does the quarantine keep flakes from failing runs without hiding a real break?
//
// N runs of pts.flaky.json (node:test, pytest, cargo test and Playwright, pts retrying every failed
// test up to twice), with a schedule of changes to the fixtures:
//   run K      a stale-price cache goes into py/shop.py lookup() (flakiness a change brings in)
//   run F      node's debounce deadline goes from 12ms to 30ms (the fix of a flaky test)
//   runs M..   rust's RESTOCK changes for B runs, then goes back (a real break, not a flake)
// Two arms run in turn on each state of the code, each with its own results DB:
//   quarantine   pts's default: a quarantined test's failure is exonerated and not retried
//   retries      --no-quarantine: every failure is retried, a failure after the retries fails the run
// Then, offline on the retries arm, three detectors with the same quarantine policy: evidence from
// retries only (FLAKY verdicts), from first attempts across runs on the same code only (like Meta's
// PFS: no retries needed), and both (pts).
//
//   node probes/flaky-sim.ts [--runs 50] [--K 15] [--F 25] [--M 35] [--B 5]
//     writes results/flaky-sim-<date>.{json,md}; the fixtures are put back at the end

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { FlakyPolicy } from '../src/flaky.ts';
import { analyze, attemptCounts, DEFAULT_POLICY } from '../src/flaky.ts';
import type { VerdictRow } from '../src/resultdb.ts';
import { ResultDb } from '../src/resultdb.ts';

const { values: a } = parseArgs({
  options: { runs: { type: 'string', default: '50' }, K: { type: 'string', default: '15' }, F: { type: 'string', default: '25' }, M: { type: 'string', default: '35' }, B: { type: 'string', default: '5' } },
});
const N = Number(a.runs);
const K = Number(a.K);
const F = Number(a.F);
const M = Number(a.M);
const B = Number(a.B);
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const config = join(root, 'pts.flaky.json');
const out = join(root, '.pts/flaky-sim');
const date = new Date().toISOString().slice(0, 10);

interface Change {
  name: string;
  file: string;
  from: string;
  to: string;
  on: (run: number) => boolean;
}
const CHANGES: Change[] = [
  {
    name: `py: stale cache from run ${K}`,
    file: 'fixtures/flaky/py/shop.py',
    from: 'def lookup(sku):\n    return PRICES[sku]\n',
    to: 'def lookup(sku):\n    # a cache that serves the price from before the last update 30% of the time\n    if random.random() < 0.3:\n        return PRICES[sku] - 100\n    return PRICES[sku]\n',
    on: (r) => r >= K,
  },
  { name: `node: deadline fixed from run ${F}`, file: 'fixtures/flaky/node/src/debounce.mjs', from: 'export const DEADLINE_MS = 12;', to: 'export const DEADLINE_MS = 30;', on: (r) => r >= F },
  { name: `rust: RESTOCK broken in runs ${M}-${M + B - 1}`, file: 'fixtures/flaky/rust/src/lib.rs', from: 'pub const RESTOCK: u32 = 10;', to: 'pub const RESTOCK: u32 = 11;', on: (r) => r >= M && r < M + B },
];

// the fixtures as they are now, and a check that they have none of the changes
const original = new Map(CHANGES.map((c) => [c.file, readFileSync(join(root, c.file), 'utf8')]));
for (const c of CHANGES) {
  const s = original.get(c.file)!;
  if (s.split(c.from).length !== 2 || s.includes(c.to)) throw new Error(`${c.file} is not as the probe expects (an earlier run not put back?)`);
}
const restore = () => {
  for (const [f, s] of original) if (readFileSync(join(root, f), 'utf8') !== s) writeFileSync(join(root, f), s);
};
for (const sig of ['SIGINT', 'SIGTERM'] as const)
  process.on(sig, () => {
    restore();
    process.exit(130);
  });

/** the code as it is at run r; a file is written only when it changes (cargo rebuilds on mtime) */
function apply(r: number) {
  for (const c of CHANGES) {
    const want = c.on(r) ? original.get(c.file)!.replace(c.from, c.to) : original.get(c.file)!;
    if (readFileSync(join(root, c.file), 'utf8') !== want) writeFileSync(join(root, c.file), want);
  }
}

const ARMS = { quarantine: [] as string[], retries: ['--no-quarantine'] };
type Arm = keyof typeof ARMS;
const dbOf = (arm: Arm) => join(out, `${arm}.db`);
const runs: { run: number; arm: Arm; code: number | null; wallMs: number }[] = [];

try {
  for (const arm of Object.keys(ARMS) as Arm[]) for (const sfx of ['', '-wal', '-shm']) rmSync(dbOf(arm) + sfx, { force: true });
  for (let r = 1; r <= N; r++) {
    apply(r);
    for (const arm of Object.keys(ARMS) as Arm[]) {
      const t0 = performance.now();
      const p = spawnSync(process.execPath, [join(root, 'bin/pts.mjs'), 'run', '--config', config, '--quiet', '--db', dbOf(arm), ...ARMS[arm]], { cwd: root, encoding: 'utf8', timeout: 300_000 });
      const wallMs = Math.round(performance.now() - t0);
      runs.push({ run: r, arm, code: p.status, wallMs });
      const vline = `${p.stdout}\n${p.stderr}`.split('\n').find((l) => l.startsWith('verdicts:')) ?? '';
      console.error(`run ${String(r).padStart(2)} ${arm.padEnd(10)} exit ${p.status} ${(wallMs / 1000).toFixed(1)}s  ${vline}`);
    }
  }
} finally {
  restore();
}

// ---- evaluation

const truth = JSON.parse(readFileSync(join(root, 'fixtures/flaky/truth.json'), 'utf8')) as {
  flaky: Record<string, { p: number; from: number | string; until?: string }>;
  broken: Record<string, { from: string; until: string }>;
};
const SYM: Record<string, number> = { K, F, M, B };
/** a run number in truth.json: a number, or a sum of the schedule's names ("M+B") */
const at = (x: number | string | undefined) => (x === undefined ? undefined : typeof x === 'number' ? x : x.split('+').reduce((s, t) => s + (SYM[t.trim()] ?? Number(t)), 0));
const inBreak = (r: number) => r >= M && r < M + B;

interface Rows {
  verdicts: VerdictRow[];
  firstAttempts: VerdictRow[];
  /** invocation -> run number (one invocation per run in each DB) */
  runOf: Map<string, number>;
  results: { invocation_id: string; test_id: string; attempt: number; status: string }[];
  db: ResultDb;
}
function load(arm: Arm): Rows {
  const db = new ResultDb(dbOf(arm));
  const verdicts = db.verdicts();
  const seqs = [...new Set(verdicts.map((v) => v.seq))].sort((x, y) => x - y);
  const runOf = new Map<string, number>();
  for (const v of verdicts) runOf.set(v.invocation_id, seqs.indexOf(v.seq) + 1);
  const seqOf = new Map(verdicts.map((v) => [v.invocation_id, v.seq]));
  const results = db.db.prepare('SELECT invocation_id, test_id, variant_hash, attempt, status, sources FROM results').all() as unknown as (Rows['results'][number] & { variant_hash: string; sources: string | null })[];
  const firstAttempts: VerdictRow[] = results
    .filter((x) => x.attempt === 0)
    .map((x) => ({ invocation_id: x.invocation_id, seq: seqOf.get(x.invocation_id)!, test_id: x.test_id, variant_hash: x.variant_hash, verdict: x.status, attempts: 1, sources: x.sources, started_at: 0 }));
  return { verdicts, firstAttempts, runOf, results, db };
}

interface Detection {
  detector: string;
  policy: FlakyPolicy;
  /** per truly flaky test: runs from its onset to its first quarantine (1 = the onset run) */
  delays: Record<string, number | null>;
  falsePositives: string[];
  precision: number;
  recall: number;
}
function detect(name: string, rows: VerdictRow[], counts: ReturnType<typeof attemptCounts>, policy: FlakyPolicy, seqToRun: (s: number) => number): Detection {
  const ts = new Map(analyze(rows, counts, policy).map((t) => [t.testId, t]));
  const delays: Record<string, number | null> = {};
  for (const [id, f] of Object.entries(truth.flaky)) {
    const q = ts.get(id)?.quarantineLog.map((x) => seqToRun(x.since)).find((r) => r >= at(f.from)!);
    delays[id] = q === undefined ? null : q - at(f.from)! + 1;
  }
  const predicted = [...ts.values()].filter((t) => t.quarantineLog.length).map((t) => t.testId);
  const falsePositives = predicted.filter((id) => !truth.flaky[id]);
  const tp = predicted.filter((id) => truth.flaky[id]).length;
  return { detector: name, policy, delays, falsePositives, precision: predicted.length ? tp / predicted.length : 1, recall: tp / Object.keys(truth.flaky).length };
}

const arms = Object.fromEntries((Object.keys(ARMS) as Arm[]).map((arm) => [arm, load(arm)])) as Record<Arm, Rows>;
const summary: Record<string, unknown> = { date, runs: N, schedule: { K, F, M, B }, changes: CHANGES.map((c) => c.name) };

// run outcomes: failed runs inside and outside the break, retries, time
const outcome = (arm: Arm) => {
  const rs = runs.filter((x) => x.arm === arm);
  const R = arms[arm];
  const failedFirst = new Set(R.results.filter((x) => x.attempt === 0 && x.status === 'FAILED').map((x) => R.runOf.get(x.invocation_id)!));
  return {
    failedRuns: rs.filter((x) => x.code !== 0 && !inBreak(x.run)).length,
    failedRunsInBreak: rs.filter((x) => x.code !== 0 && inBreak(x.run)).length,
    // without retries a run fails when any first attempt fails
    failedRunsWithoutRetries: [...failedFirst].filter((r) => !inBreak(r)).length,
    // the tests whose failure (after the retries) failed a run outside the break
    failedBy: Object.fromEntries(
      Object.entries(
        R.verdicts
          .filter((v) => v.verdict === 'FAILED' && !inBreak(R.runOf.get(v.invocation_id)!))
          .reduce((m, v) => ({ ...m, [v.test_id]: [...(m[v.test_id] ?? []), R.runOf.get(v.invocation_id)!] }), {} as Record<string, number[]>),
      ).map(([k, rs]) => [k, rs.sort((x, y) => x - y)]),
    ),
    retryAttempts: R.results.filter((x) => x.attempt > 0).length,
    exonerated: R.verdicts.filter((v) => v.verdict === 'EXONERATED').length,
    wallS: Math.round(rs.reduce((s, x) => s + x.wallMs, 0) / 100) / 10,
  };
};
summary.outcomes = Object.fromEntries((Object.keys(ARMS) as Arm[]).map((arm) => [arm, outcome(arm)]));

// the quarantine as it went in the quarantine arm, the changepoints, the broken tests
const Q = arms.quarantine;
const seqRunQ = (s: number) => [...new Set(Q.verdicts.map((v) => v.seq))].sort((x, y) => x - y).indexOf(s) + 1;
const testsQ = analyze(Q.verdicts, attemptCounts(Q.db));
const byId = new Map(testsQ.map((t) => [t.testId, t]));
summary.quarantine = testsQ
  .filter((t) => t.quarantineLog.length)
  .map((t) => ({ test: t.testId, truth: truth.flaky[t.testId] ? 'flaky' : truth.broken[t.testId] ? 'broken' : 'stable', log: t.quarantineLog.map((q) => [seqRunQ(q.since), q.released === undefined ? null : seqRunQ(q.released)]) }));
summary.changepoints = testsQ.flatMap((t) =>
  t.changepoints.map((c) => ({ test: t.testId, run: seqRunQ(c.seq), foundAtRun: seqRunQ(c.foundSeq), before: +c.before.toFixed(2), after: +c.after.toFixed(2), sourcesChanged: c.sourcesChanged })),
);
summary.broken = Object.keys(truth.broken).map((id) => {
  const t = byId.get(id);
  return { test: id, quarantined: !!t?.quarantineLog.length, evidence: t?.evidence ?? 0, segments: t?.segments.map((s) => `${seqRunQ(s.fromSeq)}-${seqRunQ(s.toSeq)} ${s.kind} ${s.unexpected}/${s.runs}`) };
});
summary.fixReleased = (() => {
  const id = 'flaky-node://tests/debounce.test.mjs#debounces the search input';
  const rel = byId.get(id)?.quarantineLog.find((q) => q.released !== undefined && seqRunQ(q.released) >= F);
  return { test: id, releasedAtRun: rel ? seqRunQ(rel.released!) : null, runsAfterFix: rel ? seqRunQ(rel.released!) - F + 1 : null };
})();

// detectors, offline on the retries arm (nothing exonerated there, every failure retried)
const R = arms.retries;
const seqRunR = (s: number) => [...new Set(R.verdicts.map((v) => v.seq))].sort((x, y) => x - y).indexOf(s) + 1;
const countsR = attemptCounts(R.db);
const detections: Detection[] = [];
for (const policy of [DEFAULT_POLICY, { ...DEFAULT_POLICY, activate: 3 }]) {
  detections.push(detect('retries only', R.verdicts.map((v) => ({ ...v, sources: null })), countsR, policy, seqRunR));
  detections.push(detect('first attempts across runs', R.firstAttempts, countsR, policy, seqRunR));
  detections.push(detect('both (pts)', R.verdicts, countsR, policy, seqRunR));
}
summary.detections = detections;
summary.runsLog = runs;

const json = join(root, `results/flaky-sim-${date}.json`);
writeFileSync(json, JSON.stringify(summary, null, 2) + '\n');

// ---- markdown
const short = (id: string) => id.replace(/^flaky-/, '').replace(/:\/\/.*#/, ': ');
const md: string[] = [`# flaky-sim ${date}`, '', `${N} runs per arm; ${CHANGES.map((c) => c.name).join('; ')}.`, ''];
md.push('## Runs', '', '| arm | failed runs outside the break | failed runs in the break | without retries, failed outside the break | retry attempts | exonerated verdicts | total time |', '|---|---:|---:|---:|---:|---:|---:|');
for (const [arm, o] of Object.entries(summary.outcomes as Record<string, ReturnType<typeof outcome>>))
  md.push(`| ${arm} | ${o.failedRuns} | ${o.failedRunsInBreak} / ${B} | ${o.failedRunsWithoutRetries} | ${o.retryAttempts} | ${o.exonerated} | ${o.wallS}s |`);
for (const [arm, o] of Object.entries(summary.outcomes as Record<string, ReturnType<typeof outcome>>))
  md.push('', `${arm}: failed after the retries, outside the break: ${Object.entries(o.failedBy).map(([id, rs]) => `${short(id)} (runs ${rs.join(', ')})`).join('; ') || 'none'}`);
md.push('', '## Detection (offline, retries arm)', '', `Runs from the onset to the first quarantine (1 = the onset run); - = never.`, '');
const ids = Object.keys(truth.flaky);
md.push(`| detector | activate | ${ids.map(short).join(' | ')} | recall | precision | false positives |`, `|---|---:|${ids.map(() => '---:').join('|')}|---:|---:|---|`);
for (const d of detections) md.push(`| ${d.detector} | ${d.policy.activate} | ${ids.map((id) => d.delays[id] ?? '-').join(' | ')} | ${d.recall.toFixed(2)} | ${d.precision.toFixed(2)} | ${d.falsePositives.map(short).join(', ') || '-'} |`);
md.push('', '## Quarantine (quarantine arm)', '', '| test | truth | in–out (runs) |', '|---|---|---|');
for (const q of summary.quarantine as { test: string; truth: string; log: [number, number | null][] }[]) md.push(`| ${short(q.test)} | ${q.truth} | ${q.log.map(([i, o]) => `${i}–${o ?? ''}`).join(', ')} |`);
const fr = summary.fixReleased as { releasedAtRun: number | null; runsAfterFix: number | null };
md.push('', `The fixed debounce test came out at run ${fr.releasedAtRun ?? '-'} (${fr.runsAfterFix ?? '-'} runs after the fix at run ${F}).`);
md.push('', '## Changepoints (quarantine arm)', '', '| test | at run | found at run | before → after | sources changed |', '|---|---:|---:|---|---|');
for (const c of summary.changepoints as { test: string; run: number; foundAtRun: number; before: number; after: number; sourcesChanged: boolean }[])
  md.push(`| ${short(c.test)} | ${c.run} | ${c.foundAtRun} | ${c.before} → ${c.after} | ${c.sourcesChanged ? 'yes' : 'no'} |`);
md.push('', '## The real break', '', '| test | quarantined | evidence | segments |', '|---|---|---:|---|');
for (const b of summary.broken as { test: string; quarantined: boolean; evidence: number; segments?: string[] }[]) md.push(`| ${short(b.test)} | ${b.quarantined ? 'yes' : 'no'} | ${b.evidence} | ${(b.segments ?? []).join('; ')} |`);
writeFileSync(json.replace(/\.json$/, '.md'), md.join('\n') + '\n');
for (const r of Object.values(arms)) r.db.close();
console.log(md.join('\n'));
if (!existsSync(json)) process.exit(1);
