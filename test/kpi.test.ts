// A run's KPIs (src/kpi.ts, docs/kpi.md): how soon it told, how far that was from the plan's
// estimates, and how well the change's predicted impact matched what failed

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { RunResult } from '../src/executor.ts';
import { appendKpi, KPI_KEEP, type KpiRecord, kpiEnv, kpiGroups, kpiLine, kpiOfRun, kpiText, quantile, readKpis } from '../src/kpi.ts';
import type { Batch, Plan, Unit } from '../src/model.ts';
import type { TestVerdict } from '../src/verdict.ts';
import { tempDir } from './tmp.ts';

const unit = (path: string): Unit => ({ suite: 's', path });
const batch = (id: string, paths: string[]): Batch => ({ id, suite: 's', units: paths.map(unit), workers: 1, estMs: 100 });

/** a plan whose schedule starts p (the probe) first, then a and b together, and c last */
function plan(): Plan {
  const probe = batch('s#probe', ['p.t']);
  const ab = batch('s#1', ['a.t', 'b.t']);
  const c = batch('s#2', ['c.t']);
  return {
    strategy: 'optimized',
    cores: 2,
    admitCores: 2,
    // the plan's batch order is not the order they start in: the schedule is
    batches: [c, ab, probe],
    schedule: [
      { batch: c, startMs: 300, endMs: 400 },
      { batch: ab, startMs: 100, endMs: 300 },
      { batch: probe, startMs: 0, endMs: 100 },
    ],
    estMakespanMs: 400,
    estVerdictMs: 150,
    estFailingVerdictMs: 120,
    estEndMs: 420,
    lowerBound: { ms: 400 } as Plan['lowerBound'],
  };
}

const verdict = (file: string, name: string, v: TestVerdict['verdict']): TestVerdict => ({ suite: 's', file, name: [name], verdict: v, attempts: v === 'failed' ? ['failed', 'failed'] : ['passed'] });
const result = (o: Partial<RunResult>): RunResult => ({ strategy: 'optimized', cores: 2, wallMs: 500, ok: true, batches: [], services: [], ...o });

test('kpiOfRun: the times from ppr start and from the run start, the estimates beside them', () => {
  const r = kpiOfRun({
    startedAt: 1000.4,
    endedAt: 2700,
    plan: plan(),
    result: result({ epochMs: 1200, wallMs: 1500, firstFailureMs: 120, verdictMs: 260, ok: false }),
    verdicts: [verdict('b.t', 'b1', 'failed'), verdict('a.t', 'a1', 'passed'), verdict('c.t', 'c1', 'skipped')],
    predicted: ['s:a.t', 's:b.t'],
    order: 'fail-first',
    bail: false,
    affected: false,
    env: {},
  });
  assert.equal(r.event, 'local');
  assert.equal(r.startedAt, 1000);
  assert.equal(r.startupMs, 200, 'ppr start to the run start');
  assert.equal(r.wallMs, 1500);
  assert.equal(r.firstFailureMs, 120);
  assert.equal(r.verdictMs, 260);
  assert.deepEqual([r.estWallMs, r.estVerdictMs, r.estFailingVerdictMs, r.estEndMs], [400, 150, 120, 420]);
  assert.equal(r.units, 4);
  assert.equal(r.tests, 2, 'a skipped test got no verdict');
  assert.deepEqual(r.failed, ['s:b.t > b1']);
  assert.deepEqual(r.failedUnits, ['s:b.t']);
  assert.deepEqual(r.escaped, []);
  // in the order the plan starts them: p, a, b, c (not the batches' order c, a, b, p)
  assert.equal(r.firstFailRank, 3);
  assert.equal(r.bailed, false);
});

