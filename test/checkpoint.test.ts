// A run's checkpoint (src/checkpoint.ts, §86): what passed in the runs of this code, so that a run
// again of it (--resume; the CI's "Re-run failed jobs") runs only the rest

import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Checkpoint, CHECKPOINT_FILE, carriedOf, type CodeKey, codeKeyOf, nextCheckpoint, passedUnits, readCheckpoint, resumeSwitch, suiteDigest, writeCheckpoint } from '../src/checkpoint.ts';
import type { BatchRun, RunResult } from '../src/executor.ts';
import { readKpis } from '../src/kpi.ts';
import type { SuiteSpec, Unit } from '../src/model.ts';
import type { TestCase } from '../src/results.ts';
import { type TestVerdict, verdictsOf } from '../src/verdict.ts';
import { tempDir } from './tmp.ts';

const suite = (name: string, extra: Partial<SuiteSpec> = {}): SuiteSpec => ({ name, adapter: 'command', cwd: '.', ...extra }) as SuiteSpec;
const tc = (file: string | undefined, name: string, status: TestCase['status'], attempt?: number): TestCase => ({ suite: 's', ...(file !== undefined ? { file } : {}), name: [name], status, ...(attempt ? { attempt } : {}) });
function run(id: string, paths: (string | Unit)[], cases: TestCase[], o: Partial<BatchRun> = {}): BatchRun {
  const units = paths.map((p) => (typeof p === 'string' ? { suite: 's', path: p } : p));
  return { batch: { id, suite: 's', units, workers: 1, estMs: 1 }, startMs: 0, endMs: 1, code: cases.some((c) => c.status === 'failed') ? 1 : 0, units: [], residualMs: 0, cases, ...o };
}
const result = (batches: BatchRun[]): RunResult => ({ strategy: 'optimized', cores: 2, wallMs: 1, ok: false, batches, services: [] });
const verdictsOfRun = (r: RunResult): TestVerdict[] => verdictsOf(r.batches.flatMap((b) => [b, ...(b.retries ?? [])]).flatMap((b) => b.cases ?? []));

test('passedUnits: a unit passes when it ran whole, its tests told and none failed for good, in a batch that ended for a reason its tests give', () => {
  const r = result([
    // a passes, b fails: a's batch failed because of b, a passed
    run('s#1', ['a', 'b'], [tc('a', 'a1', 'passed'), tc('b', 'b1', 'failed')]),
    // --bail killed it: its tests did not all run
    run('s#2', ['c'], [tc('c', 'c1', 'passed')], { stopped: true }),
    // it died with no test saying why
    run('s#3', ['d'], [tc('d', 'd1', 'passed')], { code: 1, error: 'killed' }),
    // e failed, then passed on its retry (flaky): it passed; f passed
    run('s#4', ['e', 'f'], [tc('e', 'e1', 'failed'), tc('f', 'f1', 'passed')], { retries: [run('s#4~1', ['e'], [tc('e', 'e1', 'passed', 1)])] }),
    // a failure no unit can be named for: none of the batch passes
    run('s#5', ['g', 'h'], [tc('g', 'g1', 'passed'), tc(undefined, 'whole', 'failed')]),
    // a unit that ran some of its tests (an --affected pick) did not pass whole; one that told nothing did not pass
    run('s#6', [{ suite: 's', path: 'i', tests: [['i1']] }, 'j'], [tc('i', 'i1', 'passed')]),
    // skipped tests are not a failure
    run('s#7', ['k'], [tc('k', 'k1', 'skipped')]),
  ]);
  assert.deepEqual([...(passedUnits(r, verdictsOfRun(r)).get('s') ?? [])].sort(), ['a', 'e', 'f', 'k']);
  // a retry that died with no test saying why: the batch passes nothing
  const died = result([run('s#1', ['a', 'b'], [tc('a', 'a1', 'passed'), tc('b', 'b1', 'failed')], { retries: [run('s#1~1', ['b'], [], { code: 1, error: 'segfault' })] })]);
  assert.equal(passedUnits(died, verdictsOfRun(died)).size, 0);
});

