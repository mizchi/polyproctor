import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { emptyMap, observationsOf, recordRun, selectAffected } from '../src/affected.ts';
import type { Coverage } from '../src/coverage.ts';
import type { Config, Estimates, SuiteSpec, Unit } from '../src/model.ts';
import { unitId } from '../src/model.ts';
import type { PlanContext } from '../src/planner.ts';
import { expectedEndMs, expectedVerdictMs, failFirstOrder, knownTimes, makeBatches, planOptimized, sequentialSchedule, shapesFor } from '../src/planner.ts';
import { parseAll } from '../src/results.ts';
import { DECAY, emptyHistory, observe, PRIOR, riskOf, testKey } from '../src/risk.ts';
import TapReporter from '../src/playwright-tap-reporter.mjs';

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('risk: the priors before anything is seen, the idle rate a floor', () => {
  near(riskOf(undefined, 't', 'line'), PRIOR.line);
  near(riskOf(undefined, 't', 'again'), PRIOR.again);
  near(riskOf(undefined, 't', 'idle'), PRIOR.idle);
  // a test that fails with nothing touching it: its own rate holds under every reason
  const h = emptyHistory();
  for (let i = 0; i < 10; i++) observe(h, [{ test: 'flaky', kind: 'idle', touched: [], failed: true }]);
  for (let i = 0; i < 20; i++) observe(h, [{ test: 'x', kind: 'line', touched: [{ file: 'a', text: 'l' }], failed: false }]);
  assert.ok(riskOf(h, 'flaky', 'idle') > 0.4);
  assert.ok(riskOf(h, 'flaky', 'line', [{ file: 'a', text: 'l' }]) >= riskOf(h, 'flaky', 'idle'));
  assert.ok(riskOf(h, 'x', 'line', [{ file: 'a', text: 'l' }]) < 0.05);
});

test('risk: the narrowest level that has seen something, falling back to the wider ones', () => {
  const h = emptyHistory();
  const bad = { file: 'src/a.mjs', text: '  return x * rate;' };
  const fine = { file: 'src/a.mjs', text: '  const y = 1;' };
  const other = { file: 'src/b.mjs', text: 'export const b = 1;' };
  // the line breaks t whenever it changes; another line of the same file never does
  for (let i = 0; i < 4; i++) observe(h, [{ test: 't', kind: 'line', touched: [bad], failed: true }]);
  for (let i = 0; i < 4; i++) observe(h, [{ test: 't', kind: 'line', touched: [fine], failed: false }]);
  const line = riskOf(h, 't', 'line', [bad]);
  const lineFine = riskOf(h, 't', 'line', [fine]);
  const file = riskOf(h, 't', 'line', [{ file: 'src/a.mjs', text: 'a new line' }]);
  const elsewhere = riskOf(h, 't', 'line', [other]);
  assert.ok(line > file && file > lineFine, `${line} ${file} ${lineFine}`);
  // a file the test never saw changed: the test's own rate
  near(elsewhere, riskOf(h, 't', 'line', [], 'test'));
  // the text is trimmed: re-indenting the line keeps its history
  near(riskOf(h, 't', 'line', [{ ...bad, text: bad.text.trim() }]), line);
  // touching both: the larger
  near(riskOf(h, 't', 'line', [fine, bad]), line);
  // the level caps how far it narrows
  assert.ok(riskOf(h, 't', 'line', [bad], 'file') < line);
  near(riskOf(h, 't', 'line', [bad], 'kind'), riskOf(h, 'never-seen', 'line', [bad]));
  // weights: Infinity leaves a level out (its prior stands); a heavier one moves less
  near(riskOf(h, 't', 'line', [other], 'line', { test: Infinity }), riskOf(h, 't', 'line', [bad], 'kind'));
  near(riskOf(h, 't', 'line', [bad], 'line', { test: Infinity, file: Infinity, line: Infinity }), riskOf(h, 't', 'line', [bad], 'kind'));
  assert.ok(riskOf(h, 't', 'line', [bad], 'line', { line: 10 }) < line);
  near(riskOf(h, 't', 'line', [bad], 'line', { line: 2 }), line);
});

test('risk: counts decay, so a line that stopped breaking things cools down', () => {
  const h = emptyHistory();
  const l = { file: 'f', text: 'x' };
  for (let i = 0; i < 5; i++) observe(h, [{ test: 't', kind: 'line', touched: [l], failed: true }]);
  const hot = riskOf(h, 't', 'line', [l]);
  for (let i = 0; i < 5; i++) observe(h, [{ test: 't', kind: 'line', touched: [l], failed: false }]);
  const cooler = riskOf(h, 't', 'line', [l]);
  assert.ok(cooler < hot);
  // n = sum DECAY^i over the ten observations
  near(h.lines['f\0x\0t'].n, (1 - DECAY ** 10) / (1 - DECAY));
});

