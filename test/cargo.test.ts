import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, globSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { type Adapter, cargoAdapter } from '../src/adapters.ts';
import { causesOf, keyId, keyText, lineKeysOf } from '../src/causes.ts';
import { llvmTool, readLlvm } from '../src/coverage.ts';
import { parseAll } from '../src/results.ts';
import { tempDir } from './tmp.ts';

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
    'test src/lib.rs - k (line 12) - compile ... ok',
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
      ['src/lib.rs', ['src/lib.rs - k (line 12)'], 'passed', undefined],
      ['src/lib.rs', ['src/lib.rs - h (line 14)'], 'passed', undefined],
      ['src/lib.rs', ['src/lib.rs - m::f (line 3)'], 'failed', 'assertion failed'],
    ],
  );
});

/** a workspace of the files given, in a directory of its own */
function workspace(files: Record<string, string>): string {
  const dir = tempDir('proctor-cargo-');
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  return dir;
}
/** the test binaries of a profile's directory: deps/<name>-<hash>, or build/<package>/<hash>/out/<name>-<hash> as cargo lays a build out since 1.100 */
const testBinaries = (profile: string) => [
  ...(existsSync(join(profile, 'deps')) ? readdirSync(join(profile, 'deps')).map((f) => join(profile, 'deps', f)) : []),
  ...globSync('build/*/*/out/*', { cwd: profile }).filter((f) => f.endsWith(`-${basename(dirname(dirname(f)))}`)).map((f) => join(profile, f)),
];
const pkg = (name: string, more = '') => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${more}`;
const shown = (c: { file?: string; name: string[]; status: string; message?: string }) => `${c.file} ${c.name.join('::')} ${c.status}${c.status === 'skipped' ? `: ${c.message}` : ''}`;

/** a batch as the executor runs it with the adapter's fast (env: the batch's): the stream as it comes, then its output at the end */
async function viaFast(a: Adapter, cwd: string, units: string[], k: number, env: Record<string, string> = {}, tests?: { file: string; name: string[] }[]) {
  const out = tempDir('proctor-fast-');
  const f = await a.fast!(cwd, units, k, out, undefined, tests, { ...process.env, ...env });
  if (!f) return undefined;
  const r = spawnSync(f.argv[0], f.argv.slice(1), { cwd, encoding: 'utf8', env: { ...process.env, ...f.env, ...env } });
  const live = f.live!('r');
  const streamed = [...live.push(r.stdout), ...live.end()].map(shown);
  const text = await f.post!(r.stdout, r.status ?? 1);
  return { r, text, streamed, out, cases: a.cases!(cwd, '', text, 'r').map(shown) };
}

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
    'crates/a/tests/exits.rs': '#[test]\nfn quits() { std::process::exit(3) }\n',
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
    // a test that ends its binary: as cargo test, the binary fails (a test named after its target),
    // and with --each too (the binary runs whole once more); the test did not finish (found with
    // two at a time by running the tests again one at a time, with --each by its own process)
    assert.deepEqual(cases.filter((c) => !c.includes('exits')).sort(), want);
    assert.deepEqual(cases.filter((c) => c.includes('exits')), ['crates/a/tests/exits.rs quits skipped', 'crates/a/tests/exits.rs exits failed']);
    assert.match(r.stdout, /^test quits \.\.\. ignored, the test did not finish: the test binary exited with status 3$/m);
    assert.match(r.stdout, /the test binary exited with status 3 during quits/);
    assert.deepEqual(a.parse(dir, '', r.stdout, undefined, units).map((u) => `${u.path} ${u.ok}`), ['crates/a/src/lib.rs true', 'crates/a/tests/exits.rs false', 'crates/b/src/lib.rs true', 'crates/b/tests/custom-check.rs true']);
  }
  // a retry of the binary's failure: the binary whole
  const again = a.invocation(dir, ['crates/a/tests/exits.rs'], 1, join(dir, 'out'), undefined, [{ file: 'crates/a/tests/exits.rs', name: ['exits'] }]);
  for (const each of [[], ['--each']]) {
    const argv = [...again.argv.slice(0, 3), ...each, ...again.argv.slice(3)];
    const x = spawnSync(argv[0], argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...again.env } });
    assert.deepEqual(a.cases!(dir, '', x.stdout, 'r').map((c) => `${c.name.join('::')} ${c.status}`), ['quits skipped', 'exits failed']);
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

test('cargo: a package that does not build, and no test runs (as cargo test)', { skip: !hasCargo && 'no cargo' }, async () => {
  const dir = workspace({
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n',
    'crates/a/Cargo.toml': pkg('alpha'),
    'crates/a/src/lib.rs': '#[test]\nfn fine() {}\n',
    'crates/b/Cargo.toml': pkg('beta'),
    'crates/b/src/lib.rs': '#[test]\nfn broken() { undefined() }\n',
  });
  const a = cargoAdapter();
  for (const each of [[], ['--each']]) {
    const inv = a.invocation(dir, ['crates/a/src/lib.rs', 'crates/b/src/lib.rs'], 1, join(dir, 'out'));
    const argv = [...inv.argv.slice(0, 3), ...each, ...inv.argv.slice(3)];
    const r = spawnSync(argv[0], argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env } });
    assert.equal(r.status, 101);
    assert.deepEqual(a.cases!(dir, '', r.stdout, 'r'), []);
    assert.match(r.stdout, /could not compile `beta`/);
    // and by its name, from what cargo said (§95: until then no test looked at the name)
    assert.match(r.stdout, /^error: beta did not build, so no test runs \(as cargo test\)$/m);
  }
  // cargo test alone: the same
  const f = await viaFast(a, dir, ['crates/a/src/lib.rs', 'crates/b/src/lib.rs'], 1);
  if (f) {
    assert.equal(f.r.status, 101);
    assert.deepEqual([f.streamed, f.cases], [[], []]);
    assert.match(f.text, /could not compile `beta`/);
  }
});

test("cargo: the project's runner, as cargo runs the binaries through it; without sh too", { skip: !hasCargo && 'no cargo' }, () => {
  const dir = workspace({
    'Cargo.toml': pkg('alpha'),
    // the binaries see the environment's runner as it was (cargo's runner is ours), or none
    'src/lib.rs': '#[test]\nfn one() {}\n#[test]\nfn two() {}\n#[test]\nfn sees() { assert_eq!(std::env::var(std::env::var("WANT_NAME").unwrap()).ok(), std::env::var("WANT_VALUE").ok()) }\n',
    'run.sh': '#!/bin/sh\necho "$*" >> "$RUN_LOG"\n[ "$1" = --x ] && shift\nexec "$@"\n',
  });
  spawnSync('chmod', ['+x', join(dir, 'run.sh')]);
  const host = /^host: (\S+)$/m.exec(spawnSync('rustc', ['-vV'], { encoding: 'utf8' }).stdout)![1];
  const a = cargoAdapter();
  const name = `CARGO_TARGET_${host.toUpperCase().replaceAll('-', '_')}_RUNNER`;
  const configs: [string, string | undefined, Record<string, string>][] = [
    ['a triple, an array', `[target.${host}]\nrunner = ["./run.sh", "--x"]\n`, {}],
    ['a triple, a string', `[target.${host}]\nrunner = "./run.sh --x"\n`, {}],
    ["a cfg's", "[target.'cfg(unix)']\nrunner = './run.sh'\n", {}],
    ['the environment', undefined, { [name]: join(dir, 'run.sh'), WANT_VALUE: join(dir, 'run.sh') }],
  ];
  for (const [what, config, env] of configs) {
    mkdirSync(join(dir, '.cargo'), { recursive: true });
    writeFileSync(join(dir, '.cargo/config.toml'), config ?? '');
    for (const [mode, runner] of [[[], 'sh'], [['--each'], 'sh'], [[], 'node'], [['--each'], 'node']] as const) {
      const log = join(dir, `log-${Math.random()}`);
      writeFileSync(log, '');
      const inv = a.invocation(dir, ['src/lib.rs'], 1, join(dir, 'out'));
      const argv = [...inv.argv.slice(0, 3), ...mode, ...inv.argv.slice(3)];
      const r = spawnSync(argv[0], argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env, ...env, RUN_LOG: log, PROCTOR_CARGO_RUNNER: runner, WANT_NAME: name } });
      assert.equal(r.status, 0, `${what} ${mode} ${runner}: ${r.stdout}`);
      assert.deepEqual(a.cases!(dir, '', r.stdout, 'r').map((c) => `${c.name} ${c.status}`), ['one passed', 'sees passed', 'two passed'], `${what} ${mode} ${runner}`);
      // a run of the binary whole; with --each its list, then each test
      const runs = readFileSync(log, 'utf8').trim().split('\n');
      assert.equal(runs.length, mode.length ? 4 : 1, `${what} ${mode} ${runner}: ${runs.join(' | ')}`);
      assert.ok(runs.every((x) => /\/deps\/alpha-|\/build\/alpha\/([0-9a-f]{16})\/out\/alpha-\1(\s|$)/.test(x)), runs.join(' | '));
    }
  }
  // two cfg runners that match: cargo refuses them, and so does this
  writeFileSync(join(dir, '.cargo/config.toml'), "[target.'cfg(unix)']\nrunner = './run.sh'\n[target.'cfg(not(windows))']\nrunner = './run.sh'\n");
  const inv = a.invocation(dir, ['src/lib.rs'], 1, join(dir, 'out'));
  const r = spawnSync(inv.argv[0], inv.argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env } });
  assert.equal(r.status, 101);
  assert.match(r.stdout, /several matching instances of `target.'cfg\(..\)'.runner`/);
});

test("cargo: the test that ended a binary, by the order libtest starts them (names alike past 15 bytes, a thread named again, one a test started, threads main started before libtest's), through the project's runner", { skip: (!hasCargo || process.platform !== 'linux') && 'no cargo' }, () => {
  const quit = 'fn quit_if(me: &str, code: i32) { if std::env::var("QUIT").as_deref() == Ok(me) { std::thread::sleep(std::time::Duration::from_millis(30)); std::process::exit(code) } std::thread::sleep(std::time::Duration::from_millis(150)) }';
  const dir = workspace({
    'Cargo.toml': pkg('alpha'),
    'src/lib.rs': '',
    'tests/same.rs': [
      quit,
      'mod long_module_name {\n    use super::*;\n    #[test] fn first_one() { quit_if("first_one", 3) }\n    #[test] fn second_one() { quit_if("second_one", 3) }\n    #[test] #[ignore] fn ignored_one() {}\n    #[test] fn third_one() { quit_if("third_one", 3) }\n}',
      '#[test] fn renames() {\n    if std::env::var("QUIT").as_deref() == Ok("renames") {\n        extern "C" { fn pthread_setname_np(t: usize, n: *const std::ffi::c_char) -> i32; fn pthread_self() -> usize; }\n        let n = std::ffi::CString::new("renamed").unwrap();\n        unsafe { pthread_setname_np(pthread_self(), n.as_ptr()); }\n    }\n    quit_if("renames", 4)\n}',
      '#[test] fn spawns() { if std::env::var("QUIT").as_deref() == Ok("spawns") { std::thread::spawn(|| quit_if("spawns", 5)).join().unwrap(); } }',
      '#[test] fn aaa_first_by_name() { quit_if("aaa_first_by_name", 3) }',
      // two threads main starts before libtest does (one named, one not): they take numbers too
      '#[used]\n#[link_section = ".init_array"]\nstatic EARLY: extern "C" fn() = early;\nextern "C" fn early() {\n    std::thread::Builder::new().name("bg-early".into()).spawn(|| std::thread::sleep(std::time::Duration::from_secs(5))).unwrap();\n    std::thread::spawn(|| std::thread::sleep(std::time::Duration::from_secs(5)));\n}\n',
    ].join('\n'),
    'run.sh': '#!/bin/sh\necho "$*" >> "$RUN_LOG"\nexec "$@"\n',
    '.cargo/config.toml': "[target.'cfg(unix)']\nrunner = './run.sh'\n",
  });
  spawnSync('chmod', ['+x', join(dir, 'run.sh')]);
  const a = cargoAdapter();
  for (const [q, code] of [['long_module_name::second_one', 3], ['long_module_name::third_one', 3], ['renames', 4], ['spawns', 5]] as const) {
    for (const [units, runner] of [[['src/lib.rs', 'tests/same.rs'], 'sh'], [['tests/same.rs'], 'node']] as const) {
      const log = join(dir, `log-${Math.random()}`);
      writeFileSync(log, '');
      const inv = a.invocation(dir, [...units], 3, join(dir, 'out'));
      const r = spawnSync(inv.argv[0], inv.argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env, QUIT: q.split('::').at(-1), RUN_LOG: log, PROCTOR_CARGO_RUNNER: runner } });
      assert.equal(r.status, 101, r.stdout);
      const cases = a.cases!(dir, '', r.stdout, 'r');
      const culprit = cases.filter((c) => c.message?.startsWith('the test did not finish'));
      assert.deepEqual(culprit.map((c) => [c.name.join('::'), c.message]), [[q, `the test did not finish: the test binary exited with status ${code}`]], `${q} ${runner}: ${r.stdout}`);
      // by its thread: the binary's tests are not run again one at a time
      const runs = readFileSync(log, 'utf8').trim().split('\n');
      assert.ok(runs.every((x) => !x.includes('--test-threads=1')), runs.join(' | '));
    }
  }
});

test('cargo: doc tests apart: the selected ones alone (rustdoc takes a name in parts), a member\'s without sh by its directory', { skip: !hasCargo && 'no cargo' }, () => {
  const two = '/// ```\n/// assert!(true);\n/// ```\npub fn f() {}\n/// ```\n/// assert!(true);\n/// ```\npub fn g() {}\n';
  const dir = workspace({
    'Cargo.toml': `${pkg('root')}[workspace]\nmembers = ["crates/*"]\n`,
    'src/lib.rs': '/// ```\n/// assert!(true);\n/// ```\npub fn r() {}\n',
    'crates/b/Cargo.toml': pkg('b'),
    'crates/b/src/lib.rs': two,
    // its directory ends as b's does
    'crates/ab/Cargo.toml': pkg('ab'),
    'crates/ab/src/lib.rs': two,
  });
  const a = cargoAdapter();
  const go = (units: string[], extra: string[], runner: string) => {
    const inv = a.invocation(dir, units, 2, join(dir, 'out'));
    const argv = [...inv.argv.slice(0, 3), ...extra, ...inv.argv.slice(3)];
    const r = spawnSync(argv[0], argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env, PROCTOR_CARGO_RUNNER: runner } });
    assert.equal(r.status, 0, r.stdout);
    // nothing shows of the libraries whose doc tests do not run (the selected ones: the others of theirs filtered out)
    if (!extra.length) assert.doesNotMatch(r.stdout, /[1-9]\d* filtered out/, r.stdout);
    return a.cases!(dir, '', r.stdout, 'r').map((c) => c.name.join('::')).sort();
  };
  const b = ['crates/b/src/lib.rs - f (line 1)', 'crates/b/src/lib.rs - g (line 5)'];
  const ab = ['crates/ab/src/lib.rs - f (line 1)', 'crates/ab/src/lib.rs - g (line 5)'];
  for (const runner of ['sh', 'node']) {
    assert.deepEqual(go(['crates/b/src/lib.rs'], [], runner), b, runner);
    assert.deepEqual(go(['crates/ab/src/lib.rs'], [], runner), ab, runner);
    assert.deepEqual(go(['src/lib.rs', 'crates/ab/src/lib.rs'], [], runner), [...ab, 'src/lib.rs - r (line 1)'], runner);
    assert.deepEqual(go(['crates/b/src/lib.rs'], ['--only', `crates/b/src/lib.rs:${b[1]}`], runner), [b[1]], runner);
    assert.deepEqual(go(['src/lib.rs', 'crates/b/src/lib.rs'], ['--only', 'src/lib.rs:src/lib.rs - r (line 1)', '--only', `crates/b/src/lib.rs:${b[0]}`], runner), [b[0], 'src/lib.rs - r (line 1)'], runner);
    // UNIT: is the unit whole, beside some tests of another (a batch of both: src/executor.ts)
    assert.deepEqual(go(['src/lib.rs', 'crates/b/src/lib.rs'], ['--only', 'src/lib.rs:src/lib.rs - r (line 1)', '--only', 'crates/b/src/lib.rs:'], runner), [...b, 'src/lib.rs - r (line 1)'], runner);
  }
});

