import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseAll, parser, unitsOf } from '../src/results.ts';
import type { TestCase } from '../src/results.ts';
import { reporter, toCtrf, toJunit, toTap } from '../src/reporters.ts';

// what node:test writes with --test-reporter=tap (Node 22): subtests, YAML with location and duration
const NODE_TAP = `TAP version 13
# Subtest: cart
    # Subtest: adds an item
    ok 1 - adds an item
      ---
      duration_ms: 0.52
      location: '/repo/test/cart.test.mjs:4:3'
      ...
    # Subtest: rejects a negative quantity
    not ok 2 - rejects a negative quantity
      ---
      duration_ms: 1.25
      location: '/repo/test/cart.test.mjs:8:3'
      failureType: 'testCodeFailure'
      error: 'Expected values to be strictly equal'
      code: 'ERR_ASSERTION'
      stack: |-
        TestContext.<anonymous> (file:///repo/test/cart.test.mjs:9:12)
      ...
    1..2
not ok 1 - cart
  ---
  duration_ms: 3.1
  location: '/repo/test/cart.test.mjs:3:1'
  ...
# Subtest: later
ok 2 - later # SKIP not yet
  ---
  duration_ms: 0.01
  location: '/repo/test/other.test.mjs:1:1'
  ...
1..2
# tests 3
`;

test('TAP: node:test subtests become cases with their group, file, time and failure', () => {
  const cs = parseAll('tap', NODE_TAP, 'unit', { relative: (p) => p.replace('/repo/', '') });
  assert.deepEqual(
    cs.map((c) => [c.file, c.name.join(' > '), c.status, c.ms]),
    [
      ['test/cart.test.mjs', 'cart > adds an item', 'passed', 0.52],
      ['test/cart.test.mjs', 'cart > rejects a negative quantity', 'failed', 1.25],
      ['test/other.test.mjs', 'later', 'skipped', 0.01],
    ],
  );
  assert.equal(cs[1].message, 'Expected values to be strictly equal');
  assert.match(cs[1].details!, /cart\.test\.mjs:9:12/);
  assert.equal(cs[2].message, 'not yet');
});

test('TAP: a stream gives each case once its test point (and diagnostics) are complete', () => {
  const p = parser('tap', 's');
  const seen: TestCase[] = [];
  // split in awkward places
  for (let i = 0; i < NODE_TAP.length; i += 7) seen.push(...p.push(NODE_TAP.slice(i, i + 7)));
  seen.push(...p.end());
  assert.equal(seen.length, 3);
  // plain TAP 13 without subtests or YAML, with Bail out!
  const flat = parseAll('tap', 'TAP version 13\n1..3\nok 1 first\nnot ok 2 - second # TODO later\nBail out! db down\nok 3 - never\n', 's');
  assert.deepEqual(flat.map((c) => [c.name.join(), c.status]), [['first', 'passed'], ['second', 'todo'], ['Bail out!', 'failed']]);
});