test('passedUnits: of a batch the run stopped (--bail, --budget), the units that told as many tests as they have, all passed (§98)', () => {
  const r = result([
    // a told its 2 tests, b 1 of its 2 (cut in its second), c none; d failed; e has no count (it never ran whole)
    run('s#1', ['a', 'b', 'c', 'd', 'e'], [tc('a', 'a1', 'passed'), tc('a', 'a2', 'skipped'), tc('b', 'b1', 'passed'), tc('d', 'd1', 'failed'), tc('e', 'e1', 'passed')], { stopped: true, code: 143, error: 'stopped' }),
  ]);
  const tests: Record<string, number> = { a: 2, b: 2, c: 1, d: 1 };
  assert.deepEqual([...(passedUnits(r, verdictsOfRun(r), (s, p) => (s === 's' ? tests[p] : undefined)).get('s') ?? [])], ['a']);
  // with no counts: none, as before
  assert.equal(passedUnits(r, verdictsOfRun(r)).size, 0);
  // a count of 0 is none known
  assert.equal(passedUnits(r, verdictsOfRun(r), () => 0).size, 0);
  // a failure no unit can be named for: none of the batch passes, stopped or not
  const unnamed = result([run('s#1', ['a'], [tc('a', 'a1', 'passed'), tc(undefined, 'whole', 'failed')], { stopped: true })]);
  assert.equal(passedUnits(unnamed, verdictsOfRun(unnamed), () => 1).size, 0);
});

test('resumeSwitch: PPR_RESUME off, 0, false, no turn --resume off; on, 1, true, yes or unset leave it on; anything else is not a value', () => {
  for (const v of [undefined, '', 'on', '1', 'TRUE', ' yes ']) assert.equal(resumeSwitch(v), 'on', String(v));
  for (const v of ['off', '0', 'False', 'no']) assert.equal(resumeSwitch(v), 'off', v);
  for (const v of ['maybe', '2', 'full']) assert.equal(resumeSwitch(v), undefined, v);
});

const key = (k: string, o: Partial<CodeKey> = {}): CodeKey => ({ key: k, of: `code ${k}`, ...o });
const units = (m: Record<string, string[]>) => new Map(Object.entries(m).map(([s, ps]) => [s, ps.map((path) => ({ suite: s, path }))]));
const sets = (m: Record<string, string[]>) => new Map(Object.entries(m).map(([s, ps]) => [s, new Set(ps)]));
const plain = (m: Map<string, Set<string>>) => Object.fromEntries([...m].map(([s, ps]) => [s, [...ps].sort()]));

test('carriedOf: the units of the same code and suite config that are still units; why not, in words', () => {
  const s = suite('s');
  const t = suite('t');
  const cp: Checkpoint = { v: 1, key: 'k1', of: 'code k1', at: 0, attempt: 1, suites: { s: { digest: suiteDigest(s), passed: ['a', 'b', 'gone'] }, t: { digest: suiteDigest(t), passed: ['x'] } } };
  assert.deepEqual(plain(carriedOf(cp, key('k1'), [s, t], units({ s: ['a', 'b', 'c'], t: ['x'] })).carried), { s: ['a', 'b'], t: ['x'] });
  // t's config changed: its units are not carried
  assert.deepEqual(plain(carriedOf(cp, key('k1'), [s, suite('t', { defaultWorkers: 3 })], units({ s: ['a'], t: ['x'] })).carried), { s: ['a'] });
  assert.equal(carriedOf(undefined, key('k1'), [s], units({ s: ['a'] })).why, 'no checkpoint yet');
  const other = carriedOf(cp, key('k2'), [s], units({ s: ['a'] }));
  assert.equal(other.carried.size, 0);
  assert.equal(other.why, 'the checkpoint is of code k1, this run of code k2');
  // git's: the files that differ, by name (on the same commit)
  const g = { ...cp, of: 'abc1234 with 2 changed files', files: { 'src/a.js': ' M 1', 'src/b.js': ' M 2' } };
  assert.equal(carriedOf(g, key('k3', { of: 'abc1234 with 1 changed file', files: { 'src/a.js': ' M 9' } }), [s], units({ s: ['a'] })).why, 'the checkpoint is of abc1234 with 2 changed files, this run of abc1234 with 1 changed file (they differ in src/a.js, src/b.js)');
});