test('cargo: a batch of a unit whole and some tests of another runs each as it is to, whole binaries and a process per test', { skip: !hasCargo && 'no cargo' }, () => {
  const dir = workspace({
    'Cargo.toml': pkg('mixed'),
    'src/lib.rs': '#[cfg(test)]\nmod tests {\n  #[test]\n  fn a() {}\n  #[test]\n  fn b() {}\n}\n',
    'tests/t.rs': '#[test]\nfn c() {}\n#[test]\nfn d() {}\n',
  });
  const a = cargoAdapter();
  assert.ok(a.wholeInTests);
  const tests = [
    { file: 'src/lib.rs', name: ['tests', 'a'] },
    { file: 'tests/t.rs', name: [] },
  ];
  for (const each of [[], ['--each']]) {
    const inv = a.invocation(dir, ['src/lib.rs', 'tests/t.rs'], 2, join(dir, 'out'), undefined, tests);
    assert.ok(inv.argv.includes('--only=tests/t.rs:'), inv.argv.join(' '));
    const argv = [...inv.argv.slice(0, 3), ...each, ...inv.argv.slice(3)];
    const r = spawnSync(argv[0], argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const ran = a.cases!(dir, '', r.stdout, 'r').filter((c) => c.status === 'passed').map((c) => `${c.file} ${c.name.join('::')}`).sort();
    assert.deepEqual(ran, ['src/lib.rs tests::a', 'tests/t.rs c', 'tests/t.rs d'], `${each.join(' ')}\n${r.stdout}`);
  }
});

test('cargo --each: a test that writes to stderr itself while it runs keeps its result, and what it wrote', { skip: !hasCargo && 'no cargo' }, () => {
  // libtest writes "test NAME ... " when the test starts and its result when it ends; what the test
  // writes to stderr itself (libtest captures print, not this) comes in between (newvcs: §87)
  const loud = (name: string, end: string) => `  #[test]\n  fn ${name}() {\n    std::thread::sleep(std::time::Duration::from_millis(100));\n    std::io::stderr().write_all(b"${name} says so\\nand more\\n").unwrap();\n    std::thread::sleep(std::time::Duration::from_millis(100));\n    ${end}\n  }\n`;
  const dir = workspace({
    'Cargo.toml': pkg('loud'),
    'src/lib.rs': `#[cfg(test)]\nmod tests {\n  use std::io::Write;\n${loud('quiet_one', '')}${loud('fails', 'panic!("no")')}  #[test]\n  fn plain() {}\n}\n`,
  });
  const a = cargoAdapter();
  const inv = a.invocation(dir, ['src/lib.rs'], 2, join(dir, 'out'));
  const argv = [...inv.argv.slice(0, 3), '--each', ...inv.argv.slice(3)];
  const r = spawnSync(argv[0], argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env } });
  assert.equal(r.status, 101, r.stdout + r.stderr);
  const got = a.cases!(dir, '', r.stdout, 'r').map((c) => `${c.name.join('::')} ${c.status}`).sort();
  assert.deepEqual(got, ['tests::fails failed', 'tests::plain passed', 'tests::quiet_one passed'], r.stdout);
  assert.match(r.stdout, /^quiet_one says so\nand more$/m);
  assert.match(r.stdout, /^fails says so$/m);
});

