import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { CO_FAIL_DECAY, CO_FAIL_PRIOR, History, fitInterference, fitOverhead, monotone } from '../src/history.ts';
import type { Unit } from '../src/model.ts';
import { tempDir } from './tmp.ts';

test('node-each has a small launch prior until the suite measures its own overhead', () => {
  const h = new History(join(tempDir('proctor-launch-'), 'history.json'));
  const suites = ['{ppr}/src/node-each.mjs', 'src/node-each.mjs', 'other.mjs'].map((file) => ({
    name: file, adapter: 'command' as const, cwd: '.', command: { run: ['node', file, '--', '{units}'], format: 'tap' as const },
  }));
  const est = h.estimates({ cores: 1, services: [], suites }, (s) => s, () => 50);
  assert.deepEqual(suites.map((s) => est.overheadMs(s.name)), [30, 1000, 1000]);
  h.observeOverhead(suites[0].name, 430, 2, 1, 50);
  assert.equal(est.overheadMs(suites[0].name), 330);
});

test('a weight observed under contention moves the estimate less', () => {
  const h = new History(join(tempDir('proctor-history-test-'), 'history.json'));
  h.observeWeight('s', 1.0);
  h.observeWeight('s', 2.0); // full confidence: EWMA with weight 0.5
  assert.equal(h.data.weights!.s.w, 1.5);
  h.observeWeight('s', 2.5, 0.5); // half confidence: weight 0.25
  assert.equal(h.data.weights!.s.w, 1.75);
  assert.equal(h.data.weights!.s.n, 3);
});

test('a cold observation fills a gap but does not overwrite warm values; the first warm one replaces cold ones', () => {
  const h = new History(join(tempDir('proctor-h-'), 'h.json'));
  const u = { suite: 's', path: 'a.test.ts' };
  h.observeUnit(u, 3000, false, true); // cold, nothing known: learned
  assert.equal(h.data.units['s:a.test.ts'].ms, 3000);
  h.observeUnit(u, 1000, false); // first warm: replaces
  assert.equal(h.data.units['s:a.test.ts'].ms, 1000);
  assert.equal(h.data.units['s:a.test.ts'].cold, undefined);
  h.observeUnit(u, 5000, true, true); // cold again: ignored, the failure still counts
  assert.equal(h.data.units['s:a.test.ts'].ms, 1000);
  assert.equal(h.data.units['s:a.test.ts'].fails, 1);
  h.observeUnit(u, 2000, false); // warm: EWMA
  assert.equal(h.data.units['s:a.test.ts'].ms, 1500);

  // overhead: the fit uses warm observations once there are any
  h.observeOverhead('s', 2700, 3, 2, 50, true); // x = 1.5, cold
  h.observeOverhead('s', 150, 1, 1, 50); // x = 1
  h.observeOverhead('s', 300, 2, 1, 50); // x = 2
  const o = h.data.overhead.s;
  // the two warm ones only: through their mean (225 at x = 1.5), the slope 150 shrunk toward the prior 50
  assert.ok(Math.abs(o.a - 135) < 1e-9 && Math.abs(o.b - 60) < 1e-9, JSON.stringify(o));
});

test('the start-up fit keeps the observations\' mean and shrinks the split toward the prior slope', () => {
  // vitest on a bench: 6 to 13 units a worker; least squares alone said a = 0, b = 209
  const obs = [[13.3, 3010], [8, 1240], [8, 1450], [10, 2142], [7, 1811], [7, 1856], [6, 809], [10, 1977], [8, 1477], [10, 2277]].map(([x, r]) => ({ x, r }));
  const { a, b } = fitOverhead(obs, 80);
  const mx = obs.reduce((s, o) => s + o.x, 0) / obs.length;
  const mr = obs.reduce((s, o) => s + o.r, 0) / obs.length;
  assert.ok(Math.abs(a + b * mx - mr) < 1e-6); // the mean as observed
  assert.ok(a > 500 && b > 80 && b < 209, `a ${a} b ${b}`);
  assert.ok(a + 3 * b > 1000, `R(3) ${a + 3 * b}`); // a small shard's invocation: 1.3 to 1.9 s crowded
  // many runs far apart in x: the data decides
  const wide = [...Array.from({ length: 10 }, () => ({ x: 1, r: 1100 })), ...Array.from({ length: 10 }, () => ({ x: 20, r: 3000 }))];
  const w = fitOverhead(wide, 50);
  assert.ok(Math.abs(w.b - 100) < 10 && Math.abs(w.a - 1000) < 100, JSON.stringify(w));
  // a slope that would make a < 0 goes through the origin and the mean
  assert.deepEqual(fitOverhead([{ x: 1, r: 0 }, { x: 3, r: 600 }], 1000), { a: 0, b: 150 });
});

