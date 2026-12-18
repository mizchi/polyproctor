import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { test } from 'node:test';
import type { WatchPolicy, WatchRecord, WatchStream } from '../src/flaky.ts';
import {
  accruedAt,
  accruedOf,
  analyze,
  attemptCounts,
  ciLaneOf,
  ciRunOf,
  DEFAULT_WATCH,
  gammaAt,
  laneCountOf,
  laneSlot,
  levelOf,
  mergeWatches,
  periodAt,
  segment,
  segmentOnline,
  storeQuarantine,
  streamOf,
  triageOf,
  unseenOf,
  watchAlpha,
  watchProfiles,
  wilsonUpper,
} from '../src/flaky.ts';
import type { TestCase } from '../src/results.ts';
import { CLUSTER_VERSION, failureCluster, ResultDb, testIdOf, variantHash } from '../src/resultdb.ts';
import type { Triage } from '../src/verdict.ts';
import { failedText, verdictsOf } from '../src/verdict.ts';
import { tempDir } from './tmp.ts';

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
/** a stream's period without the breaks it counts */
const bare = (p?: object) => Object.fromEntries(Object.entries(p ?? {}).filter(([k]) => k !== 'units'));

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

test('failure reasons: what changes from run to run though the failure does not is masked too (UUIDs, temp paths, random ids, dates)', () => {
  const same = (a: string, b: string) => assert.equal(failureCluster(a).id, failureCluster(b).id, `${a} ~ ${b}`);
  const apart = (a: string, b: string) => assert.notEqual(failureCluster(a).id, failureCluster(b).id, `${a} !~ ${b}`);
  same('request 3f2b8c1e-9a4d-4e2f-8b1c-0d9e8f7a6b5c failed', 'request 0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d failed');
  const nf = (p: string) => `FileNotFoundError: [Errno 2] No such file or directory: '${p}'`;
  assert.equal(failureCluster(nf('/tmp/pytest-of-root/pytest-12/test_x0/data.json')).pattern, "FileNotFoundError: [Errno %] No such file or directory: '%tmp%/data.json'");
  same(nf('/tmp/pytest-of-root/pytest-12/test_x0/data.json'), nf('/var/folders/zz/zyxvpxvq6csfxvn_n0000gn/T/pytest-of-me/pytest-3/test_x0/data.json'));
  same(nf('/tmp/pytest-of-root/pytest-12/test_x0/data.json'), nf('C:\\Users\\me\\AppData\\Local\\Temp\\pytest-of-me\\pytest-7\\test_x0\\data.json'));
  apart(nf('/tmp/x/data.json'), nf('/tmp/x/other.json'));
  same('ENOENT: open /tmp/tmpab12cd_x', 'ENOENT: open /tmp/tmpzz_9y8x7');
  same('ENOENT: /tmp/foo-Zq9Lm2', 'ENOENT: /tmp/foo-Qw3Ee4');
  // a runner's directory in a batch's (PROCTOR_TMP, §80): as it was before, in the temporary directory
  same('ENOENT: open /tmp/ppr-tmp-Ab3xYz/proctor-go-Qw8eRt/pkg.test', 'ENOENT: open /tmp/ppr-tmp-Zz9kLm/proctor-go-Pp2oIu/pkg.test');
  same('ENOENT: open /tmp/ppr-tmp-Ab3xYz/proctor-go-Qw8eRt/pkg.test', 'ENOENT: open /tmp/proctor-go-Pp2oIu/pkg.test');
  apart('ENOENT: /tmp/foo-config', 'ENOENT: /tmp/foo-cache');
  // a tmp that is not the temporary directory stays as it is
  assert.equal(failureCluster('ENOENT: /home/u/tmp/x and /tmpfoo/x').pattern, 'ENOENT: /home/u/tmp/x and /tmpfoo/x');
  same('session k3J9xQ2m expired', 'session Zp8Rt5Wq expired');
  same('session HNycM6hJlK expired', 'session 008fIuGbTn expired');
  apart('session HNycM6hJlK expired', 'session expired');
  for (const w of ['Uint8Array', 'Float64Array', 'sha256sum', 'SHA256SUM', 'base64Encode', 'IPv4Address', 'OAuth2Client', 'K8sCluster', 'i18nMessages']) assert.match(failureCluster(`no ${w}`).pattern, /^no [A-Za-z]+%[A-Za-z]+$/, w);
  apart('expected Uint8Array, got Float64Array', 'expected Int16Array, got Float32Array');
  assert.equal(failureCluster('utf8 sha256 base64').pattern, 'utf% sha% base%');
  same('at Tue Dec 16 2026 10:00:01', 'at Wed, Jan 7 2027 11:02:03');
  assert.equal(failureCluster('Market 5 items, Decimal 4').pattern, 'Market % items, Decimal %');
  // a _ parts a word as a - does; a Deployment's pod by its ReplicaSet's hash and its own five
  same('job_k3J9xQ2m failed', 'job_Zp8Rt5Wq failed');
  same('pod web-7d9f8b6c4d-x2k9p not ready', 'pod web-5c8d7f9b6-bxkzt not ready');
  apart('pod web-7d9f8b6c4d-x2k9p not ready', 'pod api-7d9f8b6c4d-x2k9p not ready');
  for (const w of ['web-frontend-hello', 'snake_case_identifier', 'base64url_encode']) assert.equal(failureCluster(w).pattern.replace(/%/g, ''), w.replace(/\d+/g, ''), w);
});

