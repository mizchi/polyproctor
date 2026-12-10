import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { analyze, attemptCounts, DEFAULT_WATCH, segment, segmentOnline, storeQuarantine, triageOf, watchProfiles, wilsonUpper } from '../src/flaky.ts';
import type { TestCase } from '../src/results.ts';
import { failureCluster, ResultDb, testIdOf, variantHash } from '../src/resultdb.ts';
import type { Triage } from '../src/verdict.ts';
import { verdictsOf } from '../src/verdict.ts';

/** one invocation: per test name, its attempts in order; the sources digest of the suite */
function record(db: ResultDb, id: string, tests: Record<string, TestCase['status'][]>, sources: string, triage?: Triage, message?: string) {
  const cases: TestCase[] = Object.entries(tests).flatMap(([name, attempts]) =>
    attempts.map((status, attempt) => ({ suite: 's', file: 'a.test', name: [name], status, ...(status === 'failed' ? { message: message ?? `expected 3, got ${attempt + 4}` } : {}), ...(attempt ? { attempt } : {}) })),
  );
  db.record({ id, startedAt: 0, wallMs: 1, config: 'c', ok: true, retries: 2 }, cases, verdictsOf(cases, triage), { variant: () => ({ runner: 'node' }), sources: () => sources });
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

const failed = (n: number, message = 'expected 3, got 4'): TestCase[] => Array.from({ length: n }, (_, attempt) => ({ suite: 's', file: 'a.test', name: ['x'], status: 'failed', message, ...(attempt ? { attempt } : {}) }));
const KEY = (c: TestCase) => `${testIdOf(c)}\u0000${variantHash({ runner: 'node' })}`;

/** x fails about 1 in 5 attempts on S1 and gets quarantined; steady always passes */
function flakyHistory(db: ResultDb) {
  for (let i = 1; i <= 30; i++) record(db, `h${i}`, { x: i % 5 === 0 ? ['failed', 'passed'] : ['passed'], steady: ['passed'] }, 'S1');
  storeQuarantine(db, analyze(db.verdicts(), attemptCounts(db)));
}

test("the flake's failure rate is bounded from above (Wilson), and a short history bounds it loosely", () => {
  assert.equal(wilsonUpper(0, 0, 1.645), 1);
  const long = wilsonUpper(6, 36, 1.645);
  const short = wilsonUpper(1, 6, 1.645);
  assert.ok(long > 6 / 36 && long < 0.3, `${long}`);
  assert.ok(short > long, `${short} > ${long}`);
});

test('a quarantined failure on code it passed on, with a known reason, is excused; on new code it is watched until it breaks', () => {
  const db = new ResultDb(':memory:');
  flakyHistory(db);
  const ps = watchProfiles(db);
  assert.equal(ps.size, 1);
  const p = [...ps.values()][0];
  assert.deepEqual([p.failed, p.attempts], [6, 36]);
  assert.ok(p.passedOn.has('S1') && p.clusters.size === 1);
  const on = (src: string, watch = true) => triageOf(ps, { key: KEY, sources: () => src, watch });
  const t1 = on('S1');
  const f = failed(1)[0];
  assert.deepEqual(t1(f, [f]), { exonerate: `quarantined since #${p.since}` });
  // a test not quarantined is ordinary
  assert.equal(t1({ ...f, name: ['steady'] }, [f]), undefined);
  // new code: retried until p^n < alpha
  const t2 = on('S2');
  const need = Math.ceil(Math.log(DEFAULT_WATCH.alpha) / Math.log(p.pFlake));
  for (let n = 1; n < need; n++) assert.equal(t2(f, failed(n)), 'retry', `after ${n}`);
  const last = t2(f, failed(need));
  assert.ok(last && last !== 'retry' && 'fail' in last, JSON.stringify(last));
  assert.match((last as { fail: string }).fail, /attempts failed in a row on code it has not passed on/);
  // the same code with a reason it has not failed with is watched too
  const odd = failed(1, 'TypeError: cart is undefined')[0];
  assert.equal(t1(odd, [odd]), 'retry');
  // --no-watch excuses everything
  assert.deepEqual(on('S2', false)(f, failed(need)), { exonerate: `quarantined since #${p.since}` });
  db.close();
});

test('the watch gives up after maxAttempts when the flake fails too often to tell, and carries the count to the next run', () => {
  const db = new ResultDb(':memory:');
  // a flake that fails half its attempts
  for (let i = 1; i <= 20; i++) record(db, `h${i}`, { x: i % 2 ? ['failed', 'passed'] : ['passed'] }, 'S1');
  storeQuarantine(db, analyze(db.verdicts(), attemptCounts(db)));
  let ps = watchProfiles(db);
  const p = [...ps.values()][0];
  assert.ok(p.pFlake > 0.4 && p.pFlake ** DEFAULT_WATCH.maxAttempts >= DEFAULT_WATCH.alpha, `${p.pFlake}`);
  const t = triageOf(ps, { key: KEY, sources: () => 'S2' });
  const f = failed(1)[0];
  const end = t(f, failed(DEFAULT_WATCH.maxAttempts));
  assert.ok(end && end !== 'retry' && 'exonerate' in end && /not enough to tell/.test(end.exonerate), JSON.stringify(end));
  // that run, recorded: its failed attempts on S2 count in the next run on S2
  record(db, 'b1', { x: Array(DEFAULT_WATCH.maxAttempts).fill('failed') }, 'S2', t);
  storeQuarantine(db, analyze(db.verdicts(), attemptCounts(db)));
  ps = watchProfiles(db);
  assert.equal([...ps.values()][0].failedOn.get('S2')?.length, DEFAULT_WATCH.maxAttempts);
  const t2 = triageOf(ps, { key: KEY, sources: () => 'S2' });
  const n = Math.ceil(Math.log(DEFAULT_WATCH.alpha) / Math.log(p.pFlake)) - DEFAULT_WATCH.maxAttempts;
  for (let k = 1; k < n; k++) assert.equal(t2(f, failed(k)), 'retry');
  const broke = t2(f, failed(n));
  assert.ok(broke && broke !== 'retry' && 'fail' in broke, JSON.stringify(broke));
  db.close();
});

test('with a short history, a new reason is told from the flake sooner than a known one', () => {
  const db = new ResultDb(':memory:');
  // 3 of 8 attempts failed: the flake fails up to 65% of the time, as far as anyone knows
  for (let i = 1; i <= 5; i++) record(db, `h${i}`, { x: i % 2 ? ['failed', 'passed'] : ['passed'] }, 'S1');
  storeQuarantine(db, analyze(db.verdicts(), attemptCounts(db)));
  const p = [...watchProfiles(db).values()][0];
  assert.ok(p.pFlake > 0.6 && p.pNovel < 0.45, `${p.pFlake} ${p.pNovel}`);
  const t = triageOf(watchProfiles(db), { key: KEY, sources: () => 'S2' });
  const known = t(failed(1)[0], failed(DEFAULT_WATCH.maxAttempts));
  assert.ok(known && known !== 'retry' && 'exonerate' in known && /not enough to tell/.test(known.exonerate), JSON.stringify(known));
  const reason = 'Error: expect(locator).toBeVisible() failed';
  const fresh = failed(DEFAULT_WATCH.maxAttempts, reason);
  const caught = t(fresh.at(-1)!, fresh);
  assert.ok(caught && caught !== 'retry' && 'fail' in caught, JSON.stringify(caught));
  assert.match(caught.fail, /6 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with/);
  // the flake's own reason among them is bounded by its failure rate
  const mixed = [...failed(1), ...failed(DEFAULT_WATCH.maxAttempts - 1, reason)].map((c, attempt) => ({ ...c, attempt }));
  assert.equal(t(mixed.at(-1)!, mixed.slice(0, 2)), 'retry');
  db.close();
});

test("the flake's rate is its recent one: a flake a change brought in is not diluted by the older code", () => {
  const db = new ResultDb(':memory:');
  // 40 runs on S0 that always pass, then a change (S1) that fails half the attempts
  for (let i = 1; i <= 40; i++) record(db, `a${i}`, { x: ['passed'] }, 'S0');
  for (let i = 1; i <= 30; i++) record(db, `b${i}`, { x: i % 2 ? ['failed', 'passed'] : ['passed'] }, 'S1');
  storeQuarantine(db, analyze(db.verdicts(), attemptCounts(db)));
  const p = [...watchProfiles(db).values()][0];
  assert.deepEqual([p.failed, p.attempts], [15, 45]);
  assert.ok(p.pFlake > 0.45, `${p.pFlake}`);
  // over all of it, the rate would be 15/85: a bound under the flake's 1/3
  assert.ok(wilsonUpper(15, 85, DEFAULT_WATCH.z) < 0.27);
  db.close();
});

test("alpha is the run's: split over its quarantined tests (Bonferroni), each needs more failures in a row", () => {
  const db = new ResultDb(':memory:');
  // x and y both fail about 1 in 5 and get quarantined
  for (let i = 1; i <= 30; i++) record(db, `h${i}`, { x: i % 5 === 0 ? ['failed', 'passed'] : ['passed'], y: i % 5 === 1 ? ['failed', 'passed'] : ['passed'] }, 'S1');
  storeQuarantine(db, analyze(db.verdicts(), attemptCounts(db)));
  const ps = watchProfiles(db);
  assert.equal(ps.size, 2);
  const f = failed(1)[0];
  const p = ps.get(KEY(f))!;
  const needOf = (alpha: number) => Math.ceil(Math.log(alpha) / Math.log(p.pFlake));
  const until = (t: Triage) => {
    let n = 1;
    while (t(f, failed(n)) === 'retry') n++;
    return { n, d: t(f, failed(n)) };
  };
  const split = until(triageOf(ps, { key: KEY, sources: () => 'S2' }));
  assert.equal(split.n, needOf(DEFAULT_WATCH.alpha / 2));
  assert.ok(split.d && split.d !== 'retry' && 'fail' in split.d && /under 5\.0e-3 \(0\.01 over 2 quarantined tests\)/.test(split.d.fail), JSON.stringify(split.d));
  assert.equal(until(triageOf(ps, { key: KEY, sources: () => 'S2', policy: { ...DEFAULT_WATCH, correction: 'none' } })).n, needOf(DEFAULT_WATCH.alpha));
  assert.ok(needOf(DEFAULT_WATCH.alpha / 2) > needOf(DEFAULT_WATCH.alpha));
  // the family can be wider than the profiles at hand: every quarantined test of the config
  assert.equal(until(triageOf(ps, { key: KEY, sources: () => 'S2', family: 4 })).n, needOf(DEFAULT_WATCH.alpha / 4));
  db.close();
});

test("a break the watch caught fails the run, is kept with its note, and is not taken for the flake's evidence", () => {
  const db = new ResultDb(':memory:');
  flakyHistory(db);
  const t = triageOf(watchProfiles(db), { key: KEY, sources: () => 'S1' });
  // on the same code, with a new reason: a break (an environment that changed, say)
  const reason = 'TypeError: cart is undefined';
  const vs = verdictsOf(failed(DEFAULT_WATCH.maxAttempts, reason), t);
  assert.equal(vs[0].verdict, 'failed');
  assert.match(vs[0].note!, /with a reason it has not failed with \(TypeError: cart is undefined\)/);
  const before = analyze(db.verdicts(), attemptCounts(db)).find((x) => x.testId.endsWith('#x'))!.evidence;
  record(db, 'b1', { x: Array(DEFAULT_WATCH.maxAttempts).fill('failed') }, 'S1', t, reason);
  const v = db.verdicts().find((r) => r.invocation_id === 'b1')!;
  assert.equal(v.verdict, 'FAILED');
  assert.match(v.note!, /attempts failed in a row/);
  assert.equal(analyze(db.verdicts(), attemptCounts(db)).find((x) => x.testId.endsWith('#x'))!.evidence, before);
  // a retry that passes: the flake after all (flaky, no note)
  const ok = verdictsOf([...failed(2), { suite: 's', file: 'a.test', name: ['x'], status: 'passed', attempt: 2 }], t);
  assert.deepEqual([ok[0].verdict, ok[0].note], ['flaky', undefined]);
  db.close();
});
