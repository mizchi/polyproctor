import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { emptyMap, namesFile, observationsOf, recordRun, selectAffected, stemOf, topNames } from '../src/affected.ts';
import type { Coverage } from '../src/coverage.ts';
import type { Batch, Config, Estimates, SuiteSpec, Unit } from '../src/model.ts';
import { unitId } from '../src/model.ts';
import type { PlanContext } from '../src/planner.ts';
import { batchMsWhen, batchOf, batchOrder, expectedEndMs, expectedFailingVerdictMs, expectedVerdictMs, failFirstOrder, inTime, knownTimes, makeBatches, mutationStats, planOptimized, sequentialSchedule, shapesFor, simulate, simulateGiven } from '../src/planner.ts';
import { parseAll } from '../src/results.ts';
import { A, carryLines, DECAY, emptyHistory, NAMED_WEIGHT, namedWeight, observe, PRIOR, riskOf, spread, testKey } from '../src/risk.ts';
import TapReporter from '../src/playwright-tap-reporter.mjs';
import { tempDir } from './tmp.ts';

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('risk: the priors before anything is seen, the idle rate a floor', () => {
  near(riskOf(undefined, 't', 'line'), PRIOR.line);
  near(riskOf(undefined, 't', 'again'), PRIOR.again);
  near(riskOf(undefined, 't', 'idle'), PRIOR.idle);
  // a test that fails with nothing touching it: its own rate holds under every reason (each run, the
  // 30 other tests nothing touched pass: every test's rate, which each test's starts from, §84)
  const h = emptyHistory();
  const others = Array.from({ length: 30 }, (_, i) => ({ test: `o${i}`, kind: 'idle' as const, touched: [], failed: false }));
  for (let i = 0; i < 10; i++) observe(h, [{ test: 'flaky', kind: 'idle', touched: [], failed: true }, ...others]);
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
  const root = tempDir('proctor-risk-');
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

test('risk: a test\'s own rate with nothing touching it starts from every test\'s, learned by the run (§84)', () => {
  const h = emptyHistory();
  const run = (n: number, failing = 0) => observe(h, Array.from({ length: n }, (_, i) => ({ test: `t${i}`, kind: 'idle' as const, touched: [], failed: i < failing })));
  // one run of 300 tests nothing touched, all passed: a test never seen is far below the prior
  run(300);
  near(h.kinds.idle!.n, 300);
  assert.ok(riskOf(h, 'unseen', 'idle') < PRIOR.idle / 20, String(riskOf(h, 'unseen', 'idle')));
  // decayed once a run, not once an observation (else the run's last few would be all it keeps)
  run(300, 3);
  near(h.kinds.idle!.n, 300 * DECAY + 300);
  near(h.kinds.idle!.f, 3);
  // so a file of 13 tests the change does not touch is less likely to fail than one test whose line changed
  const line = riskOf(h, 'x', 'line', [{ file: 'a', text: 'l' }]);
  const file13 = 1 - (1 - riskOf(h, 'unseen', 'idle')) ** 13;
  assert.ok(file13 < line, `${file13} >= ${line}`);
  // a test that fails on its own still stands out
  for (let i = 0; i < 5; i++) observe(h, [{ test: 'flaky', kind: 'idle', touched: [], failed: true }]);
  assert.ok(riskOf(h, 'flaky', 'idle') > 0.25);
});

test('risk: a test that passed while the others failed, nothing touching them, is below every test\'s rate: its own (§102)', () => {
  const h = emptyHistory();
  for (let i = 0; i < 5; i++) observe(h, [{ test: 'calm', kind: 'idle', touched: [], failed: false }, { test: 'o', kind: 'idle', touched: [], failed: true }]);
  // every test's: of the 2n observations (n, decayed, a test's), half failed
  const n = (1 - DECAY ** 5) / (1 - DECAY);
  const all = (n + A * PRIOR.idle) / (2 * n + A);
  assert.ok(riskOf(h, 'calm', 'idle') < all - 0.05, `${riskOf(h, 'calm', 'idle')} vs ${all}`);
  assert.ok(riskOf(h, 'o', 'idle') > all);
});

test('observe: each tally counts its own observations; a run with none of a kind leaves its tally as it was (§102)', () => {
  // a test that failed last time, run again: not a line observation, nor an idle one
  const h = observe(emptyHistory(), [{ test: 't', kind: 'again', touched: [], failed: true }]);
  assert.deepEqual(h.kinds, { again: { n: 1, f: 1 } });
  assert.deepEqual([h.tests, h.idle, h.files, h.lines], [{}, {}, {}, {}]);
  assert.deepEqual([h.changed, h.named, h.plain], [undefined, undefined, undefined]);
  // a line observation with no changed line it ran: the test's, and no named or plain one
  observe(h, [{ test: 't', kind: 'line', touched: [], failed: false }]);
  assert.deepEqual(h.kinds, { again: { n: 1, f: 1 }, line: { n: 1, f: 0 } });
  assert.deepEqual(h.tests, { t: { n: 1, f: 0 } });
  assert.deepEqual([h.changed, h.named, h.plain], [undefined, undefined, undefined]);
  // a run of idle tests alone leaves the changed lines as they were; one of line tests alone, the idle rate
  const l = { file: 'f', text: 'x' };
  const g = observe(emptyHistory(), [{ test: 'a', kind: 'idle', touched: [], failed: true }, { test: 'b', kind: 'line', touched: [l], failed: true }]);
  observe(g, [{ test: 'a', kind: 'idle', touched: [], failed: false }]);
  assert.deepEqual(g.changed, { n: 1, f: 1 });
  observe(g, [{ test: 'b', kind: 'line', touched: [l], failed: false }]);
  assert.deepEqual(g.kinds.idle, { n: DECAY + 1, f: DECAY });
  // a changed line is a failing one when a test that ran it failed, whichever of them ran first
  assert.deepEqual(observe(emptyHistory(), [{ test: 'q', kind: 'line', touched: [l], failed: true }, { test: 'p', kind: 'line', touched: [l], failed: false }]).changed, { n: 1, f: 1 });
  // one test of a run named the file and one did not: each counts its own, its failures decayed as its observations are
  const run = [
    { test: 'n', kind: 'line' as const, touched: [l], failed: true, names: true },
    { test: 'm', kind: 'line' as const, touched: [{ file: 'f', text: 'y' }], failed: true },
  ];
  const k = observe(emptyHistory(), run);
  assert.deepEqual([k.named, k.plain], [{ n: 1, f: 1 }, { n: 1, f: 1 }]);
  observe(k, run);
  assert.deepEqual([k.named, k.plain], [{ n: DECAY + 1, f: DECAY + 1 }, { n: DECAY + 1, f: DECAY + 1 }]);
});

test('risk: each level stops there, for comparing the levels (probes/fail-first-priors.ts, §102)', () => {
  const h = emptyHistory();
  const l = { file: 'f', text: 'x' };
  for (let i = 0; i < 3; i++) observe(h, [{ test: 't', kind: 'line', touched: [l], failed: true }]);
  // the changed line's chance, learned by the line: three runs, each of one line that failed
  const n = 1 + DECAY + DECAY ** 2;
  const p1 = (n + A * PRIOR.line) / (n + A);
  near(riskOf(h, 't', 'line', [l], 'kind'), p1);
  near(riskOf(h, 't', 'line', [], 'kind'), p1);
  // each narrower level, having seen the same failures, a little more sure of them
  const at = (level: 'test' | 'file' | 'line') => riskOf(h, 't', 'line', [l], level);
  assert.ok(p1 < at('test') && at('test') < at('file') && at('file') < at('line'), `${p1} ${at('test')} ${at('file')} ${at('line')}`);
  near(riskOf(h, 't', 'line', [], 'test'), at('test'));
});

test('selection: tests picked for the same reason fail together, as one; for reasons apart, independently (§84)', () => {
  const root = tempDir('proctor-sel-');
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 't'));
  const SRC = ['export function f(x) {', '  if (x > 0) return 1;', '  return 2;', '}', ''].join('\n');
  writeFileSync(join(root, 'src/a.mjs'), SRC);
  writeFileSync(join(root, 't/a.test.mjs'), 'tests\n');
  const suite: SuiteSpec = { name: 's', adapter: 'command', cwd: '.', coverage: { format: 'v8', path: 'cov', inputs: ['src/**', 't/**'] } };
  const cov = (name: string[], lines: number[]): Coverage => ({ suite: 's', unit: 't/a.test.mjs', name, lines: new Map([['src/a.mjs', new Set(lines)]]), executable: new Map([['src/a.mjs', new Set([1, 2, 3])]]), ok: true, ms: 10 });
  const units = new Map([['s', ['t/a.test.mjs']]]);
  const o = { root, suites: [suite], wholeUnits: new Set(['s:t/a.test.mjs']), wholeSuites: new Set(['s']) };
  const read = (now: string) => (f: string) => (f === 'src/a.mjs' ? now : f === 't/a.test.mjs' ? 'tests\n' : undefined);
  // three tests that ran the changed line: one reason, the chance of one of them
  const same = recordRun(emptyMap(), [cov(['a'], [1, 2, 3]), cov(['b'], [1, 2, 3]), cov(['c'], [1, 2, 3])], o);
  const [u] = selectAffected(same, { root, suites: [suite], units, read: read(SRC.replace('return 2;', 'return 3;')) })[0].units;
  assert.equal(u.picks.length, 3);
  near(u.risk, PRIOR.line);
  // two tests, each of a changed line of its own: either may fail
  const apart = recordRun(emptyMap(), [cov(['p'], [1, 2]), cov(['q'], [1, 3])], o);
  const [v] = selectAffected(apart, { root, suites: [suite], units, read: read(SRC.replace('return 1;', 'return 5;').replace('return 2;', 'return 3;')) })[0].units;
  assert.deepEqual(v.picks.map((p) => p.why), ['src/a.mjs:2', 'src/a.mjs:3']);
  near(v.risk, 1 - (1 - PRIOR.line) ** 2);
});