test('JUnit: pytest, Surefire-style nesting, failures, skips, the file from the testcase or the suite', () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<testsuites><testsuite name="pytest" errors="0" failures="1" skipped="1" tests="3" time="0.30">
  <testcase classname="tests.test_price" name="test_total" file="tests/test_price.py" line="3" time="0.101"/>
  <testcase classname="tests.test_price" name="test_tax" file="tests/test_price.py" time="0.150"><failure message="assert 1 == 2">def test_tax():
&gt;   assert 1 == 2</failure><system-out>hello &amp; bye</system-out></testcase>
  <testcase classname="tests.test_price" name="test_later" file="tests/test_price.py" time="0.0"><skipped message="not now"/></testcase>
</testsuite>
<testsuite name="com.acme.CartTest" tests="1" time="0.2"><testcase classname="com.acme.CartTest" name="adds" time="0.2"/></testsuite>
</testsuites>`;
  const cs = parseAll('junit', xml, 'py');
  assert.deepEqual(
    cs.map((c) => [c.file, c.name.join(' > '), c.status, c.ms]),
    [
      ['tests/test_price.py', 'test_total', 'passed', 101],
      ['tests/test_price.py', 'test_tax', 'failed', 150],
      ['tests/test_price.py', 'test_later', 'skipped', 0],
      // a Java test class is the unit
      ['com.acme.CartTest', 'adds', 'passed', 200],
    ],
  );
  assert.equal(cs[1].message, 'assert 1 == 2');
  assert.match(cs[1].details!, />   assert 1 == 2/);
  assert.equal(cs[1].output, 'hello & bye');
});

test('go test2json: cases with subtests, the package as the file, output kept for failures', () => {
  const lines = [
    { Action: 'run', Package: 'example.com/m/a', Test: 'TestA' },
    { Action: 'output', Package: 'example.com/m/a', Test: 'TestA', Output: '=== RUN   TestA\n' },
    { Action: 'run', Package: 'example.com/m/a', Test: 'TestA/sub' },
    { Action: 'output', Package: 'example.com/m/a', Test: 'TestA/sub', Output: '    a_test.go:9: want 2, got 1\n' },
    { Action: 'fail', Package: 'example.com/m/a', Test: 'TestA/sub', Elapsed: 0.01, Time: '2026-12-10T00:00:01Z' },
    { Action: 'fail', Package: 'example.com/m/a', Test: 'TestA', Elapsed: 0.02 },
    { Action: 'skip', Package: 'example.com/m/a', Test: 'TestB', Elapsed: 0 },
    { Action: 'fail', Package: 'example.com/m/a', Elapsed: 0.5 },
  ].map((x) => JSON.stringify(x));
  const cs = parseAll('go-json', lines.join('\n') + '\n', 'go');
  assert.deepEqual(cs.map((c) => [c.file, c.name.join('/'), c.status]), [
    ['example.com/m/a', 'TestA/sub', 'failed'],
    // TestA failed because its subtest did: a group, not a case
    ['example.com/m/a', 'TestB', 'skipped'],
  ]);
  assert.equal(cs[0].message, 'a_test.go:9: want 2, got 1');
});

const SAMPLE: TestCase[] = [
  { suite: 'unit', file: 'test/a.test.mjs', name: ['group', 'adds'], status: 'passed', ms: 12 },
  { suite: 'unit', file: 'test/a.test.mjs', name: ['group', 'fails <&>'], status: 'failed', ms: 3, message: 'expected 1 # got 2', details: 'at a.test.mjs:3\n  more' },
  { suite: 'unit', file: 'test/b.test.mjs', name: ['skipped one'], status: 'skipped', ms: 0, message: 'later' },
  { suite: 'e2e', file: 'flows/login.spec.ts', name: ['login', 'works'], status: 'passed', ms: 1500 },
];
const strip = (cs: TestCase[]) => cs.map((c) => [c.file, c.name.join(' > '), c.status, Math.round(c.ms ?? 0)]);

test('reporters round-trip through the parsers: JUnit, TAP, CTRF', () => {
  // the suite is the parser's argument: TAP and CTRF keep it (and TAP the file) as the outer groups
  const j = parseAll('junit', toJunit(SAMPLE), '?');
  assert.deepEqual(strip(j), strip(SAMPLE));
  assert.equal(j[1].message, 'expected 1 # got 2');
  assert.equal(j[1].details, 'at a.test.mjs:3\n  more');
  const t = parseAll('tap', toTap(SAMPLE), '?');
  assert.deepEqual(strip(t.map((c) => ({ ...c, name: c.name.slice(2) }))), strip(SAMPLE));
  assert.deepEqual(t.map((c) => c.name.slice(0, 2)), SAMPLE.map((c) => [c.suite, c.file]));
  assert.equal(t[1].message, 'expected 1 # got 2');
  // a name with a backslash or a # comes back as it was, a group's too (§95: the backslash came back doubled)
  const odd: TestCase[] = [{ suite: 'unit', file: 'test/a.test.mjs', name: ['back \\ # group', 'c:\\tmp # x'], status: 'passed', ms: 1 }];
  assert.deepEqual(parseAll('tap', toTap(odd), '?').map((c) => c.name.slice(2)), [odd[0].name]);
  const r = parseAll('ctrf', toCtrf(SAMPLE), '?');
  assert.deepEqual(strip(r.map((c) => ({ ...c, name: c.name.slice(1) }))), strip(SAMPLE));
});

test('dot and list stream, and end with the failures and a summary', () => {
  let out = '';
  const d = reporter('dot', (s) => (out += s));
  for (const c of SAMPLE) d.onCase(c);
  d.end({ wallMs: 2000 });
  assert.match(out, /^\.Fs\.\n/);
  assert.match(out, /1\) unit test\/a\.test\.mjs group > fails <&>/);
  assert.match(out, /4 tests: 2 passed, 1 failed, 1 skipped in 2\.0s/);
  let l = '';
  const r = reporter('list', (s) => (l += s));
  for (const c of SAMPLE) r.onCase(c);
  r.end();
  assert.match(l, /^ok {3}unit test\/a\.test\.mjs group > adds \(12ms\)$/m);
  assert.match(l, /^FAIL unit/m);
});

test('cases become the scheduler\'s units: time summed per file, failed if any case failed', () => {
  assert.deepEqual(unitsOf(SAMPLE), [
    { path: 'test/a.test.mjs', ms: 15, ok: false },
    { path: 'test/b.test.mjs', ms: 0, ok: true },
    { path: 'flows/login.spec.ts', ms: 1500, ok: true },
  ]);
  assert.deepEqual(unitsOf([{ suite: 's', name: ['x'], status: 'passed', ms: 5 }], 'only'), [{ path: 'only', ms: 5, ok: true }]);
});

// ---- the formats as the tools write them (test/data/results: small suites run with node 22, pytest 9,
// go 1.24, vitest 5, Playwright 1.65 and e2e, paths replaced by /repo) ----

const data = (f: string) => readFileSync(new URL(`./data/results/${f}`, import.meta.url), 'utf8');
const rows = (cs: TestCase[]) => cs.map((c) => `${c.status} ${c.file ?? '-'} ${c.name.join(' > ')}`);
const repo = { relative: (p: string) => p.replace(/^\/repo\//, '') };
const NODE_CASES = [
  'passed test/cart.test.mjs cart > adds an item',
  'failed test/cart.test.mjs cart > rejects a negative quantity',
  'passed test/cart.test.mjs cart > discounts > applies 10%',
  'skipped test/cart.test.mjs cart > discounts > stacks coupons',
  'todo test/cart.test.mjs cart > discounts > expires',
];

test('node:test TAP: files from the locations around a case; a failed hook is a case, failed subtests are not', () => {
  const cs = parseAll('tap', data('node-test.tap'), 'unit', repo);
  assert.deepEqual(rows(cs), [
    ...NODE_CASES,
    // node writes no location for a passing top-level test
    'passed - top level',
    'failed test/hook.test.mjs with a failing hook > never runs',
    'failed test/hook.test.mjs with a failing hook',
  ]);
  assert.equal(cs[7].message, 'db down');
});

test('node:test with src/node-test-reporter.mjs: every case has its file', () => {
  const cs = parseAll('tap', data('node-test.proctor.tap'), 'unit', repo);
  assert.deepEqual(rows(cs), [...NODE_CASES, 'passed test/cart.test.mjs top level', 'failed test/hook.test.mjs with a failing hook > never runs', 'failed test/hook.test.mjs with a failing hook']);
  assert.ok(cs.every((c) => c.ms !== undefined));
});

test('node:test JUnit: describe blocks are nested testsuites; there is no file to read', () => {
  const cs = parseAll('junit', data('node-test.junit.xml'), 'unit', repo);
  assert.deepEqual(rows(cs).slice(0, 6), [...NODE_CASES, 'passed - top level'].map((r) => r.replace(/ test\/cart\.test\.mjs /, ' - ')));
});

test('pytest JUnit: the file attribute, a class as a group, the skip reason', () => {
  const cs = parseAll('junit', data('pytest.junit.xml'), 'py', repo);
  assert.deepEqual(rows(cs), ['passed tests/test_price.py test_total', 'failed tests/test_price.py test_tax', 'skipped tests/test_price.py test_later', 'passed tests/test_price.py TestCart > test_adds']);
  assert.equal(cs[1].message, 'assert 1 == 2');
  assert.equal(cs[2].message, 'not now');
});

test('go test -json: subtests under their parent, which is not a case of its own', () => {
  const cs = parseAll('go-json', data('go-test.jsonl'), 'go');
  assert.deepEqual(rows(cs), ['passed example.com/m/a TestA > ok', 'failed example.com/m/a TestA > bad', 'skipped example.com/m/a TestSkip', 'passed example.com/m/a TestPass']);
  assert.equal(cs[1].message, 'a_test.go:7: want 2, got 1');
});

test('vitest: JSON and JUnit give the same cases (JUnit has no todo)', () => {
  const j = parseAll('vitest-json', data('vitest.json'), 'v', repo);
  const x = parseAll('junit', data('vitest.junit.xml'), 'v', repo);
  const expected = ['passed test/cart.test.ts cart > adds an item', 'failed test/cart.test.ts cart > rejects a negative quantity', 'passed test/cart.test.ts cart > discounts > applies 10%', 'skipped test/cart.test.ts cart > discounts > stacks coupons'];
  assert.deepEqual(rows(j), [...expected, 'todo test/cart.test.ts cart > discounts > expires']);
  assert.deepEqual(rows(x), [...expected, 'skipped test/cart.test.ts cart > discounts > expires']);
  // the JSON reporter says when each file's tests began, the unit's start; JUnit's timestamp is when the report was written
  assert.ok(j.every((c) => c.startedAt === 1796869616856));
  assert.deepEqual(unitsOf(j).map((u) => u.startedAt), [1796869616856]);
  assert.ok(x.every((c) => c.startedAt === undefined));
});

test('Playwright: JSON and JUnit give the same cases (JUnit paths are relative to testDir)', () => {
  const j = parseAll('playwright-json', data('playwright.json'), 'pw', repo);
  const x = parseAll('junit', data('playwright.junit.xml'), 'pw', { relative: (p) => `tests/${p}` });
  const sort = (r: string[]) => [...r].sort();
  const expected = ['passed tests/flow.spec.ts top', 'passed tests/flow.spec.ts checkout > totals', 'failed tests/flow.spec.ts checkout > rejects', 'skipped tests/flow.spec.ts checkout > later'];
  assert.deepEqual(sort(rows(j)), sort(expected));
  assert.deepEqual(sort(rows(x)), sort(expected));
  assert.match(j.find((c) => c.status === 'failed')!.message!, /toBe\(expected\)/);
});

test('e2e JSON: the title path, attempts summed', () => {
  const cs = parseAll('e2e-json', data('e2e.json'), 'e2e');
  assert.deepEqual(rows(cs), ['passed tests/journey01.e2e.ts journey01 increments the counter', 'passed tests/journey02.e2e.ts journey02 increments the counter']);
  assert.ok(cs[0].ms! > 1000);
});

test('tap stream: a top-level failure that says nothing more is told when the stream goes quiet; diagnostics after it go to its case (§85)', () => {
  const p = parser('tap', 's');
  assert.deepEqual(p.push('TAP version 13\nnot ok 1 - a\n'), [], 'a YAML block may follow: not yet');
  const [c] = p.idle!();
  assert.deepEqual(c, { suite: 's', name: ['a'], status: 'failed' });
  assert.deepEqual(p.idle!(), [], 'once');
  // the diagnostics came after all: they go to the case told
  assert.deepEqual(p.push("  ---\n  duration_ms: 12.5\n  location: '/r/t/a.test.js:3:1'\n  error: 'boom'\n  ...\n"), []);
  assert.equal(c.message, 'boom');
  assert.equal(c.ms, 12.5);
  assert.equal(c.file, '/r/t/a.test.js');
  assert.match(c.details!, /error: 'boom'/);
  // the next point is read as ever
  assert.deepEqual(p.push('ok 2 - b\n').length + p.end().length, 1);
  // not told early: a pass (its duration may follow), a partial line, a group's point, a SKIP
  const q = parser('tap', 's');
  q.push('ok 1 - a\n');
  assert.deepEqual(q.idle!(), []);
  q.push('not ok 2 - b');
  assert.deepEqual(q.idle!(), [], 'a line not ended');
  q.push('\n# Subtest: g\n    not ok 1 - inner\n');
  assert.deepEqual(q.idle!(), [], 'a subtest: its group closes it');
  const r = parser('tap', 's');
  r.push('not ok 1 - x # SKIP later\n');
  assert.deepEqual(r.idle!(), []);
  // a failure told early, then the next point as it comes: no case twice
  const t = parser('tap', 's');
  t.push('not ok 1 - a\n');
  const early = t.idle!();
  const rest = [...t.push('ok 2 - b\n1..2\n'), ...t.end()];
  assert.deepEqual([...early, ...rest].map((x) => `${x.name.join('>')}:${x.status}`), ['a:failed', 'b:passed']);
});
