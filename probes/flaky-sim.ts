// Does the flaky detection (src/flaky.ts) find what fixtures/flaky/truth.json says is flaky, how
// soon, and does the quarantine keep flakes from failing runs without hiding a real break, even of
// a quarantined test (the watch)?
//
// N runs of proctor.flaky.json (node:test, pytest, cargo test, Playwright, moon test, an OCaml harness
// and go test, proctor retrying every failed test up to twice), with a schedule of changes to the fixtures:
//   run K      a stale-price cache goes into py/shop.py lookup() (flakiness a change brings in)
//   run F      node's debounce deadline goes from 12ms to 30ms (the fix of a flaky test)
//   runs Q..   node's reserveUnderLoad loses the last item every time for B runs: the flaky cart test,
//              quarantined by then, breaks for real, with the flake's own failure message
//   runs M..   rust's, moonbit's, ocaml's and go's RESTOCK changes for B runs, then goes back (a real
//              break of tests not quarantined; new code to the flaky test beside them only by the
//              binary's coverage: per-test coverage says it does not reach it)
//   run H      a comment in node's cart.mjs (new code, nothing broken: the watch must not cry wolf)
//   runs W..   the web menu's Sencha is renamed for B runs: the flaky menu test, quarantined, breaks
//              for real, with a new failure
// The arms (--arms, these three by default) run in turn on each state of the code, each with its own results DB:
//   quarantine           proctor's default: a quarantined test's failure is excused, unless the watch
//                        sees a break (new code or a new reason, and too many failures in a row)
//   quarantine-suite     the same with --sources-by suite: "the same code" is the suite's files, not
//                        the code the test touches (src/sources.ts)
//   quarantine-files     the same with --sources-by files: the files the test touches whole, not the
//                        blocks of them it ran (a comment is new code)
//   quarantine-bonferroni
//                        the watch with alpha per run (--watch-correction bonferroni --watch-attempts 6,
//                        as in 19 and 20), not over the stream of watches (lond, 10 attempts)
//   quarantine-nowatch   --no-watch: a quarantined test's failure is always excused, not retried
//   quarantine-norelabel --no-relabel: a test's label is its digest as the coverage of the run sees
//                        it, not a past label that its code still gives under what coverage knows now
//   retries              --no-quarantine: every failure is retried, a failure after the retries fails the run
// Then, offline on the retries arm, three detectors with the same quarantine policy: evidence from
// retries only (FLAKY verdicts), from first attempts across runs on the same code only (like Meta's
// PFS: no retries needed), and both (proctor).
//
//   node probes/flaky-sim.ts [--runs 55] [--K 15] [--F 25] [--Q 30] [--M 35] [--H 42] [--W 46] [--B 5]
//     [--arms quarantine,quarantine-suite,retries] [--tag watch] [--eval-only]: writes results/flaky-sim-<date>[-<tag>].{json,md}; the fixtures are put back at the end

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { FlakyPolicy } from '../src/flaky.ts';
import { analyze, attemptCounts, DEFAULT_POLICY } from '../src/flaky.ts';
import type { VerdictRow } from '../src/resultdb.ts';
import { ResultDb } from '../src/resultdb.ts';
import { byRank, causesOf, keyText } from '../src/causes.ts';