test('selection: each pick says why and which old lines it ran; the history learns from the run', () => {
  const root = mkdtempSync(join(tmpdir(), 'pts-risk-'));
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 't'));
  const SRC = ['export function f(x) {', '  if (x > 0) return 1;', '  return 2;', '}', ''].join('\n');
  writeFileSync(join(root, 'src/a.mjs'), SRC);
  writeFileSync(join(root, 't/a.test.mjs'), 'tests\n');
  const suite: SuiteSpec = { name: 's', adapter: 'command', cwd: '.', coverage: { format: 'v8', path: 'cov', inputs: ['src/**', 't/**'] } };
  const cov = (name: string[], lines: number[]): Coverage => ({ suite: 's', unit: 't/a.test.mjs', name, lines: new Map([['src/a.mjs', new Set(lines)]]), executable: new Map([['src/a.mjs', new Set([1, 2, 3])]]), ok: true, ms: 10 });
  const map = recordRun(emptyMap(), [cov(['pos'], [1, 2]), cov(['neg'], [1, 2, 3])], { root, suites: [suite], wholeUnits: new Set(['s:t/a.test.mjs']), wholeSuites: new Set(['s']) });
  const units = new Map([['s', ['t/a.test.mjs']]]);
  const now = SRC.replace('return 2;', 'return 3;');
  const sel = selectAffected(map, { root, suites: [suite], units, read: (f) => (f === 'src/a.mjs' ? now : f === 't/a.test.mjs' ? 'tests\n' : undefined) });
  const u = sel[0].units[0];
  assert.deepEqual(u.tests, [['neg']]);
  assert.deepEqual(u.picks.map((p) => [p.name, p.kind, p.touched]), [[['neg'], 'line', [{ file: 'src/a.mjs', text: '  return 2;' }]]]);
  near(u.risk, PRIOR.line);
  // the run: neg failed; pos ran too (a whole run), with nothing touching it
  const obs = observationsOf(sel, [
    { suite: 's', unit: 't/a.test.mjs', name: ['neg'], ok: false },
    { suite: 's', unit: 't/a.test.mjs', name: ['pos'], ok: true },
  ]);
  assert.deepEqual(obs.map((o) => [o.kind, o.failed]), [['line', true], ['idle', false]]);
  map.history = observe(emptyHistory(), obs);
  // the same change again: neg is now likelier to fail than the prior says
  const again = selectAffected(map, { root, suites: [suite], units, read: (f) => (f === 'src/a.mjs' ? now : 'tests\n') });
  assert.ok(again[0].units[0].risk > PRIOR.line);
  assert.equal(map.history.tests[testKey('s', 't/a.test.mjs', ['neg'])].f, 1);
});

test('carry: a recorded change moves each changed line\'s history to its new text', () => {
  const root = mkdtempSync(join(tmpdir(), 'pts-carry-'));
  mkdirSync(join(root, 'src'));
  const before = ['export function tax(a, r) {', '  return Math.floor(a * r);', '}', ''].join('\n');
  const after = ['export function tax(a, r) {', '  // rounded down', '  return Math.floor(r * a);', '}', ''].join('\n');
  writeFileSync(join(root, 'src/p.mjs'), before);
  writeFileSync(join(root, 't.mjs'), 't\n');
  const suite: SuiteSpec = { name: 's', adapter: 'command', cwd: '.', coverage: { format: 'v8', path: 'cov' } };
  const cov = (lines: number[]): Coverage => ({ suite: 's', unit: 't.mjs', name: ['t'], lines: new Map([['src/p.mjs', new Set(lines)]]), executable: new Map([['src/p.mjs', new Set(lines)]]), ok: true });
  const o = { root, suites: [suite], wholeUnits: new Set(['s:t.mjs']), wholeSuites: new Set(['s']) };
  const map = recordRun(emptyMap(), [cov([1, 2])], o);
  const test = testKey('s', 't.mjs', ['t']);
  map.history = observe(emptyHistory(), [{ test, kind: 'line', touched: [{ file: 'src/p.mjs', text: '  return Math.floor(a * r);' }], failed: true }]);
  // the change is committed and the test runs on it: the line's history is under its new text too
  writeFileSync(join(root, 'src/p.mjs'), after);
  recordRun(map, [cov([1, 3])], o);
  assert.deepEqual(Object.keys(map.history.lines).sort(), ['src/p.mjs\0return Math.floor(a * r);\0' + test, 'src/p.mjs\0return Math.floor(r * a);\0' + test].sort());
  assert.ok(riskOf(map.history, test, 'line', [{ file: 'src/p.mjs', text: '  return Math.floor(r * a);' }]) > PRIOR.line);
});