test('nextCheckpoint: of the same code, what it had without what ran now, then what passed now; of other code, what passed now', () => {
  const s = suite('s');
  const old: Checkpoint = { v: 1, key: 'k1', of: 'code k1', at: 0, suites: { s: { digest: suiteDigest(s), passed: ['a', 'b', 'x'] } } };
  // a ran again and failed (a run without --resume), c passed; b and x did not run
  const same = nextCheckpoint(old, key('k1', { attempt: 2 }), [s], sets({ s: ['a', 'c'] }), sets({ s: ['c'] }), 5);
  assert.deepEqual(same, { v: 1, key: 'k1', of: 'code k1', at: 5, attempt: 2, suites: { s: { digest: suiteDigest(s), passed: ['b', 'c', 'x'] } } });
  assert.deepEqual(nextCheckpoint(old, key('k2'), [s], sets({ s: ['c'] }), sets({ s: ['c'] }), 5).suites, { s: { digest: suiteDigest(s), passed: ['c'] } });
  // the suite's config changed: what it had goes
  const s2 = suite('s', { retries: 2 });
  assert.deepEqual(nextCheckpoint(old, key('k1'), [s2], sets({}), sets({ s: ['c'] }), 5).suites, { s: { digest: suiteDigest(s2), passed: ['c'] } });
  // written and read back; a torn or foreign file is no checkpoint
  const dir = tempDir('proctor-cp-');
  const f = join(dir, CHECKPOINT_FILE);
  writeCheckpoint(f, same);
  assert.deepEqual(readCheckpoint(f), same);
  writeFileSync(f, '{"v":1,"key"');
  assert.equal(readCheckpoint(f), undefined);
  writeFileSync(f, '{"v":2}');
  assert.equal(readCheckpoint(f), undefined);
  assert.equal(readCheckpoint(join(dir, 'none.json')), undefined);
});

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: dir, encoding: 'utf8' });

