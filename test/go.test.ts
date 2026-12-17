import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { adapterFor } from '../src/adapters.ts';
import { causesOf, keyId, keyText, lineKeysOf } from '../src/causes.ts';
import { readGoDir } from '../src/coverage.ts';
import type { TestCase } from '../src/results.ts';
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
/** go test's argv without the adapter's -exec */
const withoutExec = (argv: string[]) => argv.filter((x, i) => x !== '-exec' && argv[i - 1] !== '-exec');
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
    // the packages side by side, in the order they end: a file's tests keep their order
    assert.deepEqual(r.cases.toSorted((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)), want);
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

test('go-tap: failures as go test fails them, and the package that fails by itself', { skip: !hasGo && 'no go' }, () => {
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
    // os.Exit(1) in a test ends the binary in it: the test did not finish, and the package fails
    'o/o_test.go': 'package o\n\nimport (\n\t"os"\n\t"testing"\n)\n\nfunc TestFirst(t *testing.T) {}\nfunc TestQuits(t *testing.T) { os.Exit(1) }\nfunc TestThird(t *testing.T) {}\n',
    // a package that does not build runs none of its tests, and fails by itself
    'x/x_test.go': 'package x\n\nimport "testing"\n\nfunc TestBroken(t *testing.T) { undefined() }\n',
  });
  const files = ['e/e_test.go', 'k/k_test.go', 'm/m_test.go', 'o/o_test.go', 'p/p_test.go', 'x/x_test.go'];
  const r = tap(dir, ['--concurrency=2', ...files]);
  assert.equal(r.status, 1);
  // in the order they end, the packages side by side
  const byName = (cs: string[][]) => [...cs].sort((x, y) => (x[0] + x[1] < y[0] + y[1] ? -1 : 1));
  const want = byName([
    ['k/k_test.go', 'TestPanics', 'failed', 'panic: oops [recovered]'],
    ['k/k_test.go', 'TestZLater', 'skipped', 'the test did not run: the test binary exited with status 2'],
    ['m/m_test.go', 'TestFine', 'passed', ''],
    ['m/m_test.go', 'example.com/m/m', 'failed', 'the test binary exited with status 3 after its tests ran'],
    ['e/e_test.go', 'TestExit0', 'failed', 'panic: unexpected call to os.Exit(0) during test [recovered]'],
    ['o/o_test.go', 'TestFirst', 'passed', ''],
    ['o/o_test.go', 'TestQuits', 'skipped', 'the test did not finish: the test binary exited with status 1'],
    ['o/o_test.go', 'TestThird', 'skipped', 'the test did not run: the test binary exited with status 1'],
    ['o/o_test.go', 'example.com/m/o', 'failed', 'the test binary exited with status 1 during TestQuits'],
    ['p/p_test.go', 'TestFails', 'failed', 'p_test.go:8: boom'],
    ['p/p_test.go', 'Example_wrong', 'failed', '--- FAIL: Example_wrong (0.00s)'],
    ['x/x_test.go', 'TestBroken', 'skipped', 'the test did not run: the package did not build'],
    ['x/x_test.go', 'example.com/m/x', 'failed', 'x/x_test.go:5:33: undefined: undefined'],
  ]);
  assert.deepEqual(byName(r.cases), want);
  // alone in its process, a test that ends its binary (or a binary that fails after its test passed)
  // makes its package run whole again, for go test's results; the tests that did not run keep no profile
  const covDir = join(dir, 'cov');
  const cov = tap(dir, ['--concurrency=2', `--coverage=${covDir}`, ...files]);
  assert.deepEqual(byName(cov.cases).map((c) => c.slice(0, 3)), want.map((c) => c.slice(0, 3)));
  const profiled = readdirSync(covDir).filter((d) => existsSync(join(covDir, d, 'test.json'))).map((d) => JSON.parse(readFileSync(join(covDir, d, 'test.json'), 'utf8')).name[0]).sort();
  assert.deepEqual(profiled, ['Example_wrong', 'TestFails', 'TestFine', 'TestFirst']);
  // a retry of the package's own point: its tests, and the point when it passes
  const again = tap(dir, ['--grep=example\\.com/m/m', 'm/m_test.go', 'o/o_test.go']);
  assert.deepEqual(again.cases.map((c) => c.slice(1, 3)), [['TestFine', 'passed'], ['example.com/m/m', 'failed']]);
  const fixed = module({ 'm/m_test.go': 'package m\n\nimport "testing"\n\nfunc TestMain(m *testing.M) { m.Run() }\nfunc TestFine(t *testing.T) {}\n' });
  assert.deepEqual(tap(fixed, ['--grep=example\\.com/m/m', 'm/m_test.go']).cases.map((c) => c.slice(0, 3)), [['m/m_test.go', 'TestFine', 'passed'], ['m/m_test.go', 'example.com/m/m', 'passed']]);
});