test('cargo: some units of a workspace build only their packages\' targets, when those packages alone get the same features', { skip: !hasCargo && 'no cargo' }, () => {
  const dir = workspace({
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n',
    'crates/a/Cargo.toml': pkg('alpha', '[dependencies]\ngamma = { path = "../c", features = ["f"] }\n'),
    'crates/a/src/lib.rs': '#[test]\nfn in_a() {}\n',
    'crates/a/tests/it.rs': '#[test]\nfn it_a() { assert!(gamma::f_on()) }\n',
    'crates/b/Cargo.toml': pkg('beta', '[dependencies]\ngamma = { path = "../c" }\n'),
    'crates/b/src/lib.rs': '#[test]\nfn in_b() { assert!(gamma::f_on()) }\n',
    'crates/b/tests/it.rs': '#[test]\nfn it_b() {}\n',
    'crates/c/Cargo.toml': pkg('gamma', '[features]\nf = []\n'),
    'crates/c/src/lib.rs': 'pub fn f_on() -> bool { cfg!(feature = "f") }\n',
  });
  const a = cargoAdapter();
  const built = () => testBinaries(join(dir, 'target/debug')).map((f) => basename(f)).filter((f) => /^(it|alpha|beta|gamma)-[0-9a-f]{16}$/.test(f)).map((f) => f.replace(/-.*/, '')).sort();
  const go = (units: string[]) => {
    const inv = a.invocation(dir, units, 1, join(dir, 'out'));
    const r = spawnSync(inv.argv[0], inv.argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env } });
    assert.equal(r.status, 0, r.stdout);
    return a.cases!(dir, '', r.stdout, 'r').map((c) => `${c.file} ${c.name.join('::')} ${c.status}`);
  };
  // alpha's: alpha alone builds gamma with f, as all of them do: alpha's tests/it.rs, not beta's
  assert.deepEqual(go(['crates/a/tests/it.rs']), ['crates/a/tests/it.rs it_a passed']);
  assert.deepEqual(built(), ['it']);
  // beta's: beta alone would build gamma without f: all of them, and beta's library its own test
  assert.deepEqual(go(['crates/b/src/lib.rs']), ['crates/b/src/lib.rs in_b passed']);
  assert.deepEqual(built(), ['alpha', 'beta', 'gamma', 'it']);
});

test('cargo: coverage per doc test, each in a profile of its own (edition 2021 and 2024), and whole', { skip: (!hasCargo || process.platform !== 'linux') && 'no cargo' }, async () => {
  for (const edition of ['2021', '2024']) {
    const dir = workspace({
      'Cargo.toml': `[package]\nname = "alpha"\nversion = "0.1.0"\nedition = "${edition}"\n`,
      'src/lib.rs': [
        '/// ```',
        '/// assert_eq!(alpha::one(), 1);',
        '/// ```',
        'pub fn one() -> i32 { 1 }',
        '/// ```no_run',
        '/// alpha::two();',
        '/// ```',
        'pub fn two() -> i32 { 2 }',
        '/// ```',
        '/// assert_eq!(alpha::three(), 3);',
        '/// ```',
        'pub fn three() -> i32 { 3 }',
        '/// ```',
        '/// fn main() {',
        '///     assert_eq!(alpha::four(), 4);',
        '/// }',
        '/// ```',
        'pub fn four() -> i32 { 4 }',
        '/// ```',
        '/// fn main() { assert_eq!(alpha::five(), 5) }',
        '/// ```',
        'pub fn five() -> i32 { 5 }',
        '',
      ].join('\n'),
    });
    const names = ['src/lib.rs - five (line 19)', 'src/lib.rs - four (line 13)', 'src/lib.rs - one (line 1)', 'src/lib.rs - three (line 9)'];
    // the line of each one's function
    const its: Record<string, number> = { 'src/lib.rs - one (line 1)': 4, 'src/lib.rs - three (line 9)': 12, 'src/lib.rs - four (line 13)': 18, 'src/lib.rs - five (line 19)': 22 };
    for (const perTest of [true, false]) {
      const a = cargoAdapter({ name: 'r', adapter: 'cargo', cwd: '.', coverage: { format: 'llvm', path: 'coverage', perTest } } as never);
      const out = join(dir, `out-${perTest}`);
      const inv = a.invocation(dir, ['src/lib.rs'], 2, out);
      const r = spawnSync(inv.argv[0], inv.argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env } });
      assert.equal(r.status, 0, r.stdout);
      assert.deepEqual(a.cases!(dir, '', r.stdout, 'r').map((c) => `${c.name.join('::')} ${c.status}`).sort(), [...names, 'src/lib.rs - two (line 5)'].map((n) => `${n} passed`).sort());
      const cov = join(out, 'coverage');
      assert.ok(readdirSync(join(cov, 'objects')).length >= 1, edition);
      const lines = readLlvm(cov, { suite: 'r', root: dir, cwd: dir, units: ['src/lib.rs'] } as never).map((c) => ({ name: c.name[0], lines: c.lines.get('src/lib.rs') ?? new Set<number>() }));
      if (perTest) {
        // the ones that run, two at a time, each with its profile and its binary kept (rustdoc does not
        // keep it), known by its code: the function rustdoc wraps it in, else the lines of its main
        const docs = readdirSync(cov).filter((d) => existsSync(join(cov, d, 'test.json'))).map((d) => [JSON.parse(readFileSync(join(cov, d, 'test.json'), 'utf8')).name[0], readdirSync(join(cov, d)).filter((f) => f.endsWith('.profraw')).length]);
        assert.deepEqual(docs.sort(), names.map((n) => [n, 1]), edition);
        for (const n of names) {
          const mine = lines.find((x) => x.name === n)!.lines;
          assert.deepEqual(Object.values(its).filter((l) => mine.has(l)), [its[n]], `${edition} ${n}: ${[...mine]}`);
        }
      } else {
        // whole: the doc tests' lines are the library's
        const all = new Set(lines.flatMap((x) => [...x.lines]));
        assert.deepEqual(Object.values(its).filter((l) => all.has(l)), Object.values(its), `${edition} whole`);
        // the same with cargo test alone (fast): rustdoc's binaries kept by src/cargo-exit.c
        const f = await viaFast(a, dir, ['src/lib.rs'], 2);
        assert.ok(f, `${edition} fast with coverage`);
        assert.equal(f.r.status, 0, f.text);
        assert.deepEqual(f.cases.map((c) => c.replace(/^src\/lib.rs /, '')).sort(), [...names, 'src/lib.rs - two (line 5)'].map((n) => `${n} passed`).sort());
        const fc = join(f.out, 'coverage');
        assert.ok(readdirSync(join(fc, 'objects')).length >= 1, `${edition} fast objects`);
        const got = new Set(readLlvm(fc, { suite: 'r', root: dir, cwd: dir, units: ['src/lib.rs'] } as never).flatMap((c) => [...(c.lines.get('src/lib.rs') ?? [])]));
        assert.deepEqual(Object.values(its).filter((l) => got.has(l)), Object.values(its), `${edition} fast whole`);
      }
    }
  }
});

