import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { adapterFor } from '../src/adapters.ts';
import { parseAll } from '../src/results.ts';

const GO_TAP = new URL('../src/go-tap.mjs', import.meta.url).pathname;
const hasGo = spawnSync('go', ['version']).status === 0;

/** a module of the files given, in a directory of its own */
function module(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'proctor-go-'));
  for (const [f, text] of Object.entries({ 'go.mod': 'module example.com/m\n\ngo 1.22\n', ...files })) {
    mkdirSync(join(dir, dirname(f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  return dir;
}
const tap = (cwd: string, args: string[]) => {
  const r = spawnSync('node', [GO_TAP, ...args], { cwd, encoding: 'utf8' });
  return { status: r.status, out: r.stdout, cases: parseAll('tap', r.stdout, 'g').map((c) => [c.file ?? '', c.name.join('/'), c.status, c.message ?? '']) };
};

const PLAIN = {
  'a/a.go': 'package a\n\nfunc Add(x, y int) int { return x + y }\n',
  'a/a_test.go': [
    'package a',
    '',
    'import (',
    '\t"fmt"',
    '\t"testing"',
    ')',
    '',
    'func TestAdd(t *testing.T) {}',
    'func TestSkip(t *testing.T) { t.Skip("not today") }',
    'func Testlower(t *testing.T) {} // not a test: go vet says so',
    'func FuzzAdd(f *testing.F) {',
    '\tf.Add(1)',
    '\tf.Fuzz(func(t *testing.T, n int) {})',
    '}',
    'func ExampleAdd() {',
    '\tfmt.Println(Add(1, 2))',
    '\t// Output: 3',
    '}',
    'func Example_none() {',
    '\tfmt.Println("compiled, not run")',
    '}',
    '',
  ].join('\n'),
  // same last element as a: built apart, each to its own file
  'b/a/a_test.go': 'package a\n\nimport "testing"\n\nfunc TestSub(t *testing.T) {}\n',
  'tagged/t.go': 'package tagged\n',
  'tagged/x_test.go': '//go:build integration\n\npackage tagged\n\nimport "testing"\n\nfunc TestIntegration(t *testing.T) {}\n',
  'tagged/y_windows_test.go': 'package tagged\n\nimport "testing"\n\nfunc TestWindows(t *testing.T) {}\n',
  'testdata/x_test.go': 'package testdata\n\nimport "testing"\n\nfunc TestIgnored(t *testing.T) { t.Fatal("go ignores testdata") }\n',
  '_old/x_test.go': 'package old\n\nimport "testing"\n\nfunc TestIgnored(t *testing.T) { t.Fatal("go ignores _ directories") }\n',
  'sub/go.mod': 'module example.com/sub\n\ngo 1.22\n',
  'sub/x_test.go': 'package sub\n\nimport "testing"\n\nfunc TestOtherModule(t *testing.T) {}\n',
};

test('go-tap: the test files and tests go test runs', { skip: !hasGo && 'no go' }, () => {
  // Testlower makes go vet fail, as it fails go test
  const dir = module({ ...PLAIN, 'a/a_test.go': PLAIN['a/a_test.go'].replace(/^func Testlower.*\n/m, '') });
  // not testdata, _old, the other module, nor what build constraints leave out
  assert.deepEqual(tap(dir, ['--list']).out.trim().split('\n'), ['a/a_test.go', 'b/a/a_test.go']);
  assert.deepEqual(tap(dir, ['--list', '--go-flag=-tags=integration']).out.trim().split('\n'), ['a/a_test.go', 'b/a/a_test.go', 'tagged/x_test.go']);
  const files = ['a/a_test.go', 'b/a/a_test.go', 'tagged/x_test.go', 'testdata/x_test.go', 'sub/x_test.go'];
  const want = [
    ['a/a_test.go', 'TestAdd', 'passed', ''],
    ['a/a_test.go', 'TestSkip', 'skipped', 'a_test.go:9: not today'],
    ['a/a_test.go', 'FuzzAdd', 'passed', ''],
    ['a/a_test.go', 'ExampleAdd', 'passed', ''],
    ['b/a/a_test.go', 'TestSub', 'passed', ''],
  ];
  for (const cov of [[], [`--coverage=${join(dir, 'cov')}`]]) {
    const r = tap(dir, ['--concurrency=2', ...cov, ...files]);
    assert.equal(r.status, 0);
    assert.deepEqual(r.cases, want);
    assert.match(r.out, /# go test builds no testdata\/x_test\.go/);
  }
  // as go test runs them, with -vet=off: Testlower and Example_none are no tests
  const loose = module(PLAIN);
  assert.deepEqual(tap(loose, ['--go-flag=-vet=off', 'a/a_test.go']).cases.map((c) => c[1]), ['TestAdd', 'TestSkip', 'FuzzAdd', 'ExampleAdd']);
  // the test flags as go test takes them
  const short = module({ 's/s_test.go': 'package s\n\nimport "testing"\n\nfunc TestLong(t *testing.T) {\n\tif testing.Short() {\n\t\tt.Skip("short")\n\t}\n}\n' });
  assert.deepEqual(tap(short, ['s/s_test.go']).cases.map((c) => c[2]), ['passed']);
  assert.deepEqual(tap(short, ['--test-flag=-short', 's/s_test.go']).cases.map((c) => c[2]), ['skipped']);
});

test('go-tap: failures as go test fails them', { skip: !hasGo && 'no go' }, () => {
  const dir = module({
    'p/p_test.go': [
      'package p',
      '',
      'import (',
      '\t"fmt"',
      '\t"testing"',
      ')',
      '',
      'func TestFails(t *testing.T) { t.Fatal("boom") }',
      'func Example_wrong() {',
      '\tfmt.Println(1)',
      '\t// Output: 2',
      '}',
      '',
    ].join('\n'),
    // os.Exit(0) in a test fails it, as go test runs it (-test.paniconexit0)
    'e/e_test.go': 'package e\n\nimport (\n\t"os"\n\t"testing"\n)\n\nfunc TestExit0(t *testing.T) { os.Exit(0) }\n',
    // TestMain fails the package after its tests passed (a leak check)
    'm/m_test.go': 'package m\n\nimport (\n\t"os"\n\t"testing"\n)\n\nfunc TestMain(m *testing.M) { m.Run(); os.Exit(3) }\nfunc TestFine(t *testing.T) {}\n',
    // a panic stops the binary: the tests after it did not run
    'k/k_test.go': 'package k\n\nimport "testing"\n\nfunc TestPanics(t *testing.T) { panic("oops") }\nfunc TestZLater(t *testing.T) {}\n',
    // a package that does not build fails its tests, and only its own
    'x/x_test.go': 'package x\n\nimport "testing"\n\nfunc TestBroken(t *testing.T) { undefined() }\n',
  });
  const files = ['e/e_test.go', 'k/k_test.go', 'm/m_test.go', 'p/p_test.go', 'x/x_test.go'];
  const r = tap(dir, ['--concurrency=2', ...files]);
  assert.equal(r.status, 1);
  // in the order they end, the packages side by side
  const byName = (cs: string[][]) => [...cs].sort((x, y) => (x[0] + x[1] < y[0] + y[1] ? -1 : 1));
  assert.deepEqual(byName(r.cases), byName([
    ['k/k_test.go', 'TestPanics', 'failed', 'panic: oops [recovered]'],
    ['k/k_test.go', 'TestZLater', 'failed', 'the test did not run: the test binary exited with status 2'],
    ['m/m_test.go', 'TestFine', 'failed', 'the test binary exited with status 3 after its tests passed'],
    ['e/e_test.go', 'TestExit0', 'failed', 'panic: unexpected call to os.Exit(0) during test [recovered]'],
    ['p/p_test.go', 'TestFails', 'failed', 'p_test.go:8: boom'],
    ['p/p_test.go', 'Example_wrong', 'failed', '--- FAIL: Example_wrong (0.00s)'],
    ['x/x_test.go', 'TestBroken', 'failed', 'x/x_test.go:5:33: undefined: undefined'],
  ]));
  // alone in its process, a test runs though another one's panic stops its binary
  const cov = tap(dir, ['--concurrency=2', `--coverage=${join(dir, 'cov')}`, ...files]);
  assert.deepEqual(byName(cov.cases).map((c) => `${c[1]} ${c[2]}`), ['TestExit0 failed', 'TestPanics failed', 'TestZLater passed', 'TestFine failed', 'Example_wrong failed', 'TestFails failed', 'TestBroken failed']);
});

test('go adapter: packages with tests, cases by their package, the selected tests by -run', { skip: !hasGo && 'no go' }, async () => {
  const dir = module({
    'root_test.go': 'package m\n\nimport "testing"\n\nfunc TestRoot(t *testing.T) {}\n',
    'a/a_test.go': 'package a\n\nimport "testing"\n\nfunc TestA(t *testing.T) {}\nfunc TestB(t *testing.T) { t.Fatal("no") }\n',
    'b/a/a_test.go': 'package a\n\nimport "testing"\n\nfunc TestA(t *testing.T) {}\n',
    'notests/n.go': 'package notests\n',
    'testdata/x_test.go': 'package testdata\n',
  });
  const a = adapterFor({ name: 'g', adapter: 'go', cwd: '.' }, dir);
  const units = await a.discover(dir);
  assert.deepEqual(units, ['./', './a', './b/a']);
  const inv = a.invocation(dir, ['./a'], 2, '/o', undefined, [{ file: './a', name: ['TestB', 'sub'] }]);
  assert.deepEqual(inv.argv, ['go', 'test', '-json', '-count=1', '-p=2', '-run', '^(TestB)$', './a']);
  const out = execFileSync('sh', ['-c', 'go test -json -count=1 ./... || true'], { cwd: dir, encoding: 'utf8' });
  const live = a.live!(dir, 'g');
  const cases = [...live.push(out), ...live.end()].map((c) => `${c.file} ${c.name.join('/')} ${c.status}`).sort();
  assert.deepEqual(cases, ['./ TestRoot passed', './a TestA passed', './a TestB failed', './b/a TestA passed']);
  assert.deepEqual(a.parse(dir, '/o', out).map((u) => `${u.path} ${u.ok}`).sort(), ['./ true', './a false', './b/a true']);
});