const { values: a } = parseArgs({
  options: {
    runs: { type: 'string', default: '55' },
    K: { type: 'string', default: '15' },
    F: { type: 'string', default: '25' },
    Q: { type: 'string', default: '30' },
    M: { type: 'string', default: '35' },
    H: { type: 'string', default: '42' },
    W: { type: 'string', default: '46' },
    B: { type: 'string', default: '5' },
    // results/flaky-sim-<date>-<tag>.{json,md}
    tag: { type: 'string', default: '' },
    // the arms to run, quarantine and retries among them
    arms: { type: 'string', default: 'quarantine,quarantine-nowatch,retries' },
    // run nothing: evaluate the arms' DBs of the last run again (with the runs log of its results json)
    'eval-only': { type: 'boolean', default: false },
  },
});
const N = Number(a.runs);
const K = Number(a.K);
const F = Number(a.F);
const Q = Number(a.Q);
const M = Number(a.M);
const H = Number(a.H);
const W = Number(a.W);
const B = Number(a.B);
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const config = join(root, 'proctor.flaky.json');
const out = join(root, '.proctor/flaky-sim');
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
  {
    name: `node: cart broken in runs ${Q}-${Q + B - 1}`,
    file: 'fixtures/flaky/node/src/cart.mjs',
    from: 'const seen = Math.random() < 0.15 ? stock - 1 : stock;',
    to: 'const seen = stock - 1;',
    on: (r) => r >= Q && r < Q + B,
  },
  { name: `rust: RESTOCK broken in runs ${M}-${M + B - 1}`, file: 'fixtures/flaky/rust/src/lib.rs', from: 'pub const RESTOCK: u32 = 10;', to: 'pub const RESTOCK: u32 = 11;', on: (r) => r >= M && r < M + B },
  { name: `moonbit: RESTOCK broken in runs ${M}-${M + B - 1}`, file: 'fixtures/flaky/moonbit/src/stock.mbt', from: 'pub const RESTOCK : Int = 10', to: 'pub const RESTOCK : Int = 11', on: (r) => r >= M && r < M + B },
  { name: `ocaml: restock_by broken in runs ${M}-${M + B - 1}`, file: 'fixtures/flaky/ocaml/lib/stock.ml', from: 'let restock_by = 10', to: 'let restock_by = 11', on: (r) => r >= M && r < M + B },
  { name: `go: RestockBy broken in runs ${M}-${M + B - 1}`, file: 'fixtures/flaky/go/stock.go', from: 'const RestockBy = 10', to: 'const RestockBy = 11', on: (r) => r >= M && r < M + B },
  {
    name: `node: a harmless change from run ${H}`,
    file: 'fixtures/flaky/node/src/cart.mjs',
    from: 'export function total(items) {',
    to: '// in the smallest unit of the currency\nexport function total(items) {',
    on: (r) => r >= H,
  },
  { name: `web: menu broken in runs ${W}-${W + B - 1}`, file: 'fixtures/flaky/web/index.html', from: '<li>Sencha</li>', to: '<li>Matcha</li>', on: (r) => r >= W && r < W + B },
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

/** the code as it is at run r, the changes to a file one after another; a file is written only when it changes (cargo rebuilds on mtime) */
function apply(r: number) {
  for (const [f, s] of original) {
    const want = CHANGES.filter((c) => c.file === f && c.on(r)).reduce((x, c) => x.replace(c.from, c.to), s);
    if (readFileSync(join(root, f), 'utf8') !== want) writeFileSync(join(root, f), want);
  }
}

const ARMS = { quarantine: [] as string[], 'quarantine-suite': ['--sources-by', 'suite'], 'quarantine-files': ['--sources-by', 'files'], 'quarantine-bonferroni': ['--watch-correction', 'bonferroni', '--watch-attempts', '6'], 'quarantine-nowatch': ['--no-watch'], 'quarantine-norelabel': ['--no-relabel'], retries: ['--no-quarantine'] };
type Arm = keyof typeof ARMS;
const ARM_LIST = a.arms.split(',') as Arm[];
for (const x of ARM_LIST) if (!(x in ARMS)) throw new Error(`--arms: no arm ${x} (${Object.keys(ARMS).join(', ')})`);
if (!ARM_LIST.includes('quarantine') || !ARM_LIST.includes('retries')) throw new Error('--arms must have quarantine and retries');
const dbOf = (arm: Arm) => join(out, `${arm}.db`);
const runs: { run: number; arm: Arm; code: number | null; wallMs: number }[] = [];
const resultsBase = join(root, `results/flaky-sim-${date}${a.tag ? `-${a.tag}` : ''}`);