test('cargo: the files the tests read, with their coverage: each test\'s alone, a binary\'s whole, and with cargo test alone', { skip: (!hasCargo || process.platform !== 'linux') && 'no cargo' }, async () => {
  const dir = workspace({
    'Cargo.toml': '[package]\nname = "alpha"\nversion = "0.1.0"\nedition = "2021"\n',
    'data/a.txt': 'a',
    'data/b.txt': 'b',
    'src/lib.rs': [
      'pub fn one() -> i32 { 1 }',
      '#[cfg(test)]',
      'mod tests {',
      '    #[test]',
      '    fn reads_a() { assert_eq!(std::fs::read_to_string("data/a.txt").unwrap(), "a"); }',
      '    #[test]',
      '    fn reads_b() { let mut s = String::new(); std::io::Read::read_to_string(&mut std::fs::File::open("data/b.txt").unwrap(), &mut s).unwrap(); assert_eq!(s, "b"); }',
      '    #[test]',
      '    fn writes() { std::fs::write(format!("data/w-{}.txt", std::process::id()), "x").unwrap(); assert_eq!(super::one(), 1); }',
      '}',
      '',
    ].join('\n'),
  });
  const readsOf = (cov: string) =>
    readLlvm(cov, { suite: 'r', root: dir, cwd: dir, units: ['src/lib.rs'] } as never)
      .map((c) => [c.name.join('::'), [...(c.reads ?? [])].filter((f) => !f.startsWith('target')).sort()])
      .sort();
  for (const perTest of [true, false]) {
    const a = cargoAdapter({ name: 'r', adapter: 'cargo', cwd: '.', coverage: { format: 'llvm', path: 'coverage', perTest } } as never);
    for (const k of [1, 2]) {
      const out = join(dir, `out-${perTest}-${k}`);
      const inv = a.invocation(dir, ['src/lib.rs'], k, out);
      const r = spawnSync(inv.argv[0], inv.argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env } });
      assert.equal(r.status, 0, r.stdout);
      const got = readsOf(join(out, 'coverage'));
      // each test the files it read (not those it wrote); the binary all of them
      if (perTest) assert.deepEqual(got, [['tests::reads_a', ['data/a.txt']], ['tests::reads_b', ['data/b.txt']], ['tests::writes', []]], `per test, k=${k}`);
      // each test alone in its process: when that started (src/cargo-each.mjs)
      if (perTest) {
        const cs = parseAll('libtest', r.stdout, 'r');
        assert.deepEqual(cs.map((c) => c.name.join('::')).sort(), ['tests::reads_a', 'tests::reads_b', 'tests::writes']);
        for (const c of cs) assert.ok(c.startedAt! > Date.now() - 600_000 && c.startedAt! <= Date.now(), `${c.name} ${c.startedAt}`);
      }
      else assert.deepEqual(got, [['', ['data/a.txt', 'data/b.txt']]], `whole, k=${k}`);
    }
    if (perTest) continue;
    // selected tests: the binaries run from here (as in a batch with others)
    const out = join(dir, 'out-some');
    const inv = a.invocation(dir, ['src/lib.rs'], 2, out, undefined, [{ file: 'src/lib.rs', name: ['tests', 'reads_a'] }, { file: 'src/lib.rs', name: ['tests', 'writes'] }]);
    const r = spawnSync(inv.argv[0], inv.argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env } });
    assert.equal(r.status, 0, r.stdout);
    assert.deepEqual(readsOf(join(out, 'coverage')), [['', ['data/a.txt']]], 'some');
    // cargo test alone (fast): src/cargo-exit.c through cargo's environment
    const f = await viaFast(a, dir, ['src/lib.rs'], 2);
    assert.ok(f, 'fast with coverage');
    assert.equal(f.r.status, 0, f.text);
    assert.deepEqual(readsOf(join(f.out, 'coverage')), [['', ['data/a.txt', 'data/b.txt']]], 'fast');
  }
});

test('cargo: the pieces of a line by LLVM\'s regions: the branch the failing test takes is the cause', { skip: (!hasCargo || process.platform !== 'linux') && 'no cargo' }, () => {
  const LIB = [
    '/// 日本: a line before, not ASCII',
    'pub fn pick(c: bool) -> i32 { let s = "日本"; if c { s.len() as i32 } else { 3 } }',
    '#[cfg(test)]',
    'mod tests {',
    '    #[test]',
    '    fn takes_then() { assert_eq!(super::pick(true), 6); }',
    '    #[test]',
    '    fn takes_else() { assert_eq!(super::pick(false), 2); }',
    '}',
    '',
  ].join('\n');
  const dir = workspace({ 'Cargo.toml': pkg('alpha'), 'src/lib.rs': LIB });
  const a = cargoAdapter({ name: 'r', adapter: 'cargo', cwd: '.', coverage: { format: 'llvm', path: 'coverage', perTest: true } } as never);
  const out = join(dir, 'out');
  const inv = a.invocation(dir, ['src/lib.rs'], 1, out);
  const r = spawnSync(inv.argv[0], inv.argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env } });
  assert.notEqual(r.status, 0, r.stdout);
  const covs = readLlvm(join(out, 'coverage'), { suite: 'r', root: dir, cwd: dir, units: ['src/lib.rs'], pieces: true } as never);
  const line = LIB.split('\n')[1];
  const lineAt = LIB.indexOf(line);
  // each test's pieces of pick's line: the then arm ran in one, the else arm in the other (by characters, not bytes)
  const ran = (name: string) => {
    const c = covs.find((x) => x.name.join('::') === `tests::${name}`)!;
    const ps = (c.pieces?.get('src/lib.rs') ?? []).filter(([at]) => at >= lineAt && at < lineAt + line.length);
    return { c, on: ps.filter(([, on]) => on).map(([at]) => line.slice(at - lineAt, at - lineAt + 6)) };
  };
  const then = ran('takes_then');
  const other = ran('takes_else');
  assert.ok(then.on.includes('s.len('), then.on.join(' | '));
  assert.ok(!then.on.includes('3 } }'), then.on.join(' | '));
  assert.ok(other.on.includes('3 } }'), other.on.join(' | '));
  assert.ok(!other.on.includes('s.len('), other.on.join(' | '));
  // cause lines: the else arm, the failing test's own
  const text = (f: string) => (f === 'src/lib.rs' ? LIB : undefined);
  // (pick's line alone: the tests' own lines are each its own)
  const lib = () => new Map([['src/lib.rs', new Set([2])]]);
  const all = [
    { ok: false, keys: lineKeysOf(lib(), text, other.c.pieces) },
    { ok: true, keys: lineKeysOf(lib(), text, then.c.pieces) },
  ];
  const keys = new Map(all.flatMap((x) => x.keys).map((k) => [keyId(k), k]));
  const c = causesOf(all.map((x) => ({ ok: x.ok, keys: x.keys.map(keyId) })), keys);
  assert.deepEqual(c.lines.slice(0, 1).map((l) => keyText(l).slice(keyText(l).indexOf('▸'), keyText(l).indexOf('▸') + 6)), ['▸3 } }']);
});

