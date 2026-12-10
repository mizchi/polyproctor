import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { History, fitInterference } from '../src/history.ts';

test('a weight observed under contention moves the estimate less', () => {
  const h = new History(join(tmpdir(), `pts-history-test-${process.pid}.json`));
  h.observeWeight('s', 1.0);
  h.observeWeight('s', 2.0); // full confidence: EWMA with weight 0.5
  assert.equal(h.data.weights!.s.w, 1.5);
  h.observeWeight('s', 2.5, 0.5); // half confidence: weight 0.25
  assert.equal(h.data.weights!.s.w, 1.75);
  assert.equal(h.data.weights!.s.n, 3);
});

test('a cold observation fills a gap but does not overwrite warm values; the first warm one replaces cold ones', () => {
  const h = new History(join(mkdtempSync(join(tmpdir(), 'pts-h-')), 'h.json'));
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
  assert.ok(Math.abs(o.a - 0) < 1e-9 && Math.abs(o.b - 150) < 1e-9, JSON.stringify(o));
});

test('the share a suite gets alone is an EWMA per variant, unknown until observed', () => {
  const h = new History(join(mkdtempSync(join(tmpdir(), 'pts-h-')), 'h.json'));
  assert.equal(h.aloneShare('go'), undefined);
  h.observeAloneShare('go', 0.8);
  h.observeAloneShare('go', 0.9);
  assert.ok(Math.abs(h.aloneShare('go')! - 0.85) < 1e-9);
});

test('a share alone learned from a batch that ran alone outranks one from a crowded run', () => {
  const h = new History(join(mkdtempSync(join(tmpdir(), 'pts-h-')), 'h.json'));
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
  const h = new History(join(mkdtempSync(join(tmpdir(), 'pts-h-')), 'h.json'));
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
  const h = new History(join(mkdtempSync(join(tmpdir(), 'pts-h-')), 'h.json'));
  const at = (ms: number[]) => ms.map((ms, i) => ({ path: `u${i}`, ms, failed: false }));
  h.observeUnits('s', 1, at([1000, 1000, 1000]));
  h.observeUnits('s', 3, at([1200, 1200, 1200]));
  assert.equal(h.stretchAt('s', 3), 1.2);
  h.observeUnits('s', 3, at([3000, 3000, 3000]), true); // cold: does not overwrite
  assert.equal(h.stretchAt('s', 3), 1.2);
  assert.equal(h.data.units['s:u0'].ms, 1000);
  h.observeUnits('s', 2, at([3000, 3000, 3000]), true); // cold, k=2 unknown: fills it
  assert.equal(h.stretchAt('s', 2), 3);
  h.observeUnits('s', 2, at([1100, 1100, 1100])); // the first warm one replaces it
  assert.equal(h.stretchAt('s', 2), 1.1);
});

test('units marked as not teaching the stretch are stored but leave f(k) alone', () => {
  const h = new History(join(mkdtempSync(join(tmpdir(), 'pts-h-')), 'h.json'));
  h.observeUnits('s', 2, [{ path: 'a', ms: 1000, failed: false }]);
  h.observeUnits('s', 4, [{ path: 'a', ms: 3000, failed: false, stretch: false }]);
  assert.equal(h.stretchAt('s', 4), 1);
  assert.equal(h.data.units['s:a'].ms, 2000); // EWMA of 1000 and 3000 / f(4) = 3000
});

test('a stretch learned from batches that ran alone outranks one from crowded runs', () => {
  const h = new History(join(mkdtempSync(join(tmpdir(), 'pts-h-')), 'h.json'));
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
  const h = new History(join(mkdtempSync(join(tmpdir(), 'pts-h-')), 'h.json'));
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

  const h = new History(join(mkdtempSync(join(tmpdir(), 'pts-h-')), 'h.json'));
  assert.equal(h.interferenceAt('playwright', { e2e: 1 }), 1); // nothing seen
  h.observeInterference('playwright', { e2e: 0 }, 1.5); // nothing beside it: says nothing
  assert.equal(h.data.interference, undefined);
  h.observeInterference('playwright', { e2e: 1 }, 1.2);
  close(h.interferenceAt('playwright', { e2e: 1 }), 1.2);
  close(h.interferenceAt('playwright', { e2e: 0.5 }), Math.sqrt(1.2)); // beside it half the time
  assert.equal(h.interferenceAt('playwright', { go: 1 }), 1);
});

test("a batch's rate alone is kept by variant and k, interpolated between the k seen", () => {
  const h = new History(join(mkdtempSync(join(tmpdir(), 'pts-h-')), 'h.json'));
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