test('firstRetryWaitMs follows the batch that failed first, even if a different batch retries first', () => {
  const attempt = (file: string, startMs: number, endMs: number) => ({
    batch: batch(file, [file]), startMs, endMs, code: 1, units: [], residualMs: 0,
  });
  const later = { ...attempt('b', 0, 55), firstFailureMs: 50, retries: [attempt('b', 60, 90)] };
  const first = { ...attempt('a', 0, 95), firstFailureMs: 10 };
  const record = (retries: ReturnType<typeof attempt>[]) => kpiOfRun({
    startedAt: 0, endedAt: 200, plan: plan(), verdicts: [], predicted: undefined,
    result: result({ firstFailureMs: 10, batches: [later, { ...first, retries }] }),
    order: 'fail-first', bail: false, affected: false, env: {},
  });
  assert.equal(record([]).firstRetryWaitMs, undefined);
  const kpi = record([attempt('a', 100, 130), attempt('a', 135, 155)]);
  assert.equal(kpi.firstRetryWaitMs, 90);
  assert.match(kpiLine(kpi), /first retry waited 90 ms/);
  const groups = kpiGroups([record([]), kpi]);
  assert.deepEqual(groups[0].firstRetryWait, [90, 90]);
  assert.match(kpiText(groups), /first failure → retry/);
});

test('firstFailRank: units the plan starts together share a place, whatever the order of its batches (§85)', () => {
  const xy = { ...batch('s#1', ['x.t', 'y.t']), workers: 2 };
  const z = batch('s#probe1', ['z.t']);
  const p: Plan = { ...plan(), batches: [xy, z], schedule: [{ batch: xy, startMs: 0, endMs: 100 }, { batch: z, startMs: 0, endMs: 50 }] };
  const place = (file: string) =>
    kpiOfRun({ startedAt: 0, endedAt: 10, plan: p, result: result({ ok: false }), verdicts: [verdict(file, 't', 'failed')], predicted: undefined, order: 'fail-first', bail: false, affected: false, env: {} }).firstFailRank;
  assert.equal(place('z.t'), 1, 'started with x and y, though its batch is listed after theirs');
  assert.equal(place('y.t'), 1, "on its batch's second worker");
  assert.equal(place('x.t'), 1);
});

test('kpiOfRun: the prediction counts only the planned units; a failure outside it escaped; no map, no prediction', () => {
  const base = { startedAt: 0, endedAt: 10, plan: plan(), verdicts: [verdict('c.t', 'c1', 'failed'), verdict('./p.t', 'p1', 'failed')], order: 'makespan', bail: true, affected: false, env: {} };
  const r = kpiOfRun({ ...base, result: result({ ok: false, bail: { batch: 's#probe', atMs: 5, stopped: [], notStarted: [] } }), predicted: ['s:p.t', 'other:x.t', 's:p.t'] });
  assert.deepEqual(r.predicted, { units: ['s:p.t'] });
  // ./p.t is unit p.t (as the adapters match a case to its unit)
  assert.deepEqual(r.failedUnits.sort(), ['s:c.t', 's:p.t']);
  assert.deepEqual(r.escaped, ['s:c.t > c1']);
  assert.equal(r.firstFailRank, 1);
  assert.equal(r.bailed, true);
  const none = kpiOfRun({ ...base, result: result({ ok: false }), predicted: undefined });
  assert.equal(none.predicted, undefined);
  assert.deepEqual(none.escaped, [], 'without a prediction nothing escaped it');
});

test('kpiEnv: the CI run it was, else local; PPR_KPI_TAG', () => {
  assert.deepEqual(kpiEnv({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/1/merge', GITHUB_SHA: 'abc', GITHUB_RUN_ID: '42', PPR_KPI_TAG: 'm1' }), {
    event: 'pull_request',
    ref: 'refs/pull/1/merge',
    sha: 'abc',
    runId: '42',
    tag: 'm1',
  });
  assert.deepEqual(kpiEnv({ CI: 'true' }), { event: 'ci' });
  assert.deepEqual(kpiEnv({}), { event: 'local' });
});

test('quantile: between the nearest values', () => {
  assert.equal(quantile([], 0.5), undefined);
  assert.equal(quantile([3], 0.9), 3);
  assert.equal(quantile([1, 9], 0.5), 5);
  assert.equal(quantile([4, 1, 3, 2, 5], 0.5), 3);
  assert.equal(quantile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 0.9), 10);
});

const rec = (o: Partial<KpiRecord>): KpiRecord => ({
  v: 1,
  startedAt: 0,
  endedAt: 0,
  event: 'pull_request',
  order: 'fail-first',
  bail: true,
  affected: false,
  units: 10,
  tests: 20,
  startupMs: 1000,
  wallMs: 10_000,
  estWallMs: 10_000,
  failed: [],
  failedUnits: [],
  escaped: [],
  bailed: false,
  ...o,
});