test('risk: a changed line\'s chance is shared by the tests that ran it, and learned by the line (§99)', () => {
  const at = (n: number) => () => n;
  const l = [{ file: 'a', text: 'x' }];
  // one test ran it: the line's whole chance; n: each 1 - (1 - p)^(1/n), the n together the line's
  near(riskOf(undefined, 't', 'line', l, 'line', {}, at(1)), PRIOR.line);
  near(riskOf(undefined, 't', 'line', l, 'line', {}, at(4)), 1 - (1 - PRIOR.line) ** 0.25);
  near(1 - (1 - spread(0.3, 4)) ** 4, 0.3);
  // one share is the line's chance exactly (1 - (1 - p) is a little off it: 0.30000000000000004)
  assert.equal(spread(0.3, 1), 0.3);
  // two lines: the one fewest tests ran
  near(riskOf(undefined, 't', 'line', [...l, { file: 'b', text: 'y' }], 'line', {}, (t) => (t.file === 'a' ? 200 : 2)), spread(PRIOR.line, 2));
  // a line every test runs: no likelier than a test nothing touches (the idle rate, a floor)
  near(riskOf(undefined, 't', 'line', l, 'line', {}, at(10_000)), PRIOR.idle);
  // learned by the line, each run as one (decayed by the run): of a run's 3 changed lines, the one a failing test ran
  const h = observe(emptyHistory(), [
    { test: 'p', kind: 'line', touched: [{ file: 'a', text: 'x' }, { file: 'a', text: 'y' }], failed: false },
    { test: 'q', kind: 'line', touched: [{ file: 'a', text: 'y ' }, { file: 'b', text: 'z' }], failed: true },
  ]);
  assert.deepEqual(h.changed, { n: 3, f: 2 });
  observe(h, [{ test: 'p', kind: 'line', touched: [{ file: 'a', text: 'x' }], failed: false }]);
  near(h.changed!.n, 3 * DECAY + 1);
  near(h.changed!.f, 2 * DECAY);
  // p1 from it, the beta prior of the line's chance (A = 2 observations of PRIOR.line)
  const p1 = (2 * DECAY + 2 * PRIOR.line) / (3 * DECAY + 1 + 2);
  near(riskOf(h, 'new', 'line', [{ file: 'c', text: 'w' }], 'line', {}, at(3)), spread(p1, 3));
});