test('the share a suite gets alone is an EWMA per variant, unknown until observed', () => {
  const h = new History(join(tempDir('proctor-h-'), 'h.json'));
  assert.equal(h.aloneShare('go'), undefined);
  h.observeAloneShare('go', 0.8);
  h.observeAloneShare('go', 0.9);
  assert.ok(Math.abs(h.aloneShare('go')! - 0.85) < 1e-9);
});

test('a share alone learned from a batch that ran alone outranks one from a crowded run', () => {
  const h = new History(join(tempDir('proctor-h-'), 'h.json'));
  h.observeAloneShare('vitest', 0.8); // crowded: fills the gap
  assert.equal(h.aloneShare('vitest', true), undefined);
  h.observeAloneShare('vitest', 0.96, true); // the first solo observation replaces it
  assert.equal(h.aloneShare('vitest'), 0.96);
  assert.equal(h.aloneShare('vitest', true), 0.96);
  h.observeAloneShare('vitest', 0.7); // crowded: does not overwrite a solo value
  assert.equal(h.aloneShare('vitest'), 0.96);
  h.observeAloneShare('vitest', 0.94, true); // solo ones average
  assert.ok(Math.abs(h.aloneShare('vitest')! - 0.95) < 1e-9);
});

test('units are stored at the anchor k; a run at another k teaches the stretch f(k) from known units', () => {
  const h = new History(join(tempDir('proctor-h-'), 'h.json'));
  const at = (ms: number[]) => ms.map((ms, i) => ({ path: `u${i}`, ms, failed: false }));
  h.observeUnits('e2e', 2, at([1000, 2000, 3000])); // first k seen: the anchor
  assert.equal(h.data.stretch!.e2e.anchor, 2);
  assert.equal(h.stretchAt('e2e', 4), 1); // nothing else seen: flat
  h.observeUnits('e2e', 4, [...at([1500, 3000, 4800]), { path: 'u3', ms: 9000, failed: false }]); // u3 is new: not in the ratio
  assert.equal(h.stretchAt('e2e', 4), 1.5); // median of 1.5, 1.5, 1.6
  assert.equal(h.data.units['e2e:u0'].ms, 1000); // 1500 / 1.5, EWMA with 1000
  assert.equal(h.data.units['e2e:u3'].ms, 6000); // stored at the anchor
  assert.equal(h.stretchAt('e2e', 3), 1.25); // linear between 2 and 4
  assert.equal(h.stretchAt('e2e', 1), 1); // flat below the k seen
  assert.equal(h.stretchAt('e2e', 8), 1.5); // and above
  const est = h.estimates({ cores: 4, suites: [{ name: 'e2e', adapter: 'e2e', cwd: '.' }], services: [] }, (s) => s, () => 0);
  assert.equal(est.unitMs({ suite: 'e2e', path: 'u1' }, 4) - est.unitMs({ suite: 'e2e', path: 'u1' }, 2), 1000); // 2000 at the anchor, 3000 at k=4
  assert.equal(h.stretchAt('vitest', 4), 1); // a suite never seen
});

test('a cold run teaches a stretch only where no warm one is known, and its units only fill gaps', () => {
  const h = new History(join(tempDir('proctor-h-'), 'h.json'));
  const at = (ms: number[]) => ms.map((ms, i) => ({ path: `u${i}`, ms, failed: false }));
  h.observeUnits('s', 1, at([1000, 1000, 1000]));
  h.observeUnits('s', 3, at([1200, 1200, 1200]));
  assert.equal(h.stretchAt('s', 3), 1.2);
  h.observeUnits('s', 3, at([3000, 3000, 3000]), true); // cold: does not overwrite
  assert.equal(h.stretchAt('s', 3), 1.2);
  assert.equal(h.data.units['s:u0'].ms, 1000);
  h.observeUnits('s', 2, at([3000, 3000, 3000]), true); // cold, k=2 unknown: fills it
  assert.equal(h.data.stretch!.s.f['2'].f, 3);
  // out of order with f(3) = 1.2 (two observations): pooled by their weights, (3 + 2 * 1.2) / 3
  assert.ok(Math.abs(h.stretchAt('s', 2) - 1.8) < 1e-9);
  assert.ok(Math.abs(h.stretchAt('s', 3) - 1.8) < 1e-9);
  h.observeUnits('s', 2, at([1100, 1100, 1100])); // the first warm one replaces it
  assert.equal(h.stretchAt('s', 2), 1.1);
});