function ctxOf(cores: number, ds: { ms: number; risk?: number }[], o: { live?: boolean; overhead?: number; maxWorkers?: number } = {}): PlanContext {
  const config: Config = { cores, services: [], suites: [{ name: 's', adapter: 'vitest', cwd: '.', ...(o.maxWorkers ? { maxWorkers: o.maxWorkers } : {}) }] };
  const ms = new Map<string, number>();
  const units: Unit[] = ds.map((d, i) => {
    const u: Unit = { suite: 's', path: `f${i}`, ...(d.risk !== undefined ? { risk: d.risk } : {}) };
    ms.set(unitId(u), d.ms);
    return u;
  });
  const est: Estimates = { unitMs: (u) => ms.get(unitId(u))!, overheadMs: () => o.overhead ?? 0, serviceStartMs: () => 0, cpuWeight: () => 1 };
  return { config, units: new Map([['s', units]]), est, order: 'fail-first', live: () => !!o.live };
}

test('fail-first order: risky units by p/t, the rest longest first', () => {
  const ctx = ctxOf(1, [{ ms: 100 }, { ms: 1000, risk: 0.5 }, { ms: 300 }, { ms: 100, risk: 0.2 }, { ms: 50, risk: 0.01 }]);
  assert.deepEqual(failFirstOrder(ctx, ctx.units.get('s')!, 1).map((u) => u.path), ['f3', 'f1', 'f2', 'f0', 'f4']);
});

test('expected verdict: one worker, in order of p/t, is the hand-computed E[V], and beats the reverse', () => {
  const ctx = ctxOf(1, [{ ms: 100, risk: 0.5 }, { ms: 300, risk: 0.1 }], { live: true });
  const batches = makeBatches(ctx, ctx.config.suites[0], { m: 1, k: 1 });
  assert.deepEqual(batches[0].units.map((u) => u.path), ['f0', 'f1']);
  const s = sequentialSchedule(ctx, batches);
  assert.deepEqual(knownTimes(ctx, s).map((x) => x.ms), [100, 400]);
  // 0.5 x 100 + 0.5 x 0.1 x 400 + 0.5 x 0.9 x 400
  near(expectedVerdictMs(ctx, s), 50 + 20 + 180);
  const reverse = sequentialSchedule(ctx, [{ ...batches[0], units: [...batches[0].units].reverse() }]);
  near(expectedVerdictMs(ctx, reverse), 0.1 * 300 + 0.9 * 0.5 * 400 + 0.9 * 0.5 * 400);
  // a runner that reports at its batch's end: everything is known at 400
  near(expectedVerdictMs({ ...ctx, live: () => false }, s), 400);
});

test('fail-first plan: a probe batch of the risky unit ahead of the rest, a sooner verdict for a later end', () => {
  // one risky short file among long safe ones; the runner reports only at its batch's end and
  // starts up in 500 ms
  const ds = [{ ms: 2000 }, { ms: 2000 }, { ms: 2000 }, { ms: 2000 }, { ms: 100, risk: 0.6 }];
  const ctx = ctxOf(2, ds, { overhead: 500, maxWorkers: 2 });
  assert.ok(shapesFor(ctx, ctx.config.suites[0]).some((s) => s.probe === 1));
  assert.ok(!shapesFor({ ...ctx, order: 'makespan' }, ctx.config.suites[0]).some((s) => s.probe));
  const ff = planOptimized(ctx);
  const ms = planOptimized({ ...ctx, order: 'makespan' });
  const evOf = (p: typeof ff) => expectedVerdictMs(ctx, p.schedule);
  assert.ok(ff.estVerdictMs! < evOf(ms) - 100, `${ff.estVerdictMs} vs ${evOf(ms)}`);
  near(ff.estVerdictMs!, evOf(ff));
  assert.ok(ff.estMakespanMs >= ms.estMakespanMs);
  const probe = ff.batches.find((b) => b.id === 's#probe');
  assert.deepEqual(probe?.units.map((u) => u.path), ['f4']);
  // with nothing risky, fail-first plans for the end like makespan does
  const safe = ctxOf(2, ds.map((d) => ({ ms: d.ms })), { overhead: 500, maxWorkers: 2 });
  assert.equal(planOptimized(safe).estMakespanMs, planOptimized({ ...safe, order: 'makespan' }).estMakespanMs);
});

