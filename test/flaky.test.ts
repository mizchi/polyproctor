import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { analyze, attemptCounts, segment, segmentOnline, storeQuarantine } from '../src/flaky.ts';
import type { TestCase } from '../src/results.ts';
import { failureCluster, ResultDb, testIdOf, variantHash } from '../src/resultdb.ts';
import { verdictsOf } from '../src/verdict.ts';

/** one invocation: per test name, its attempts in order; the sources digest of the suite */
function record(db: ResultDb, id: string, tests: Record<string, TestCase['status'][]>, sources: string) {
  const cases: TestCase[] = Object.entries(tests).flatMap(([name, attempts]) =>
    attempts.map((status, attempt) => ({ suite: 's', file: 'a.test', name: [name], status, ...(status === 'failed' ? { message: `expected 3, got ${attempt + 4}` } : {}), ...(attempt ? { attempt } : {}) })),
  );
  db.record({ id, startedAt: 0, wallMs: 1, config: 'c', ok: true, retries: 2 }, cases, verdictsOf(cases), { variant: () => ({ runner: 'node' }), sources: () => sources });
}
const byName = (db: ResultDb, policy = { window: 30, activate: 2, deactivate: 10 }) =>
  Object.fromEntries(analyze(db.verdicts(), attemptCounts(db), policy).map((t) => [t.testId.split('#')[1], t]));

const runs = (k: number, x: number) => Array.from({ length: k }, () => ({ x, n: 1 }));

test('segmentation finds a break after a few runs, keeps a steady history whole, and sees a short break online', () => {
  assert.deepEqual(segment(Array.from({ length: 40 }, (_, i) => ({ x: i % 5 === 0 ? 1 : 0, n: 1 }))), [0]);
  // LUCI's prior leans to rates near 0 and 1: a break shows on its 4th run, half-flaky only after 13
  assert.deepEqual(segment([...runs(25, 0), ...runs(3, 1)]), [0]);
  assert.deepEqual(segment([...runs(25, 0), ...runs(4, 1)]), [0, 25]);
  assert.deepEqual(segmentOnline([...runs(30, 0), ...Array.from({ length: 30 }, (_, i) => ({ x: i % 2, n: 1 }))]), { starts: [0, 31], foundAt: [43] });
  // a break in the middle: neither single split pays for itself on the whole history
  const middle = [...runs(10, 0), ...runs(6, 1), ...runs(10, 0)];
  assert.deepEqual(segment(middle), [0]);
  assert.deepEqual(segmentOnline(middle), { starts: [0, 10, 16], foundAt: [15, 25] });
});

test('failure reasons cluster with their numbers masked; variant hashes ignore key order', () => {
  assert.equal(failureCluster('locator.click: Timeout 450ms exceeded.').id, failureCluster('locator.click: Timeout 5000ms exceeded.').id);
  assert.notEqual(failureCluster('only 9 left').id, failureCluster('an update was lost').id);
  assert.equal(failureCluster('at 0xdeadbeef, object 7f3a9c0e11').pattern, 'at %, object %');
  assert.equal(variantHash({ os: 'linux', runner: 'node' }), variantHash({ runner: 'node', os: 'linux' }));
  assert.notEqual(variantHash({ runner: 'node' }), variantHash({ runner: 'vitest' }));
  assert.equal(testIdOf({ suite: 's', file: 'a.test', name: ['group', 'x'] }), 's://a.test#group > x');
});