test('go-tap: the files each test reads, with its coverage (go\'s test log)', { skip: !hasGo && 'no go' }, () => {
  const dir = module({
    'golden/quote.txt': 'q\n',
    'p/testdata/a.txt': 'a\n',
    'p/p.go': 'package p\n\nfunc One() int { return 1 }\n',
    'p/p_test.go': [
      'package p',
      '',
      'import (',
      '\t"os"',
      '\t"testing"',
      ')',
      '',
      'func TestReadsA(t *testing.T) {',
      '\tif b, err := os.ReadFile("testdata/a.txt"); err != nil || string(b) != "a\\n" {',
      '\t\tt.Fatal(err)',
      '\t}',
      '}',
      'func TestReadsGolden(t *testing.T) {',
      '\tf, err := os.Open("../golden/quote.txt")',
      '\tif err != nil {',
      '\t\tt.Fatal(err)',
      '\t}',
      '\tf.Close()',
      '\tos.ReadDir("testdata")',
      '\tos.Stat("nothere")',
      '}',
      'func TestNone(t *testing.T) { _ = One() }',
      // what a test writes is its output, not what it reads, even if it reads it back
      'func TestWrites(t *testing.T) {',
      '\tif err := os.WriteFile("out.txt", []byte("o"), 0o644); err != nil {',
      '\t\tt.Fatal(err)',
      '\t}',
      '\tos.ReadFile("out.txt")',
      '\tf, err := os.OpenFile("../golden/log.txt", os.O_WRONLY|os.O_APPEND, 0)',
      '\tif err != nil {',
      '\t\tt.Fatal(err)',
      '\t}',
      '\tf.WriteString("x")',
      '\tf.Close()',
      '\tos.ReadFile("testdata/a.txt")',
      '}',
      '',
    ].join('\n'),
  });
  writeFileSync(join(dir, 'golden/log.txt'), '');
  utimesSync(join(dir, 'golden/log.txt'), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  const covDir = join(dir, 'cov');
  const r = tap(dir, ['--concurrency=2', `--coverage=${covDir}`, 'p/p_test.go']);
  assert.equal(r.status, 0, r.out);
  const got = readGoDir(covDir, { suite: 'g', root: dir, cwd: dir } as never)
    .map((c) => [c.name.join('/'), [...(c.reads ?? [])].sort()])
    .sort();
  // the files it opened (not a directory, nor what it only looked at)
  assert.deepEqual(got, [['TestNone', []], ['TestReadsA', ['p/testdata/a.txt']], ['TestReadsGolden', ['golden/quote.txt']], ['TestWrites', ['p/testdata/a.txt']]]);
});

test('go-tap: the pieces of a line by go\'s blocks: the branch the failing test takes is the cause', { skip: !hasGo && 'no go' }, () => {
  const P = [
    'package p',
    '',
    '// 日本: a line before, not ASCII',
    'func Pick(c bool) int { s := "日本"; if c { return len(s) } else { return 3 } }',
    '',
  ].join('\n');
  const dir = module({
    'p/p.go': P,
    'p/p_test.go': 'package p\n\nimport "testing"\n\nfunc TestThen(t *testing.T) { if Pick(true) != 6 { t.Fatal() } }\nfunc TestElse(t *testing.T) { if Pick(false) != 2 { t.Fatal() } }\n',
  });
  const covDir = join(dir, 'cov');
  assert.notEqual(tap(dir, [`--coverage=${covDir}`, 'p/p_test.go']).status, 0);
  const covs = readGoDir(covDir, { suite: 'g', root: dir, cwd: dir, pieces: true } as never);
  const line = P.split('\n')[3];
  const lineAt = P.indexOf(line);
  // each test's pieces of Pick's line, where go's blocks begin (the else's at the space before its brace): the then
  // arm ran in one, the else arm in the other (by characters, not bytes)
  const ran = (name: string) => {
    const c = covs.find((x) => x.name.join('/') === name)!;
    const ps = (c.pieces?.get('p/p.go') ?? []).filter(([at]) => at >= lineAt && at < lineAt + line.length);
    return { c, all: ps.map(([at]) => line.slice(at - lineAt, at - lineAt + 8)), on: ps.filter(([, on]) => on).map(([at]) => line.slice(at - lineAt, at - lineAt + 8)) };
  };
  const then = ran('TestThen');
  const other = ran('TestElse');
  assert.deepEqual(then.all, ['{ s := "', '{ return', ' { retur']);
  assert.deepEqual(then.on, ['{ s := "', '{ return']);
  assert.deepEqual(other.on, ['{ s := "', ' { retur']);
  // without pieces asked, none
  assert.equal(readGoDir(covDir, { suite: 'g', root: dir, cwd: dir } as never)[0].pieces, undefined);
  // cause lines: the else arm, the failing test's own
  const text = (f: string) => (f === 'p/p.go' ? P : undefined);
  const pick = () => new Map([['p/p.go', new Set([4])]]);
  const all = [
    { ok: false, keys: lineKeysOf(pick(), text, other.c.pieces) },
    { ok: true, keys: lineKeysOf(pick(), text, then.c.pieces) },
  ];
  const keys = new Map(all.flatMap((x) => x.keys).map((k) => [keyId(k), k]));
  const c = causesOf(all.map((x) => ({ ok: x.ok, keys: x.keys.map(keyId) })), keys);
  const top = keyText(c.lines[0]);
  assert.equal(top.slice(top.indexOf('▸'), top.indexOf('▸') + 13), '▸ { return 3 ', top);
});

test('go-tap: when each test started (started_at): its === RUN line in a package\'s process (a parallel one: its === CONT), its own process with coverage', { skip: !hasGo && 'no go' }, () => {
  const sleepy = (pkg: string, tests: [string, number, boolean?][]) =>
    `package ${pkg}\n\nimport (\n\t"testing"\n\t"time"\n)\n\n${tests.map(([n, ms, par]) => `func ${n}(t *testing.T) { ${par ? 't.Parallel(); ' : ''}time.Sleep(${ms} * time.Millisecond) }\n`).join('')}`;
  // TestPar waits (PAUSE) for TestC, then goes on (CONT): go's time for it starts there
  const dir = module({ 'p/p_test.go': sleepy('p', [['TestA', 200], ['TestB', 100]]), 'q/q_test.go': sleepy('q', [['TestPar', 50, true], ['TestC', 150]]) });
  for (const coverage of [[], ['--coverage', join(dir, 'cov')]]) {
    // (built first: the times are of the runs)
    tap(dir, ['--concurrency', '2', ...coverage]);
    const t0 = Date.now();
    const r = spawnSync('node', [GO_TAP, '--concurrency', '2', ...coverage], { cwd: dir, encoding: 'utf8' });
    const t1 = Date.now();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const at = Object.fromEntries(parseAll('tap', r.stdout, 'g').filter((c) => c.name[0].startsWith('Test')).map((c) => [c.name[0], c.startedAt]));
    assert.deepEqual(Object.keys(at).sort(), ['TestA', 'TestB', 'TestC', 'TestPar']);
    for (const [n, s] of Object.entries(at)) assert.ok(s !== undefined && s >= t0 && s <= t1, `${n} ${s} in [${t0}, ${t1}]`);
    if (!coverage.length) {
      // one after the other in p's process; q's beside it
      assert.ok(at.TestB! - at.TestA! >= 190, `${at.TestB! - at.TestA!}`);
      assert.ok(Math.abs(at.TestC! - at.TestA!) < 150, `${at.TestC! - at.TestA!}`);
      assert.ok(at.TestPar! - at.TestC! >= 140, `${at.TestPar! - at.TestC!}`);
    }
  }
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
  assert.deepEqual(withoutExec(inv.argv), ['go', 'test', '-json', '-count=1', '-p=2', '-run', '^(TestB)$', './a']);
  const out = execFileSync('sh', ['-c', 'go test -json -count=1 ./... || true'], { cwd: dir, encoding: 'utf8' });
  const live = a.live!(dir, 'g');
  const cases = [...live.push(out), ...live.end()].map((c) => `${c.file} ${c.name.join('/')} ${c.status}`).sort();
  assert.deepEqual(cases, ['./ TestRoot passed', './a TestA passed', './a TestB failed', './b/a TestA passed']);
  assert.deepEqual(a.parse(dir, '/o', out).map((u) => `${u.path} ${u.ok}`).sort(), ['./ true', './a false', './b/a true']);
});

test('go adapter: a package that fails by itself is a case, its retry runs it whole', { skip: !hasGo && 'no go' }, () => {
  const dir = module({
    'm/m_test.go': 'package m\n\nimport (\n\t"os"\n\t"testing"\n)\n\nfunc TestMain(m *testing.M) { m.Run(); os.Exit(3) }\nfunc TestFine(t *testing.T) {}\n',
    'o/o_test.go': 'package o\n\nimport (\n\t"os"\n\t"testing"\n)\n\nfunc TestFirst(t *testing.T) {}\nfunc TestQuits(t *testing.T) { os.Exit(1) }\nfunc TestThird(t *testing.T) {}\n',
    'x/x_test.go': 'package x\n\nimport "testing"\n\nfunc TestBroken(t *testing.T) { undefined() }\n',
    'y/y_test.go': 'package y\n\nimport "testing"\n\nfunc TestY(t *testing.T) {}\nfunc TestZ(t *testing.T) {}\n',
  });
  const a = adapterFor({ name: 'g', adapter: 'go', cwd: '.' }, dir);
  // as the adapter runs it: its -exec says the binary's exit status, as go test does without -json
  const runIt = (inv: { argv: string[]; env?: Record<string, string> }) => spawnSync(inv.argv[0], inv.argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env } }).stdout;
  const show = (cs: TestCase[]) => cs.map((c) => `${c.file} ${c.name.join('/')} ${c.status} ${c.message ?? ''}`.trim()).sort();
  const live = a.live!(dir, 'g');
  const out = runIt(a.invocation(dir, ['./m', './o', './x', './y'], 2, '/o'));
  assert.deepEqual(show([...live.push(out), ...live.end()]), [
    './m TestFine passed',
    './m example.com/m/m failed the test binary exited with status 3 after its tests ran',
    './o TestFirst passed',
    './o TestQuits skipped the test did not finish: the test binary exited with status 1',
    './o example.com/m/o failed the test binary exited with status 1 during TestQuits',
    './x example.com/m/x failed x/x_test.go:5:33: undefined: undefined',
    './y TestY passed',
    './y TestZ passed',
  ]);
  // without the -exec, go test -json says no status
  const bare = execFileSync('sh', ['-c', 'go test -json -count=1 ./m 2>/dev/null || true'], { cwd: dir, encoding: 'utf8' });
  const p0 = a.live!(dir, 'g');
  assert.deepEqual(show([...p0.push(bare), ...p0.end()]).slice(1), ['./m example.com/m/m failed the test binary failed after its tests ran']);
  // GOFLAGS' -exec runs too, under ours
  const log = join(dir, 'exec.log');
  writeFileSync(join(dir, 'wrap.sh'), `#!/bin/sh\necho "$1" >> ${log}\nexec "$@"\n`, { mode: 0o755 });
  process.env.GOFLAGS = `-exec=${join(dir, 'wrap.sh')}`;
  const viaFlags = a.invocation(dir, ['./y'], 1, '/o');
  delete process.env.GOFLAGS;
  spawnSync(viaFlags.argv[0], viaFlags.argv.slice(1), { cwd: dir, env: { ...process.env, ...viaFlags.env, GOFLAGS: `-exec=${join(dir, 'wrap.sh')}` } });
  assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 1);
  // its retry: the package whole, in a go test of its own (go test's -run is for all its packages),
  // the other package's test by -run; and its case when it passes
  const sel = [{ file: './m', name: ['example.com/m/m'] }, { file: './y', name: ['TestY'] }];
  const retry = a.invocation(dir, ['./m', './y'], 2, '/o', undefined, sel);
  const asked = a.live!(dir, 'g', sel);
  assert.deepEqual(show([...asked.push(runIt(retry)), ...asked.end()]), ['./m TestFine passed', './m example.com/m/m failed the test binary exited with status 3 after its tests ran', './y TestY passed']);
  assert.deepEqual(withoutExec(a.invocation(dir, ['./m'], 2, '/o', undefined, sel.slice(0, 1)).argv), ['go', 'test', '-json', '-count=1', '-p=2', './m']);
  const pass = '{"Action":"run","Package":"example.com/m/m","Test":"TestFine"}\n{"Action":"pass","Package":"example.com/m/m","Test":"TestFine"}\n{"Action":"pass","Package":"example.com/m/m"}\n';
  const again = a.live!(dir, 'g', sel);
  assert.deepEqual([...again.push(pass), ...again.end()].map((c) => `${c.file} ${c.name.join('/')} ${c.status}`), ['./m TestFine passed', './m example.com/m/m passed']);
});