test('cargo: a library and a binary of one package, the tests of each by its unit', { skip: !hasCargo && 'no cargo' }, () => {
  const dir = workspace({
    'Cargo.toml': pkg('echo'),
    'src/lib.rs': '#[test]\nfn t() {}\n#[test]\nfn u() {}\n',
    'src/main.rs': 'fn main() {}\n#[test]\nfn t() { assert!(false) }\n',
  });
  const a = cargoAdapter();
  const units = ['src/lib.rs', 'src/main.rs'];
  for (const each of [[], ['--each']]) {
    const runIt = (tests: { file: string; name: string[] }[]) => {
      const inv = a.invocation(dir, units, 1, join(dir, 'out'), undefined, tests);
      const argv = [...inv.argv.slice(0, 3), ...each, ...inv.argv.slice(3)];
      const r = spawnSync(argv[0], argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env } });
      return a.cases!(dir, '', r.stdout, 'r').map((c) => `${c.file} ${c.name.join('::')} ${c.status}`);
    };
    // (their binaries' names are echo-HASH both, their targets' echo: the Running line's source says whose)
    assert.deepEqual(runIt([]), ['src/lib.rs t passed', 'src/lib.rs u passed', 'src/main.rs t failed'], `${each}`);
    assert.deepEqual(runIt([{ file: 'src/main.rs', name: ['t'] }]), ['src/main.rs t failed'], `${each}`);
    assert.deepEqual(runIt([{ file: 'src/lib.rs', name: ['t'] }, { file: 'src/lib.rs', name: ['u'] }]), ['src/lib.rs t passed', 'src/lib.rs u passed'], `${each}`);
  }
});

test('cargo: one package whole, each binary as cargo hands it over; one that ends early, with sh and without', { skip: !hasCargo && 'no cargo' }, async () => {
  const dir = workspace({
    'Cargo.toml': pkg('alpha', '\n[[test]]\nname = "check"\nharness = false\n'),
    'src/lib.rs': '#[test]\nfn fine() {}\n',
    'tests/exits.rs': '#[test]\nfn a() {}\n#[test]\nfn quits() { print!("bye"); std::process::exit(3) }\n#[test]\nfn z() {}\n',
    'tests/check.rs': 'fn main() { std::process::exit(4) }\n',
  });
  const a = cargoAdapter();
  const units = ['src/lib.rs', 'tests/check.rs', 'tests/exits.rs'];
  for (const runner of ['sh', 'node']) {
    const inv = a.invocation(dir, units, 1, join(dir, 'out'));
    const r = spawnSync(inv.argv[0], inv.argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env, PROCTOR_CARGO_RUNNER: runner } });
    assert.equal(r.status, 101, r.stdout);
    const cases = a.cases!(dir, '', r.stdout, 'r').map((c) => `${c.file} ${c.name.join('::')} ${c.status}${c.status === 'skipped' ? `: ${c.message}` : ''}`);
    assert.deepEqual(cases, [
      'src/lib.rs fine passed',
      'tests/check.rs check failed',
      'tests/exits.rs a passed',
      'tests/exits.rs quits skipped: the test did not finish: the test binary exited with status 3',
      'tests/exits.rs z skipped: the test did not run: the test binary exited with status 3 during quits',
      'tests/exits.rs exits failed',
    ], runner);
    assert.match(r.stdout, /the program exited with status 4/);
    // cargo's own words on a binary that failed are not in its stream
    assert.doesNotMatch(r.stdout, /error: test failed|process didn't exit successfully|targets? failed/);
    // some of its targets: cargo test of those
    const some = a.invocation(dir, ['tests/check.rs', 'tests/exits.rs'], 1, join(dir, 'out'));
    const s = spawnSync(some.argv[0], some.argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...some.env, PROCTOR_CARGO_RUNNER: runner } });
    assert.deepEqual(a.cases!(dir, '', s.stdout, 'r').map((c) => `${c.file} ${c.name.join('::')} ${c.status}`), ['tests/check.rs check failed', 'tests/exits.rs a passed', 'tests/exits.rs quits skipped', 'tests/exits.rs z skipped', 'tests/exits.rs exits failed'], runner);
  }
  // cargo test alone (a harness of its own takes no --test-threads: RUST_TEST_THREADS), with
  // src/cargo-exit.c and without (the binary that ended found again: cargo hands it over to our
  // runner, which records it), K at a time too
  for (const [k, env] of [[1, {}], [1, { PROCTOR_CARGO_NO_EXIT: '1' }], [2, { PROCTOR_CARGO_NO_EXIT: '1' }]] as const) {
    const f = await viaFast(a, dir, units, k, env);
    assert.ok(f, `fast ${k} ${JSON.stringify(env)}`);
    assert.equal(f.r.status, 101, f.text);
    // (K at a time, a and z pass or not as the threads go)
    const either = (c: string) => k > 1 && /exits\.rs [az] /.test(c);
    assert.deepEqual(f.cases.filter((c) => !either(c)), [
      'src/lib.rs fine passed',
      'tests/check.rs check failed',
      'tests/exits.rs a passed',
      'tests/exits.rs quits skipped: the test did not finish: the test binary exited with status 3',
      'tests/exits.rs z skipped: the test did not run: the test binary exited with status 3 during quits',
      'tests/exits.rs exits failed',
    ].filter((c) => !either(c)), f.text);
    for (const c of f.cases.filter(either)) assert.match(c, /(?:passed|skipped: the test did not run or finish: the test binary exited with status 3 during quits)$/, f.text);
    assert.match(f.text, /the program exited with status 4/);
    assert.doesNotMatch(f.text, /error: test failed|process didn't exit successfully|targets? failed/);
    // the harness's own output is not read as libtest's, and it has its time
    assert.ok(f.streamed.every((c) => !c.includes('check.rs')), f.streamed.join('\n'));
    assert.ok(f.streamed.every((c) => f.cases.includes(c)), f.streamed.join('\n'));
  }
  // one binary's selected tests (a retry), and some units
  const sel = await viaFast(a, dir, ['tests/exits.rs'], 1, {}, [{ file: 'tests/exits.rs', name: ['a'] }, { file: 'tests/exits.rs', name: ['z'] }]);
  assert.ok(sel, 'fast with tests');
  assert.equal(sel.r.status, 0, sel.text);
  assert.deepEqual(sel.cases, ['tests/exits.rs a passed', 'tests/exits.rs z passed']);
  const some = await viaFast(a, dir, ['tests/check.rs', 'tests/exits.rs'], 1);
  assert.ok(some, 'fast, some units');
  assert.deepEqual(some.cases.map((c) => c.replace(/:.*/, '')), ['tests/check.rs check failed', 'tests/exits.rs a passed', 'tests/exits.rs quits skipped', 'tests/exits.rs z skipped', 'tests/exits.rs exits failed']);
});