test('units marked as not teaching the stretch are stored but leave f(k) alone', () => {
  const h = new History(join(tempDir('proctor-h-'), 'h.json'));
  h.observeUnits('s', 2, [{ path: 'a', ms: 1000, failed: false }]);
  h.observeUnits('s', 4, [{ path: 'a', ms: 3000, failed: false, stretch: false }]);
  assert.equal(h.stretchAt('s', 4), 1);
  assert.equal(h.data.units['s:a'].ms, 2000); // EWMA of 1000 and 3000 / f(4) = 3000
});

test('a stretch learned from batches that ran alone outranks one from crowded runs', () => {
  const h = new History(join(tempDir('proctor-h-'), 'h.json'));
  const at = (ms: number[]) => ms.map((ms, i) => ({ path: `u${i}`, ms, failed: false }));
  h.observeUnits('e2e', 2, at([1000, 1000, 1000]), false, true); // the anchor, alone
  h.observeUnits('e2e', 1, at([700, 700, 700])); // crowded, nothing known at n=1: fills the gap
  assert.equal(h.stretchAt('e2e', 1), 0.7);
  h.observeUnits('e2e', 1, at([900, 900, 900]), false, true); // alone: replaces it
  assert.equal(h.stretchAt('e2e', 1), 0.9);
  assert.equal(h.data.stretch!.e2e.f['1'].solo, true);
  h.observeUnits('e2e', 1, at([500, 500, 500])); // crowded again: does not overwrite
  assert.equal(h.stretchAt('e2e', 1), 0.9);
  h.observeUnits('e2e', 1, at([1500, 1500, 1500]), true, true); // cold, even alone: does not overwrite a warm value
  assert.equal(h.stretchAt('e2e', 1), 0.9);
  h.observeUnits('e2e', 3, at([1300, 1300, 1300]), true, true); // cold alone fills a gap
  assert.equal(h.data.stretch!.e2e.f['3'].cold, true);
  const base = h.data.units['e2e:u0'].ms; // crowded runs still teach the durations (/ f)
  h.observeUnits('e2e', 3, at([1200, 1200, 1200])); // warm crowded outranks cold: replaces it
  assert.equal(h.data.stretch!.e2e.f['3'].cold, undefined);
  assert.equal(h.stretchAt('e2e', 3), 1200 / base);
});

test('the solo durations are learned from warm batches that ran alone only', () => {
  const h = new History(join(tempDir('proctor-h-'), 'h.json'));
  const at = (ms: number[]) => ms.map((ms, i) => ({ path: `u${i}`, ms, failed: false }));
  h.observeUnits('s', 2, at([1000, 2000]), false, true); // alone, at the anchor
  assert.equal(h.data.units['s:u0'].solo, 1000);
  h.observeUnits('s', 2, at([3000, 3000])); // crowded: the durations move, the solo ones do not
  assert.equal(h.data.units['s:u0'].ms, 2000);
  assert.equal(h.data.units['s:u0'].solo, 1000);
  h.observeUnits('s', 2, at([5000, 5000]), true, true); // cold, even alone: not a reference
  assert.equal(h.data.units['s:u0'].solo, 1000);
  h.observeUnits('s', 2, at([1200, 2400]), false, true); // alone: EWMA
  assert.equal(h.data.units['s:u0'].solo, 1100);
  // a crowded batch: its corrected times over solo * f(n)
  assert.equal(h.soloRatio('s', 2, at([1650, 3300])), 1.5);
  assert.equal(h.soloRatio('s', 2, [{ path: 'new', ms: 900, failed: false }]), undefined);
});