test('selection: the tests that ran a changed line share its chance; the unit takes its tests\' shares together (§99)', () => {
  const root = tempDir('proctor-share-');
  mkdirSync(join(root, 'src'));
  const SRC = ['export function f(x) {', '  if (x > 0) return 1;', '  return 2;', '}', ''].join('\n');
  writeFileSync(join(root, 'src/a.mjs'), SRC);
  for (const u of ['t/one.test.mjs', 't/many.test.mjs']) {
    mkdirSync(join(root, 't'), { recursive: true });
    writeFileSync(join(root, u), 'tests\n');
  }
  const suite: SuiteSpec = { name: 's', adapter: 'command', cwd: '.', coverage: { format: 'v8', path: 'cov', inputs: ['src/**', 't/**'] } };
  const cov = (unit: string, name: string[], lines: number[]): Coverage => ({ suite: 's', unit, name, lines: new Map([['src/a.mjs', new Set(lines)]]), executable: new Map([['src/a.mjs', new Set([1, 2, 3])]]), ok: true, ms: 10 });
  const units = new Map([['s', ['t/many.test.mjs', 't/one.test.mjs']]]);
  const o = { root, suites: [suite], wholeUnits: new Set(['s:t/one.test.mjs', 's:t/many.test.mjs']), wholeSuites: new Set(['s']) };
  // line 2 (if): all five tests run it; line 3: only one.test's test
  const map = recordRun(emptyMap(), [cov('t/one.test.mjs', ['rare'], [1, 2, 3]), ...['a', 'b', 'c', 'd'].map((n) => cov('t/many.test.mjs', [n], [1, 2]))], o);
  const now = SRC.replace('if (x > 0) return 1;', 'if (x >= 0) return 1;').replace('return 2;', 'return 3;');
  const sel = selectAffected(map, { root, suites: [suite], units, read: (f) => (f === 'src/a.mjs' ? now : f.startsWith('t/') ? 'tests\n' : undefined) })[0];
  const one = sel.units.find((u) => u.unit === 't/one.test.mjs')!;
  const many = sel.units.find((u) => u.unit === 't/many.test.mjs')!;
  // rare ran line 3, which only it ran: the line's chance
  assert.equal(one.picks[0].ranBy, 1);
  near(one.risk, PRIOR.line);
  // the four ran line 2, which five ran: each a fifth of its chance, the unit four fifths of it
  assert.deepEqual(many.picks.map((p) => p.ranBy), [5, 5, 5, 5]);
  for (const p of many.picks) near(p.risk, spread(PRIOR.line, 5));
  near(many.risk, 1 - (1 - PRIOR.line) ** (4 / 5));
  assert.ok(one.risk > many.risk);
});

test('namesFile: a test names a file by its own file, by the file\'s stem, or by a word of its title, the stem or a name the file declares at its top (§100)', () => {
  assert.deepEqual(['src/comments.ts', 'test/comments.test.ts', 'tests/test_parse.py', 'pkg/parse_test.go', 'src/FooTest.java', 'spec/foo-spec.js', 'lib/foo_spec.rb'].map(stemOf), ['comments', 'comments', 'parse', 'parse', 'foo', 'foo', 'foo']);
  const top = topNames('export const JS_FN = /x/;\nexport function innerFunctions(t) {\n  return t;\n}\nconst ok = 1;\n', 'src/blocks.ts');
  // of 4 letters or more (ok is too short to tell)
  assert.deepEqual([...top].sort(), ['JS_FN', 'innerFunctions']);
  assert.ok(namesFile('test/blocks.test.ts', ['x'], 'src/blocks.ts', top));
  assert.ok(namesFile('test/scope.test.ts', ['innerFunctions: the functions inside a function'], 'src/blocks.ts', top));
  assert.ok(namesFile('test/x.test.ts', ['the blocks of a file'], 'src/blocks.ts', top));
  assert.ok(namesFile('src/lib.rs', ['tests', 'parse'], 'src/lib.rs', new Set()));
  assert.ok(!namesFile('test/status.test.ts', ['run --status github: pending, then failure'], 'src/blocks.ts', top));
});

test('selection: of the tests that ran a changed line at the top of a module, those that name its file take more of its chance (§100)', () => {
  const root = tempDir('proctor-named-');
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 't'));
  const SRC = ['export const RE = /a/;', 'export function match(x) {', '  return RE.test(x);', '}', ''].join('\n');
  writeFileSync(join(root, 'src/re.mjs'), SRC);
  for (const u of ['t/re.test.mjs', 't/cli.test.mjs']) writeFileSync(join(root, u), 'tests\n');
  const suite: SuiteSpec = { name: 's', adapter: 'command', cwd: '.', coverage: { format: 'v8', path: 'cov', inputs: ['src/**', 't/**'] } };
  const cov = (unit: string, name: string[]): Coverage => ({ suite: 's', unit, name, lines: new Map([['src/re.mjs', new Set([1, 2, 3])]]), executable: new Map([['src/re.mjs', new Set([1, 2, 3])]]), ok: true, ms: 10 });
  const units = new Map([['s', ['t/cli.test.mjs', 't/re.test.mjs']]]);
  const o = { root, suites: [suite], wholeUnits: new Set(['s:t/re.test.mjs', 's:t/cli.test.mjs']), wholeSuites: new Set(['s']) };
  // the three load the module and call match; re.test is its file's, 'match: ...' names what it declares
  const map = recordRun(emptyMap(), [cov('t/re.test.mjs', ['a']), cov('t/cli.test.mjs', ['match: a word']), cov('t/cli.test.mjs', ['run the cli'])], o);
  const now = SRC.replace('/a/', '/b/');
  const sel = selectAffected(map, { root, suites: [suite], units, read: (f) => (f === 'src/re.mjs' ? now : f.startsWith('t/') ? 'tests\n' : undefined) })[0];
  const picks = sel.units.flatMap((u) => u.picks.map((p) => ({ unit: u.unit, ...p })));
  const of = (n: string) => picks.find((p) => p.name[0] === n)!;
  assert.deepEqual(['a', 'match: a word', 'run the cli'].map((n) => [of(n).ranBy, of(n).names]), [[3, ['src/re.mjs']], [3, ['src/re.mjs']], [3, undefined]]);
  // W shares each of the two that name it, one the other's: 4 + 4 + 1; the three together, the line's
  for (const n of ['a', 'match: a word']) near(of(n).risk, 1 - (1 - PRIOR.line) ** (NAMED_WEIGHT / 9));
  near(of('run the cli').risk, 1 - (1 - PRIOR.line) ** (1 / 9));
  near(picks.reduce((a, p) => a * (1 - p.risk), 1), 1 - PRIOR.line);
  // what the run's observations say of them, for W
  const obs = observationsOf([sel], picks.map((p) => ({ suite: 's', unit: p.unit, name: p.name, ok: true })));
  assert.deepEqual(obs.map((x) => [x.test.split('\0').at(-1), x.names ?? false]).sort(), [['a', true], ['match: a word', true], ['run the cli', false]]);
});