if (a['eval-only']) runs.push(...(JSON.parse(readFileSync(`${resultsBase}.json`, 'utf8')) as { runsLog: typeof runs }).runsLog);
else try {
  for (const arm of ARM_LIST) for (const sfx of ['', '-wal', '-shm']) rmSync(dbOf(arm) + sfx, { force: true });
  for (let r = 1; r <= N; r++) {
    apply(r);
    for (const arm of ARM_LIST) {
      const t0 = performance.now();
      const p = spawnSync(process.execPath, [join(root, 'bin/proctor.mjs'), 'run', '--config', config, '--quiet', '--db', dbOf(arm), ...ARMS[arm]], { cwd: root, encoding: 'utf8', timeout: 300_000 });
      const wallMs = Math.round(performance.now() - t0);
      runs.push({ run: r, arm, code: p.status, wallMs });
      const lines = `${p.stdout}\n${p.stderr}`.split('\n');
      const vline = lines.find((l) => l.startsWith('verdicts:')) ?? '';
      const alarms = lines.filter((l) => /^ {2}failed .*\(quarantined since/.test(l)).map((l) => l.trim().split(' (')[0]);
      console.error(`run ${String(r).padStart(2)} ${arm.padEnd(18)} exit ${p.status} ${(wallMs / 1000).toFixed(1)}s  ${vline}${alarms.length ? `  WATCH: ${alarms.join('; ')}` : ''}`);
    }
  }
} finally {
  restore();
}

// ---- evaluation

const truth = JSON.parse(readFileSync(join(root, 'fixtures/flaky/truth.json'), 'utf8')) as {
  flaky: Record<string, { p: number; from: number | string; until?: string; cause?: { file: string; text: string; from?: string } | null; causeWhy?: string }>;
  broken: Record<string, { from: string; until: string; why: string }>;
};
const SYM: Record<string, number> = { K, F, Q, M, H, W, B };
/** a run number in truth.json: a number, or a sum of the schedule's names ("M+B") */
const at = (x: number | string | undefined) => (x === undefined ? undefined : typeof x === 'number' ? x : x.split('+').reduce((s, t) => s + (SYM[t.trim()] ?? Number(t)), 0));
/** the breaks: the runs from..until-1, and the tests they break */
const WINDOWS: { name: string; from: number; until: number; tests: string[] }[] = [];
for (const [id, b] of Object.entries(truth.broken)) {
  const from = at(b.from)!;
  const until = at(b.until)!;
  const w = WINDOWS.find((x) => x.from === from && x.until === until);
  if (w) w.tests.push(id);
  else WINDOWS.push({ name: id.replace(/^flaky-/, '').replace(/:\/\/.*/, ''), from, until, tests: [id] });
}
WINDOWS.sort((x, y) => x.from - y.from);
const inBreak = (r: number) => WINDOWS.some((w) => r >= w.from && r < w.until);
const brokenAt = (id: string, r: number) => WINDOWS.some((w) => w.tests.includes(id) && r >= w.from && r < w.until);

interface Rows {
  verdicts: VerdictRow[];
  firstAttempts: VerdictRow[];
  /** invocation -> run number (one invocation per run in each DB) */
  runOf: Map<string, number>;
  /** run number -> verdict seq */
  seqs: number[];
  results: { invocation_id: string; test_id: string; attempt: number; status: string }[];
  exonerations: { invocation_id: string; test_id: string; explanation: string | null }[];
  /** the quarantine as it went, replayed (the same as the run saw it: it is worked out after each run from the history) */
  quarantinedAt: (testId: string, run: number) => boolean;
  /** the analysis of its history as it ended */
  tests: ReturnType<typeof analyze>;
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
  const exonerations = db.db.prepare('SELECT invocation_id, test_id, explanation FROM exonerations').all() as unknown as Rows['exonerations'];
  const tests = analyze(verdicts, attemptCounts(db));
  const logs = new Map(tests.map((t) => [t.testId, t.quarantineLog]));
  // in quarantine for the run after the verdict that put it there, up to the one that let it out
  const quarantinedAt = (id: string, run: number) => {
    const s = seqs[run - 1];
    return (logs.get(id) ?? []).some((q) => q.since < s && (q.released === undefined || s <= q.released));
  };
  return { verdicts, firstAttempts, runOf, seqs, results, exonerations, quarantinedAt, tests, db };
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

const arms = Object.fromEntries(ARM_LIST.map((arm) => [arm, load(arm)])) as Record<Arm, Rows>;
const summary: Record<string, unknown> = { date, runs: N, schedule: { K, F, Q, M, H, W, B }, changes: CHANGES.map((c) => c.name), breaks: WINDOWS };

// run outcomes: runs failed by the breaks and by flakes, retries, time
const outcome = (arm: Arm) => {
  const rs = runs.filter((x) => x.arm === arm);
  const R = arms[arm];
  const run = (v: { invocation_id: string }) => R.runOf.get(v.invocation_id)!;
  // a FAILED verdict of a test the code did not break at the time: a flake failed the run
  const byFlakes = R.verdicts.filter((v) => v.verdict === 'FAILED' && !brokenAt(v.test_id, run(v)));
  const failedFirst = new Set(R.results.filter((x) => x.attempt === 0 && x.status === 'FAILED' && !brokenAt(x.test_id, run(x))).map(run));
  return {
    failedRunsOutsideBreaks: rs.filter((x) => x.code !== 0 && !inBreak(x.run)).length,
    failedRunsByFlakes: new Set(byFlakes.map(run)).size,
    // without retries a run fails when any first attempt fails
    failedRunsByFlakesWithoutRetries: failedFirst.size,
    failedBy: Object.fromEntries(
      Object.entries(byFlakes.reduce((m, v) => ({ ...m, [v.test_id]: [...(m[v.test_id] ?? []), run(v)] }), {} as Record<string, number[]>)).map(([k, xs]) => [k, xs.sort((x, y) => x - y)]),
    ),
    breaks: WINDOWS.map((w) => {
      const caught = [...new Set(R.verdicts.filter((v) => v.verdict === 'FAILED' && w.tests.includes(v.test_id) && brokenAt(v.test_id, run(v))).map(run))].sort((x, y) => x - y);
      return {
        name: w.name,
        quarantinedAtStart: w.tests.filter((id) => R.quarantinedAt(id, w.from)),
        failedRuns: rs.filter((x) => x.code !== 0 && x.run >= w.from && x.run < w.until).length,
        caughtRuns: caught.length,
        firstCaught: caught.length ? caught[0] - w.from + 1 : null,
      };
    }),
    retryAttempts: R.results.filter((x) => x.attempt > 0).length,
    // attempts past the suites' 2 retries: only the watch makes them
    beyondRetries: R.results.filter((x) => x.attempt > 2).length,
    quarantinedRetries: R.verdicts.filter((v) => R.quarantinedAt(v.test_id, run(v))).reduce((s, v) => s + v.attempts - 1, 0),
    exonerated: R.exonerations.length,
    // a test's sources digests over the runs (one per state of the code it touches), mean over tests
    sourcesPerTest: +(() => {
      const by = new Map<string, Set<string>>();
      for (const v of R.verdicts) if (v.sources) by.set(v.test_id, (by.get(v.test_id) ?? new Set()).add(v.sources));
      return [...by.values()].reduce((x, y) => x + y.size, 0) / Math.max(1, by.size);
    })().toFixed(2),
    // verdicts of quarantined tests on code they had not passed on: the runs the watch looks at
    quarantinedOnNewCode: (() => {
      const passed = new Map<string, Set<string>>();
      let n = 0;
      for (const v of [...R.verdicts].sort((x, y) => x.seq - y.seq)) {
        const seen = passed.get(v.test_id) ?? new Set<string>();
        if (R.quarantinedAt(v.test_id, run(v)) && v.sources && !seen.has(v.sources)) n++;
        if ((v.verdict === 'PASSED' || v.verdict === 'FLAKY') && v.sources) passed.set(v.test_id, seen.add(v.sources));
      }
      return n;
    })(),
    // flake evidence (src/flaky.ts) of the truly flaky tests as the runs ended
    flakyEvidence: R.tests.filter((t) => truth.flaky[t.testId]).reduce((x, t) => x + t.evidence, 0),
    notEnoughToTell: R.exonerations.filter((x) => /not enough to tell/.test(x.explanation ?? '')).length,
    wallS: Math.round(rs.reduce((s, x) => s + x.wallMs, 0) / 100) / 10,
  };
};
const outcomes = Object.fromEntries(ARM_LIST.map((arm) => [arm, outcome(arm)])) as Record<Arm, ReturnType<typeof outcome>>;
summary.outcomes = outcomes;

// the watch's alarms: verdicts with a note, a real break or a false alarm
summary.alarms = ARM_LIST.flatMap((arm) =>
  arms[arm].verdicts
    .filter((v) => v.note)
    .map((v) => {
      const run = arms[arm].runOf.get(v.invocation_id)!;
      const w = WINDOWS.find((x) => x.tests.includes(v.test_id) && run >= x.from && run < x.until);
      return { arm, run, test: v.test_id, real: !!w, sinceBreak: w ? run - w.from + 1 : null, attempts: v.attempts, note: v.note };
    }),
);

// the quarantine as it went in the quarantine arm, the changepoints, the broken tests
const QA = arms.quarantine;
const seqRunQ = (s: number) => QA.seqs.indexOf(s) + 1;
const testsQ = QA.tests;
const byId = new Map(testsQ.map((t) => [t.testId, t]));
const quarantineOf = (R: Rows) =>
  R.tests
    .filter((t) => t.quarantineLog.length)
    .map((t) => ({ test: t.testId, truth: truth.flaky[t.testId] ? 'flaky' : truth.broken[t.testId] ? 'broken' : 'stable', log: t.quarantineLog.map((q) => [R.seqs.indexOf(q.since) + 1, q.released === undefined ? null : R.seqs.indexOf(q.released) + 1]) }));
summary.quarantine = quarantineOf(QA);
if (arms['quarantine-suite']) summary.quarantineSuite = quarantineOf(arms['quarantine-suite']);
if (arms['quarantine-files']) summary.quarantineFiles = quarantineOf(arms['quarantine-files']);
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
const seqRunR = (s: number) => R.seqs.indexOf(s) + 1;
const countsR = attemptCounts(R.db);
// the retries arm's outcomes with another digest in place of each test's (by line): the
// quarantine-suite arm's (the suite's) or the quarantine-files arm's (the files each test touches,
// whole) at the same run (the code at a run is the same in every arm)
const others = ([["the suite's", 'quarantine-suite'], ["each test's files'", 'quarantine-files']] as const)
  .filter(([, arm]) => arms[arm])
  .map(([label, arm]) => {
    const S = arms[arm];
    const src = new Map(S.verdicts.map((v) => [`${v.test_id}\0${S.runOf.get(v.invocation_id)}`, v.sources]));
    const to = <T extends { invocation_id: string; test_id: string; sources: string | null }>(v: T): T => ({ ...v, sources: src.get(`${v.test_id}\0${R.runOf.get(v.invocation_id)}`) ?? v.sources });
    return { label, to };
  });
const detections: Detection[] = [];
for (const policy of [DEFAULT_POLICY, { ...DEFAULT_POLICY, activate: 3 }]) {
  detections.push(detect('retries only', R.verdicts.map((v) => ({ ...v, sources: null })), countsR, policy, seqRunR));
  detections.push(detect('first attempts across runs', R.firstAttempts, countsR, policy, seqRunR));
  detections.push(detect('both (proctor)', R.verdicts, countsR, policy, seqRunR));
  for (const o of others) {
    detections.push(detect(`first attempts across runs, ${o.label} digest`, R.firstAttempts.map(o.to), countsR, policy, seqRunR));
    detections.push(detect(`both (proctor), ${o.label} digest`, R.verdicts.map(o.to), countsR, policy, seqRunR));
  }
}
summary.detections = detections;

// each test's digest or its suite's, on the same outcomes (the retries arm): the flake evidence, and
// the verdicts of quarantined tests on code they had not passed on (the watch looks at them; outside
// the breaks, a failure there is a flake the watch retries for nothing)
const firstFailed = new Set(R.results.filter((x) => x.attempt === 0 && x.status === 'FAILED').map((x) => `${x.invocation_id}\0${x.test_id}`));
const paired = (digest: string, vs: VerdictRow[]) => {
  const ts = analyze(vs, countsR);
  const logs = new Map(ts.map((t) => [t.testId, t.quarantineLog]));
  const qAt = (id: string, run: number) => (logs.get(id) ?? []).some((q) => q.since < R.seqs[run - 1] && (q.released === undefined || R.seqs[run - 1] <= q.released));
  const x = { digest, flakyEvidence: ts.filter((t) => truth.flaky[t.testId]).reduce((n, t) => n + t.evidence, 0), onNewCode: 0, onNewCodeOutsideBreaks: 0, failedFirst: 0, failedFirstOutsideBreaks: 0, outside: [] as string[] };
  const passed = new Map<string, Set<string>>();
  for (const v of [...vs].sort((p, q) => p.seq - q.seq)) {
    const run = R.runOf.get(v.invocation_id)!;
    const seen = passed.get(v.test_id) ?? new Set<string>();
    if (qAt(v.test_id, run) && v.sources && !seen.has(v.sources)) {
      const outside = !brokenAt(v.test_id, run);
      x.onNewCode++;
      if (outside) {
        x.onNewCodeOutsideBreaks++;
        x.outside.push(`${run} ${v.test_id}`);
      }
      if (firstFailed.has(`${v.invocation_id}\0${v.test_id}`)) {
        x.failedFirst++;
        if (outside) x.failedFirstOutsideBreaks++;
      }
    }
    if ((v.verdict === 'PASSED' || v.verdict === 'FLAKY') && v.sources) passed.set(v.test_id, seen.add(v.sources));
  }
  return x;
};
if (others.length) summary.paired = [paired("each test's", R.verdicts), ...others.map((o) => paired(o.label.replace(/'$/, ''), R.verdicts.map(o.to)))];
summary.runsLog = runs;

// cause lines (src/causes.ts), as the run that ends has them: where truth.json's cause ranks; a test
// with none (timing, both ways on a line its coverage cannot split) should get none
const causeArm: Arm = arms.retries ? 'retries' : ARM_LIST[0];
summary.causes = {
  arm: causeArm,
  tests: Object.entries(truth.flaky).map(([id, f]) => {
    const R = arms[causeArm];
    const vh = R.db.spectraTests().find((t) => t.test_id === id)?.variant_hash;
    const c = vh ? ((x) => causesOf(x.spectra, x.keys, 10))(R.db.spectraOf(id, vh)) : undefined;
    // the cause's line, or the piece of it from \`from\` on where truth.json names one
    const isCause = (l: { file: string; text: string; at?: number }) =>
      l.file === f.cause!.file && l.text === f.cause!.text && (f.cause!.from === undefined || (l.at !== undefined && l.text.slice(l.at) === f.cause!.from));
    // its rank among the lines shown, ties sharing it (1 + the lines byRank puts before it: a higher
    // score, or the same score and less of the stack), and the lines tied with it
    const at = c && f.cause ? c.lines.findIndex(isCause) : -1;
    const rank = at >= 0 ? 1 + c!.lines.filter((l) => byRank(l, c!.lines[at]) < 0).length : 0;
    const tied = at >= 0 ? c!.lines.filter((l, i) => i !== at && byRank(l, c!.lines[at]) === 0).length : 0;
    // ties the stack broke: lines of the cause's score it put after the cause
    const parted = at >= 0 ? c!.lines.filter((l) => Math.abs(l.score - c!.lines[at].score) <= 1e-9 && byRank(l, c!.lines[at]) > 0).length : 0;
    return {
      test: id,
      failing: c?.failing ?? 0,
      apart: c?.apart ?? 0,
      passing: c?.passing ?? 0,
      expected: f.cause ?? null,
      rank: rank || null,
      tied,
      parted,
      top: (c?.lines ?? []).slice(0, 3).map((l) => ({ file: l.file, text: keyText(l), ef: l.ef, ep: l.ep, stack: l.stack, score: Number(l.score.toFixed(3)) })),
    };
  }),
};

const json = `${resultsBase}.json`;
writeFileSync(json, JSON.stringify(summary, null, 2) + '\n');

// ---- markdown
const short = (id: string) => id.replace(/^flaky-/, '').replace(/:\/\/.*#/, ': ');
const md: string[] = [`# flaky-sim ${date}`, '', `${N} runs per arm; ${CHANGES.map((c) => c.name).join('; ')}.`, ''];
md.push(
  '## Runs',
  '',
  'Failed by flakes: runs with a FAILED verdict of a test the code did not break at the time.',
  '',
  '| arm | failed by flakes | without retries, failed by flakes | failed runs outside the breaks | retry attempts | past the suites\' retries | retries of quarantined tests | exonerated | of those, not enough to tell | sources per test | quarantined, on new code | flake evidence | total time |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
);
for (const [arm, o] of Object.entries(outcomes))
  md.push(`| ${arm} | ${o.failedRunsByFlakes} | ${o.failedRunsByFlakesWithoutRetries} | ${o.failedRunsOutsideBreaks} | ${o.retryAttempts} | ${o.beyondRetries} | ${o.quarantinedRetries} | ${o.exonerated} | ${o.notEnoughToTell} | ${o.sourcesPerTest} | ${o.quarantinedOnNewCode} | ${o.flakyEvidence} | ${o.wallS}s |`);
for (const [arm, o] of Object.entries(outcomes)) md.push('', `${arm}: failed by flakes: ${Object.entries(o.failedBy).map(([id, rs]) => `${short(id)} (runs ${rs.join(', ')})`).join('; ') || 'none'}`);
md.push('', '## The breaks', '', 'Runs the break failed (a FAILED verdict of a broken test), of the runs it lasted; first caught: 1 = its first run.', '');
md.push('| break | runs | tests | arm | quarantined at its start | runs it failed | first caught |', '|---|---|---|---|---|---:|---:|');
WINDOWS.forEach((w, i) => {
  for (const [arm, o] of Object.entries(outcomes)) {
    const b = o.breaks[i];
    md.push(`| ${w.name} | ${w.from}–${w.until - 1} | ${w.tests.map(short).join(', ')} | ${arm} | ${b.quarantinedAtStart.map(short).join(', ') || 'no'} | ${b.caughtRuns} / ${w.until - w.from} | ${b.firstCaught ?? '-'} |`);
  }
});
md.push('', "## The watch's alarms", '', '| arm | run | test | a real break | attempts | note |', '|---|---:|---|---|---:|---|');
for (const x of summary.alarms as { arm: string; run: number; test: string; real: boolean; sinceBreak: number | null; attempts: number; note: string }[])
  md.push(`| ${x.arm} | ${x.run} | ${short(x.test)} | ${x.real ? `yes (its run ${x.sinceBreak})` : '**no**'} | ${x.attempts} | ${x.note.replace(/\|/g, '\\|')} |`);
md.push('', '## Detection (offline, retries arm)', '', `Runs from the onset to the first quarantine (1 = the onset run); - = never.`, '');
const ids = Object.keys(truth.flaky);
md.push(`| detector | activate | ${ids.map(short).join(' | ')} | recall | precision | false positives |`, `|---|---:|${ids.map(() => '---:').join('|')}|---:|---:|---|`);
for (const d of detections) md.push(`| ${d.detector} | ${d.policy.activate} | ${ids.map((id) => d.delays[id] ?? '-').join(' | ')} | ${d.recall.toFixed(2)} | ${d.precision.toFixed(2)} | ${d.falsePositives.map(short).join(', ') || '-'} |`);
if (summary.paired) {
  md.push('', "## Each test's digest or another (offline, retries arm)", '', "The retries arm's outcomes, with the sources as recorded (each test's, by line) and with the quarantine-suite arm's (the suite's) or the quarantine-files arm's (each test's files, whole) at the same run. On new code: verdicts of quarantined tests on code they had not passed on; failed first: of those, the first attempt failed (the watch retries it).", '');
  md.push('| digest | flake evidence | on new code | outside the breaks | failed first | outside the breaks |', '|---|---:|---:|---:|---:|---:|');
  for (const x of summary.paired as ReturnType<typeof paired>[]) md.push(`| ${x.digest} | ${x.flakyEvidence} | ${x.onNewCode} | ${x.onNewCodeOutsideBreaks} | ${x.failedFirst} | ${x.failedFirstOutsideBreaks} |`);
  for (const x of summary.paired as ReturnType<typeof paired>[]) md.push('', `${x.digest}: on new code outside the breaks: ${x.outside.map((o) => `run ${o.split(' ')[0]} ${short(o.slice(o.indexOf(' ') + 1))}`).join('; ') || 'none'}`);
}
for (const [arm, qs] of [['quarantine', summary.quarantine], ['quarantine-suite', summary.quarantineSuite], ['quarantine-files', summary.quarantineFiles]] as const) {
  if (!qs) continue;
  md.push('', `## Quarantine (${arm} arm)`, '', '| test | truth | in–out (runs) |', '|---|---|---|');
  for (const q of qs as { test: string; truth: string; log: [number, number | null][] }[]) md.push(`| ${short(q.test)} | ${q.truth} | ${q.log.map(([i, o]) => `${i}–${o ?? ''}`).join(', ')} |`);
}
const fr = summary.fixReleased as { releasedAtRun: number | null; runsAfterFix: number | null };
md.push('', `The fixed debounce test came out at run ${fr.releasedAtRun ?? '-'} (${fr.runsAfterFix ?? '-'} runs after the fix at run ${F}).`);
md.push('', '## Changepoints (quarantine arm)', '', '| test | at run | found at run | before → after | sources changed |', '|---|---:|---:|---|---|');
for (const c of summary.changepoints as { test: string; run: number; foundAtRun: number; before: number; after: number; sourcesChanged: boolean }[])
  md.push(`| ${short(c.test)} | ${c.run} | ${c.foundAtRun} | ${c.before} → ${c.after} | ${c.sourcesChanged ? 'yes' : 'no'} |`);
md.push('', '## The broken tests (quarantine arm)', '', '| test | quarantined | evidence | segments |', '|---|---|---:|---|');
for (const b of summary.broken as { test: string; quarantined: boolean; evidence: number; segments?: string[] }[]) md.push(`| ${short(b.test)} | ${b.quarantined ? 'yes' : 'no'} | ${b.evidence} | ${(b.segments ?? []).join('; ')} |`);
{
  const cz = summary.causes as { arm: string; tests: { test: string; failing: number; passing: number; apart?: number; tied?: number; parted?: number; expected: { file: string; text: string; from?: string } | null; rank: number | null; top: { file: string; text: string; ef: number; ep: number; stack?: number; score: number }[] }[] };
  md.push('', `## Cause lines (${cz.arm} arm)`, '', "The lines the flaky test's failing attempts ran more than its passing ones (Ochiai, src/causes.ts), over its attempts with coverage per test in the arm's DB as the runs end, on code that both passed and failed (apart: those on code that only passed or only failed, left out); truth.json's cause line and its rank (1 = first; of one score, the lines the failing attempts' stacks name where they failed come after the rest, and lines of the same score and stack share a rank: + n says how many share it, and − n how many of the cause's score the stack put after it; stack k: k failing attempts' stacks name the line).", '');
  md.push('| test | attempts failing / passing (apart) | cause (truth) | rank | first lines (score, failing, passing) |', '|---|---:|---|---:|---|');
  for (const t of cz.tests)
    md.push(
      `| ${short(t.test)} | ${t.failing} / ${t.passing}${t.apart ? ` (${t.apart})` : ''} | ${t.expected ? `\`${t.expected.from !== undefined ? `${t.expected.text.slice(0, t.expected.text.length - t.expected.from.length)}▸${t.expected.from}` : t.expected.text}\`` : `none (${truth.flaky[t.test].causeWhy ?? ''})`} | ${t.expected ? (t.rank ? `${t.rank}${t.tied ? ` (+${t.tied})` : ''}${t.parted ? ` (−${t.parted})` : ''}` : '-') : ''} | ${t.top.map((l) => `\`${l.text.replace(/\|/g, '\\|')}\` ${l.score.toFixed(2)} ${l.ef}/${l.ep}${l.stack ? ` (stack ${l.stack})` : ''}`).join('<br>') || '-'} |`,
    );
}
writeFileSync(json.replace(/\.json$/, '.md'), md.join('\n') + '\n');
for (const r of Object.values(arms)) r.db.close();
console.log(md.join('\n'));
if (!existsSync(json)) process.exit(1);