test('the interference is fitted in log space through the origin, never below 1', () => {
  const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
  close(fitInterference([{ x: { e2e: 1 }, rho: 1.2 }]).e2e, 1.2);
  assert.deepEqual(fitInterference([{ x: { e2e: 0.5 }, rho: 1.2 }]), {}); // beside it too little to tell
  assert.deepEqual(fitInterference([{ x: { e2e: 1 }, rho: 0.8 }]), { e2e: 1 }); // never faster than alone
  // two suites beside it, apart and together
  const two = fitInterference([{ x: { a: 1, b: 0 }, rho: 1.2 }, { x: { a: 0, b: 1 }, rho: 1.1 }, { x: { a: 1, b: 1 }, rho: 1.32 }]);
  close(two.a, 1.2);
  close(two.b, 1.1);
  // b comes out below 1: left at 1, a refitted without it
  const drop = fitInterference([{ x: { a: 1, b: 1 }, rho: 1.2 }, { x: { a: 1, b: 0 }, rho: 1.3 }, { x: { a: 0, b: 1 }, rho: 0.9 }]);
  close(drop.a, Math.sqrt(1.2 * 1.3));
  assert.equal(drop.b, 1);

  const h = new History(join(tempDir('proctor-h-'), 'h.json'));
  assert.equal(h.interferenceAt('playwright', { e2e: 1 }), 1); // nothing seen
  h.observeInterference('playwright', { e2e: 0 }, 1.5); // nothing beside it: says nothing
  assert.equal(h.data.interference, undefined);
  h.observeInterference('playwright', { e2e: 1 }, 1.2);
  close(h.interferenceAt('playwright', { e2e: 1 }), 1.2);
  close(h.interferenceAt('playwright', { e2e: 0.5 }), Math.sqrt(1.2)); // beside it half the time
  assert.equal(h.interferenceAt('playwright', { go: 1 }), 1);
});

test("a batch's rate alone is kept by variant and k, interpolated between the k seen", () => {
  const h = new History(join(tempDir('proctor-h-'), 'h.json'));
  assert.equal(h.selfRateAt('e2e', 4), 1); // nothing seen
  h.observeSelfRate('e2e', 2, 1);
  h.observeSelfRate('e2e', 4, 0.8);
  h.observeSelfRate('e2e', 4, 0.9); // EWMA
  const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-12, `${a} vs ${b}`);
  close(h.selfRateAt('e2e', 4), 0.85);
  close(h.selfRateAt('e2e', 3), 0.925); // linear between
  close(h.selfRateAt('e2e', 1), 1); // flat beyond
  close(h.selfRateAt('e2e', 8), 0.85);
});

test('a failing run does not move a passing time; failing tests are learned apart, per unit and per suite', () => {
  const h = new History(join(tempDir('proctor-h-'), 'h.json'));
  const u = { suite: 'e2e', path: 'cart.spec.ts' };
  h.observeUnit(u, 9000, true); // failed, nothing known: its only time
  assert.equal(h.data.units['e2e:cart.spec.ts'].ms, 9000);
  h.observeUnit(u, 2000, false); // the first pass replaces it
  assert.equal(h.data.units['e2e:cart.spec.ts'].ms, 2000);
  h.observeUnit(u, 104000, true); // three tests timed out: not its passing time
  assert.equal(h.data.units['e2e:cart.spec.ts'].ms, 2000);
  h.observeUnit(u, 3000, false);
  assert.equal(h.data.units['e2e:cart.spec.ts'].ms, 2500);
  assert.deepEqual([h.data.units['e2e:cart.spec.ts'].n, h.data.units['e2e:cart.spec.ts'].fails, h.data.units['e2e:cart.spec.ts'].passes], [4, 2, 2]);
  // a history from before passes were counted: n - fails passed
  h.data.units['e2e:old.spec.ts'] = { ms: 1000, n: 3, fails: 1 };
  h.observeUnit({ suite: 'e2e', path: 'old.spec.ts' }, 50000, true);
  assert.equal(h.data.units['e2e:old.spec.ts'].ms, 1000);

  // every attempt's failed cases: their mean per run, an EWMA over runs; the tests of a unit that ran whole
  const names = ['a', 'b', 'c', 'd', 'e'];
  h.observeCases(
    [5000, 5000, 5000].map((ms) => ({ suite: 'e2e', file: 'cart.spec.ts', ms })),
    names.map((n) => ({ suite: 'e2e', file: 'cart.spec.ts', name: [n] })),
  );
  assert.deepEqual([h.data.units['e2e:cart.spec.ts'].failTestMs, h.data.units['e2e:cart.spec.ts'].failTests, h.data.units['e2e:cart.spec.ts'].tests], [5000, 3, 5]);
  assert.deepEqual(h.data.failTests!.e2e, { ms: 5000, n: 3 });
  h.observeCases([{ suite: 'e2e', file: 'cart.spec.ts', ms: 30000 }], []);
  assert.deepEqual([h.data.units['e2e:cart.spec.ts'].failTestMs, h.data.units['e2e:cart.spec.ts'].failTests], [17500, 4]);
});