test('clusters from older masks are made again: on opening an older database, and on merging one', () => {
  const dir = tempDir('proctor-db-');
  const reason = 'session k3J9xQ2m expired';
  // an older database: the cluster of the old masks (k%J%xQ%m), no versions, user_version 0
  const older = (name: string, id: string) => {
    const path = join(dir, name);
    const db = new ResultDb(path);
    record(db, id, { x: ['failed', 'passed'] }, 'S1', undefined, reason);
    db.close();
    const raw = new DatabaseSync(path);
    raw.exec(`UPDATE results SET failure_cluster = 'old' WHERE failure_reason IS NOT NULL; DROP TABLE cluster_versions; PRAGMA user_version = 0`);
    raw.close();
    return path;
  };
  const a = new ResultDb(older('a.db', 'a1'));
  assert.deepEqual(a.failures().map((f) => f.failure_cluster), [failureCluster(reason).id]);
  assert.equal(a.recluster(), 0);
  a.close();
  const raw = new DatabaseSync(join(dir, 'a.db'));
  assert.equal((raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, CLUSTER_VERSION);
  raw.close();
  const b = new ResultDb(join(dir, 'a.db'));
  assert.equal(b.merge([older('b.db', 'b1')]).verdicts, 1);
  assert.deepEqual(b.failures().map((f) => [f.invocation_id, f.failure_cluster]), [['a1', failureCluster(reason).id], ['b1', failureCluster(reason).id]]);
  b.close();
  // an older ppr writes to this database: its rows of the old masks, with no version, are made again the next time
  const raw2 = new DatabaseSync(join(dir, 'a.db'));
  raw2.exec("INSERT INTO invocations (id, started_at, wall_ms, config) VALUES ('c1', 0, 1, 'c')");
  raw2.exec("INSERT INTO results (invocation_id, test_id, variant_hash, attempt, status, failure_reason, failure_cluster) SELECT 'c1', test_id, variant_hash, attempt, status, failure_reason, 'old' FROM results WHERE invocation_id = 'a1'");
  // and a newer one's rows keep their clusters
  raw2.exec("INSERT INTO invocations (id, started_at, wall_ms, config) VALUES ('d1', 0, 1, 'c'); INSERT INTO cluster_versions VALUES ('d1', 99)");
  raw2.exec("INSERT INTO results (invocation_id, test_id, variant_hash, attempt, status, failure_reason, failure_cluster) SELECT 'd1', test_id, variant_hash, attempt, status, failure_reason, 'newer' FROM results WHERE invocation_id = 'a1'");
  raw2.close();
  const c = new ResultDb(join(dir, 'a.db'));
  assert.deepEqual(c.failures().map((f) => [f.invocation_id, f.failure_cluster]), [['a1', failureCluster(reason).id], ['b1', failureCluster(reason).id], ['c1', failureCluster(reason).id], ['d1', 'newer']]);
  assert.equal(c.reclusterStale(), 0);
  c.close();
  rmSync(dir, { recursive: true, force: true });
});

test('databases from shards merge, with their verdicts in order after the existing ones', () => {
  const dir = tempDir('proctor-db-');
  const a = new ResultDb(join(dir, 'a.db'));
  const b = new ResultDb(join(dir, 'b.db'));
  record(a, 'a1', { x: ['passed'] }, 'S1');
  record(b, 'b1', { x: ['failed', 'passed'] }, 'S1');
  record(b, 'b2', { x: ['failed', 'passed'] }, 'S1');
  b.close();
  assert.equal(a.merge([join(dir, 'b.db')]).verdicts, 2);
  const vs = a.verdicts();
  assert.deepEqual(vs.map((v) => [v.invocation_id, v.seq, v.verdict]), [['a1', 1, 'PASSED'], ['b1', 2, 'FLAKY'], ['b2', 3, 'FLAKY']]);
  assert.equal(byName(a).x.quarantineLog[0].since, 3);
  assert.equal(a.failures().length, 2);
  a.close();
  rmSync(dir, { recursive: true, force: true });
});

const failed = (n: number, message = 'expected 3, got 4'): TestCase[] => Array.from({ length: n }, (_, attempt) => ({ suite: 's', file: 'a.test', name: ['x'], status: 'failed', message, ...(attempt ? { attempt } : {}) }));
const KEY = (c: TestCase) => `${testIdOf(c)}\u0000${variantHash({ runner: 'node' })}`;
/** the watch per run, as in 19 and 20 (the default is now over all runs: lond, 10 attempts) */
const RUN: WatchPolicy = { ...DEFAULT_WATCH, correction: 'bonferroni', maxAttempts: 6 };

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
  const on = (src: string, watch = true) => triageOf(ps, { key: KEY, sources: () => src, watch, policy: RUN });
  const t1 = on('S1');
  const f = failed(1)[0];
  assert.deepEqual(t1(f, [f]), { exonerate: `quarantined since #${p.since}` });
  // a test not quarantined is ordinary
  assert.equal(t1({ ...f, name: ['steady'] }, [f]), undefined);
  // new code: retried until p^n < alpha
  const t2 = on('S2');
  const need = Math.ceil(Math.log(RUN.alpha) / Math.log(p.pFlake));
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
  assert.ok(p.pFlake > 0.4 && p.pFlake ** RUN.maxAttempts >= RUN.alpha, `${p.pFlake}`);
  const t = triageOf(ps, { key: KEY, sources: () => 'S2', policy: RUN });
  const f = failed(1)[0];
  const end = t(f, failed(RUN.maxAttempts));
  assert.ok(end && end !== 'retry' && 'exonerate' in end && /not enough to tell/.test(end.exonerate), JSON.stringify(end));
  // that run, recorded: its failed attempts on S2 count in the next run on S2
  record(db, 'b1', { x: Array(RUN.maxAttempts).fill('failed') }, 'S2', t);
  storeQuarantine(db, analyze(db.verdicts(), attemptCounts(db)));
  ps = watchProfiles(db);
  assert.equal([...ps.values()][0].failedOn.get('S2')?.length, RUN.maxAttempts);
  const t2 = triageOf(ps, { key: KEY, sources: () => 'S2', policy: RUN });
  const n = Math.ceil(Math.log(RUN.alpha) / Math.log(p.pFlake)) - RUN.maxAttempts;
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
  const t = triageOf(watchProfiles(db), { key: KEY, sources: () => 'S2', policy: RUN });
  const known = t(failed(1)[0], failed(RUN.maxAttempts));
  assert.ok(known && known !== 'retry' && 'exonerate' in known && /not enough to tell/.test(known.exonerate), JSON.stringify(known));
  const reason = 'Error: expect(locator).toBeVisible() failed';
  const fresh = failed(RUN.maxAttempts, reason);
  const caught = t(fresh.at(-1)!, fresh);
  assert.ok(caught && caught !== 'retry' && 'fail' in caught, JSON.stringify(caught));
  assert.match(caught.fail, /6 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with/);
  // the flake's own reason among them is bounded by its failure rate
  const mixed = [...failed(1), ...failed(RUN.maxAttempts - 1, reason)].map((c, attempt) => ({ ...c, attempt }));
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
  assert.ok(wilsonUpper(15, 85, RUN.z) < 0.27);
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
  const split = until(triageOf(ps, { key: KEY, sources: () => 'S2', policy: RUN }));
  assert.equal(split.n, needOf(RUN.alpha / 2));
  assert.ok(split.d && split.d !== 'retry' && 'fail' in split.d && /under 5\.0e-3 \(0\.01 over 2 quarantined tests\)/.test(split.d.fail), JSON.stringify(split.d));
  assert.equal(until(triageOf(ps, { key: KEY, sources: () => 'S2', policy: { ...RUN, correction: 'none' } })).n, needOf(RUN.alpha));
  assert.ok(needOf(RUN.alpha / 2) > needOf(RUN.alpha));
  // the family can be wider than the profiles at hand: every quarantined test of the config
  assert.equal(until(triageOf(ps, { key: KEY, sources: () => 'S2', family: 4, policy: RUN })).n, needOf(RUN.alpha / 4));
  db.close();
});