test('codeKeyOf: PPR_RESUME_KEY, else the GitHub run and commit, else git: HEAD with the changed files by content, not ppr\'s own nor untracked outputs', async () => {
  const dir = tempDir('proctor-cpkey-');
  const env = { PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: dirname(dir) };
  assert.match(((await codeKeyOf(dir, { env })) as { none: string }).none, /not a git work tree/);
  assert.deepEqual(await codeKeyOf(dir, { env: { ...env, PPR_RESUME_KEY: 'pipeline-7', GITHUB_RUN_ID: '1', GITHUB_SHA: 'f'.repeat(40) } }), { key: 'env:pipeline-7', of: 'PPR_RESUME_KEY pipeline-7' });
  assert.deepEqual(await codeKeyOf(dir, { env: { ...env, GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '42', GITHUB_JOB: 'test', GITHUB_SHA: 'abcdef0123', GITHUB_RUN_ATTEMPT: '2' } }), {
    key: 'github:o/r:42:test:abcdef0123',
    of: 'run 42 of abcdef0',
    attempt: 2,
  });
  git(dir, 'init', '-q');
  writeFileSync(join(dir, 'a.js'), 'a\n');
  git(dir, 'add', 'a.js');
  git(dir, 'commit', '-qm', 'a');
  const clean = (await codeKeyOf(dir, { env })) as CodeKey;
  assert.match(clean.key, /^git:[0-9a-f]{64}$/);
  assert.match(clean.of, /^[0-9a-f]{7}$/);
  assert.equal(clean.files, undefined);
  // ppr's state and the results database, untracked outputs (coverage/, test-results/): the same code
  mkdirSync(join(dir, '.proctor', 'cfg'), { recursive: true });
  writeFileSync(join(dir, '.proctor', 'cfg', 'history.json'), '{}');
  writeFileSync(join(dir, 'results.db-wal'), 'x');
  mkdirSync(join(dir, 'coverage'));
  writeFileSync(join(dir, 'coverage', 'out.json'), '{}');
  const ex = { env, exclude: [join(dir, '.proctor'), ...['', '-wal'].map((x) => join(dir, 'results.db') + x)] };
  assert.deepEqual(await codeKeyOf(dir, ex), clean);
  // a change: another key, the file by name; the change undone: the same key again
  writeFileSync(join(dir, 'a.js'), 'b\n');
  const changed = (await codeKeyOf(dir, ex)) as CodeKey;
  assert.notEqual(changed.key, clean.key);
  assert.equal(changed.of, `${clean.of} with 1 changed file`);
  assert.deepEqual(Object.keys(changed.files!), ['a.js']);
  writeFileSync(join(dir, 'a.js'), 'c\n');
  assert.notEqual(((await codeKeyOf(dir, ex)) as CodeKey).key, changed.key, 'the content counts, not only that the file changed');
  writeFileSync(join(dir, 'a.js'), 'a\n');
  assert.equal(((await codeKeyOf(dir, ex)) as CodeKey).key, clean.key);
  // an untracked source
  writeFileSync(join(dir, 'b.test.js'), 'x\n');
  assert.deepEqual(Object.keys(((await codeKeyOf(dir, ex)) as CodeKey).files!), ['b.test.js']);
  rmSync(join(dir, 'b.test.js'));
  // a tracked file under an output's name counts
  mkdirSync(join(dir, 'target'));
  writeFileSync(join(dir, 'target', 'keep.txt'), '1\n');
  git(dir, 'add', 'target/keep.txt');
  git(dir, 'commit', '-qm', 'k');
  writeFileSync(join(dir, 'target', 'keep.txt'), '2\n');
  assert.deepEqual(Object.keys(((await codeKeyOf(dir, ex)) as CodeKey).files!), ['target/keep.txt']);
});

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
// not the CI's run this test may be in: the runs here name their code by PPR_RESUME_KEY
const NO_CI = { GITHUB_EVENT_NAME: '', GITHUB_RUN_ID: '', GITHUB_SHA: '', GITHUB_RUN_NUMBER: '', GITHUB_RUN_ATTEMPT: '', PROCTOR_RUN_ATTEMPT: '', CI: '', PPR_KPI_TAG: '', PPR_RESUME_KEY: '', PPR_RESUME: '' };
const ppr = (dir: string, args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [cli, ...args, '--config', join(dir, 'cfg.json')], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...NO_CI, ...env } });