test('cargo: --each writes the binaries in cargo\'s order, whichever ends first', { skip: !hasCargo && 'no cargo' }, () => {
  const dir = workspace({
    'Cargo.toml': pkg('ord'),
    'src/lib.rs': '#[test]\nfn slow() { std::thread::sleep(std::time::Duration::from_millis(400)) }\n',
    'tests/it.rs': '#[test]\nfn quick() {}\n',
  });
  const a = cargoAdapter();
  const inv = a.invocation(dir, ['src/lib.rs', 'tests/it.rs'], 2, join(dir, 'out'));
  const argv = [...inv.argv.slice(0, 3), '--each', ...inv.argv.slice(3)];
  const r = spawnSync(argv[0], argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env } });
  assert.equal(r.status, 0, r.stdout);
  assert.deepEqual([...r.stdout.matchAll(/Running (?:unittests )?(\S+)/g)].map((m) => m[1]), ['src/lib.rs', 'tests/it.rs', 'src/lib.rs'], r.stdout);
});

test('cargo: a workspace as cargo test builds it from here (its features), two tests/it.rs, the test that ended a binary by its thread', { skip: !hasCargo && 'no cargo' }, async () => {
  const f = 'assert_eq!(gamma::f_on(), std::env::var("WANT_F").unwrap() == "1")';
  const dir = workspace({
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n',
    // alpha turns on gamma's f: cargo test of the workspace builds gamma with it for beta too, of beta alone without
    'crates/a/Cargo.toml': pkg('alpha', '[dependencies]\ngamma = { path = "../c", features = ["f"] }\n'),
    'crates/a/src/lib.rs': '',
    'crates/a/tests/it.rs': '#[test]\nfn in_a() {}\n',
    'crates/a/tests/quits.rs': [
      '#[test]\nfn a() { std::thread::sleep(std::time::Duration::from_millis(300)) }',
      // it ends the binary once: run again, it passes
      '#[test]\nfn quits_once_and_for_all() {\n    let f = std::env::var("ONCE").unwrap();\n    if std::fs::metadata(&f).is_err() {\n        std::fs::write(&f, "").unwrap();\n        std::process::exit(3)\n    }\n}',
      '#[test]\nfn z() { std::thread::sleep(std::time::Duration::from_millis(300)) }\n',
    ].join('\n'),
    'crates/b/Cargo.toml': pkg('beta', '[dependencies]\ngamma = { path = "../c" }\n'),
    'crates/b/src/lib.rs': `/// \`\`\`\n/// ${f};\n/// \`\`\`\npub fn b() {}\n#[test]\nfn in_lib() { ${f} }\n`,
    'crates/b/tests/it.rs': `#[test]\nfn in_b() { ${f} }\n`,
    'crates/c/Cargo.toml': pkg('gamma', '[features]\nf = []\n'),
    'crates/c/src/lib.rs': 'pub fn f_on() -> bool { cfg!(feature = "f") }\n',
  });
  const a = cargoAdapter();
  const units = await a.discover(dir);
  assert.deepEqual(units, ['crates/a/src/lib.rs', 'crates/a/tests/it.rs', 'crates/a/tests/quits.rs', 'crates/b/src/lib.rs', 'crates/b/tests/it.rs', 'crates/c/src/lib.rs']);
  const go = (cwd: string, us: string[], extra: string[], env: Record<string, string>) => {
    const inv = a.invocation(cwd, us, 2, join(cwd, 'out'));
    const argv = [...inv.argv.slice(0, 3), ...extra, ...inv.argv.slice(3)];
    const r = spawnSync(argv[0], argv.slice(1), { cwd, encoding: 'utf8', env: { ...process.env, ...inv.env, ONCE: join(dir, `once-${Math.random()}`), ...env } });
    return { r, cases: a.cases!(cwd, '', r.stdout, 'r').map((c) => `${c.file} ${c.name.join('::')} ${c.status}${c.status === 'skipped' ? `: ${c.message}` : ''}`) };
  };
  const quits = [
    'crates/a/tests/quits.rs quits_once_and_for_all skipped: the test did not finish: the test binary exited with status 3',
    'crates/a/tests/quits.rs z skipped: the test did not run or finish: the test binary exited with status 3 during quits_once_and_for_all',
    'crates/a/tests/quits.rs quits failed',
  ];
  // all of them: one cargo test as cargo test runs it (sh and node); some: their binaries run from
  // here, the doc tests of beta alone (our rustdoc skips the others'); --each: each test alone
  for (const [what, us, extra, runner] of [
    ['all', units, [], 'sh'],
    ['all, node', units, [], 'node'],
    ['some', units.filter((u) => u !== 'crates/c/src/lib.rs'), [], 'sh'],
    ['some, node', units.filter((u) => u !== 'crates/c/src/lib.rs'), [], 'node'],
  ] as const) {
    const { r, cases } = go(dir, [...us], [...extra], { WANT_F: '1', PROCTOR_CARGO_RUNNER: runner });
    assert.equal(r.status, 101, `${what}: ${r.stdout}`);
    assert.deepEqual(cases.filter((c) => !c.includes('quits.rs')), [
      'crates/a/tests/it.rs in_a passed',
      'crates/b/src/lib.rs in_lib passed',
      'crates/b/tests/it.rs in_b passed',
      'crates/b/src/lib.rs crates/b/src/lib.rs - b (line 1) passed',
    ].filter((c) => what.startsWith('all') || !c.includes('crates/c')), `${what}: ${r.stdout}`);
    // a passed or did not run, as the threads went; the one that ended it, by its thread's name
    assert.deepEqual(cases.filter((c) => c.includes('quits.rs') && !c.includes(' a ')), quits, `${what}: ${r.stdout}`);
  }
  // cargo test alone (fast, where src/cargo-exit.c is): the stream named as it comes, the binary that
  // ended early after it, as above
  if (process.platform === 'linux') {
    const f = await viaFast(a, dir, units, 2, { WANT_F: '1', ONCE: join(dir, `once-${Math.random()}`) });
    assert.ok(f, 'fast');
    assert.equal(f.r.status, 101, f.text);
    assert.match(f.r.stdout, /Running unittests src\/lib.rs|Doc-tests beta/);
    assert.deepEqual(f.cases.filter((c) => !c.includes('quits.rs')), [
      'crates/a/tests/it.rs in_a passed',
      'crates/b/src/lib.rs in_lib passed',
      'crates/b/tests/it.rs in_b passed',
      'crates/b/src/lib.rs crates/b/src/lib.rs - b (line 1) passed',
    ], f.text);
    assert.deepEqual(f.cases.filter((c) => c.includes('quits.rs') && !c.includes(' a ')), quits, f.text);
    // what the stream said, named as at the end: the rest only at the end
    assert.deepEqual(f.streamed.filter((c) => !c.includes('quits.rs')), f.cases.filter((c) => !c.includes('quits.rs')));
    assert.ok(f.streamed.every((c) => f.cases.includes(c)), f.streamed.join('\n'));
    assert.doesNotMatch(f.text, /error: test failed|process didn't exit successfully|targets? failed/);
    // beta's library alone, its doc tests too: alpha and gamma build (beta's features), their
    // libraries' binaries end at once (src/cargo-exit.c; without it, our runner), their doc tests
    // are not run
    const lib = await viaFast(a, dir, ['crates/b/src/lib.rs'], 1, { WANT_F: '1' });
    assert.ok(lib, 'fast, a library with doc tests among some units');
    assert.equal(lib.r.status, 0, lib.text);
    assert.deepEqual(lib.cases, ['crates/b/src/lib.rs in_lib passed', 'crates/b/src/lib.rs crates/b/src/lib.rs - b (line 1) passed'], lib.text);
    assert.deepEqual([...lib.text.matchAll(/Running (?:unittests )?(\S+)/g)].map((m) => m[1]), ['crates/b/src/lib.rs', 'crates/b/src/lib.rs'], lib.text);
    assert.deepEqual(lib.streamed, lib.cases);
    const nx = await viaFast(a, dir, ['crates/b/src/lib.rs'], 1, { WANT_F: '1', PROCTOR_CARGO_NO_EXIT: '1' });
    assert.ok(nx, 'fast without src/cargo-exit.c: through our runner');
    assert.equal(nx.r.status, 0, nx.text);
    assert.deepEqual(nx.cases, lib.cases, nx.text);
    assert.deepEqual(nx.streamed, nx.cases);
  }
  // beta alone, without sh too: its doc tests as cargo test builds them (gamma with f)
  for (const runner of ['sh', 'node']) {
    const { r, cases } = go(dir, ['crates/b/src/lib.rs'], [], { WANT_F: '1', PROCTOR_CARGO_RUNNER: runner });
    assert.equal(r.status, 0, `${runner}: ${r.stdout}`);
    assert.deepEqual(cases, ['crates/b/src/lib.rs in_lib passed', 'crates/b/src/lib.rs crates/b/src/lib.rs - b (line 1) passed'], runner);
  }
  // from beta's directory: beta alone, gamma without f
  const b = join(dir, 'crates/b');
  const mine = await a.discover(b);
  assert.deepEqual(mine, ['src/lib.rs', 'tests/it.rs']);
  for (const extra of [[], ['--each']]) {
    const { r, cases } = go(b, mine, extra, { WANT_F: '0' });
    assert.equal(r.status, 0, r.stdout);
    // (rustdoc names a doc test by its file from the workspace's directory, as cargo hands it over)
    assert.deepEqual(cases, ['src/lib.rs in_lib passed', 'tests/it.rs in_b passed', 'src/lib.rs crates/b/src/lib.rs - b (line 1) passed']);
  }
  // a test file that comes: cargo metadata's copy no longer stands
  writeFileSync(join(b, 'tests/more.rs'), '#[test]\nfn more() {}\n');
  assert.deepEqual(await a.discover(b), ['src/lib.rs', 'tests/it.rs', 'tests/more.rs']);
  // a manifest written over at the same size and time: by its text
  const m = join(b, 'Cargo.toml');
  const was = readFileSync(m, 'utf8');
  writeFileSync(m, `${was}[lib]\ntest = true \n`);
  utimesSync(m, 1e9, 1e9);
  assert.deepEqual(await a.discover(b), ['src/lib.rs', 'tests/it.rs', 'tests/more.rs']);
  const t = statSync(m);
  writeFileSync(m, `${was}[lib]\ntest = false\n`);
  utimesSync(m, 1e9, 1e9);
  assert.deepEqual([statSync(m).size, statSync(m).mtimeMs], [t.size, t.mtimeMs]);
  assert.deepEqual(await a.discover(b), ['tests/it.rs', 'tests/more.rs']);
  writeFileSync(m, was);
});

test('cargo: without sh, some libraries\' doc tests among all as cargo test builds them: by their listed names (a directory with a space, include! by an absolute path, #[path] out of the directory), a package alone where it builds the same', { skip: !hasCargo && 'no cargo' }, () => {
  const f = 'assert_eq!(gamma::f_on(), std::env::var("WANT_F").unwrap() == "1")';
  const doc = (body: string, name: string) => `/// \`\`\`\n/// ${body};\n/// \`\`\`\npub fn ${name}() {}\n`;
  const dir = workspace({
    'Cargo.toml': '[workspace]\nmembers = ["crates/*", "my dir"]\nresolver = "2"\n',
    // alpha turns on gamma's f; its doc tests fail: they are not to run with the others'
    'crates/a/Cargo.toml': pkg('alpha', '[dependencies]\ngamma = { path = "../c", features = ["f"] }\n'),
    'crates/a/src/lib.rs': `${doc('panic!("alpha")', 'a')}#[path = "../../../shared/x.rs"]\npub mod x;\n`,
    'shared/x.rs': doc('panic!("shared")', 'x'),
    'crates/b/Cargo.toml': pkg('beta', '[dependencies]\ngamma = { path = "../c" }\n'),
    'crates/b/src/lib.rs': '',
    'crates/b/tests/it.rs': '#[test]\nfn in_b() {}\n',
    'gen/inc.rs': doc(f, 'inc'),
    'crates/c/Cargo.toml': pkg('gamma', '[features]\nf = []\n'),
    'crates/c/src/lib.rs': 'pub fn f_on() -> bool { cfg!(feature = "f") }\n',
    'crates/d/Cargo.toml': pkg('delta'),
    'crates/d/src/lib.rs': doc('assert!(true)', 'd'),
    'my dir/Cargo.toml': pkg('spaced', '[dependencies]\ngamma = { path = "../crates/c" }\n'),
    'my dir/src/lib.rs': doc(f, 's'),
  });
  // (rustdoc names a doc test of a file include! takes by its absolute path by that path)
  writeFileSync(join(dir, 'crates/b/src/lib.rs'), `${doc(f, 'b')}include!(${JSON.stringify(join(dir, 'gen/inc.rs'))});\n`);
  const a = cargoAdapter();
  const go = (us: string[], runner: string) => {
    const inv = a.invocation(dir, us, 2, join(dir, `out-${Math.random()}`));
    const r = spawnSync(inv.argv[0], inv.argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env, WANT_F: '1', PROCTOR_CARGO_RUNNER: runner } });
    return { r, cases: a.cases!(dir, '', r.stdout, 'r').map((c) => `${c.file} ${c.name.join('::')} ${c.status}`) };
  };
  for (const runner of ['sh', 'node']) {
    const b = go(['crates/b/src/lib.rs'], runner);
    assert.equal(b.r.status, 0, `${runner}: ${b.r.stdout}`);
    assert.deepEqual(b.cases.sort(), [`crates/b/src/lib.rs ${join(dir, 'gen/inc.rs')} - inc (line 1) passed`, 'crates/b/src/lib.rs crates/b/src/lib.rs - b (line 1) passed'], `${runner}: ${b.r.stdout}`);
    const s = go(['my dir/src/lib.rs'], runner);
    assert.equal(s.r.status, 0, `${runner}: ${s.r.stdout}`);
    assert.deepEqual(s.cases, ['my dir/src/lib.rs my dir/src/lib.rs - s (line 1) passed'], runner);
    // delta's doc tests by delta alone (it builds the same alone), beta's test among all
    const d = go(['crates/d/src/lib.rs', 'crates/b/tests/it.rs'], runner);
    assert.equal(d.r.status, 0, `${runner}: ${d.r.stdout}`);
    assert.deepEqual(d.cases, ['crates/b/tests/it.rs in_b passed', 'crates/d/src/lib.rs crates/d/src/lib.rs - d (line 1) passed'], `${runner}: ${d.r.stdout}`);
  }
});

