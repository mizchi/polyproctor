import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BatchRun } from '../src/executor.ts';
import { retryOf, runOk } from '../src/executor.ts';
import type { Batch, Config, Estimates, Unit } from '../src/model.ts';
import type { TestCase } from '../src/results.ts';
import { parseShard, refineShards, splitByCount, splitShards } from '../src/shard.ts';
import { verdictOf, verdictsOf } from '../src/verdict.ts';

const tc = (file: string, name: string, status: TestCase['status'], attempt?: number): TestCase => ({ suite: 's', file, name: [name], status, ...(attempt ? { attempt } : {}) });
const batch = (units: string[], workers = 3): Batch => ({ id: 's#1', suite: 's', units: units.map((path) => ({ suite: 's', path })), workers, estMs: 1000 });
const run = (b: Batch, code: number, cases: TestCase[], extra: Partial<BatchRun> = {}): BatchRun => ({ batch: b, startMs: 0, endMs: 1, code, units: [], residualMs: 0, cases, ...extra });

test('verdicts follow the ResultDB v2 rules', () => {
  assert.equal(verdictOf(['passed']), 'passed');
  assert.equal(verdictOf(['failed', 'failed']), 'failed');
  assert.equal(verdictOf(['failed', 'passed']), 'flaky');
  assert.equal(verdictOf(['skipped']), 'skipped');
  const vs = verdictsOf([tc('a', 'x', 'failed'), tc('a', 'x', 'passed', 1), tc('a', 'y', 'failed'), tc('b', 'x', 'passed')], (c) => (c.name[0] === 'y' ? { exonerate: 'quarantined' } : undefined));
  const by = Object.fromEntries(vs.map((v) => [`${v.file}:${v.name[0]}`, v]));
  assert.equal(by['a:x'].verdict, 'flaky');
  assert.deepEqual(by['a:x'].attempts, ['failed', 'passed']);
  assert.equal(by['a:y'].verdict, 'exonerated');
  assert.equal(by['a:y'].exonerated, 'quarantined');
  assert.equal(by['b:x'].verdict, 'passed');
});

test('a retry takes only the failed tests, grouped by their unit', () => {
  const b = batch(['a.test', 'b.test', 'c.test']);
  const r = retryOf(b, run(b, 1, [tc('a.test', 'x', 'failed'), tc('a.test', 'y', 'passed'), tc('c.test', 'z', 'failed'), tc('c.test', 'w', 'failed')]), 1)!;
  assert.equal(r.id, 's#1.retry1');
  assert.deepEqual(r.units, [
    { suite: 's', path: 'a.test', tests: [['x']] },
    { suite: 's', path: 'c.test', tests: [['z'], ['w']] },
  ]);
  assert.equal(r.workers, 3);
  assert.equal(retryOf(b, run(b, 1, [tc('a.test', 'x', 'failed')]), 1)!.workers, 1);
});

test('a crash without a failed test retries the whole batch; a passing batch is not retried', () => {
  const b = batch(['a.test', 'b.test']);
  assert.deepEqual(retryOf(b, run(b, 134, [tc('a.test', 'x', 'passed')]), 1)!.units, b.units);
  assert.equal(retryOf(b, run(b, 0, [tc('a.test', 'x', 'passed')]), 1), undefined);
  // a failure that names no unit of the batch: the whole batch again
  assert.deepEqual(retryOf(b, run(b, 1, [tc('elsewhere.test', 'x', 'failed')]), 1)!.units, b.units);
  // an exonerated (quarantined) failure is not retried
  assert.equal(retryOf(b, run(b, 1, [tc('a.test', 'x', 'failed')]), 1, () => false), undefined);
});

test("a unit's own failure (a file that does not load, named by its path) retries that unit whole, not the batch (§97)", () => {
  const b = batch(['a.test', 'b.test', 'c.test']);
  const load: TestCase = { suite: 's', name: ['b.test'], status: 'failed' };
  for (const c of [load, { ...load, file: 'b.test' }]) {
    assert.deepEqual(retryOf(b, run(b, 1, [c, tc('a.test', 'x', 'failed')]), 1)!.units, [{ suite: 's', path: 'b.test' }, { suite: 's', path: 'a.test', tests: [['x']] }]);
  }
  // a test of another file named as a unit is that file's test
  assert.deepEqual(retryOf(b, run(b, 1, [tc('a.test', 'b.test', 'failed')]), 1)!.units, [{ suite: 's', path: 'a.test', tests: [['b.test']] }]);
});

test('a run passes when every failure passed on a retry, and fails on a crash or a failure for good', () => {
  const b = batch(['a.test']);
  const flaky = run(b, 1, [tc('a.test', 'x', 'failed')], { retries: [run(b, 0, [tc('a.test', 'x', 'passed', 1)], { attempt: 1 })] });
  assert.equal(runOk([flaky]), true);
  const broken = run(b, 1, [tc('a.test', 'x', 'failed')], { retries: [run(b, 1, [tc('a.test', 'x', 'failed', 1)], { attempt: 1 })] });
  assert.equal(runOk([broken]), false);
  assert.equal(runOk([run(b, 1, [tc('a.test', 'x', 'failed')])], () => ({ exonerate: 'quarantined' })), true);
  assert.equal(runOk([run(b, 1, [tc('a.test', 'x', 'failed')])], () => ({ fail: 'broke while quarantined' })), false);
  assert.equal(runOk([run(b, 139, [tc('a.test', 'x', 'passed')])]), false);
  assert.equal(runOk([run(b, 0, [tc('a.test', 'x', 'passed')])]), true);
});