/** node:test files a.test.js .. d.test.js; c's fails when RESUME_BREAK is set */
function nodeProject() {
  const dir = tempDir('proctor-resume-');
  mkdirSync(join(dir, 'test'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(
    join(dir, 'cfg.json'),
    JSON.stringify({
      cores: 2,
      services: [],
      suites: [{ name: 'unit', adapter: 'command', cwd: '.', defaultWorkers: 1, command: { run: ['node', '{ppr}/src/node-each.mjs', '--concurrency={workers}', '--', '{units}'], discover: { glob: 'test/*.test.js' }, format: 'tap' } }],
    }),
  );
  for (const n of ['a', 'b', 'c', 'd'])
    writeFileSync(join(dir, 'test', `${n}.test.js`), `import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('${n}', () => { ${n === 'c' ? "assert.ok(!process.env.RESUME_BREAK, 'broken');" : ''} });\n`);
  return dir;
}

test('run --resume: a run cut short (a cancel, a time out) leaves what its batches that ended passed; the run again runs the rest (§92)', async () => {
  const dir = tempDir('proctor-resume-cut-');
  mkdirSync(join(dir, 'test'));
  mkdirSync(join(dir, 'slow'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  const suiteOf = (name: string, glob: string) => ({ name, adapter: 'command', cwd: '.', defaultWorkers: 1, command: { run: ['node', '{ppr}/src/node-each.mjs', '--concurrency={workers}', '--', '{units}'], discover: { glob }, format: 'tap' } });
  writeFileSync(join(dir, 'cfg.json'), JSON.stringify({ cores: 2, services: [], suites: [suiteOf('unit', 'test/*.test.js'), suiteOf('slow', 'slow/*.test.js')] }));
  for (const n of ['a', 'b', 'c']) writeFileSync(join(dir, 'test', `${n}.test.js`), `import { test } from 'node:test';\ntest('${n}', () => {});\n`);
  // slow's test, under RESUME_HANG: says it runs, then runs on (until the run is killed)
  writeFileSync(
    join(dir, 'slow', 'd.test.js'),
    "import { test } from 'node:test';\nimport { writeFileSync } from 'node:fs';\ntest('d', async () => {\n  if (!process.env.RESUME_HANG) return;\n  writeFileSync('hang.pid', String(process.pid));\n  await new Promise((r) => setTimeout(r, 60000));\n});\n",
  );
  const cp = () => readCheckpoint(join(dir, '.proctor', 'cfg', CHECKPOINT_FILE));
  const passed = () => Object.fromEntries(Object.entries(cp()?.suites ?? {}).map(([s, e]) => [s, e.passed]));
  const until = async (f: () => boolean, ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (f()) return true;
    return f();
  };
  const run = spawn(process.execPath, [cli, 'run', '--resume', '--config', join(dir, 'cfg.json')], { cwd: dir, stdio: 'ignore', env: { ...process.env, ...NO_CI, PPR_RESUME_KEY: 'run-cut', RESUME_HANG: '1' } });
  const exited = new Promise((r) => run.on('close', r));
  try {
    // A suite can span several batches. Stop only once all three files are recorded while slow runs.
    assert.ok(await until(() => existsSync(join(dir, 'hang.pid')) && cp()?.suites.unit?.passed.length === 3, 30000), 'unit ended, slow runs');
    run.kill('SIGKILL');
    await exited;
    assert.deepEqual(passed(), { unit: ['test/a.test.js', 'test/b.test.js', 'test/c.test.js'] });
  } finally {
    run.kill('SIGKILL');
    try {
      process.kill(Number(readFileSync(join(dir, 'hang.pid'), 'utf8')), 'SIGKILL');
    } catch {
      // gone (the reaper killed it with the run)
    }
  }
  // the run again: slow's alone
  const r = ppr(dir, ['run', '--resume'], { PPR_RESUME_KEY: 'run-cut' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^resume: 3 units passed in PPR_RESUME_KEY run-cut, not run again; 1 to run$/m);
  assert.deepEqual(passed(), { slow: ['slow/d.test.js'], unit: ['test/a.test.js', 'test/b.test.js', 'test/c.test.js'] });
});

test('run --resume: a run again of the same code runs what did not pass; all again when all passed; of other code, all', () => {
  const dir = nodeProject();
  const state = join(dir, '.proctor', 'cfg');
  const kpi = () => readKpis(join(state, 'kpi.jsonl')).at(-1)!;
  // attempt 1: c fails; the checkpoint has a, b, d
  let r = ppr(dir, ['run', '--resume'], { PPR_RESUME_KEY: 'run-9', PROCTOR_RUN_ATTEMPT: '1', RESUME_BREAK: '1' });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /^resume: no checkpoint yet: running all$/m);
  const cp = JSON.parse(readFileSync(join(state, CHECKPOINT_FILE), 'utf8')) as Checkpoint;
  assert.deepEqual([cp.key, cp.attempt, cp.suites.unit.passed], ['env:run-9', 1, ['test/a.test.js', 'test/b.test.js', 'test/d.test.js']]);
  // attempt 2 (the cause gone): c alone
  r = ppr(dir, ['run', '--resume', '--reporter', 'tap'], { PPR_RESUME_KEY: 'run-9', PROCTOR_RUN_ATTEMPT: '2' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^resume: 3 units passed in PPR_RESUME_KEY run-9 \(attempt 1\), not run again; 1 to run$/m);
  assert.match(r.stderr, /^actual [\d.]+s \(estimated [\d.]+s\), ok=true; 3 units passed in attempt 1 \(--resume\)$/m);
  assert.deepEqual(r.stdout.match(/^ {4}# Subtest: .*$/gm), ['    # Subtest: test/c.test.js']);
  assert.match(r.stdout, /^# tests 1$/m);
  assert.deepEqual([kpi().units, kpi().carried], [1, 3]);
  assert.match(r.stderr, /^kpi: .*resumed: 3 units passed before/m);
  assert.deepEqual(JSON.parse(readFileSync(join(state, CHECKPOINT_FILE), 'utf8')).suites.unit.passed, ['test/a.test.js', 'test/b.test.js', 'test/c.test.js', 'test/d.test.js']);
  // attempt 3: everything passed already: a re-run to see again, all of it
  r = ppr(dir, ['run', '--resume'], { PPR_RESUME_KEY: 'run-9', PROCTOR_RUN_ATTEMPT: '3' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^resume: every unit passed in PPR_RESUME_KEY run-9 \(attempt 2\): running all again$/m);
  assert.deepEqual([kpi().units, kpi().carried], [4, undefined]);
  // other code: all, and why
  r = ppr(dir, ['run', '--resume'], { PPR_RESUME_KEY: 'run-10', RESUME_BREAK: '1' });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /^resume: the checkpoint is of PPR_RESUME_KEY run-9, this run of PPR_RESUME_KEY run-10: running all$/m);
  assert.equal(kpi().units, 4);
  // --no-record: the checkpoint stays as it was (run-10's: c failed)
  r = ppr(dir, ['run', '--resume', '--no-record'], { PPR_RESUME_KEY: 'run-10' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^resume: 3 units passed in PPR_RESUME_KEY run-10, not run again; 1 to run$/m);
  assert.deepEqual(JSON.parse(readFileSync(join(state, CHECKPOINT_FILE), 'utf8')).suites.unit.passed, ['test/a.test.js', 'test/b.test.js', 'test/d.test.js']);
  // PPR_RESUME=off: all of them under --resume (the checkpoint aside), and the checkpoint learns c passed
  r = ppr(dir, ['run', '--resume'], { PPR_RESUME_KEY: 'run-10', PPR_RESUME: 'off' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^resume: off \(PPR_RESUME=off\): running all, the checkpoint aside$/m);
  assert.deepEqual([kpi().units, kpi().carried], [4, undefined]);
  assert.deepEqual(JSON.parse(readFileSync(join(state, CHECKPOINT_FILE), 'utf8')).suites.unit.passed.length, 4);
  // not a value PPR_RESUME takes: a usage error, with the fix
  r = ppr(dir, ['run', '--resume'], { PPR_RESUME_KEY: 'run-10', PPR_RESUME: 'maybe' });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /^error: PPR_RESUME must be on or off, not maybe$/m);
  // without --resume, PPR_RESUME means nothing; all run
  r = ppr(dir, ['run'], { PPR_RESUME_KEY: 'run-10', PPR_RESUME: 'maybe' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(kpi().units, 4);
  // the KPIs' groups keep the resumed runs apart (attempt 2's, --no-record's)
  r = ppr(dir, ['kpi', '--json']);
  assert.deepEqual(
    JSON.parse(r.stdout).map((g: { key: string; runs: number }) => [g.key, g.runs]),
    [
      ['local makespan', 5],
      ['local makespan+resumed', 2],
    ],
  );
});