test('kpiGroups: by event and order; speed, the estimates\' errors, recall and precision of the prediction', () => {
  const rs = [
    // passing runs: 10s and 12s against 10s and 8s estimated (0 and +50%)
    rec({ wallMs: 10_000, estWallMs: 10_000, predicted: { units: ['s:a'] }, ci: { createdAt: -20_000, jobStartedAt: -15_000 }, endedAt: 11_000 }),
    rec({ wallMs: 12_000, estWallMs: 8_000, predicted: { units: ['s:a', 's:b'] } }),
    // failing: one predicted (2 tests, 1 escaped; 1 of 2 predicted units failed), one without a map (not in recall)
    rec({
      bailed: true,
      wallMs: 3000,
      verdictMs: 2000,
      // E[V] counts the passing runs' end too: the error is against E[V | a failure]
      estVerdictMs: 9000,
      estFailingVerdictMs: 1000,
      failed: ['s:a > t1', 's:z > t2'],
      failedUnits: ['s:a', 's:z'],
      escaped: ['s:z > t2'],
      predicted: { units: ['s:a', 's:b'] },
      firstFailRank: 1,
      startedAt: 0,
      startupMs: 1000,
      ci: { createdAt: -9000 },
    }),
    rec({ bailed: true, verdictMs: 4000, failed: ['s:q > t'], failedUnits: ['s:q'], firstFailRank: 3 }),
    rec({ event: 'push', order: 'makespan', bail: false }),
  ];
  const [pr, push] = kpiGroups(rs);
  assert.equal(pr.key, 'pull_request fail-first+bail');
  assert.equal(push.key, 'push makespan');
  assert.equal(pr.runs, 4);
  assert.deepEqual(pr.wall, [11_000, 11_800], 'the runs that ran to the end');
  assert.deepEqual(pr.verdict, [3000, 3800]);
  assert.deepEqual(pr.wallErr, [0.25, 0.25]);
  assert.deepEqual(pr.verdictErr, [1, 1]);
  // created at -9s, the run started at 1s, its verdict 2s later
  assert.deepEqual(pr.ciToVerdict, [12_000, 12_000]);
  assert.deepEqual(pr.ciToEnd, [31_000, 31_000]);
  assert.deepEqual(pr.ciSetup, [15_000, 15_000]);
  assert.deepEqual(pr.ciQueue, [5000, 5000]);
  assert.equal(pr.failingRuns, 2);
  assert.equal(pr.failedTests, 3);
  assert.equal(pr.escapedTests, 1, 'of the runs that predicted');
  assert.equal(pr.recall, 0.5);
  assert.equal(pr.precision, 0.5);
  assert.equal(pr.predictedShare, 0.2);
  assert.equal(pr.firstFailRank, 2);
  assert.equal(push.recall, undefined);
  assert.equal(push.verdict[0], undefined);
});

test('kpiText and kpiLine: lines, a Markdown table, one line for a run', () => {
  const gs = kpiGroups([rec({}), rec({ event: 'push' })]);
  const md = kpiText(gs, true).split('\n');
  assert.equal(md[0], '| KPI | pull_request fail-first+bail | push fail-first+bail |');
  assert.equal(md[1], '|---|---|---|');
  // no cell splits a row (a | in a label would)
  for (const l of md) assert.equal(l.split('|').length, md[0].split('|').length, l);
  assert.ok(md.some((l) => l.startsWith('| ppr: run (to the end) | 10.0s (p90 10.0s) |')), md.join('\n'));
  assert.match(kpiText(gs), /^pull_request fail-first\+bail\n {2}runs +1\n/);
  assert.equal(kpiText([]), 'no KPI records');
  assert.equal(
    kpiLine(rec({ verdictMs: 2000, estVerdictMs: 8000, estFailingVerdictMs: 1500, bailed: true, wallMs: 2100, failed: ['s:a > t'], predicted: { units: ['s:a'] }, firstFailRank: 1 })),
    'kpi: startup 1.0s; first failure for good 2.0s (expected 1.5s when one fails); bailed 2.1s (estimated 10.0s); predicted 1 of 10 units; 1 failed, 0 outside the prediction, the first failing unit #1 in the plan',
  );
});