test('a flaky test goes into quarantine on the second piece of evidence and out after ten passes', () => {
  const db = new ResultDb(':memory:');
  const plan: TestCase['status'][][] = [['passed'], ['failed', 'passed'], ['passed'], ['failed', 'passed'], ...Array.from({ length: 10 }, () => ['passed'] as TestCase['status'][])];
  plan.forEach((a, i) => record(db, `i${i + 1}`, { x: a, steady: ['passed'] }, 'S1'));
  const t = byName(db);
  assert.equal(t.x.evidence, 2);
  assert.deepEqual(t.x.quarantineLog.map((q) => [q.since, q.released]), [[4, 14]]);
  assert.equal(t.x.quarantined, false);
  assert.equal(t.steady.evidence, 0);
  assert.equal(t.x.flipRate, 4 / 13);
  storeQuarantine(db, Object.values(t));
  assert.equal(db.quarantined().length, 0);
  assert.equal(db.quarantineLog().length, 1);
  // the evidence from before the release is still in the window, but only new evidence puts it back
  record(db, 'i15', { x: ['failed', 'passed'], steady: ['passed'] }, 'S1');
  assert.equal(byName(db).x.quarantined, false);
  record(db, 'i16', { x: ['failed', 'passed'], steady: ['passed'] }, 'S1');
  assert.deepEqual(byName(db).x.quarantineLog.map((q) => [q.since, q.released]), [[4, 14], [16, undefined]]);
  db.close();
});

test('a failure on code that never passed is a break, not evidence; one on code that passed is', () => {
  const db = new ResultDb(':memory:');
  for (let i = 1; i <= 10; i++) record(db, `a${i}`, { x: ['passed'], y: ['passed'] }, 'S1');
  // a real break in S2: every attempt fails, every run
  for (let i = 1; i <= 6; i++) record(db, `b${i}`, { x: ['failed', 'failed', 'failed'], y: ['passed'] }, 'S2');
  // back to S1: y fails without a retry (first attempt only, the way a cross-run detector sees it)
  for (let i = 1; i <= 10; i++) record(db, `c${i}`, { x: ['passed'], y: [i <= 2 ? 'failed' : 'passed'] }, 'S1');
  const t = byName(db);
  assert.equal(t.x.evidence, 0);
  assert.equal(t.x.quarantineLog.length, 0);
  assert.deepEqual(t.x.segments.map((s) => [s.kind, s.unexpected, s.runs, s.failed, s.attempts]), [['clean', 0, 10, 0, 10], ['broken', 6, 6, 18, 18], ['clean', 0, 10, 0, 10]]);
  assert.deepEqual(t.x.changepoints.map((c) => [c.seq, c.foundSeq, c.sourcesChanged]), [[11, 16, true], [17, 26, true]]);
  assert.equal(t.y.evidence, 2);
  assert.deepEqual(t.y.quarantineLog.map((q) => q.since), [18]);
  assert.equal(t.y.quarantined, true);
  assert.equal(t.y.segments[0].kind, 'flaky');
  storeQuarantine(db, Object.values(t));
  assert.deepEqual(db.quarantined().map((q) => q.test_id), ['s://a.test#y']);
  db.close();
});

test('the quarantine replay uses only what was known then: a failure counts once its code passes', () => {
  const db = new ResultDb(':memory:');
  record(db, 'i1', { x: ['failed'] }, 'S1');
  record(db, 'i2', { x: ['failed'] }, 'S1');
  record(db, 'i3', { x: ['passed'] }, 'S1');
  const t = byName(db).x;
  assert.equal(t.evidence, 2);
  // at i1 and i2 the failures looked like a break; at i3 the pass on S1 turns both into evidence
  assert.equal(t.firstEvidenceSeq, 3);
  assert.deepEqual(t.quarantineLog.map((q) => q.since), [3]);
  db.close();
});

test('databases from shards merge, with their verdicts in order after the existing ones', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pts-db-'));
  const a = new ResultDb(join(dir, 'a.db'));
  const b = new ResultDb(join(dir, 'b.db'));
  record(a, 'a1', { x: ['passed'] }, 'S1');
  record(b, 'b1', { x: ['failed', 'passed'] }, 'S1');
  record(b, 'b2', { x: ['failed', 'passed'] }, 'S1');
  b.close();
  assert.equal(a.merge([join(dir, 'b.db')]), 2);
  const vs = a.verdicts();
  assert.deepEqual(vs.map((v) => [v.invocation_id, v.seq, v.verdict]), [['a1', 1, 'PASSED'], ['b1', 2, 'FLAKY'], ['b2', 3, 'FLAKY']]);
  assert.equal(byName(a).x.quarantineLog[0].since, 3);
  assert.equal(a.failures().length, 2);
  a.close();
  rmSync(dir, { recursive: true, force: true });
});