test('the failing case of a unit: every test failing, as long as its failing tests took, shrunk toward the timeout', () => {
  const h = new History(join(tempDir('proctor-h-'), 'h.json'));
  const names = (n: number) => Array.from({ length: n }, (_, i) => ({ suite: 'e2e', file: 'cart.spec.ts', name: [`t${i}`] }));
  h.observeUnit({ suite: 'e2e', path: 'cart.spec.ts' }, 2000, false);
  h.observeUnit({ suite: 'e2e', path: 'book.spec.ts' }, 900, false);
  h.observeUnit({ suite: 'unit', path: 'a.test.ts' }, 400, false);
  h.observeCases([5000, 5000, 5000].map((ms) => ({ suite: 'e2e', file: 'cart.spec.ts', ms })), names(5));
  const config = (timeout?: number) => ({
    cores: 4,
    services: [],
    suites: [
      { name: 'e2e', adapter: 'command' as const, cwd: '.', ...(timeout ? { testTimeoutMs: timeout } : {}) },
      { name: 'unit', adapter: 'command' as const, cwd: '.' },
    ],
  });
  const fail = (c: ReturnType<typeof config>, u: Unit, k = 1) => h.estimates(c, (s) => s, () => 0).failCase!(u, k);
  // 3 failing tests at 5s and one timeout's worth: 11.25s each, 5 tests
  // before a failing run of it, half of them (FAIL_SHARE_PRIOR) fail
  assert.deepEqual(fail(config(30000), { suite: 'e2e', path: 'cart.spec.ts' }), { tests: 5, failing: 3, testMs: 11250, fixedMs: 0 });
  // without a timeout, what failing tests took
  assert.equal(fail(config(), { suite: 'e2e', path: 'cart.spec.ts' }).testMs, 5000);
  // a unit that never failed: the timeout (its number of tests unknown: one); the suite's failing tests without one
  assert.deepEqual(fail(config(30000), { suite: 'e2e', path: 'book.spec.ts' }), { tests: 1, failing: 1, testMs: 30000, fixedMs: 0 });
  assert.equal(fail(config(), { suite: 'e2e', path: 'book.spec.ts' }).testMs, 5000);
  // a suite with no failure and no timeout: as long as it passes
  assert.equal(fail(config(), { suite: 'unit', path: 'a.test.ts' }).testMs, 400);
  // a unit that runs some of its tests: those
  assert.equal(fail(config(30000), { suite: 'e2e', path: 'cart.spec.ts', tests: [['t0'], ['t1']] }).tests, 2);
  // a run in which 2 of its 5 failed: 40% of them, and the suite's share for its other units
  h.observeCases([], names(5).map((c, i) => ({ ...c, status: i < 2 ? 'failed' : 'passed' })));
  assert.equal(h.data.units['e2e:cart.spec.ts'].failShare, 0.4);
  assert.equal(fail(config(30000), { suite: 'e2e', path: 'cart.spec.ts' }).failing, 2);
  assert.equal(h.data.failShares!.e2e, 0.4);
  h.observeCases([], [{ suite: 'e2e', file: 'book.spec.ts', name: ['b'], status: 'passed' }]);
  assert.equal(h.data.units['e2e:book.spec.ts'].failShare, undefined);
});