test('--budget in the KPIs: its time, the units it left out, a run its time cut; cut runs are not runs to the end (§98)', () => {
  const base = { startedAt: 0, endedAt: 10, plan: plan(), verdicts: [], predicted: undefined, order: 'fail-first', bail: false, affected: false, env: {} };
  assert.deepEqual(kpiOfRun({ ...base, result: result({}), budget: { ms: 60_000, left: 3 } }).budget, { ms: 60_000, left: 3, cut: false });
  const cut = kpiOfRun({ ...base, result: result({ budget: { atMs: 500, stopped: ['s#1'], notStarted: ['s#2'] } }), budget: { ms: 60_000, left: 0 } });
  assert.deepEqual(cut.budget, { ms: 60_000, left: 0, cut: true });
  assert.equal(cut.bailed, false);
  assert.equal(kpiOfRun({ ...base, result: result({}) }).budget, undefined);
  assert.equal(kpiLine(rec({ budget: { ms: 60_000, left: 3, cut: true } })), 'kpi: startup 1.0s; cut at the budget 10.0s (estimated 10.0s), budget 60.0s: 3 units left out');
  assert.equal(kpiLine(rec({ budget: { ms: 60_000, left: 0, cut: false } })), 'kpi: startup 1.0s; ran 10.0s (estimated 10.0s), budget 60.0s: 0 units left out');
  const gs = kpiGroups([rec({}), rec({ budget: { ms: 60_000, left: 3, cut: true }, wallMs: 20_000, estWallMs: 10_000 }), rec({ budget: { ms: 60_000, left: 3, cut: false } })]);
  assert.deepEqual(gs.map((g) => [g.key, g.runs]), [['pull_request fail-first+bail', 1], ['pull_request fail-first+bail+budget', 2]]);
  // the time and the estimate's error from the run that ended only
  assert.deepEqual(gs[1].wall, [10_000, 10_000]);
  assert.deepEqual(gs[1].wallErr, [0, 0]);
});