test("a break the watch caught fails the run, is kept with its note, and is not taken for the flake's evidence", () => {
  const db = new ResultDb(':memory:');
  flakyHistory(db);
  const t = triageOf(watchProfiles(db), { key: KEY, sources: () => 'S1', policy: RUN });
  // on the same code, with a new reason: a break (an environment that changed, say)
  const reason = 'TypeError: cart is undefined';
  const vs = verdictsOf(failed(RUN.maxAttempts, reason), t);
  assert.equal(vs[0].verdict, 'failed');
  assert.match(vs[0].note!, /with a reason it has not failed with \(TypeError: cart is undefined\)/);
  const before = analyze(db.verdicts(), attemptCounts(db)).find((x) => x.testId.endsWith('#x'))!.evidence;
  record(db, 'b1', { x: Array(RUN.maxAttempts).fill('failed') }, 'S1', t, reason);
  const v = db.verdicts().find((r) => r.invocation_id === 'b1')!;
  assert.equal(v.verdict, 'FAILED');
  assert.match(v.note!, /attempts failed in a row/);
  assert.equal(analyze(db.verdicts(), attemptCounts(db)).find((x) => x.testId.endsWith('#x'))!.evidence, before);
  // a retry that passes: the flake after all (flaky, no note)
  const ok = verdictsOf([...failed(2), { suite: 's', file: 'a.test', name: ['x'], status: 'passed', attempt: 2 }], t);
  assert.deepEqual([ok[0].verdict, ok[0].note], ['flaky', undefined]);
  db.close();
});

/** x and y both fail about 1 in 5 on S1 and get quarantined */
function twoFlakes(db: ResultDb) {
  for (let i = 1; i <= 30; i++) record(db, `h${i}`, { x: i % 5 === 0 ? ['failed', 'passed'] : ['passed'], y: i % 5 === 1 ? ['failed', 'passed'] : ['passed'] }, 'S1');
  storeQuarantine(db, analyze(db.verdicts(), attemptCounts(db)));
}
const failedAs = (name: string, n: number, message?: string) => failed(n, message).map((c) => ({ ...c, name: [name] }));
/** attempts until the triage stops retrying, and its decision */
const untilOf = (t: Triage, name: string, message?: string) => {
  let n = 1;
  while (t(failedAs(name, n, message).at(-1)!, failedAs(name, n, message)) === 'retry') n++;
  return { n, d: t(failedAs(name, n, message).at(-1)!, failedAs(name, n, message)) };
};
const noteOf = (d: ReturnType<Triage>) => (d && d !== 'retry' && 'fail' in d ? d.fail : JSON.stringify(d));