test('how units fail together: rho from the runs in which risky units failed, toward the prior', () => {
  const h = new History(join(tempDir('proctor-h-'), 'h.json'));
  assert.equal(h.coFailure(), CO_FAIL_PRIOR);
  // nothing failed, or one risky unit only: nothing to learn
  h.observeCoFailure([{ risk: 0.1, failed: false }, { risk: 0.1, failed: false }]);
  h.observeCoFailure([{ risk: 0.1, failed: true }, { risk: 0, failed: false }]);
  assert.equal(h.data.coFail, undefined);
  // three units at 10%, all failed: each of the 6 pairs 0.9 against 0.9
  h.observeCoFailure([0.1, 0.1, 0.1].map((risk) => ({ risk, failed: true })));
  assert.ok(Math.abs(h.coFailure() - (5.4 + 0.5) / (5.4 + 1)) < 1e-12);
  // then one of three: its two pairs -0.1 against 0.9 each, the sums decayed
  h.observeCoFailure([true, false, false].map((failed) => ({ risk: 0.1, failed })));
  assert.ok(Math.abs(h.coFailure() - (5.4 * CO_FAIL_DECAY - 0.2 + 0.5) / (5.4 * CO_FAIL_DECAY + 1.8 + 1)) < 1e-12);
  // a risky unit that fails says little of a less risky one (it would fail with it p_v / p_u of the time either way)
  const g = new History(join(tempDir('proctor-h-'), 'h.json'));
  g.observeCoFailure([{ risk: 0.9, failed: true }, { risk: 0.03, failed: false }]);
  assert.ok(Math.abs(g.coFailure() - (-0.03 + 0.5) / (0.03 / 0.9 - 0.03 + 1)) < 1e-12);
  assert.equal(g.estimates({ cores: 1, services: [], suites: [] }, (s) => s, () => 0).coFailure, g.coFailure());
});

test('the stretch is fitted non-decreasing in n, 1 at the anchor, points out of order pooled by their weight', () => {
  // vitest as learned from crowded runs: anchor 4, f(3) = 1.35, f(5) = 1.32
  assert.deepEqual(monotone(4, [[3, 1.35, 1], [5, 1.32, 1]]), [[3, 1], [4, 1], [5, 1.32]]);
  // below the anchor at most 1, above it at least 1
  assert.deepEqual(monotone(2, [[1, 0.8, 3], [3, 0.9, 1]]), [[1, 0.8], [2, 1], [3, 1]]);
  // two points above the anchor out of order: their weighted mean, not the larger
  assert.deepEqual(monotone(1, [[2, 1.5, 1], [3, 1.25, 3]]), [[1, 1], [2, 1.3125], [3, 1.3125]]);
  // in order: as learned
  assert.deepEqual(monotone(1, [[2, 1.1, 1], [4, 1.5, 1]]), [[1, 1], [2, 1.1], [4, 1.5]]);
});

test('the fitted stretch is kept until the table changes: a new f(n) or a new table is fitted again', () => {
  const h = new History(join(tempDir('proctor-h-'), 'h.json'));
  h.observeUnits('s', 1, [{ path: 'a', ms: 100, failed: false }]);
  h.observeUnits('s', 2, [{ path: 'a', ms: 150, failed: false }]);
  assert.equal(h.stretchAt('s', 2), 1.5);
  h.observeUnits('s', 2, [{ path: 'a', ms: 200, failed: false }]);
  assert.ok(h.stretchAt('s', 2) > 1.5);
  h.data = { ...h.data, stretch: { s: { anchor: 1, f: { '2': { f: 3, n: 1 } } } } };
  assert.equal(h.stretchAt('s', 2), 3);
});

test('the cores lost to steal and ppr are an EWMA per machine, less the cores a config leaves out', () => {
  const h = new History(join(tempDir('proctor-h-'), 'h.json'));
  const config = { cores: 4, services: [], suites: [] };
  assert.equal(h.estimates(config, (s) => s, () => 0).lostCores!(), 0);
  h.observeLostCores(0.2, 4);
  h.observeLostCores(0.4, 4);
  assert.ok(Math.abs(h.data.machine!.lostCores - 0.3) < 1e-9);
  assert.ok(Math.abs(h.estimates(config, (s) => s, () => 0).lostCores!() - 0.3) < 1e-9);
  // a config of 3 cores on this 4-core machine leaves a core free for ppr and the steal
  assert.equal(h.estimates({ ...config, cores: 3 }, (s) => s, () => 0).lostCores!(), 0);
  // another machine: starts again
  h.observeLostCores(0.1, 8);
  assert.deepEqual(h.data.machine, { lostCores: 0.1, cpus: 8, n: 1 });
});