test('appendKpi keeps the newest KPI_KEEP lines; readKpis skips a torn line', () => {
  const dir = tempDir('proctor-kpi-');
  const f = join(dir, 'kpi.jsonl');
  writeFileSync(f, `${Array.from({ length: KPI_KEEP }, (_, i) => JSON.stringify(rec({ startedAt: i }))).join('\n')}\n{"v":1,"start`);
  assert.equal(readKpis(f).length, KPI_KEEP);
  appendKpi(f, rec({ startedAt: -1 }));
  const rs = readKpis(f);
  assert.equal(rs.length, KPI_KEEP);
  assert.equal(rs.at(-1)!.startedAt, -1);
  assert.equal(rs[0].startedAt, 1, 'the oldest went, and the torn line');
  assert.doesNotMatch(readFileSync(f, 'utf8'), /"start\n/);
  // a torn last line under KPI_KEEP: the next line on a line of its own
  const g = join(dir, 'torn.jsonl');
  writeFileSync(g, `${JSON.stringify(rec({ startedAt: 7 }))}\n{"v":1,"sta`);
  appendKpi(g, rec({ startedAt: 8 }));
  assert.deepEqual(
    readKpis(g).map((x) => x.startedAt),
    [7, 8],
  );
  assert.deepEqual(readKpis(join(dir, 'none.jsonl')), []);
});

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const ppr = (dir: string, args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [cli, ...args, '--config', join(dir, 'cfg.json')], { cwd: dir, encoding: 'utf8', env: { ...process.env, GITHUB_EVENT_NAME: '', CI: '', PPR_KPI_TAG: '', ...env } });

/** node:test files a.test.js .. c.test.js on src/a.js ..; c's test fails when KPI_BREAK is set (no change to code: outside any prediction) */
function nodeProject() {
  const dir = tempDir('proctor-kpi-');
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'test'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(
    join(dir, 'cfg.json'),
    JSON.stringify({
      cores: 2,
      services: [],
      suites: [
        {
          name: 'unit',
          adapter: 'command',
          cwd: '.',
          defaultWorkers: 1,
          command: { run: ['node', '{ppr}/src/node-each.mjs', '--concurrency={workers}', '--coverage={out}/coverage', '--grep={grep}', '--', '{units}'], discover: { glob: 'test/*.test.js' }, format: 'tap' },
          coverage: { format: 'v8', path: 'coverage', include: ['src/**'], role: 'unit', inputs: ['src/**', 'test/**'] },
        },
      ],
    }),
  );
  for (const n of ['a', 'b', 'c']) {
    writeFileSync(join(dir, 'src', `${n}.js`), `export const ${n} = (x) => x + 1;\n`);
    writeFileSync(
      join(dir, 'test', `${n}.test.js`),
      [
        "import { test } from 'node:test';",
        "import assert from 'node:assert';",
        `import { ${n} } from '../src/${n}.js';`,
        `test('${n} adds one', () => { assert.equal(${n}(1), 2); ${n === 'c' ? "assert.ok(!process.env.KPI_BREAK, 'broken by the environment');" : ''} });`,
        '',
      ].join('\n'),
    );
  }
  return dir;
}

for (const individual of [true, false]) test(`a ${individual ? 'one-file' : 'grouped'} detector probe retries a failure before the tail and runs the tail on green`, () => {
  const dir = nodeProject();
  if (!individual) {
    // A custom launcher keeps the general command prior.
    const file = join(dir, 'cfg.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    cfg.suites[0].command.run.splice(1, 0, '--no-warnings');
    writeFileSync(file, JSON.stringify(cfg));
  }
  for (const file of ['d', 'e', 'f']) {
    writeFileSync(join(dir, 'test', file + '.test.js'), `import { test } from 'node:test'; test('${file}', () => {});`);
  }
  const args = ['--cores', '1', '--retries', '1', '--no-learn'];
  const baseline = ppr(dir, ['run', ...args]);
  assert.equal(baseline.status, 0, baseline.stderr);
  writeFileSync(join(dir, 'src', 'input.json'), '{}');
  const files = ['test/c.test.js', 'test/f.test.js'];
  writeFileSync(join(dir, 'hints.json'), JSON.stringify({ schemaVersion: 1, basis: 'snapshot', detections: files.map((file) => ({ file, kills: 1 })) }));
  args.push('--affected', '--mutator-selection', 'unit=hints.json', '--bail', '--no-record');
  const plan = JSON.parse(ppr(dir, ['plan', ...args, '--json']).stdout);
  assert.deepEqual(plan.batches.slice(0, individual ? 2 : 1).map((b: Batch) => b.units.map((u) => u.path)),
    individual ? files.map((file) => [file]) : [files]);
  assert.equal(plan.search.shapes.unit.detectorProbe, 2);
  const last = () => readKpis(join(dir, '.proctor', 'cfg', 'kpi.jsonl')).at(-1)!;
  const red = ppr(dir, ['run', ...args], { KPI_BREAK: '1' });
  assert.equal(red.status, 1, red.stderr);
  assert.equal(last().bailed, true);
  assert.deepEqual(last().failedUnits, ['unit:test/c.test.js']);
  assert.equal(last().tests, individual ? 1 : 2);
  assert.ok((last().firstRetryWaitMs ?? -1) >= 0);
  assert.match(red.stdout, /mutation probe: unit.*2/);
  const green = ppr(dir, ['run', ...args]);
  assert.equal(green.status, 0, green.stderr);
  assert.equal(last().tests, 6);
  assert.equal(last().firstRetryWaitMs, undefined);
});

test('a symlinked project joins V8 paths and mutator files in the affected plan and run', () => {
  const dir = join(tempDir('proctor-alias-'), 'alias');
  symlinkSync(nodeProject(), dir, 'junction');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const initial = ppr(dir, ['run']);
  assert.equal(initial.status, 0, initial.stderr);
  const hints = ['--mutator-selection', 'unit=hints.json'];
  writeFileSync(join(dir, 'hints.json'), JSON.stringify({ killers: [{ file: 'test/a.test.js', kills: 2 }, { file: 'test/b.test.js', kills: 1 }] }));
  writeFileSync(join(dir, 'src', 'b.js'), 'export const b = (x) => x + 2;\n');
  const run = ppr(dir, ['run', '--affected', '--no-learn', '--no-record', ...hints]);
  assert.equal(run.status, 1, run.stderr);
  const last = readKpis(join(dir, '.proctor', 'cfg', 'kpi.jsonl')).at(-1)!;
  assert.deepEqual(last.predicted?.units, ['unit:test/b.test.js']);
  assert.deepEqual(last.failed, ['unit:test/b.test.js > b adds one']);
  assert.deepEqual(last.escaped, []);
  assert.deepEqual(last.mutation, { matchedUnits: 1, mixedTies: 0 });
  const planned = ppr(dir, ['plan', '--affected', '--json', ...hints]);
  assert.equal(planned.status, 0, planned.stderr);
  const plan: Plan = JSON.parse(planned.stdout);
  assert.deepEqual(plan.batches.flatMap(b => b.units.map(u => u.path)), ['test/b.test.js']);
  assert.deepEqual(plan.mutation, last.mutation);
  writeFileSync(join(dir, 'src', 'b.js'), 'export const b = (x) => x + 1;\n');
  const empty = ppr(dir, ['plan', '--affected', '--json', ...hints]);
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(JSON.parse(empty.stdout), null);
});

test('run adds its KPIs to kpi.jsonl (the prediction from the coverage map, what failed, what escaped it); kpi sums them up', () => {
  const dir = nodeProject();
  const kpis = () => readKpis(join(dir, '.proctor', 'cfg', 'kpi.jsonl'));
  // the first run: no coverage map yet, nothing to predict from
  let r = ppr(dir, ['run']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^kpi: startup [\d.]+s; ran [\d.]+s \(estimated [\d.]+s\)$/m);
  assert.equal(kpis().length, 1);
  assert.equal(kpis()[0].predicted, undefined);
  // a change to b breaks b's test: the map predicts b, fail-first starts it first
  writeFileSync(join(dir, 'src', 'b.js'), 'export const b = (x) => x + 2;\n');
  r = ppr(dir, ['run', '--order', 'fail-first'], { PPR_KPI_TAG: 'b-broken' });
  assert.equal(r.status, 1, r.stderr);
  let k = kpis().at(-1)!;
  assert.deepEqual(k.predicted, { units: ['unit:test/b.test.js'] });
  assert.deepEqual(k.failed, ['unit:test/b.test.js > b adds one']);
  assert.deepEqual(k.escaped, []);
  assert.equal(k.firstFailRank, 1);
  assert.equal(k.tag, 'b-broken');
  assert.equal(k.order, 'fail-first');
  assert.ok(k.verdictMs! > 0 && k.verdictMs! <= k.wallMs, JSON.stringify(k));
  assert.ok(k.startupMs > 0 && k.startupMs < 30_000, JSON.stringify(k));
  assert.match(r.stdout, /^kpi: .*; predicted 1 of 3 units; 1 failed, 0 outside the prediction, the first failing unit #1 in the plan$/m);
  // b fixed (no code changed since the last run that passed it? b's code changed back: b is predicted again);
  // c broken by its environment: no code changed for it, so the prediction missed it
  writeFileSync(join(dir, 'src', 'b.js'), 'export const b = (x) => x + 1;\n');
  r = ppr(dir, ['run'], { KPI_BREAK: '1' });
  assert.equal(r.status, 1, r.stderr);
  k = kpis().at(-1)!;
  assert.deepEqual(k.failed, ['unit:test/c.test.js > c adds one']);
  assert.deepEqual(k.escaped, ['unit:test/c.test.js > c adds one']);
  assert.ok(!k.predicted!.units.includes('unit:test/c.test.js'));
  // --no-kpi: no line
  r = ppr(dir, ['run', '--no-kpi']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(kpis().length, 3);
  assert.doesNotMatch(r.stdout, /^kpi:/m);
  // kpi: the groups (the tag's own), --last, --json, --markdown
  r = ppr(dir, ['kpi', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const gs = JSON.parse(r.stdout);
  assert.deepEqual(
    gs.map((g: { key: string; runs: number }) => [g.key, g.runs]),
    [
      ['local makespan', 2],
      ['local [b-broken] fail-first', 1],
    ],
  );
  const ff = gs[1];
  assert.equal(ff.recall, 1);
  assert.equal(ff.precision, 1);
  assert.equal(gs[0].recall, 0, 'the one failure of the makespan runs escaped the prediction');
  r = ppr(dir, ['kpi', '--last', '1', '--markdown']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^\| KPI \| local makespan \|\n\|---\|---\|\n\| runs \| 1 \|/);
  r = ppr(dir, ['kpi', '--last', '0']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--last must be a whole number/);
  assert.match(readFileSync(join(dir, '.proctor', 'cfg', 'kpi.jsonl'), 'utf8'), /"event":"local"/);
});