test('namedWeight: W from the failures among the line observations, against the share that named the file; a run with no failure leaves it (§100)', () => {
  assert.equal(namedWeight(undefined), NAMED_WEIGHT);
  // no test has named a file yet: nothing to learn W from (§102)
  assert.equal(namedWeight({ ...emptyHistory(), plain: { n: 5, f: 1 } }), NAMED_WEIGHT);
  const o = (i: number, names: boolean, failed: boolean) => ({ test: `t${i}`, kind: 'line' as const, touched: [{ file: 'src/a.ts', text: 'x' }], failed, ...(names ? { names: true } : {}) });
  const run = (failed: (i: number) => boolean) => [...Array(10).keys()].map((i) => o(i, i < 2, failed(i)));
  // 2 of 10 name the file; none fails: W is the prior's
  let h = observe(emptyHistory(), run(() => false));
  assert.deepEqual([h.named, h.plain], [{ n: 2, f: 0 }, { n: 8, f: 0 }]);
  near(namedWeight(h), NAMED_WEIGHT);
  // then a run whose failures all named it: s = 0.2, π from 0.5 to (2 + 4 · 0.5) / (2 + 4), W = π 0.8 / ((1 - π) 0.2)
  h = observe(h, run((i) => i < 2));
  assert.deepEqual(h.named, { n: 2 * DECAY + 2, f: 2 });
  near(namedWeight(h), ((4 / 6) * 0.8) / ((2 / 6) * 0.2));
  // failures that did not name it: below 1, (2 / 12) 0.8 / ((10 / 12) 0.2)
  near(namedWeight(observe(emptyHistory(), run((i) => i >= 2))), ((2 / 12) * 0.8) / ((10 / 12) * 0.2));
});