test('the density alone is the busy-weighted median of the runs\' ticks that ran as if alone, from 500 busy ms', () => {
  const h = new History('/nonexistent/h.json');
  h.observeAloneDensity('go', [[300, 300, 1]]);
  assert.equal(h.aloneDensity('go'), undefined); // too little yet
  assert.equal(h.aloneDensity('go', [[190, 200, 0.95]]), 1); // with this run's: 0.95 over 200 ms, 1 over 300
  // a tick in which the next package's link ran and exited reads more than the threads ran: the median keeps 1
  h.observeAloneDensity('go', [[412, 305, 0.99], [200, 200, 0.97]]);
  assert.equal(h.aloneDensity('go'), 1);
  assert.equal(h.data.aloneDensities!.go.n, 2);
  assert.deepEqual(h.data.aloneDensities!.go.ticks[1], [1.351, 305, 0.99]);
  // the last 300 ticks are kept: an old density fades
  for (let i = 0; i < 40; i++) h.observeAloneDensity('go', Array.from({ length: 10 }, () => [180, 200, 0.95] as [number, number, number]));
  assert.equal(h.aloneDensity('go'), 0.9);
  assert.equal(h.data.aloneDensities!.go.ticks.length, 300);
  h.observeAloneDensity('go', [[10, 0, 1]]); // nothing sampled: ignored
  assert.equal(h.data.aloneDensities!.go.n, 42);
});

test('a suite whose crowded demand per busy worker stays within a core runs a thread per worker: its density alone is that demand (§74)', () => {
  const h = new History('/nonexistent/h.json');
  // ticks that hardly waited, at 0.95: 0.9 alone by them
  h.observeAloneDensity('vitest', [[540, 600, 0.95]]);
  assert.equal(h.aloneDensity('vitest'), 0.9);
  // crowded at 0.5, half a core per worker: a core wanted
  const crowded: [number, number, number][] = [[100, 200, 0.5], [100, 200, 0.5], [60, 200, 0.3]];
  assert.equal(h.aloneDensity('vitest', [], crowded), 1);
  h.observeCrowdedDemand('vitest', crowded);
  assert.deepEqual(h.data.aloneDensities!.vitest.demand, { w: 1, n: 1, of: 'calm' });
  assert.equal(h.aloneDensity('vitest'), 1);
  // 1.1 cores wanted per worker, as go's idle threads wait too: past 1.07, the ticks that hardly waited
  // say (the demand learned as an EWMA: 1.05 is still within)
  h.observeCrowdedDemand('vitest', [[110, 200, 0.5], [110, 200, 0.5], [110, 200, 0.5]]);
  assert.deepEqual(h.data.aloneDensities!.vitest.demand, { w: 1.05, n: 2, of: 'calm' });
  assert.equal(h.aloneDensity('vitest'), 1.05);
  h.observeCrowdedDemand('vitest', [[110, 200, 0.5], [110, 200, 0.5], [110, 200, 0.5]]);
  assert.equal(h.aloneDensity('vitest'), 0.9);
  // under 500 busy ms: nothing learned
  const few = new History('/nonexistent/f.json');
  few.observeCrowdedDemand('go', [[100, 200, 0.5]]);
  assert.equal(few.data.aloneDensities, undefined);
});

test('the demand is that of the less crowded half of the crowded ticks: crowded hard, a thread per worker reads more than a core (§76)', () => {
  const h = new History('/nonexistent/h.json');
  h.observeAloneDensity('vitest', [[480, 600, 0.85]]);
  // 4 ticks at a share of 0.4 that read 1.15 cores per worker, 3 at 0.7 that read 1: those at 0.7, and
  // one at 0.4 to reach half the busy time, say 1 (all of them, 1.15: the median of the ticks at 0.8 to 0.9, 0.8)
  const hard: [number, number, number][] = [[92, 200, 0.4], [92, 200, 0.4], [92, 200, 0.4], [92, 200, 0.4]];
  const mild: [number, number, number][] = [[140, 200, 0.7], [140, 200, 0.7], [140, 200, 0.7]];
  assert.equal(h.aloneDensity('vitest', [], [...hard, ...mild]), 1);
  // go's idle threads wait at every share: past 1.07 in the calmer ticks too (1.15)
  assert.equal(h.aloneDensity('vitest', [], [...hard, [161, 200, 0.7], [161, 200, 0.7], [161, 200, 0.7]]), 0.8);
  // a few ticks: from the highest share down to 500 busy ms at least, here 3 of the 4 (1, 1.15, 1.15)
  assert.equal(h.aloneDensity('vitest', [], [[140, 200, 0.7], [92, 200, 0.4], [92, 200, 0.4], [92, 200, 0.4]]), 0.8);
  // the demand learned from all the crowded ticks (§74, §75) is dropped; the ticks stay
  const s = new History('/nonexistent/s.json');
  s.data.aloneDensities = { vitest: { ticks: [[0.9, 600, 0.95]], n: 3, busy: 'tail', demand: { w: 1.02, n: 3 } } };
  assert.equal(s.aloneDensity('vitest'), 0.9);
  s.observeCrowdedDemand('vitest', mild);
  assert.deepEqual(s.data.aloneDensities.vitest, { ticks: [[0.9, 600, 0.95]], n: 3, busy: 'tail', demand: { w: 1, n: 1, of: 'calm' } });
  assert.equal(s.aloneDensity('vitest'), 1);
});

