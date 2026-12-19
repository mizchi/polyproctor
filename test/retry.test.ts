import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestCase } from '../src/results.ts';
import { ResultDb } from '../src/resultdb.ts';
import { flakeChance, flakeCounts, flakeRate, Q0, retriesWhenBroken, retryTriage } from '../src/retry.ts';
import { verdictsOf } from '../src/verdict.ts';

const failed = (name: string, ms: number, attempt = 0): TestCase & { attempt?: number } => ({ suite: 's', file: 'a.test', name: [name], status: 'failed', ms, message: 'boom', ...(attempt ? { attempt } : {}) });

test('retry: P(flake) after k failures, from the break chance and the flake rate', () => {
  // nothing broken: a failure is a flake whatever q is
  assert.equal(flakeChance(0, 0.01, 3), 1);
  // surely broken: never a flake
  assert.equal(flakeChance(1, 0.5, 1), 0);
  // each failure in a row multiplies the flake's odds by q
  const p1 = flakeChance(0.3, 0.02, 1);
  const p2 = flakeChance(0.3, 0.02, 2);
  assert.ok(Math.abs(p1 / (1 - p1) / (p2 / (1 - p2)) - 1 / 0.02) < 1e-9);
  // the rate: no history is the prior; a test's own attempts outweigh it as they add up
  assert.equal(flakeRate(undefined, undefined), Q0);
  assert.ok(flakeRate({ x: 0, n: 100 }, undefined) < 0.002);
  assert.ok(flakeRate({ x: 10, n: 50 }, undefined) > 0.15);
  // a flaky suite lifts its new tests
  assert.ok(flakeRate(undefined, { x: 30, n: 300 }) > 0.08);
});

test('retry: a slow failure the change explains stops; a cheap or flaky one, or one with no risk, keeps its retries', () => {
  const rule = (b: number | undefined, q: number) => retryTriage({ breakChance: () => b, flakeRate: () => q, retries: () => 2, redCostMs: 600_000 });
  // a 30s e2e test the change touches (b = 0.3), clean so far (q = 1%): P(flake) 2.3%, 14s of a red run for 30s
  const slow = failed('slow', 30_000);
  const t = rule(0.3, 0.01)(slow, [slow]);
  assert.ok(t && t !== 'retry' && 'fail' in t);
  assert.match((t as { fail: string }).fail, /^not retried: a flake is 2\.3% likely after 1 failed attempt .*not worth another 30\.0s$/);
  // the same at 5s: one more attempt, then not (P(flake) after 2 is 0.02%)
  const mid = failed('mid', 5_000);
  assert.equal(rule(0.3, 0.01)(mid, [mid]), undefined);
  assert.ok('fail' in (rule(0.3, 0.01)(mid, [mid, failed('mid', 5_000, 1)]) as object));
  // cheap: a retry even when the change most likely broke it (0.11% of 600s is 0.7s), not a third attempt (1e-5)
  const cheap = failed('cheap', 200);
  assert.equal(rule(0.9, 0.01)(cheap, [cheap]), undefined);
  assert.ok('fail' in (rule(0.9, 0.01)(cheap, [cheap, failed('cheap', 200, 1)]) as object));
  // a known flake at 30s (q = 30%) keeps its retries even when the change touches it
  assert.equal(rule(0.3, 0.3)(slow, [slow]), undefined);
  // nothing the change touches (b small): a failure is likely the flake's
  assert.equal(rule(0.001, 0.01)(slow, [slow]), undefined);
  // no risk known, or all retries spent: the suite's retries stand, an ordinary failure
  assert.equal(rule(undefined, 0.01)(slow, [slow]), undefined);
  assert.equal(rule(0.3, 0.01)(slow, [slow, failed('slow', 30_000, 1), failed('slow', 30_000, 2)]), undefined);
});

test('retry: the retries a broken test gets are those the triage grants it, attempt by attempt', () => {
  const triage = (b: number, q: number) => retryTriage({ breakChance: () => b, flakeRate: () => q, retries: () => 2, redCostMs: 600_000 });
  // how many attempts after the first the triage lets a test that fails every time have
  const granted = (b: number, q: number, ms: number) => {
    const attempts: TestCase[] = [failed('t', ms)];
    while (attempts.length <= 2 && triage(b, q)(attempts[0], attempts) === undefined) attempts.push(failed('t', ms, attempts.length));
    return attempts.length - 1;
  };
  for (const [b, q, ms] of [[0.3, 0.01, 30_000], [0.3, 0.01, 5_000], [0.9, 0.01, 200], [0.03, 0.02, 30_000], [0.03, 0.02, 5_000], [0.001, 0.01, 30_000]])
    assert.equal(retriesWhenBroken(b, q, 2, 600_000, ms), granted(b, q, ms), `${b} ${q} ${ms}`);
  // the e2e test of the bookshop that waits 30s: one retry (a flake 39% likely after one failure, 1.3% after two)
  assert.equal(retriesWhenBroken(0.03, 0.02, 2, 600_000, 30_000), 1);
  assert.equal(retriesWhenBroken(0.03, 0.02, 0, 600_000, 30_000), 0);
});

test('retry: the flake counts are the attempts of runs a test passed or was flaky in, per test and per suite', () => {
  const db = new ResultDb(':memory:');
  const run = (id: string, tests: Record<string, TestCase['status'][]>) => {
    const cases = Object.entries(tests).flatMap(([name, as]) => as.map((status, attempt) => ({ suite: 's', file: 'a.test', name: [name], status, ...(status === 'failed' ? { message: 'x' } : {}), ...(attempt ? { attempt } : {}) })));
    db.record({ id, startedAt: 0, wallMs: 1, config: 'c', ok: true, retries: 2 }, cases, verdictsOf(cases), { variant: () => ({ runner: 'node' }), sources: () => 'h' });
  };
  run('i1', { a: ['passed'], b: ['failed', 'passed'] });
  run('i2', { a: ['passed'], b: ['passed'] });
  // a failed verdict is no evidence of a flake: a break, as far as we know
  run('i3', { a: ['failed', 'failed', 'failed'], b: ['failed', 'failed', 'passed'] });
  const { tests, suites } = flakeCounts(db);
  const of = (name: string) => [...tests].find(([k]) => k.includes(`#${name}\u0000`))?.[1];
  assert.deepEqual(of('a'), { x: 0, n: 2 });
  assert.deepEqual(of('b'), { x: 3, n: 6 });
  assert.deepEqual(suites.get('s'), { x: 3, n: 8 });
  db.close();
});

// a throwaway draft pull request (§86): fails on a CI run's first attempt only, to measure the time
// to red, then "Re-run failed jobs" going on from the first attempt's checkpoint (--resume)
test('throwaway: fails on the first attempt of a CI run, passes on its re-run', () => {
  assert.notEqual(process.env.GITHUB_RUN_ATTEMPT, '1', 'the first attempt fails on purpose (the §86 draft pull request)');
});