test('carry: a recorded change moves each changed line\'s history to its new text', () => {
  const root = tempDir('proctor-carry-');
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

test('carryLines: a line\'s history goes to its new text when its text changed, in its file only (§102)', () => {
  const h = emptyHistory();
  h.lines['src/a.ts\0return x;\0t'] = { n: 1, f: 1 };
  // a line the change leaves as it is
  h.lines['src/a.ts\0const k = 1;\0t'] = { n: 1, f: 1 };
  // the same text in another file, of a name as long, by another test
  h.lines['src/b.ts\0return x;\0u'] = { n: 1, f: 1 };
  carryLines(h, 'src/a.ts', [
    ['  return x;', '  return y;'],
    // the same text again in the file, re-indented only: no change of its own, nor one that keeps the line where it was
    ['  return x;', '    return x;'],
  ]);
  assert.deepEqual(Object.keys(h.lines).sort(), ['src/a.ts\0const k = 1;\0t', 'src/a.ts\0return x;\0t', 'src/a.ts\0return y;\0t', 'src/b.ts\0return x;\0u']);
  assert.deepEqual(h.lines['src/a.ts\0return y;\0t'], { n: 1, f: 1 });
});

function ctxOf(cores: number, ds: { ms: number; risk?: number }[], o: { live?: boolean; overhead?: number; maxWorkers?: number; parallelTests?: boolean; retries?: number } = {}): PlanContext {
  const config: Config = {
    cores,
    services: [],
    suites: [{ name: 's', adapter: 'vitest', cwd: '.', ...(o.maxWorkers ? { maxWorkers: o.maxWorkers } : {}), ...(o.parallelTests ? { parallelTests: true } : {}), ...(o.retries ? { retries: o.retries } : {}) }],
  };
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

test('fail-first: a previous mutation detector breaks ties only, with the same units and risks', () => {
  const ctx = ctxOf(1, [
    { ms: 50, risk: 0.2 }, { ms: 100, risk: 0.2 }, { ms: 100, risk: 0.2 },
    { ms: 100, risk: 0.1 }, { ms: 300 }, { ms: 200 }, { ms: 200 },
  ]);
  const us = ctx.units.get('s')!;
  const before = structuredClone(us);
  const hinted: PlanContext = { ...ctx, detectedMutation: (u) => ['f2', 'f3', 'f6'].includes(u.path) };
  assert.deepEqual(failFirstOrder(hinted, us, 1), [0, 2, 1, 3, 4, 6, 5].map((i) => before[i]));
  assert.deepEqual(failFirstOrder(ctx, us, 1), before);
  assert.deepEqual(us, before);
});

test('mutation detectors break ties inside the chosen probe and remainder, never across them', () => {
  const ctx = ctxOf(4, Array.from({ length: 6 }, () => ({ ms: 100, risk: 0.2 })), { retries: 1 });
  const hinted = { ...ctx, detectedMutation: (u: Unit) => ['f1', 'f5'].includes(u.path) };
  const fixed = { s: { m: 1, k: 2, probe: 3 } };
  const plain = planOptimized(ctx, { fixed });
  const plan = planOptimized(hinted, { fixed });
  const files = (p: typeof plan) => Object.fromEntries(p.batches.map((b) => [b.id, b.units.map((u) => u.path)]));
  assert.deepEqual(files(plain), { 's#probe': ['f0', 'f1', 'f2'], 's#1': ['f3', 'f4', 'f5'] });
  assert.deepEqual(files(plan), { 's#probe': ['f1', 'f0', 'f2'], 's#1': ['f5', 'f3', 'f4'] });
  assert.deepEqual(plan.search, plain.search);
  assert.deepEqual(mutationStats(hinted, plan.batches), { matchedUnits: 2, mixedTies: 2 });
  for (const { batch } of plan.schedule) assert.equal(batch, plan.batches.find((b) => b.id === batch.id));
});

test('mutation detectors cannot change the shape search even when equal p/t hides unequal durations', () => {
  const ctx = ctxOf(2, [200, 400, 100, 200].map((ms) => ({ ms, risk: ms / 1000 })), { retries: 1, live: true, overhead: 60 });
  const plain = planOptimized(ctx);
  const hinted = planOptimized({ ...ctx, detectedMutation: (u) => u.path === 'f3' });
  assert.deepEqual(hinted.search, plain.search);
  assert.deepEqual(hinted.batches.map((b) => b.units.map((u) => u.path)), [['f3', 'f0'], ['f1', 'f2']]);
});

test('bail: isolate a serial detector prefix only when it reduces the expected wait including green runs', () => {
  const scenario = (overhead: number) => {
    const ctx = ctxOf(1, Array.from({ length: 6 }, () => ({ ms: 550, risk: 0.2 })), { retries: 1, overhead });
    ctx.est.failCase = () => ({ tests: 1, failing: 1, testMs: 500, fixedMs: 50 });
    return { ...ctx, detectedMutation: (u: Unit) => u.path === 'f4' || u.path === 'f5' };
  };
  const ctx = scenario(1000);
  const original = planOptimized(ctx);
  assert.equal(original.batches.length, 1);
  const faster = planOptimized(ctx, { bail: true });
  assert.deepEqual(faster.batches.map((b) => b.units.map((u) => u.path)), [['f4', 'f5'], ['f0', 'f1', 'f2', 'f3']]);
  assert.deepEqual(faster.batches.flatMap((b) => b.units), original.batches[0].units);
  assert.ok(faster.estVerdictMs! < original.estVerdictMs!);
  assert.ok(faster.estFailingVerdictMs! < original.estFailingVerdictMs!);
  assert.equal(faster.estMakespanMs, original.estMakespanMs + 1000);
  near(faster.estVerdictMs!, expectedVerdictMs(ctx, faster.schedule));
  assert.deepEqual(makeBatches(ctx, ctx.config.suites[0], faster.search.shapes.s), faster.batches);
  assert.equal(planOptimized(scenario(5000), { bail: true }).batches.length, 1);
  assert.equal(planOptimized(ctx, { bail: true, fixed: { s: { m: 1, k: 1 } } }).batches.length, 1);
  assert.equal(planOptimized({ ...ctx, retriesWhenBroken: () => 0 }, { bail: true }).batches.length, 1);
  assert.equal(planOptimized({ ...ctx, detectedMutation: () => true }, { bail: true }).batches.length, 1);
  ctx.config.suites[0].splittable = false;
  assert.equal(planOptimized(ctx, { bail: true }).batches.length, 1);
});

test('bail: cheap serial retries can start with individual detectors even if the original probes were singletons', () => {
  const ctx = ctxOf(1, Array.from({ length: 6 }, () => ({ ms: 550, risk: 0.2 })), { retries: 1, overhead: 30 });
  ctx.est.failCase = () => ({ tests: 1, failing: 1, testMs: 500, fixedMs: 50 });
  const plain = planOptimized(ctx, { bail: true });
  const loaded: string[] = [];
  const hinted = {
    ...ctx, detectedMutation: (u: Unit) => loaded.includes(u.suite) && ['f4', 'f5'].includes(u.path),
    mutationSelection: { load: (name: string) => loaded.push(name), generatedSuites: loaded, selectionMs: 0 },
  };
  const plan = planOptimized(hinted, { bail: true });
  assert.deepEqual(loaded, ['s']);
  assert.deepEqual(plan.batches.slice(0, 2).map((b) => b.units.map((u) => u.path)), [['f4'], ['f5']]);
  assert.deepEqual(plan.batches.flatMap((b) => b.units.map((u) => u.path)).sort(), ['f0', 'f1', 'f2', 'f3', 'f4', 'f5']);
  assert.deepEqual(makeBatches(hinted, ctx.config.suites[0], plan.search.shapes.s), plan.batches);
  assert.ok(plan.estVerdictMs! <= plain.estVerdictMs!);
  assert.deepEqual(planOptimized(hinted).batches.map((b) => b.id), planOptimized(ctx).batches.map((b) => b.id));
});

test('a detector tie cannot postpone a long file past the estimated end of its batch', () => {
  const ctx = ctxOf(2, [400, 100, 100].map((ms) => ({ ms, risk: ms / 1000 })), { retries: 1 });
  const plan = planOptimized({ ...ctx, detectedMutation: (u) => u.path !== 'f0' }, { fixed: { s: { m: 1, k: 2 } } });
  assert.equal(plan.estMakespanMs, 400);
  assert.deepEqual(plan.schedule[0].batch.units.map((u) => u.path), ['f0', 'f1', 'f2']);
});

test('defer detection when only the initial workers tie, even with a longer queue', () => {
  const ctx = ctxOf(2, [{ ms: 300 }, { ms: 300 }, { ms: 100 }]);
  const loaded: string[] = [];
  const plan = (k: number) => planOptimized({
    ...ctx, detectedMutation: (u) => loaded.includes(u.suite) && u.path === 'f1',
    mutationSelection: { load: (suite) => loaded.push(suite), generatedSuites: loaded, selectionMs: 0 },
  }, { fixed: { s: { m: 1, k } } });
  assert.deepEqual(plan(2).batches[0].units.map((u) => u.path), ['f0', 'f1', 'f2']);
  assert.deepEqual(loaded, []);
  assert.deepEqual(plan(1).batches[0].units.map((u) => u.path), ['f1', 'f0', 'f2']);
  assert.deepEqual(loaded, ['s']);
});

test('mutation stats count each mixed score once per final batch, even for partial units', () => {
  const ctx = ctxOf(1, [
    { ms: 100, risk: 0.2 }, { ms: 200, risk: 0.4 }, { ms: 100, risk: 0.2 },
    { ms: 100 }, { ms: 100 }, { ms: 200 }, { ms: 200 },
  ]);
  const units = ctx.units.get('s')!;
  units[1].tests = [['only this case']];
  const before = structuredClone(units);
  const hinted = { ...ctx, detectedMutation: (u: Unit) => ['f1', 'f3', 'f6'].includes(u.path) };
  const batch = (us: Unit[]) => batchOf(ctx, ctx.config.suites[0], us, 1, 'batch');
  assert.deepEqual(mutationStats(hinted, [batch(units.slice(0, 6)), batch(units.slice(6))]), { matchedUnits: 3, mixedTies: 2 });
  assert.deepEqual(mutationStats(hinted, [batch(units)]), { matchedUnits: 3, mixedTies: 3 });
  assert.equal(mutationStats(ctx, [batch(units)]), undefined);
  assert.equal(mutationStats({ ...hinted, order: 'makespan' }, [batch(units)]), undefined);
  assert.deepEqual(units, before);
});

test('fail-first order: a unit the change touches goes ahead of those it does not, however small its risk (§84)', () => {
  // f2: one test whose line changed (0.03), short; f0, f1: long files of many tests nothing touched
  const ctx = ctxOf(1, [{ ms: 5000, risk: 0.04 }, { ms: 3000, risk: 0.02 }, { ms: 200, risk: 0.03 }, { ms: 8000, risk: 0.2 }]);
  const us = ctx.units.get('s')!;
  us[2].touched = true;
  us[3].touched = true;
  assert.deepEqual(failFirstOrder(ctx, us, 1).map((u) => u.path), ['f2', 'f3', 'f0', 'f1']);
  // untouched, it would go last (the rest longest first)
  delete us[2].touched;
  assert.deepEqual(failFirstOrder(ctx, us, 1).map((u) => u.path), ['f3', 'f0', 'f1', 'f2']);
});

test("fail-first batch order: a long unit of a little risk starts in time, not last, and a batch's estimate is its runner's order (§97)", () => {
  // f0: 40s, as likely to fail as each of twelve 4s files; four workers that take them in order
  const ds = [{ ms: 40000, risk: 0.3 }, ...Array.from({ length: 12 }, () => ({ ms: 4000, risk: 0.3 }))];
  const ctx = ctxOf(4, ds, { live: true, maxWorkers: 4 });
  const suite = ctx.config.suites[0];
  const us = ctx.units.get('s')!;
  const paths = (xs: Unit[]) => xs.map((u) => u.path);
  const byRisk = failFirstOrder(ctx, us, 4);
  assert.equal(byRisk.at(-1)!.path, 'f0');
  // by p/t the twelve take three rounds, then f0: 52s, not LPT's 40s
  assert.equal(batchOf(ctx, suite, byRisk, 4, 'b').estMs, 52000);
  // in time: three of the twelve, f0 on the fourth worker at once (its latest start is 0), the rest on three
  const late = inTime(byRisk, (u) => ctx.est.unitMs(u, 4), 4);
  assert.deepEqual(paths(late), ['f1', 'f2', 'f3', 'f0', ...Array.from({ length: 9 }, (_, i) => `f${i + 4}`)]);
  assert.equal(batchOf(ctx, suite, late, 4, 'b').estMs, 40000);
  assert.deepEqual(paths(batchOrder(ctx, suite, us, 4)), paths(late));
  const [b] = makeBatches(ctx, suite, { m: 1, k: 4 });
  assert.deepEqual([paths(b.units), b.estMs], [paths(late), 40000]);
  // reported at the end, the order does not change the verdict: the end decides, as soon
  assert.equal(batchOf(ctx, suite, batchOrder({ ...ctx, live: () => false }, suite, us, 4), 4, 'b').estMs, 40000);
  // one worker ends at the same time in any order: p/t
  assert.deepEqual(paths(batchOrder(ctx, suite, us, 1)), paths(failFirstOrder(ctx, us, 1)));
  // p/t that ends as soon as LPT stays
  const short = ctxOf(2, [{ ms: 2000 }, { ms: 2000 }, { ms: 100, risk: 0.6 }], { live: true, maxWorkers: 2 });
  assert.deepEqual(paths(batchOrder(short, short.config.suites[0], short.units.get('s')!, 2)), ['f2', 'f0', 'f1']);
  // a suite that retries knows a failure for good when the batch's retries start, whatever the
  // order (knownTimes): the end decides. Here p/t is sooner to know, 200ms later to end
  const four = [{ ms: 600, risk: 0.05 }, { ms: 200, risk: 0.6 }, { ms: 1000, risk: 0.3 }, { ms: 1200, risk: 0.6 }];
  for (const [retries, order, ms] of [[0, ['f1', 'f3', 'f2', 'f0'], 1800], [1, ['f3', 'f2', 'f0', 'f1'], 1600]] as const) {
    const c = ctxOf(2, four, { live: true, maxWorkers: 2, retries });
    const o = batchOrder(c, c.config.suites[0], c.units.get('s')!, 2);
    assert.deepEqual([paths(o), batchOf(c, c.config.suites[0], o, 2, 'b').estMs], [order, ms], `retries ${retries}`);
  }
  const retried = ctxOf(4, ds, { live: true, maxWorkers: 4, retries: 1 });
  assert.equal(batchOf(retried, suite, batchOrder(retried, retried.config.suites[0], retried.units.get('s')!, 4), 4, 'b').estMs, 40000);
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

/** each unit failing as f says, every one of its tests failing unless f says how many */
const failing = (ctx: PlanContext, f: (u: Unit) => { tests: number; testMs: number; failing?: number }, rho = 0): PlanContext => ({
  ...ctx,
  est: { ...ctx.est, failCase: (u) => ({ failing: f(u).tests, ...f(u), fixedMs: 0 }), coFailure: rho },
});

test('a batch when units fail: their tests at their failing time, spread over the workers by a runner that spreads a file, and their retries after it', () => {
  const ds = [{ ms: 2000, risk: 0.03 }, { ms: 1500 }, { ms: 1500 }, { ms: 1500 }];
  const cart = (u: Unit) => (u.path === 'f0' ? { tests: 5, testMs: 30000 } : { tests: 1, testMs: 1500 });
  const of = (o: Parameters<typeof ctxOf>[2]) => {
    const ctx = failing(ctxOf(3, ds, { overhead: 1000, ...o }), cart);
    return { ctx, b: batchOf(ctx, ctx.config.suites[0], ctx.units.get('s')!, 3, 'b') };
  };
  // nothing fails: the estimate
  const { ctx: c0, b: b0 } = of({});
  assert.equal(batchMsWhen(c0, b0, () => false), b0.estMs);
  // one worker runs cart's 5 tests, 150s
  assert.equal(batchMsWhen(c0, b0, (u) => u.path === 'f0'), 1000 + 150000);
  // spread: 5 tests of 30s on 3 workers, the 1.5s files beside them
  const { ctx: c1, b: b1 } = of({ parallelTests: true });
  assert.equal(batchMsWhen(c1, b1, (u) => u.path === 'f0'), 1000 + 60000);
  // and a retry of the 5 on 3 workers after it (the suite's retries, no rule)
  const { ctx: c2, b: b2 } = of({ parallelTests: true, retries: 1 });
  assert.equal(batchMsWhen(c2, b2, (u) => u.path === 'f0'), 2 * (1000 + 60000));
  // the rule may stop them
  assert.equal(batchMsWhen({ ...c2, retriesWhenBroken: () => 0 }, b2, (u) => u.path === 'f0'), 1000 + 60000);
  // 2 of cart's 5 tests fail: 2 x 30s side by side, its other 3 tests 3/5 of its 2s; the retry runs the 2
  const two = failing(ctxOf(3, ds, { overhead: 1000, parallelTests: true, retries: 1 }), (u) => (u.path === 'f0' ? { tests: 5, failing: 2, testMs: 30000 } : { tests: 1, testMs: 1500 }));
  assert.equal(batchMsWhen(two, batchOf(two, two.config.suites[0], two.units.get('s')!, 3, 'b'), (u) => u.path === 'f0'), 1000 + 30000 + 1000 + 30000);
});

test('expected end: each case of units failing, its chance times how much later the plan ends, the plan simulated again', () => {
  const ctx = ctxOf(1, [{ ms: 1000, risk: 0.1 }, { ms: 1000 }]);
  const s = sequentialSchedule(ctx, makeBatches(ctx, ctx.config.suites[0], { m: 1, k: 1 }));
  const again = (c: PlanContext) => (bs: Batch[]) => sequentialSchedule(c, bs);
  // no failing times: the end
  assert.equal(expectedEndMs(ctx, s), 2000);
  // f0 fails in 5s: its batch 4s longer, 10% of the time
  const f5 = failing(ctx, (u) => ({ tests: 1, testMs: u.path === 'f0' ? 5000 : 1000 }));
  near(expectedEndMs(f5, s, again(f5)), 2000 + 0.1 * 4000);
  // a failing time no longer than its passing one changes nothing
  near(expectedEndMs(failing(ctx, () => ({ tests: 1, testMs: 1000 })), s, again(ctx)), 2000);
});

test('expected end: units that fail together; a case that holds the cores delays what waits for them', () => {
  // 2 cores: a batch of f0 and f1 on one worker (2s), beside f2 (5.5s); f0 and f1 at 10% each, 5s when they fail
  const ctx = ctxOf(2, [{ ms: 1000, risk: 0.1 }, { ms: 1000, risk: 0.1 }, { ms: 5500 }]);
  const us = ctx.units.get('s')!;
  const suite = ctx.config.suites[0];
  const plan = (c: PlanContext) => simulate(c, [batchOf(c, suite, us.slice(0, 2), 1, 'a'), batchOf(c, suite, us.slice(2), 1, 'b')]);
  const at = (rho: number) => {
    const c = failing(ctx, () => ({ tests: 1, testMs: 5000 }), rho);
    return expectedEndMs(c, plan(c));
  };
  // on their own (first order): either alone ends the run at 6s, 0.5s late
  near(at(0), 5500 + 0.1 * 500 + 0.1 * 500);
  // together (one break takes both, 10%): one after the other, 10s
  near(at(1), 5500 + 0.1 * 4500);
  near(at(0.25), 0.25 * at(1) + 0.75 * at(0));
  // spread over 2 workers instead, together is cheaper: they fail side by side
  const wide = (rho: number) => {
    const c = failing(ctxOf(2, [{ ms: 1000, risk: 0.1 }, { ms: 1000, risk: 0.1 }]), () => ({ tests: 1, testMs: 5000 }), rho);
    return expectedEndMs(c, simulate(c, [batchOf(c, c.config.suites[0], c.units.get('s')!, 2, 'a')]));
  };
  near(wide(0), 1000 + 2 * 0.1 * 4000);
  near(wide(1), 1000 + 0.1 * 4000);
  // the knock-on: 1 core, f0 at 30% ahead of f1; f0's 5s and a retry hold the core f1 waits for
  const one = failing(ctxOf(1, [{ ms: 1000, risk: 0.3 }, { ms: 1000 }], { retries: 1 }), (u) => ({ tests: 1, testMs: u.path === 'f0' ? 5000 : 1000 }));
  const [x, y] = one.units.get('s')!;
  const s1 = simulate(one, [batchOf(one, one.config.suites[0], [x], 1, 'a'), batchOf(one, one.config.suites[0], [y], 1, 'b')], 'lpt', 1);
  near(expectedEndMs(one, s1), 2000 + 0.3 * (5000 + 5000 - 1000));
});

test('fail-first plan with failing times: a unit the change may break, whose tests time out, gets the workers to spread them', () => {
  // four files of a suite that spreads a file's tests (Playwright fullyParallel), 1s to start a runner;
  // the change may break cart (3%), whose 5 tests then wait 30s each
  const ds = [{ ms: 2000, risk: 0.03 }, { ms: 1500, risk: 0.03 }, { ms: 1500, risk: 0.03 }, { ms: 1500, risk: 0.03 }];
  const ctx = ctxOf(4, ds, { overhead: 1000, maxWorkers: 4, live: true, parallelTests: true });
  const withFail = failing(ctx, (u) => (u.path === 'f0' ? { tests: 5, testMs: 30000 } : { tests: 1, testMs: 1500 }));
  const before = planOptimized(ctx);
  const after = planOptimized(withFail);
  const cartK = (p: typeof before) => p.batches.find((b) => b.units.some((u) => u.path === 'f0'))!.workers;
  assert.equal(cartK(before), 1, JSON.stringify(before.search));
  assert.ok(cartK(after) >= 4, JSON.stringify(after.search));
  const again = (p: typeof after) => (bs: Batch[]) => simulateGiven(withFail, bs, withFail.config.cores * p.search.admitFactor);
  assert.ok(expectedEndMs(withFail, after.schedule, again(after)) < expectedEndMs(withFail, before.schedule, again(before)) - 1000);
  assert.equal(after.estEndMs, expectedEndMs(withFail, after.schedule, again(after)));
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

test('known times: a unit its suite retries when it breaks is known for good when its batch\'s retries end, not when it ends (§85)', () => {
  // one worker, a live runner: f0 (100ms, 50%) then f1 (300ms); one retry
  const base = ctxOf(1, [{ ms: 100, risk: 0.5 }, { ms: 300 }], { live: true, retries: 1 });
  const ctx = failing(base, (u) => ({ tests: 1, testMs: u.path === 'f0' ? 100 : 300 }));
  const batches = makeBatches(ctx, ctx.config.suites[0], { m: 1, k: 1 });
  const s = sequentialSchedule(ctx, batches);
  const at = (c: PlanContext) => Object.fromEntries(knownTimes(c, s).map((x) => [x.unit.path, x.ms]));
  // f0 fails at 100, the attempt goes on to 400, f0's retry ends at 500
  near(at(ctx).f0, 500);
  near(batchMsWhen(ctx, batches[0], (u) => u.path === 'f0'), 500);
  // no retries (none in the suite, or the retry rule says none is worth it): as it streams in
  near(at(failing(ctxOf(1, [{ ms: 100, risk: 0.5 }, { ms: 300 }], { live: true }), (u) => ({ tests: 1, testMs: u.path === 'f0' ? 100 : 300 }))).f0, 100);
  near(at({ ...ctx, retriesWhenBroken: () => 0 }).f0, 100);
  // without failing times: its batch's end
  near(at({ ...base }).f0, 400);
});

test('fail-first plan: risky units apart, each in a batch of its own, so a failure\'s retry does not wait for the others (§85)', () => {
  // 3 cores, a live runner, one retry: two risky files, one short and one long, among long safe ones
  const ds = [{ ms: 100, risk: 0.5 }, { ms: 2000, risk: 0.3 }, { ms: 2000 }, { ms: 2000 }, { ms: 2000 }];
  const ctx = failing(ctxOf(3, ds, { live: true, retries: 1, maxWorkers: 2 }), (u) => ({ tests: 1, testMs: ctx0.est.unitMs(u, 1) }));
  const ctx0 = ctxOf(3, ds);
  const suite = ctx.config.suites[0];
  const shapes = shapesFor(ctx, suite);
  assert.ok(shapes.some((s) => s.probe === 2 && s.apart));
  // (one unit on one worker apart is the probe as it was)
  assert.ok(!shapes.some((s) => s.probe === 1 && s.k === 1 && s.apart));
  const apart = makeBatches(ctx, suite, { m: 1, k: 2, probe: 2, apart: true });
  assert.deepEqual(apart.filter((b) => b.id.startsWith('s#probe')).map((b) => [b.id, b.workers, b.units.map((u) => u.path)]), [
    ['s#probe1', 1, ['f0']],
    ['s#probe2', 1, ['f1']],
  ]);
  const together = makeBatches(ctx, suite, { m: 1, k: 2, probe: 2 });
  const ev = (bs: Batch[]) => expectedVerdictMs(ctx, simulate(ctx, bs));
  // together f0's retry waits for f1's 2s attempt; apart it runs at 100ms
  assert.ok(ev(apart) < ev(together) - 300, `${ev(apart)} vs ${ev(together)}`);
  const plan = planOptimized(ctx);
  assert.ok(plan.batches.some((b) => b.id === 's#probe1'), plan.batches.map((b) => b.id).join(' '));
  near(plan.estVerdictMs!, expectedVerdictMs(ctx, plan.schedule));
  assert.ok(plan.estVerdictMs! <= ev(together), `${plan.estVerdictMs} vs ${ev(together)}`);
  // E[V] = P(a failure)·E[V | a failure] + P(none)·the end: a failing run's verdict is compared with the first (src/kpi.ts)
  const none = (1 - 0.5) * (1 - 0.3);
  near(plan.estFailingVerdictMs!, expectedFailingVerdictMs(ctx, plan.schedule)!);
  near(plan.estVerdictMs!, (1 - none) * plan.estFailingVerdictMs! + none * plan.estMakespanMs);
  assert.ok(plan.estFailingVerdictMs! < plan.estVerdictMs!);
  // nothing risky: none
  const safe = ctxOf(3, [{ ms: 100 }, { ms: 200 }]);
  assert.equal(expectedFailingVerdictMs(safe, planOptimized(safe).schedule), undefined);
  assert.equal(planOptimized(safe).estFailingVerdictMs, undefined);
});