test('expected end: the end, plus each risky unit\'s chance times how much later its failing time ends the run', () => {
  const ctx = ctxOf(1, [{ ms: 1000, risk: 0.1 }, { ms: 1000 }]);
  const s = sequentialSchedule(ctx, makeBatches(ctx, ctx.config.suites[0], { m: 1, k: 1 }));
  // no failing times: the end
  assert.equal(expectedEndMs(ctx, s), 2000);
  // f0 fails in 5s: its batch 4s longer, 10% of the time
  const failing = { ...ctx, est: { ...ctx.est, failMs: (u: Unit) => (u.path === 'f0' ? 5000 : 1000) } };
  near(expectedEndMs(failing, s), 2000 + 0.1 * 4000);
  // a failing time no longer than its passing one changes nothing
  near(expectedEndMs({ ...ctx, est: { ...ctx.est, failMs: () => 500 } }, s), 2000);
});

test('fail-first plan with failing times: a unit the change may break, whose tests time out, gets the workers to spread them', () => {
  // four files of a suite that spreads a file's tests (Playwright fullyParallel), 1s to start a runner;
  // the change may break cart (3%), whose 5 tests then wait 30s each
  const ds = [{ ms: 2000, risk: 0.03 }, { ms: 1500, risk: 0.03 }, { ms: 1500, risk: 0.03 }, { ms: 1500, risk: 0.03 }];
  const ctx = ctxOf(4, ds, { overhead: 1000, maxWorkers: 4, live: true });
  const failMs = (u: Unit, k: number) => (u.path === 'f0' ? Math.max(30000, (5 * 30000) / Math.min(k, 5)) : 1500);
  const withFail = { ...ctx, est: { ...ctx.est, failMs } };
  const before = planOptimized(ctx);
  const after = planOptimized(withFail);
  const cartK = (p: typeof before) => p.batches.find((b) => b.units.some((u) => u.path === 'f0'))!.workers;
  assert.equal(cartK(before), 1, JSON.stringify(before.search));
  assert.ok(cartK(after) >= 4, JSON.stringify(after.search));
  assert.ok(expectedEndMs(withFail, after.schedule) < expectedEndMs(withFail, before.schedule) - 1000);
  assert.equal(after.estEndMs, expectedEndMs(withFail, after.schedule));
  assert.equal(before.estEndMs, undefined);
});

test('playwright TAP reporter: each test as it ends, groups as subtests, read back by the tap parser', () => {
  const out: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((s: string) => (out.push(s), true)) as typeof process.stdout.write;
  try {
    const r = new TapReporter();
    const t = (title: string, describes: string[], outcome: string, extra: object = {}) => ({
      title,
      retries: 1,
      location: { file: '/p/e2e/cart.spec.ts', line: 3, column: 1 },
      titlePath: () => ['', 'chromium', 'cart.spec.ts', ...describes, title],
      outcome: () => outcome,
      ...extra,
    });
    r.onBegin();
    r.onTestEnd(t('adds # item', ['cart'], 'expected'), { duration: 12, retry: 0 });
    // a failed attempt that will be retried is not reported; its last attempt is
    r.onTestEnd(t('total', ['cart', 'tax'], 'unexpected'), { duration: 5, retry: 0, error: { message: 'x' } });
    r.onTestEnd(t('total', ['cart', 'tax'], 'unexpected'), { duration: 7, retry: 1, error: { message: '\u001b[31mexpected 3\u001b[39m\nreceived 4', stack: 'Error: at cart.spec.ts:9' } });
    r.onTestEnd(t('top', [], 'skipped'), { duration: 0, retry: 0 });
    r.onEnd();
  } finally {
    process.stdout.write = write;
  }
  const cases = parseAll('tap', out.join(''), 'e2e', { relative: (p) => p.replace('/p/', '') });
  assert.deepEqual(
    cases.map((c) => [c.file, c.name, c.status, c.ms]),
    [
      ['e2e/cart.spec.ts', ['cart', 'adds # item'], 'passed', 12],
      ['e2e/cart.spec.ts', ['cart', 'tax', 'total'], 'failed', 7],
      ['e2e/cart.spec.ts', ['top'], 'skipped', 0],
    ],
  );
  assert.equal(cases[1].message, 'expected 3');
});