const est = (ms: Record<string, number>, overhead: Record<string, number> = {}): Estimates =>
  ({ unitMs: (u: Unit) => ms[u.path] ?? 100, overheadMs: (s: string) => overhead[s] ?? 0, serviceStartMs: () => 0 }) as unknown as Estimates;
const cfg = (suites: Config['suites']): Config => ({ cores: 4, services: [], suites });
const units = (suite: string, paths: string[]): [string, Unit[]] => [suite, paths.map((path) => ({ suite, path }))];

test('the split balances learned work where an equal count does not', () => {
  const ms = { a: 9000, b: 1000, c: 1000, d: 1000, e: 1000, f: 1000, g: 1000, h: 1000 };
  const u = new Map([units('e2e', Object.keys(ms))]);
  const config = cfg([{ name: 'e2e', adapter: 'command', cwd: '.' }]);
  const split = splitShards(2, { config, units: u, est: est(ms) });
  assert.deepEqual(split.workMs, [9000, 7000]);
  assert.deepEqual(split.shards[0].e2e.map((x) => x.path), ['a']);
  const count = splitByCount(2, u);
  assert.deepEqual(count.map((sh) => sh.e2e.length), [4, 4]);
  // the same input splits the same way (the digest every shard prints)
  assert.equal(splitShards(2, { config, units: u, est: est(ms) }).digest, split.digest);
});

test('a dear start-up keeps a suite together; an unsplittable suite goes whole', () => {
  const config = cfg([
    { name: 'pw', adapter: 'command', cwd: '.' },
    { name: 'node', adapter: 'command', cwd: '.' },
  ]);
  // shard 1 has the long node file; the browser suite costs 3s to start: both its files on shard 2,
  // which a second start would make 3s longer than putting p2 beside p1
  const a = splitShards(2, { config, units: new Map([units('pw', ['p1', 'p2']), units('node', ['n1'])]), est: est({ p1: 500, p2: 500, n1: 5000 }, { pw: 3000 }) });
  assert.equal(a.shards.filter((sh) => sh.pw).length, 1);
  assert.deepEqual(a.workMs, [5000, 4000]);
  // without a start-up cost the balance splits it; "splittable": false keeps it whole
  const u = new Map([units('pw', ['p1', 'p2']), units('node', ['n1', 'n2'])]);
  const ms = { p1: 500, p2: 500, n1: 2000, n2: 2000 };
  assert.equal(splitShards(2, { config, units: u, est: est(ms) }).shards.filter((sh) => sh.pw).length, 2);
  const whole = splitShards(2, { config: cfg([{ name: 'pw', adapter: 'command', cwd: '.', splittable: false }, { name: 'node', adapter: 'command', cwd: '.' }]), units: u, est: est(ms) });
  assert.equal(whole.shards.filter((sh) => sh.pw).length, 1);
  assert.deepEqual(parseShard('2/3'), { i: 2, n: 3 });
  assert.throws(() => parseShard('4/3'));
});

test('refining moves units off the costliest shard while that lowers the largest cost, the same way every time', () => {
  const ms = { a: 9000, b: 1000, c: 1000, d: 1000, e: 1000, f: 1000, g: 1000, h: 1000 };
  const u = new Map([units('e2e', Object.keys(ms))]);
  const x = { config: cfg([{ name: 'e2e', adapter: 'command', cwd: '.' }]), units: u, est: est(ms) };
  const lpt = splitShards(2, x);
  // a cost that is not the work: the number of units (as if each paid a fixed start-up)
  const count = (sh: Record<string, Unit[]>) => Object.values(sh).reduce((t, us) => t + us.length, 0);
  const r = refineShards(x, lpt, count);
  assert.deepEqual(r.costMs, [4, 4]);
  assert.equal(r.moves, 3);
  assert.deepEqual(r.shards.flatMap((sh) => sh.e2e.map((v) => v.path)).sort(), Object.keys(ms));
  assert.equal(refineShards(x, splitShards(2, x), count).digest, r.digest);
  assert.notEqual(r.digest, lpt.digest);
  // an unsplittable suite moves whole or not at all
  const y = { config: cfg([{ name: 'e2e', adapter: 'command', cwd: '.', splittable: false }, { name: 'n', adapter: 'command', cwd: '.' }]), units: new Map([units('e2e', ['p1', 'p2']), units('n', ['n1', 'n2', 'n3'])]), est: est({ p1: 100, p2: 100, n1: 5000, n2: 5000, n3: 5000 }) };
  const w = refineShards(y, splitShards(2, y), count);
  assert.equal(w.shards.filter((sh) => sh.e2e).length, 1);
  assert.equal(w.shards.find((sh) => sh.e2e)!.e2e.length, 2);
});