test('over all runs, each watch takes a slot of one stream: the attempt that opens it does not count, its level is alpha gamma_t (spending), or times the alarms before it plus 1 (LOND)', () => {
  // gamma: a share per slot, falling slowly, that sums to 1 (31% by the 1000th)
  let sum = 0;
  for (let t = 1; t <= 1000; t++) sum += gammaAt(t);
  assert.ok(Math.abs(gammaAt(1) - 0.0548) < 1e-3 && sum > 0.3 && sum < 0.31, `${gammaAt(1)} ${sum}`);
  for (let t = 2; t < 200; t++) assert.ok(gammaAt(t + 1) < gammaAt(t));
  const db = new ResultDb(':memory:');
  twoFlakes(db);
  const ps = watchProfiles(db);
  const p = ps.get(KEY(failedAs('x', 1)[0]))!;
  const spend: WatchPolicy = { ...DEFAULT_WATCH, correction: 'spend', maxAttempts: 50 };
  // the opening failure, then enough for the level
  const needOf = (alpha: number) => 1 + Math.ceil(Math.log(alpha) / Math.log(p.pFlake));
  const t = triageOf(ps, { key: KEY, sources: () => 'S2', policy: spend });
  const x = untilOf(t, 'x');
  assert.equal(x.n, needOf(watchAlpha(spend, 1, 0)));
  assert.match(noteOf(x.d), /would fail the \d+ after the one that opened the watch with p = [\d.e-]+, under 5\.5e-4 \(watch #1, α-spending: 0\.01 × γ\(1\)\)/);
  const y = untilOf(t, 'y');
  assert.ok(y.d && y.d !== 'retry' && 'fail' in y.d);
  assert.deepEqual(
    t.watches().map((w) => [w.testId.split('#')[1], w.slot, w.kind, w.skip, w.carried]),
    [
      ['x', 1, 'code', 1, false],
      ['y', 2, 'code', 1, false],
    ],
  );
  // LOND: 2 alarms before, slot 5 next; x's alarm in this run raises y's level
  const lond: WatchPolicy = { ...spend, correction: 'lond' };
  const tl = triageOf(ps, { key: KEY, sources: () => 'S2', policy: lond, stream: { last: 4, alarms: 2, open: new Map() } });
  assert.equal(untilOf(tl, 'x').n, needOf(watchAlpha(lond, 5, 2)));
  assert.match(noteOf(untilOf(tl, 'x').d), /watch #5, LOND: 0\.01 × γ\(5\) × 3, 2 breaks alarmed before it/);
  untilOf(tl, 'y');
  assert.deepEqual(
    tl.watches().map((w) => [w.slot, w.alarms, w.alpha]),
    [
      [5, 2, watchAlpha(lond, 5, 2)],
      [6, 3, watchAlpha(lond, 6, 3)],
    ],
  );
  // the shards of a run take every n-th slot of the same stream
  const ts = triageOf(ps, { key: KEY, sources: () => 'S2', policy: lond, stream: { last: 6, alarms: 0, open: new Map(), shard: { index: 2, count: 3 } } });
  untilOf(ts, 'x');
  untilOf(ts, 'y');
  assert.deepEqual(
    ts.watches().map((w) => w.slot),
    [8, 11],
  );
  // on code it passed on, a new reason opens it: that attempt does not count either
  const tr = triageOf(ps, { key: KEY, sources: () => 'S1', policy: spend });
  const r = untilOf(tr, 'x', 'TypeError: cart is undefined');
  assert.ok(r.d && r.d !== 'retry' && 'fail' in r.d);
  assert.deepEqual(
    tr.watches().map((w) => [w.kind, w.skip]),
    [['reason', 1]],
  );
  db.close();
});

test('an undecided watch goes on in the next run on its code, with its slot and level; after an alarm, a failure on that code fails at once; the database keeps the stream and merges the shards', () => {
  const db = new ResultDb(':memory:');
  twoFlakes(db);
  // a run on S2 where x failed 3 times and the watch could not tell
  record(db, 'c1', { x: ['failed', 'failed', 'failed'] }, 'S2');
  const ps = watchProfiles(db);
  const p = ps.get(KEY(failedAs('x', 1)[0]))!;
  const spend: WatchPolicy = { ...DEFAULT_WATCH, correction: 'spend', maxAttempts: 50 };
  const level = watchAlpha(spend, 3, 0);
  const stream = { last: 3, alarms: 0, open: new Map([[`${KEY(failedAs('x', 1)[0])}\u0000S2`, { slot: 3, alpha: level, skip: 1 }]]) };
  const t = triageOf(ps, { key: KEY, sources: () => 'S2', policy: spend, stream });
  // 2 of the earlier failures count (after the opening one), then this run's
  assert.equal(untilOf(t, 'x').n, Math.ceil(Math.log(level) / Math.log(p.pFlake)) - 2);
  assert.deepEqual(
    t.watches().map((w) => [w.slot, w.carried, w.alpha]),
    [[3, true, level]],
  );
  // once it raised an alarm on S2, x fails there at its first failure, with no new watch; on other code it is watched again
  const xs = `${KEY(failedAs('x', 1)[0])}\u0000S2`;
  const after = { last: 3, alarms: 1, open: new Map(), alarmed: new Map([[xs, 3]]) };
  const ta = triageOf(ps, { key: KEY, sources: () => 'S2', policy: spend, stream: after });
  const known = untilOf(ta, 'x');
  assert.equal(known.n, 1);
  assert.match(noteOf(known.d), /watch #3 raised an alarm on this code: a known break, not watched again/);
  assert.deepEqual(ta.watches(), []);
  const tb = triageOf(ps, { key: KEY, sources: () => 'S3', policy: spend, stream: after });
  assert.ok(untilOf(tb, 'x').n > 1);
  assert.deepEqual(
    tb.watches().map((w) => [w.slot, w.carried]),
    [[4, false]],
  );
  // the stream in the database: an alarm, a pass, an undecided watch on new code
  const base = { variantHash: 'v', kind: 'code', alpha: 1e-3, alarms: 0, skip: 1 };
  db.recordWatches('r1', 'lond', [
    { ...base, slot: 1, testId: 't1', sources: 'A', outcome: 'alarm' },
    { ...base, slot: 2, testId: 't2', sources: 'B', outcome: 'passed' },
    { ...base, slot: 3, testId: 't3', sources: 'C', outcome: 'undecided' },
  ]);
  // it goes on in the next run and ends: its first invocation stays
  db.recordWatches('r2', 'lond', [{ ...base, slot: 3, testId: 't3', sources: 'C', alpha: 9, outcome: 'alarm' }]);
  assert.deepEqual(
    db.watches().map((w) => [w.slot, w.outcome, w.alpha, w.opened_invocation, w.last_invocation]),
    [
      [1, 'alarm', 1e-3, 'r1', 'r1'],
      [2, 'passed', 1e-3, 'r1', 'r1'],
      [3, 'alarm', 1e-3, 'r1', 'r2'],
    ],
  );
  db.recordWatches('r3', 'lond', [{ ...base, slot: 4, testId: 't4', sources: 'D', outcome: 'undecided' }]);
  const ws = db.watchStream();
  assert.deepEqual(
    [ws.last, ws.alarms, [...ws.open].map(([k, w]) => [w.slot, k]), [...ws.alarmed!]],
    [
      4,
      2,
      [[4, 't4\u0000v\u0000D']],
      [
        ['t1\u0000v\u0000A', 1],
        ['t3\u0000v\u0000C', 3],
      ],
    ],
  );
  // a shard's database (a copy of this one's, after r3): its own slots, and the end of a watch that went on there
  const dir = tempDir('proctor-watches-');
  try {
    const other = new ResultDb(join(dir, 'shard.db'));
    other.recordWatches('r3', 'lond', [{ ...base, slot: 4, testId: 't4', sources: 'D', outcome: 'undecided' }]);
    other.recordWatches('r4', 'lond', [
      { ...base, slot: 4, testId: 't4', sources: 'D', outcome: 'passed' },
      { ...base, slot: 6, testId: 't5', sources: 'E', outcome: 'undecided' },
    ]);
    other.close();
    db.merge([join(dir, 'shard.db')]);
    assert.deepEqual(
      db.watches().map((w) => [w.slot, w.outcome]),
      [
        [1, 'alarm'],
        [2, 'passed'],
        [3, 'alarm'],
        [4, 'passed'],
        [6, 'undecided'],
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  db.close();
});

test('over a period of N runs, alpha accrues (10% at once, the rest by run) and each watch takes half of what is left; the period counts its own alarms, a new one starts afresh', () => {
  const db = new ResultDb(':memory:');
  twoFlakes(db);
  const ps = watchProfiles(db);
  const p = ps.get(KEY(failedAs('x', 1)[0]))!;
  const lond: WatchPolicy = { ...DEFAULT_WATCH, correction: 'lond', maxAttempts: 50, period: 100 };
  // after 30 runs: run 31 of period 1 (index 0), 0.1 + 0.9 × 31 / 100 of it accrued, nothing spent
  const ws = db.watchStream({ period: 100 });
  assert.deepEqual(bare(ws.period), { index: 0, run: 31, spent: 0, alarms: 0 });
  const acc = accruedAt(lond, 31);
  assert.ok(Math.abs(acc - 0.379) < 1e-12);
  assert.equal(accruedAt(lond, 100), 1);
  const stream = ws;
  const t = triageOf(ps, { key: KEY, sources: () => 'S2', policy: lond, stream });
  const x = untilOf(t, 'x');
  assert.equal(x.n, 1 + Math.ceil(Math.log(levelOf(lond, acc / 2, 0)) / Math.log(p.pFlake)));
  assert.match(noteOf(x.d), /under 1\.9e-3 \(watch #1, LOND: 0\.01 × 1\.9e-1 of period 1 × 1, 0 breaks alarmed before it in its period\)/);
  untilOf(t, 'y');
  // y takes half of what x left, and x's alarm counts for it
  assert.deepEqual(
    t.watches().map((w) => [w.slot, w.share, w.period, w.alarms, w.alpha]),
    [
      [1, acc / 2, 0, 0, levelOf(lond, acc / 2, 0)],
      [2, acc / 4, 0, 1, levelOf(lond, acc / 4, 1)],
    ],
  );
  // a shard has its part of what is left
  const ts = triageOf(ps, { key: KEY, sources: () => 'S2', policy: lond, stream: { ...stream, shard: { index: 1, count: 2 } } });
  untilOf(ts, 'x');
  assert.equal(ts.watches()[0].share, acc / 4);
  // the next run: what they took is spent, the alarms are the period's; a run in 2 shards counts once
  record(db, 'c1', { x: Array(x.n).fill('failed') }, 'S2');
  db.recordWatches('c1', 'lond', t.watches().map((w) => ({ ...w, outcome: 'alarm' as const })));
  assert.deepEqual(bare(db.watchStream({ period: 100 }).period), { index: 0, run: 32, spent: acc / 2 + acc / 4, alarms: 2 });
  for (const shard of ['1/2', '2/2']) db.record({ id: `d${shard}`, startedAt: 0, wallMs: 1, config: 'c', shard, ok: true, retries: 2 }, [], [], { variant: () => ({ runner: 'node' }), sources: () => 'S2' });
  assert.equal(db.runCount(), 32);
  assert.deepEqual(
    db.watches().map((w) => [w.slot, w.share, w.period]),
    [
      [1, acc / 2, 0],
      [2, acc / 4, 0],
    ],
  );
  // with periods of 32 runs, the next run starts the second: alpha again, no alarms yet
  assert.deepEqual(bare(db.watchStream({ period: 32 }).period), { index: 1, run: 1, spent: 0, alarms: 0 });
  db.close();
});

/** a watch as the database keeps it, opened in invocation `opened` */
const row = (slot: number, opened: string, more: Partial<WatchRecord> = {}): WatchRecord => ({
  slot,
  testId: `t${slot}`,
  variantHash: 'v',
  sources: 'S',
  kind: 'code',
  alpha: 1e-3,
  alarms: 0,
  skip: 1,
  outcome: 'undecided',
  share: gammaAt(slot),
  period: null,
  lane: null,
  lanes: null,
  openedInvocation: opened,
  lastInvocation: opened,
  movedFrom: null,
  ...more,
});

test('lanes keep runs at once apart: lane i of L takes the slots i mod L, 1 / L of a period, and goes on only with its own watches', () => {
  assert.deepEqual(
    [laneSlot(100, 1), laneSlot(100, 3), laneSlot(100, 1, 1, 2), laneSlot(100, 2, 1, 2), laneSlot(100, 1, 2, 2), laneSlot(101, 1, 2, 2), laneSlot(0, 1, 3, 3), laneSlot(7, 2, 3, 3)],
    [101, 103, 101, 103, 102, 102, 3, 12],
  );
  const db = new ResultDb(':memory:');
  twoFlakes(db);
  const ps = watchProfiles(db);
  const lond: WatchPolicy = { ...DEFAULT_WATCH, correction: 'lond', maxAttempts: 50 };
  // lane 2 of 3 after slot 10: 11, 14; its shard 1 of 2 every other of them: 11, 17
  const slots = (stream: Parameters<typeof streamOf>[1] & { last?: number }) => {
    const t = triageOf(ps, { key: KEY, sources: () => 'S2', policy: lond, stream: { ...streamOf([row(10, 'r0')], stream), ...(stream.last ? { last: stream.last } : {}) } });
    untilOf(t, 'x');
    untilOf(t, 'y');
    return t.watches().map((w) => [w.slot, w.lane, w.lanes]);
  };
  assert.deepEqual(slots({ runs: 30, lane: { index: 2, count: 3 } }), [
    [11, 2, 3],
    [14, 2, 3],
  ]);
  assert.deepEqual(slots({ runs: 30, lane: { index: 2, count: 3 }, shard: { index: 1, count: 2 } }), [
    [11, 2, 3],
    [17, 2, 3],
  ]);
  // the stream of lane 1 of 2: its last is past the slots of no lane of its kind, not lane 2's; it goes on with its own only; the alarms are all lanes'
  const rows = [
    row(1, 'r1', { outcome: 'alarm' }),
    row(3, 'r2', { lane: 1, lanes: 2 }),
    row(4, 'r2', { lane: 2, lanes: 2, outcome: 'alarm', sources: 'T' }),
    row(6, 'r3', { lane: 2, lanes: 2 }),
  ];
  const s1 = streamOf(rows, { runs: 3, lane: { index: 1, count: 2 } });
  assert.deepEqual([s1.last, s1.alarms, [...s1.open.values()].map((w) => w.slot), [...s1.alarmed!.values()], s1.lane], [3, 2, [3], [1, 4], { index: 1, count: 2 }]);
  const s2 = streamOf(rows, { runs: 3, lane: { index: 2, count: 2 } });
  assert.deepEqual([s2.last, [...s2.open.values()].map((w) => w.slot)], [6, [6]]);
  // without a lane (lane 1 of 1): every slot is past, legacy rows are its own
  assert.deepEqual([streamOf(rows, { runs: 3 }).last, [...streamOf([row(2, 'r1')], { runs: 1 }).open.values()].map((w) => w.slot)], [6, [2]]);
  // a period: lane 1 of 2 has half of what accrued; it spent its own and half of what no lane spent
  const pr = [row(1, 'r1', { share: 0.2, period: 0 }), row(3, 'r2', { share: 0.1, period: 0, lane: 1, lanes: 2 }), row(4, 'r2', { share: 0.3, period: 0, lane: 2, lanes: 2 })];
  const sp = streamOf(pr, { runs: 60, period: 100, lane: { index: 1, count: 2 } });
  assert.deepEqual(bare(sp.period), { index: 0, run: 61, spent: 0.1 + 0.2 / 2, alarms: 0 });
  const period: WatchPolicy = { ...lond, period: 100 };
  const t = triageOf(ps, { key: KEY, sources: () => 'S2', policy: period, stream: sp });
  untilOf(t, 'x');
  assert.ok(Math.abs(t.watches()[0].share - (accruedAt(period, 61) / 2 - 0.2) / 2) < 1e-15);
  // what a lane overspent in a period it spends out of the next: 0.7 of its 0.5 in period 0
  const over = streamOf([row(1, 'r1', { share: 0.7, period: 0, lane: 1, lanes: 2 })], { runs: 100, period: 100, lane: { index: 1, count: 2 } });
  assert.ok(Math.abs(over.period!.spent - 0.2) < 1e-12);
  assert.equal(over.period!.index, 1);
  db.close();
});

test('a period of time: the time of the run says which period it is in, its alpha accrues by the time gone by, and a wrong clock cannot spend past 1', () => {
  const day = 86_400_000;
  const at = Date.UTC(2026, 11, 11);
  // calendar quarters (3 months from January 1970), 90 days from 2026-01-01, years from April (any day of it)
  assert.deepEqual(periodAt({ months: 3 }, at), { index: 227, start: Date.UTC(2026, 9, 1), end: Date.UTC(2027, 0, 1) });
  assert.deepEqual(periodAt({ ms: 90 * day, origin: Date.UTC(2026, 0, 1) }, at), { index: 3, start: Date.UTC(2026, 0, 1) + 270 * day, end: Date.UTC(2026, 0, 1) + 360 * day });
  assert.deepEqual(periodAt({ months: 12, origin: Date.UTC(2026, 3, 15) }, Date.UTC(2026, 2, 31)), { index: -1, start: Date.UTC(2025, 3, 1), end: Date.UTC(2026, 3, 1) });
  assert.throws(() => periodAt({}, at), /ms or months/);
  // the stream: the period the run's time is in, the share of it gone by (71 of 92 days), what the lane spent of it
  const q = { months: 3 };
  const rows = [row(1, 'r1', { share: 0.2, period: 227 }), row(2, 'r2', { share: 0.1, period: 226 }), row(3, 'r3', { share: 0.05, period: 227, outcome: 'alarm' })];
  const s = streamOf(rows, { runs: 5000, span: q, at });
  assert.deepEqual(bare(s.period), { index: 227, elapsed: 71 / 92, start: Date.UTC(2026, 9, 1), end: Date.UTC(2027, 0, 1), spent: 0.25, alarms: 1 });
  // a watch takes half of what accrued by the run's time and is not spent; the note names the period by its first day
  const db = new ResultDb(':memory:');
  twoFlakes(db);
  const ps = watchProfiles(db);
  const policy: WatchPolicy = { ...DEFAULT_WATCH, correction: 'lond', maxAttempts: 50, span: q };
  const t = triageOf(ps, { key: KEY, sources: () => 'S2', policy, stream: s });
  const { d } = untilOf(t, 'x');
  const w = t.watches()[0];
  assert.ok(Math.abs(w.share - (accruedOf(policy, 71 / 92) - 0.25) / 2) < 1e-15);
  assert.deepEqual([w.period, w.alarms], [227, 1]);
  assert.match(noteOf(d), /of the period from 2026-10-01 × 2, 1 break alarmed before it in its period/);
  // 10% at its start, all of it at its end; a clock ahead spent 0.9 of it: a run with the right clock takes nothing until the time catches up
  assert.deepEqual([accruedOf(policy, 0), accruedOf(policy, 1)], [0.1, 1]);
  const ahead = streamOf([row(1, 'r1', { share: 0.9, period: 227 })], { runs: 1, span: q, at });
  const t2 = triageOf(ps, { key: KEY, sources: () => 'S2', policy, stream: ahead });
  untilOf(t2, 'x');
  assert.equal(t2.watches()[0].share, 0);
  // what it overspent is spent out of the periods after, a period with none spent paying back 1 (as for runs)
  const over = [row(1, 'r1', { share: 2.5, period: 225 })];
  assert.ok(Math.abs(streamOf(over, { runs: 1, span: q, at }).period!.spent - 0.5) < 1e-12);
  assert.ok(Math.abs(streamOf([row(1, 'r1', { share: 2.5, period: 0 })], { runs: 200, period: 100 }).period!.spent - 0.5) < 1e-12);
  // a lane has 1 / L of it, as for runs
  const lane = streamOf([row(1, 'r1', { share: 0.2, period: 227 }), row(2, 'r2', { share: 0.1, period: 227, lane: 1, lanes: 2 })], { runs: 1, span: q, at, lane: { index: 1, count: 2 } });
  const t3 = triageOf(ps, { key: KEY, sources: () => 'S2', policy, stream: lane });
  untilOf(t3, 'x');
  assert.ok(Math.abs(t3.watches()[0].share - (accruedOf(policy, 71 / 92) / 2 - 0.2) / 2) < 1e-15);
  db.close();
});

test('a merge finds what runs at once spent twice and pays it back: another watch on a slot moves, one both went on with goes on with a share more; debts cover the share', () => {
  // two runs at once from the same copy took slot 5: the other's moves past both, debts cover gamma(5)
  const a = [row(4, 'r0'), row(5, 'ra')];
  const m = mergeWatches(a, [row(4, 'r0'), row(5, 'rb')]);
  const moved = m.rows.find((r) => r.kind !== 'debt')!;
  const debts = m.rows.filter((r) => r.kind === 'debt');
  assert.deepEqual([moved.slot, moved.movedFrom, moved.openedInvocation, m.twice], [6, 5, 'rb', [{ slot: 5, testId: 't5', how: 'slot', movedTo: 6 }]]);
  assert.ok(debts.length >= 1 && debts.every((d, k) => d.slot === 7 + k && d.share === gammaAt(d.slot) && d.outcome === 'debt'));
  const paid = gammaAt(6) + debts.reduce((s, d) => s + gammaAt(d.slot), 0);
  assert.ok(paid >= gammaAt(5) && paid - gammaAt(debts.at(-1)!.slot) < gammaAt(5));
  // merging it again changes nothing: the moved watch is the same (its first slot and invocation)
  const merged = [...a.filter((r) => r.slot !== 4), row(4, 'r0'), ...m.rows].sort((x, y) => x.slot - y.slot);
  assert.deepEqual(mergeWatches(merged, [row(4, 'r0'), row(5, 'rb')]), { rows: [], twice: [] });
  // in lanes: a free slot of the moved watch's lane
  const ml = mergeWatches([row(3, 'ra', { lane: 1, lanes: 2 })], [row(3, 'rb', { lane: 1, lanes: 2 }), row(4, 'rb', { lane: 2, lanes: 2 })]);
  assert.deepEqual(
    ml.rows.filter((r) => r.kind !== 'debt').map((r) => [r.slot, r.movedFrom]),
    [
      [4, null],
      [5, 3],
    ],
  );
  assert.ok(ml.rows.filter((r) => r.kind === 'debt').every((d) => d.slot % 2 === 1 && d.lane === 1));
  // a watch both went on with (neither knows the other's last invocation): its share paid back once more, and it goes on
  const ex = [row(3, 'r1', { lastInvocation: 'ra' })];
  const both = mergeWatches(ex, [row(3, 'r1', { lastInvocation: 'rb' })]);
  assert.deepEqual(both.twice, [{ slot: 3, testId: 't3', how: 'went on' }]);
  assert.equal(both.rows.find((r) => r.slot === 3)!.outcome, 'undecided');
  assert.ok(both.rows.filter((r) => r.kind === 'debt').reduce((s, d) => s + gammaAt(d.slot), 0) >= gammaAt(3));
  assert.deepEqual([...streamOf(both.rows, { runs: 2 }).open.values()].map((w) => w.slot), [3]);
  // the stronger outcome stays
  assert.equal(mergeWatches(ex, [row(3, 'r1', { lastInvocation: 'rb', outcome: 'alarm' })]).rows.find((r) => r.slot === 3)!.outcome, 'alarm');
  // one went on after the other: the later stays, whichever side it is
  assert.deepEqual(mergeWatches(ex, [row(3, 'r1', { lastInvocation: 'rb', outcome: 'passed' })], { incoming: new Set(['ra']) }).rows.map((r) => [r.slot, r.outcome, r.lastInvocation]), [[3, 'passed', 'rb']]);
  assert.deepEqual(mergeWatches(ex, [row(3, 'r1')]), { rows: [], twice: [] });
  // with a period: the moved watch's share stays in its period; one both went on with owes its share there
  const pa = [row(5, 'ra', { share: 0.1, period: 0 })];
  const pm = mergeWatches(pa, [row(5, 'rb', { share: 0.1, period: 0 })]);
  assert.deepEqual(
    pm.rows.map((r) => [r.slot, r.kind, r.share, r.period]),
    [[6, 'code', 0.1, 0]],
  );
  const pb = mergeWatches([row(5, 'r1', { share: 0.1, period: 0, lastInvocation: 'ra' })], [row(5, 'r1', { share: 0.1, period: 0, lastInvocation: 'rb' })]);
  assert.deepEqual(
    pb.rows.map((r) => [r.slot, r.kind, r.share, r.period]),
    [
      [5, 'code', 0.1, 0],
      [6, 'debt', 0.1, 0],
    ],
  );
  assert.ok(Math.abs(streamOf([...pb.rows], { runs: 1, period: 100 }).period!.spent - 0.2) < 1e-15);
});

test('the database merges copies of itself that ran at once: lanes take no slot twice, without them a merge moves the watch and records the debts', () => {
  const dir = tempDir('proctor-lanes-');
  try {
    const base = { variantHash: 'v', kind: 'code', alpha: 1e-3, alarms: 0, skip: 1, outcome: 'undecided' as const };
    const copy = (name: string, f: (db: ResultDb) => void) => {
      const db = new ResultDb(join(dir, name));
      db.recordWatches('r0', 'lond', [{ ...base, slot: 1, testId: 't1', sources: 'A', share: gammaAt(1) }]);
      f(db);
      db.close();
      return join(dir, name);
    };
    const lanes = (i: number) => (db: ResultDb) => {
      const s = db.watchStream({ lane: { index: i, count: 2 } });
      const slot = laneSlot(s.last, 1, i, 2);
      db.recordWatches(`r${i}`, 'lond', [{ ...base, slot, testId: `l${i}`, sources: 'B', share: gammaAt(slot), lane: i, lanes: 2 }]);
    };
    const main = new ResultDb(join(dir, 'main.db'));
    main.recordWatches('r0', 'lond', [{ ...base, slot: 1, testId: 't1', sources: 'A', share: gammaAt(1) }]);
    const m = main.merge([copy('a.db', lanes(1)), copy('b.db', lanes(2))]);
    assert.deepEqual(m.twice, []);
    assert.deepEqual(
      main.watches().map((w) => [w.slot, w.test_id, w.lane, w.lanes]),
      [
        [1, 't1', null, null],
        [2, 'l2', 2, 2],
        [3, 'l1', 1, 2],
      ],
    );
    // without lanes both take slot 4: the second moves to 5, debts after it
    const none = (id: string) => (db: ResultDb) => db.recordWatches(id, 'lond', [{ ...base, slot: 4, testId: id, sources: 'C', share: gammaAt(4) }]);
    const n = main.merge([copy('c.db', none('rc')), copy('d.db', none('rd'))]);
    assert.deepEqual(
      n.twice.map((t) => [t.slot, t.testId, t.how, t.movedTo]),
      [[4, 'rd', 'slot', 5]],
    );
    const ws = main.watches();
    assert.deepEqual(
      ws.filter((w) => w.slot >= 4 && w.kind !== 'debt').map((w) => [w.slot, w.test_id, w.moved_from, w.correction]),
      [
        [4, 'rc', null, 'lond'],
        [5, 'rd', 4, 'lond'],
      ],
    );
    assert.ok(ws.filter((w) => w.kind === 'debt').every((w) => w.slot > 5 && w.outcome === 'debt' && w.moved_from === 4));
    // a debt is no alarm and no open watch; the next slot is past it
    const s = main.watchStream();
    assert.deepEqual([s.last, s.alarms, [...s.open.values()].map((w) => w.slot)], [ws.at(-1)!.slot, 0, [1, 4, 5]]);
    main.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a CI run's number, job and attempt come from its environment: PROCTOR_ first, then the CI services'", () => {
  assert.equal(ciRunOf({}), undefined);
  assert.equal(ciRunOf({ GITHUB_RUN_NUMBER: '0' }), undefined);
  assert.deepEqual(ciRunOf({ GITHUB_RUN_NUMBER: '57', GITHUB_RUN_ATTEMPT: '1' }), { run: 57, from: 'GITHUB_RUN_NUMBER' });
  assert.deepEqual(ciRunOf({ GITHUB_RUN_NUMBER: '57', GITHUB_RUN_ATTEMPT: '2' }), { run: 57, from: 'GITHUB_RUN_NUMBER', attempt: 2 });
  assert.deepEqual(ciRunOf({ PROCTOR_RUN_NUMBER: '9', GITHUB_RUN_NUMBER: '57' }), { run: 9, from: 'PROCTOR_RUN_NUMBER' });
  // GitLab counts jobs from 1, CircleCI and Buildkite from 0; a run of one job has none
  assert.deepEqual(ciRunOf({ CI_PIPELINE_IID: '3', CI_NODE_INDEX: '2', CI_NODE_TOTAL: '3' }), { run: 3, from: 'CI_PIPELINE_IID', job: { index: 2, total: 3 } });
  assert.deepEqual(ciRunOf({ CIRCLE_BUILD_NUM: '8', CIRCLE_NODE_INDEX: '0', CIRCLE_NODE_TOTAL: '2' }), { run: 8, from: 'CIRCLE_BUILD_NUM', job: { index: 1, total: 2 } });
  assert.deepEqual(ciRunOf({ BUILDKITE_BUILD_NUMBER: '8', BUILDKITE_PARALLEL_JOB: '0', BUILDKITE_PARALLEL_JOB_COUNT: '1' }), { run: 8, from: 'BUILDKITE_BUILD_NUMBER' });
  // PROCTOR_JOB_INDEX from 0, as GitHub's strategy.job-index
  assert.deepEqual(ciRunOf({ PROCTOR_RUN_NUMBER: '4', PROCTOR_JOB_INDEX: '1', PROCTOR_JOB_TOTAL: '2' })?.job, { index: 2, total: 2 });
});

test('lanes from the run sequence: W is the fewest lanes under which runs at once (an earlier run not in the copy, in the database now) would not share one', () => {
  const has = (...ns: number[]) => new Set(ns);
  assert.deepEqual(unseenOf(5, has(1, 3)), [2, 4]);
  assert.deepEqual(unseenOf(70, has(), 3), [67, 68, 69]);
  // no runs at once: one lane
  const seq = Array.from({ length: 20 }, (_, k) => ({ run: k + 1, unseen: [] }));
  assert.equal(laneCountOf(seq, has(...seq.map((h) => h.run))).count, 1);
  // pull requests two at a time (2k with 2k - 1): 2 lanes
  const two = Array.from({ length: 20 }, (_, k) => ({ run: k + 1, unseen: k % 2 ? [k] : [] }));
  assert.deepEqual([laneCountOf(two, has(...two.map((h) => h.run))).count, laneCountOf(two, has(...two.map((h) => h.run))).pairs.length], [2, 10]);
  // a run not in the database now did not run at once with anyone (cancelled, another sequence)
  assert.equal(laneCountOf(two, has(...two.filter((h) => h.run % 2 === 0).map((h) => h.run))).count, 1);
  // run 10 at once with 9 and 7 (it had 8): 2 lanes keep them apart, 3 would not
  const gaps = [{ run: 10, unseen: [7, 9] }];
  assert.equal(laneCountOf(gaps, has(7, 8, 9, 10)).count, 2);
  // three at a time: 3 lanes
  const three = Array.from({ length: 30 }, (_, k) => ({ run: k + 1, unseen: Array.from({ length: k % 3 }, (_, j) => k - j) }));
  assert.equal(laneCountOf(three, has(...three.map((h) => h.run))).count, 3);
  // one stale copy (it had none of the 30 runs before it) in 40 is let be (the merge pays it back), unless no run may share a lane
  const stale = [...Array.from({ length: 39 }, (_, k) => ({ run: k + 1, unseen: [] })), { run: 40, unseen: Array.from({ length: 30 }, (_, j) => 10 + j) }];
  const all = has(...stale.map((h) => h.run));
  assert.deepEqual([laneCountOf(stale, all).count, laneCountOf(stale, all, { tolerance: 0 }).count], [1, 31]);
  // only the recent runs count
  const old = [...three.map((h) => ({ ...h })), ...Array.from({ length: 50 }, (_, k) => ({ run: 31 + k, unseen: [] }))];
  assert.equal(laneCountOf(old, has(...old.map((h) => h.run))).count, 1);
});

test("a CI run's lane: (n - 1) mod W + 1, times its jobs; the runs of its lane its copy does not have may run at once", () => {
  const history = Array.from({ length: 20 }, (_, k) => ({ run: k + 1, unseen: k % 2 ? [k] : [] }));
  const has = new Set(history.map((h) => h.run));
  const c = ciLaneOf({ run: 22, from: 'GITHUB_RUN_NUMBER' }, history, has);
  assert.deepEqual([c.count, c.lane, c.unseen, c.mates, c.learned], [2, { index: 2, count: 2 }, [21], [], { runs: 20, atOnce: 10, shared: 0 }]);
  // run 21 is not in the copy, nor 19 of its lane: it may run at once with it
  const d = ciLaneOf({ run: 21, from: 'GITHUB_RUN_NUMBER' }, history, new Set([...has].filter((n) => n !== 19)));
  assert.deepEqual([d.lane, d.mates], [{ index: 1, count: 2 }, [19]]);
  // jobs: lane ((n - 1) mod W) J + j of W J; one lane, none
  assert.deepEqual(ciLaneOf({ run: 22, from: 'x', job: { index: 2, total: 3 } }, history, has).lane, { index: 5, count: 6 });
  assert.equal(ciLaneOf({ run: 22, from: 'x' }, history, has, { count: 1 }).lane, undefined);
  assert.deepEqual(ciLaneOf({ run: 7, from: 'x' }, [], new Set(), { count: 4 }).lane, { index: 3, count: 4 });
  // an empty copy: what it did not have is not known
  assert.equal(ciLaneOf({ run: 7, from: 'x' }, [], new Set(), { empty: true }).unseen, null);
});

test("the database keeps a CI run's number, lane and what its copy did not have, and merges a database from before them", () => {
  const dir = tempDir('proctor-ci-');
  try {
    // a database from before them: its invocations without the columns
    const before = new ResultDb(join(dir, 'old.db'));
    before.record({ id: 'old', startedAt: 1, wallMs: 1, config: 'c', ok: true, retries: 0 }, [], [], { variant: () => ({}), sources: () => undefined });
    before.close();
    const old = new DatabaseSync(join(dir, 'old.db'));
    for (const c of ['ci_run', 'ci_job', 'lane', 'lanes', 'unseen']) old.exec(`ALTER TABLE invocations DROP COLUMN ${c}`);
    old.close();
    const db = new ResultDb(join(dir, 'main.db'));
    const inv = (id: string, ci: { run: number; job?: number; lane?: number; lanes?: number; unseen: number[] | null }) => db.record({ id, startedAt: 2, wallMs: 1, config: 'c', ok: true, retries: 0, ci }, [], [], { variant: () => ({}), sources: () => undefined });
    inv('r1', { run: 1, unseen: [] });
    inv('r2', { run: 2, lane: 2, lanes: 2, unseen: [1] });
    inv('r3', { run: 3, job: 2, unseen: null });
    assert.deepEqual(db.ciRuns(), { history: [{ run: 1, unseen: [] }, { run: 2, unseen: [1] }], has: new Set([1, 2]), empty: false });
    assert.deepEqual(db.ciRuns(2).history, [{ run: 3, unseen: null }]);
    assert.deepEqual(
      db.ciInvocations().map((r) => [r.ci_run, r.ci_job, r.lane, r.lanes, r.unseen]),
      [
        [3, 2, null, null, null],
        [2, 1, 2, 2, '[1]'],
        [1, 1, null, null, '[]'],
      ],
    );
    db.merge([join(dir, 'old.db')]);
    const got = db.db.prepare("SELECT id, ci_run, unseen FROM invocations WHERE id = 'old'").get() as { id: string; ci_run: number | null; unseen: string | null };
    assert.deepEqual({ ...got }, { id: 'old', ci_run: null, unseen: null });
    db.close();
    const fresh = new ResultDb(join(dir, 'fresh.db'));
    assert.equal(fresh.ciRuns().empty, true);
    fresh.merge([join(dir, 'main.db')]);
    assert.deepEqual(fresh.ciRuns().history.length, 2);
    fresh.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D counts breaks: the alarms on one test and code are one, however many lanes or runs at once raised them', () => {
  // lanes 1 and 2 both alarmed on t on S, lane 1 on u, and on t's new code: three breaks, four alarms
  const rows = [
    row(1, 'r1', { testId: 't', outcome: 'alarm', lane: 1, lanes: 2, period: 0, share: 0.01 }),
    row(2, 'r2', { testId: 't', outcome: 'alarm', lane: 2, lanes: 2, period: 0, share: 0.01 }),
    row(3, 'r1', { testId: 'u', outcome: 'alarm', lane: 1, lanes: 2, period: 0, share: 0.01 }),
    row(5, 'r3', { testId: 't', sources: 'S2', outcome: 'alarm', lane: 1, lanes: 2, period: 1, share: 0.01 }),
  ];
  const s = streamOf(rows, { runs: 3, lane: { index: 1, count: 2 } });
  assert.deepEqual([s.alarms, [...s.units!].map((u) => u.split('\u0000').join(' '))], [3, ['t v S', 'u v S', 't v S2']]);
  // as before: each alarm row
  const w = streamOf(rows, { runs: 3, count: 'watches' });
  assert.deepEqual([w.alarms, w.units], [4, undefined]);
  // a period counts its own breaks
  assert.deepEqual([streamOf(rows, { runs: 3, period: 100 }).period!.alarms, streamOf(rows, { runs: 3, period: 100, count: 'watches' }).period!.alarms], [2, 3]);
  // in a run: an alarm on a break the stream has counted adds nothing to the next watch's D; one it has not, one
  const db = new ResultDb(':memory:');
  twoFlakes(db);
  const ps = watchProfiles(db);
  const lond: WatchPolicy = { ...DEFAULT_WATCH, correction: 'lond', maxAttempts: 50 };
  const ux = `${KEY({ suite: 's', file: 'a.test', name: ['x'], status: 'failed' })}\u0000S2`;
  const dOfY = (stream: WatchStream) => {
    const t = triageOf(ps, { key: KEY, sources: () => 'S2', policy: lond, stream });
    assert.match(noteOf(untilOf(t, 'x').d), /watch #11/);
    untilOf(t, 'y');
    return t.watches().map((x) => x.alarms);
  };
  assert.deepEqual(dOfY({ last: 10, alarms: 1, units: new Set([ux]), open: new Map() }), [1, 1]);
  assert.deepEqual(dOfY({ last: 10, alarms: 1, units: new Set(['another']), open: new Map() }), [1, 2]);
  assert.deepEqual(dOfY({ last: 10, alarms: 1, open: new Map() }), [1, 2]);
  db.close();
});

test('a run without a reporter names the tests that failed for good, with the first line of why', () => {
  const vs = verdictsOf([
    { suite: 'self', file: 'test/a.test.ts', name: ['adds', 'carries'], status: 'failed', message: 'Expected values to be strictly equal:\n\n2 !== 3\n' },
    { suite: 'self', file: 'test/a.test.ts', name: ['adds', 'carries'], status: 'failed', attempt: 1, message: 'again' },
    { suite: 'self', file: 'test/a.test.ts', name: ['passes'], status: 'passed' },
    { suite: 'self', file: 'test/b.test.ts', name: ['flakes'], status: 'failed', message: 'once' },
    { suite: 'self', file: 'test/b.test.ts', name: ['flakes'], status: 'passed', attempt: 1 },
    { suite: 'go', name: ['TestX'], status: 'failed' },
  ]);
  assert.equal(
    failedText(vs),
    'failed (2):\n  1) self test/a.test.ts adds > carries (all 2 attempts)\n     Expected values to be strictly equal:\n  2) go TestX',
  );
  assert.equal(failedText(verdictsOf([{ suite: 'self', name: ['passes'], status: 'passed' }])), '');
});
