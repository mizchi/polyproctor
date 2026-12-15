import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { cargoAdapter } from '../src/adapters.ts';
import { parseAll } from '../src/results.ts';

const hasCargo = spawnSync('cargo', ['--version']).status === 0;

test('libtest: should panic, a doc test named by its file and item, a failure of either', () => {
  const text = [
    '     Running unittests src/lib.rs (target/debug/deps/a-1)',
    '',
    'running 3 tests',
    'test tests::panics - should panic ... ok',
    'test tests::slow ... ignored, a reason',
    'test tests::fails ... FAILED',
    '',
    'failures:',
    '',
    '---- tests::fails stdout ----',
    '',
    "thread 'tests::fails' panicked at src/lib.rs:9:9:",
    'one is not two',
    '',
    'failures:',
    '    tests::fails',
    '',
    'test result: FAILED. 1 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.00s',
    '     Running src/lib.rs (doc tests)',
    '',
    'running 3 tests',
    'test src/lib.rs - m::f (line 3) ... FAILED',
    'test src/lib.rs - g (line 9) - compile fail ... ok',
    'test src/lib.rs - h (line 14) - should panic ... ok',
    '',
    'failures:',
    '',
    '---- src/lib.rs - m::f (line 3) stdout ----',
    "thread 'main' panicked at src/lib.rs:5:1:",
    'assertion failed',
    '',
    'failures:',
    '    src/lib.rs - m::f (line 3)',
    '',
    'test result: FAILED. 2 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.20s',
    '',
  ].join('\n');
  assert.deepEqual(
    parseAll('libtest', text, 'r').map((c) => [c.file, c.name, c.status, c.message]),
    [
      ['src/lib.rs', ['tests', 'panics'], 'passed', undefined],
      ['src/lib.rs', ['tests', 'slow'], 'skipped', 'a reason'],
      ['src/lib.rs', ['tests', 'fails'], 'failed', 'one is not two'],
      ['src/lib.rs', ['src/lib.rs - g (line 9)'], 'passed', undefined],
      ['src/lib.rs', ['src/lib.rs - h (line 14)'], 'passed', undefined],
      ['src/lib.rs', ['src/lib.rs - m::f (line 3)'], 'failed', 'assertion failed'],
    ],
  );
});

/** a workspace of the files given, in a directory of its own */
function workspace(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'proctor-cargo-'));
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  return dir;
}
const pkg = (name: string, more = '') => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${more}`;

test('cargo: a workspace, its doc tests and a harness of its own, each test where cargo runs it', { skip: !hasCargo && 'no cargo' }, async () => {
  const dir = workspace({
    'Cargo.toml': '[workspace]\nmembers = ["crates/a", "crates/b"]\nresolver = "2"\n',
    'crates/a/Cargo.toml': pkg('alpha'),
    'crates/a/src/lib.rs': [
      '/// ```',
      '/// assert_eq!(alpha::add(1, 2), 3);',
      '/// ```',
      'pub fn add(x: i32, y: i32) -> i32 { x + y }',
      '',
      '#[cfg(test)]',
      'mod tests {',
      '    #[test]',
      '    #[should_panic]',
      '    fn panics() { panic!("boom") }',
      '    // where and with what cargo runs it',
      '    #[test]',
      '    fn as_cargo_runs_it() {',
      '        assert!(std::env::current_dir().unwrap().ends_with("crates/a"));',
      '        assert_eq!(std::env::var("CARGO_PKG_NAME").unwrap(), "alpha");',
      '    }',
      '}',
      '',
    ].join('\n'),
    'crates/a/tests/exits.rs': '#[test]\nfn exits() { std::process::exit(3) }\n',
    'crates/b/Cargo.toml': pkg('beta', '\n[[test]]\nname = "custom-check"\nharness = false\n'),
    'crates/b/src/lib.rs': 'pub fn two() -> u8 { 2 }\n\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn two() { assert_eq!(super::two(), 2) }\n}\n',
    'crates/b/tests/custom-check.rs': 'fn main() { assert_eq!(beta::two(), 2) }\n',
  });
  const a = cargoAdapter();
  const units = await a.discover(dir);
  assert.deepEqual(units, ['crates/a/src/lib.rs', 'crates/a/tests/exits.rs', 'crates/b/src/lib.rs', 'crates/b/tests/custom-check.rs']);
  const want = [
    'crates/a/src/lib.rs tests::as_cargo_runs_it passed',
    'crates/a/src/lib.rs tests::panics passed',
    'crates/a/src/lib.rs crates/a/src/lib.rs - add (line 1) passed',
    'crates/b/src/lib.rs tests::two passed',
    'crates/b/tests/custom-check.rs custom-check passed',
  ].sort();
  for (const each of [false, true]) {
    const inv = a.invocation(dir, units, 2, join(dir, 'out'));
    const argv = each ? [...inv.argv.slice(0, 3), '--each', ...inv.argv.slice(3)] : inv.argv;
    const r = spawnSync(argv[0], argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env } });
    assert.equal(r.status, 101, r.stdout);
    const cases = a.cases!(dir, '', r.stdout, 'r').map((c) => `${c.file} ${c.name.join('::')} ${c.status}`);
    // a test that ends its binary: alone in its process, it fails; in its binary, the binary does
    assert.deepEqual(cases.filter((c) => !c.includes('exits')).sort(), want);
    assert.deepEqual(cases.filter((c) => c.includes('exits')), each ? ['crates/a/tests/exits.rs exits failed'] : []);
    assert.deepEqual(a.parse(dir, '', r.stdout, undefined, units).map((u) => `${u.path} ${u.ok}`), each ? ['crates/a/src/lib.rs true', 'crates/a/tests/exits.rs false', 'crates/b/src/lib.rs true', 'crates/b/tests/custom-check.rs true'] : ['crates/a/src/lib.rs true', 'crates/b/src/lib.rs true', 'crates/b/tests/custom-check.rs true']);
  }
  // the selected tests: a doc test goes to cargo test --doc, the others to libtest's --exact
  const only = a.invocation(dir, ['crates/a/src/lib.rs'], 1, join(dir, 'out'), undefined, [{ file: 'crates/a/src/lib.rs', name: ['crates/a/src/lib.rs - add (line 1)'] }]);
  const r = spawnSync(only.argv[0], only.argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...only.env } });
  assert.deepEqual(a.cases!(dir, '', r.stdout, 'r').map((c) => c.name.join('::')), ['crates/a/src/lib.rs - add (line 1)']);
  // a harness of its own by its target's name (its binary's is custom_check-HASH), and libtest's by theirs
  for (const [name, want] of [['custom-check', ['custom-check passed']], ['tests::two', ['tests::two passed']]] as const) {
    const sel = a.invocation(dir, ['crates/b/src/lib.rs', 'crates/b/tests/custom-check.rs'], 2, join(dir, 'out'), undefined, [{ file: '', name: name.split('::') }]);
    const s = spawnSync(sel.argv[0], sel.argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...sel.env } });
    assert.equal(s.status, 0, s.stdout);
    assert.deepEqual(a.cases!(dir, '', s.stdout, 'r').map((c) => `${c.name.join('::')} ${c.status}`), want);
  }
});
