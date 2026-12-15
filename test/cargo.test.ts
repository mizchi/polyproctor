import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { cargoAdapter } from '../src/adapters.ts';
import { readLlvm } from '../src/coverage.ts';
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

test('cargo: a package that does not build, and no test runs (as cargo test)', { skip: !hasCargo && 'no cargo' }, () => {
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
      assert.ok(runs.every((x) => x.includes('/deps/alpha-')), runs.join(' | '));
    }
  }
  // two cfg runners that match: cargo refuses them, and so does this
  writeFileSync(join(dir, '.cargo/config.toml'), "[target.'cfg(unix)']\nrunner = './run.sh'\n[target.'cfg(not(windows))']\nrunner = './run.sh'\n");
  const inv = a.invocation(dir, ['src/lib.rs'], 1, join(dir, 'out'));
  const r = spawnSync(inv.argv[0], inv.argv.slice(1), { cwd: dir, encoding: 'utf8', env: { ...process.env, ...inv.env } });
  assert.equal(r.status, 101);
  assert.match(r.stdout, /several matching instances of `target.'cfg\(..\)'.runner`/);
});

test('cargo: coverage per doc test, each in a profile of its own (edition 2021 and 2024), and whole', { skip: (!hasCargo || process.platform !== 'linux') && 'no cargo' }, () => {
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
      }
    }
  }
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

test('cargo: one package whole, each binary as cargo hands it over; one that ends early, with sh and without', { skip: !hasCargo && 'no cargo' }, () => {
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
});