/** cargo on PATH as it is, each of its command lines written to a file (log) */
function loggedCargo(log: string): string {
  const real = spawnSync('sh', ['-c', 'command -v cargo'], { encoding: 'utf8' }).stdout.trim();
  const bin = tempDir('proctor-bin-');
  writeFileSync(join(bin, 'cargo'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`);
  spawnSync('chmod', ['+x', join(bin, 'cargo')]);
  writeFileSync(log, '');
  return `${bin}:${process.env.PATH}`;
}

test('cargo fast: selected doc tests alone (our rustdoc), a binary whole by its own name, a test of another package\'s tests/it.rs ended at once by its root, without src/cargo-exit.c through our runner (one cargo test)', { skip: (!hasCargo || process.platform !== 'linux') && 'no cargo' }, async () => {
  const doc = (body: string, name: string) => `/// \`\`\`\n/// ${body};\n/// \`\`\`\npub fn ${name}() {}\n`;
  const dir = workspace({
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n',
    // alpha turns on gamma's f: cargo test builds every package (beta's tests/it.rs too, which panics)
    'crates/a/Cargo.toml': pkg('alpha', '[dependencies]\ngamma = { path = "../c", features = ["f"] }\n'),
    'crates/a/src/lib.rs': `${doc('assert!(true)', 'add')}${doc('assert!(true)', 'add_more')}${doc('assert!(true)', 'sub')}#[test]\nfn t1() {}\n#[test]\nfn t2() {}\n`,
    'crates/a/tests/it.rs': '#[test]\nfn in_a() {}\n',
    'crates/a/tests/quits.rs': '#[test]\nfn a() {}\n#[test]\nfn b_exits() { std::process::exit(3) }\n#[test]\nfn c() { std::thread::sleep(std::time::Duration::from_millis(200)) }\n',
    'crates/b/Cargo.toml': pkg('beta', '[dependencies]\ngamma = { path = "../c" }\n'),
    'crates/b/src/lib.rs': '',
    'crates/b/tests/it.rs': '#[test]\nfn in_b() { panic!("beta ran") }\n',
    'crates/c/Cargo.toml': pkg('gamma', '[features]\nf = []\n'),
    'crates/c/src/lib.rs': 'pub fn f_on() -> bool { cfg!(feature = "f") }\n',
  });
  const a = cargoAdapter();
  for (const env of [{}, { PROCTOR_CARGO_NO_EXIT: '1' }] as Record<string, string>[]) {
    const how = JSON.stringify(env);
    const it = await viaFast(a, dir, ['crates/a/tests/it.rs'], 1, env);
    assert.ok(it, `fast ${how}`);
    assert.equal(it.r.status, 0, it.text);
    assert.deepEqual(it.cases, ['crates/a/tests/it.rs in_a passed'], it.text);
    assert.doesNotMatch(it.r.stdout, /beta ran|in_b/);
    // a doc test and a test of the library, selected (a retry): those alone
    const sel = await viaFast(a, dir, ['crates/a/src/lib.rs'], 1, env, [
      { file: 'crates/a/src/lib.rs', name: ['crates/a/src/lib.rs - sub (line 9)'] },
      { file: 'crates/a/src/lib.rs', name: ['t2'] },
    ]);
    assert.ok(sel, `fast, selected ${how}`);
    assert.equal(sel.r.status, 0, sel.text);
    assert.deepEqual(sel.cases, ['crates/a/src/lib.rs t2 passed', 'crates/a/src/lib.rs crates/a/src/lib.rs - sub (line 9) passed'], sel.text);
    // doc tests alone: the library's binary does not run (add's skipped by "1)", the one part of its name not in add_more's)
    const docs = await viaFast(a, dir, ['crates/a/src/lib.rs'], 1, env, [{ file: 'crates/a/src/lib.rs', name: ['crates/a/src/lib.rs - add_more (line 5)'] }]);
    assert.ok(docs, `fast, doc tests ${how}`);
    assert.deepEqual(docs.cases, ['crates/a/src/lib.rs crates/a/src/lib.rs - add_more (line 5) passed'], docs.text);
    assert.doesNotMatch(docs.r.stdout, /Running unittests/);
    // the binary's own name: the binary whole, which says when it passes (no doc tests)
    const whole = await viaFast(a, dir, ['crates/a/src/lib.rs'], 1, env, [{ file: 'crates/a/src/lib.rs', name: ['alpha'] }]);
    assert.ok(whole, `fast, whole ${how}`);
    assert.deepEqual(whole.cases, ['crates/a/src/lib.rs t1 passed', 'crates/a/src/lib.rs t2 passed', 'crates/a/src/lib.rs alpha passed'], whole.text);
  }
  // without src/cargo-exit.c the binary that ended is found from what our runner recorded: one cargo test
  const log = join(dir, 'cargo.log');
  const PATH = loggedCargo(log);
  const q = await viaFast(a, dir, ['crates/a/tests/quits.rs'], 2, { PROCTOR_CARGO_NO_EXIT: '1', PATH });
  assert.ok(q, 'fast, no cargo-exit.c');
  assert.equal(q.r.status, 101, q.text);
  assert.ok(q.cases.includes('crates/a/tests/quits.rs b_exits skipped: the test did not finish: the test binary exited with status 3'), q.text);
  assert.ok(q.cases.includes('crates/a/tests/quits.rs quits failed'), q.text);
  const calls = readFileSync(log, 'utf8').trim().split('\n').filter((l) => l.startsWith('test '));
  assert.equal(calls.length, 1, calls.join('\n'));
});

test('cargo: without sh, a library\'s doc tests among all by the others\' directories (--skip), no listing, where no name can hold another\'s', { skip: !hasCargo && 'no cargo' }, () => {
  const doc = (body: string, name: string) => `/// \`\`\`\n/// ${body};\n/// \`\`\`\npub fn ${name}() {}\n`;
  const dir = workspace({
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n',
    'crates/a/Cargo.toml': pkg('alpha', '[dependencies]\ngamma = { path = "../c", features = ["f"] }\n'),
    'crates/a/src/lib.rs': `${doc('panic!("alpha")', 'a')}pub mod m;\n`,
    'crates/a/src/m.rs': doc('panic!("alpha m")', 'm'),
    'crates/b/Cargo.toml': pkg('beta', '[dependencies]\ngamma = { path = "../c" }\n'),
    'crates/b/src/lib.rs': doc('assert!(gamma::f_on())', 'b'),
    'crates/c/Cargo.toml': pkg('gamma', '[features]\nf = []\n'),
    'crates/c/src/lib.rs': 'pub fn f_on() -> bool { cfg!(feature = "f") }\n',
  });
  const a = cargoAdapter();
  const log = join(dir, 'cargo.log');
  const PATH = loggedCargo(log);
  const inv = a.invocation(dir, ['crates/b/src/lib.rs'], 1, join(dir, 'out'));
  const r = spawnSync(inv.argv[0], inv.argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env, PATH, PROCTOR_CARGO_RUNNER: 'node' } });
  assert.equal(r.status, 0, r.stdout);
  assert.deepEqual(a.cases!(dir, '', r.stdout, 'r').map(shown), ['crates/b/src/lib.rs crates/b/src/lib.rs - b (line 1) passed'], r.stdout);
  const calls = readFileSync(log, 'utf8').trim().split('\n').filter((l) => l.includes('--doc'));
  assert.equal(calls.length, 1, calls.join('\n'));
  assert.match(calls[0], /--skip crates\/a\/ --skip crates\/c\//);
});