test('ticks counted by the units\' windows alone (§73) or by the workers\' chained spans (§74) are not mixed with those by the workers busy while some unit has not begun', () => {
  const h = new History('/nonexistent/h.json');
  h.data.aloneDensities = { vitest: { ticks: [[1.04, 3000, 0.95]], n: 8 } };
  assert.equal(h.aloneDensity('vitest'), undefined);
  assert.equal(h.aloneDensity('vitest', [[600, 600, 0.95]]), 1);
  h.observeAloneDensity('vitest', [[600, 600, 0.95]]);
  assert.deepEqual(h.data.aloneDensities.vitest, { ticks: [[1, 600, 0.95]], n: 1, busy: 'tail' });
  assert.equal(h.aloneDensity('vitest'), 1);
  // §74's record, ticks and demand, is dropped as well
  const s = new History('/nonexistent/s.json');
  s.data.aloneDensities = { vitest: { ticks: [[1.04, 3000, 0.95]], n: 8, busy: 'spans', demand: { w: 1.03, n: 8 } } };
  assert.equal(s.aloneDensity('vitest'), undefined);
  s.observeCrowdedDemand('vitest', [[500, 1000, 0.5]]);
  assert.deepEqual(s.data.aloneDensities.vitest, { ticks: [], n: 0, busy: 'tail', demand: { w: 1, n: 1, of: 'calm' } });
});

test('the density alone is the trend of the density over the share, at a share of 1: go\'s share falls where its density does not, pytest\'s with it', () => {
  // go with more packages than cores: its share reads low, the density stays
  const go = new History('/nonexistent/g.json');
  go.observeAloneDensity('go', [[600, 600, 0.95], [600, 600, 0.85]]);
  assert.equal(go.aloneDensity('go'), 1);
  // pytest: the density falls with the share (0.95 at 0.95, 0.85 at 0.85), alone it is 1, not the 0.95 of the ticks at 0.9
  const py = new History('/nonexistent/p.json');
  py.observeAloneDensity('pytest', [[950, 1000, 0.95], [850, 1000, 0.85]]);
  assert.ok(Math.abs(py.aloneDensity('pytest')! - 1) < 1e-9);
  // the density cannot fall faster than the share: at most in proportion (0.9 at 0.9 and 0.6 at 0.8 give 1, not 1.2)
  const steep = new History('/nonexistent/s.json');
  steep.observeAloneDensity('vitest', [[900, 1000, 0.9], [600, 1000, 0.8]]);
  assert.ok(Math.abs(steep.aloneDensity('vitest')! - 1) < 1e-9);
  // nor rise as the share falls: the ticks at 0.9 hold
  const rise = new History('/nonexistent/r.json');
  rise.observeAloneDensity('go', [[950, 1000, 0.95], [1000, 1000, 0.85]]);
  assert.equal(rise.aloneDensity('go'), 0.95);
  // under 500 ms in one half: the other's median
  const half = new History('/nonexistent/h.json');
  half.observeAloneDensity('go', [[600, 600, 0.95], [90, 150, 0.85]]);
  assert.equal(half.aloneDensity('go'), 1);
  // 600 ms more below 0.9: the trend again, 1 at 0.95 and 0.9 at 0.85 (the median below), so 1.05 at 1
  half.observeAloneDensity('go', [[540, 600, 0.85]]);
  assert.ok(Math.abs(half.aloneDensity('go')! - 1.05) < 1e-9);
  // a link's tick among few at 0.9 does not count: 400 ms there, the median below
  const low = new History('/nonexistent/l.json');
  low.observeAloneDensity('go', [[200, 200, 1], [275, 200, 0.98], [540, 600, 0.85]]);
  assert.equal(low.aloneDensity('go'), 0.9);
  // too few at either level
  const few = new History('/nonexistent/f.json');
  few.observeAloneDensity('go', [[200, 200, 0.95], [200, 200, 0.85]]);
  assert.equal(few.aloneDensity('go'), undefined);
});