test('cargo: src/cargo-exit.c names the threads past 16384 (the table grows)', { skip: (process.platform !== 'linux' || spawnSync('cc', ['--version']).status !== 0) && 'no cc' }, () => {
  const dir = tempDir('proctor-exit-');
  const so = join(dir, 'exit.so');
  assert.equal(spawnSync('cc', ['-shared', '-fPIC', '-O2', '-o', so, join(import.meta.dirname, '../src/cargo-exit.c')]).status, 0);
  writeFileSync(
    join(dir, 'p.c'),
    [
      '#define _GNU_SOURCE',
      '#include <pthread.h>',
      '#include <stdio.h>',
      '#include <stdlib.h>',
      'static void *one(void *p) { char n[16]; snprintf(n, sizeof n, "t%ld", (long)p); pthread_setname_np(pthread_self(), n); if ((long)p == 20000) exit(3); return 0; }',
      'int main(void) { for (long i = 0; i <= 20000; i++) { pthread_t t; if (pthread_create(&t, 0, one, (void *)i)) return 1; pthread_join(t, 0); } return 0; }',
    ].join('\n'),
  );
  const exe = join(dir, 'p');
  assert.equal(spawnSync('cc', ['-O2', '-o', exe, join(dir, 'p.c'), '-lpthread']).status, 0);
  const said = join(dir, 'said');
  const r = spawnSync(exe, [], { env: { ...process.env, LD_PRELOAD: so, PROCTOR_CARGO_EXIT_EXE: exe, PROCTOR_CARGO_EXIT_FILE: said } });
  assert.equal(r.status, 3);
  const lines = readFileSync(said, 'utf8').split('\n');
  assert.deepEqual(lines.slice(0, 3), ['20000', 't20000', 't20000']);
  // then each number's first name
  assert.equal(lines.length, 3 + 20001);
  assert.deepEqual([lines[3], lines[3 + 16384], lines[3 + 20000]], ['t0', 't16384', 't20000']);
});

test('cargo: llvm-profdata of the toolchain that builds in the directory (its LLVM wrote the profiles), not the first toolchain rustup has', () => {
  const dir = tempDir('proctor-llvm-tool-');
  const root = join(dir, 'sysroot');
  mkdirSync(join(root, 'lib/rustlib/x86_64-unknown-linux-gnu/bin'), { recursive: true });
  writeFileSync(join(root, 'lib/rustlib/x86_64-unknown-linux-gnu/bin/llvm-profdata'), '');
  const rustc = join(dir, 'rustc');
  writeFileSync(rustc, `#!/bin/sh\n[ "$1 $2" = "--print sysroot" ] && echo '${root}'\n`, { mode: 0o755 });
  const was = process.env.RUSTC;
  process.env.RUSTC = rustc;
  try {
    assert.equal(llvmTool('llvm-profdata', dir), join(root, 'lib/rustlib/x86_64-unknown-linux-gnu/bin/llvm-profdata'));
  } finally {
    if (was === undefined) delete process.env.RUSTC;
    else process.env.RUSTC = was;
  }
});
