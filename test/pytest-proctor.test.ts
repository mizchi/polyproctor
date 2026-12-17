import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseAll, unitsOf } from '../src/results.ts';

const src = fileURLToPath(new URL('../src', import.meta.url));
const python = spawnSync('python3', ['-c', 'import pytest, coverage']).status === 0;

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'proctor-pytest-'));
  mkdirSync(join(dir, 'pkg'));
  writeFileSync(join(dir, 'pkg', '__init__.py'), '');
  writeFileSync(join(dir, 'pkg', 'lib.py'), [
    'TABLE = {"a": 1}',
    '',
    'def one():',
    '    return 1',
    '',
    'def two(x):',
    '    if x:',
    '        return 2',
    '    return 0',
    '',
    'class Box:',
    '    def size(self):',
    '        return len(TABLE)',
    '',
  ].join('\n'));
  writeFileSync(join(dir, 'test_lib.py'), [
    'import pytest',
    'from pkg.lib import Box, one, two',
    '',
    '@pytest.fixture',
    'def box():',
    '    return Box()',
    '',
    'def test_one():',
    '    assert one() == 1',
    '',
    'def test_two_both_ways():',
    '    assert two(True) == 2',
    '    assert two(False) == 0',
    '',
    'class TestBox:',
    '    def test_size(self, box):',
    '        assert box.size() == 1',
    '',
    'def test_fails():',
    '    assert two(True) == 3',
    '',
  ].join('\n'));
  return dir;
}

/** LCOV text by test (TN), each record's file reduced to its base name */
function records(text: string, dir: string) {
  const out = new Map<string, string[]>();
  let tn = '';
  for (const line of text.split('\n')) {
    if (line.startsWith('TN:')) out.set((tn = line.slice(3)), []);
    else if (line) out.get(tn)!.push(line.replace(`SF:${dir}/`, 'SF:'));
  }
  return out;
}

function run(dir: string, tracer?: string) {
  const file = join(dir, `cov-${tracer ?? 'default'}.lcov`);
  const r = spawnSync('python3', ['-m', 'pytest', '-p', 'no:cacheprovider', '-p', 'no:terminal', '-p', 'pytest_proctor', 'test_lib.py'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: src, PROCTOR_COVERAGE: file, ...(tracer ? { PROCTOR_COVERAGE_TRACER: tracer } : {}) },
  });
  return { r, lcov: records(readFileSync(file, 'utf8'), dir) };
}

test('pytest_proctor: sys.monitoring gives the records coverage.py gives, a record per test', { skip: !python && 'needs python3 with pytest and coverage' }, () => {
  const dir = project();
  const mon = run(dir);
  const cov = run(dir, 'coverage.py');
  assert.equal(mon.r.status, 1, 'a failing test fails the run');
  assert.match(mon.r.stdout, /^not ok \d+ - test_fails/m);
  assert.deepEqual([...mon.lcov.keys()], ['test_lib.py::test_one', 'test_lib.py::test_two_both_ways', 'test_lib.py::TestBox::test_size', 'test_lib.py::test_fails']);
  assert.deepEqual(mon.lcov, cov.lcov);
  const hit = (t: string, f: string) => {
    const rs = mon.lcov.get(t)!;
    const at = rs.indexOf(`SF:${f}`);
    return rs.slice(at + 1, rs.indexOf('end_of_record', at)).filter((l) => l.endsWith(',1')).map((l) => Number(l.slice(3, l.indexOf(','))));
  };
  // what ran on import (TABLE, the class) for every test, but the def lines; a function's body only for its callers
  assert.deepEqual(hit('test_lib.py::test_one', 'pkg/lib.py'), [1, 4, 11]);
  assert.deepEqual(hit('test_lib.py::test_two_both_ways', 'pkg/lib.py'), [1, 7, 8, 9, 11]);
  assert.deepEqual(hit('test_lib.py::TestBox::test_size', 'pkg/lib.py'), [1, 11, 13]);
  // the fixture's body runs in the setup of the test that asks for it
  assert.ok(hit('test_lib.py::TestBox::test_size', 'test_lib.py').includes(6));
  assert.ok(!hit('test_lib.py::test_one', 'test_lib.py').includes(6));
});

test('pytest_proctor: the files each test opens for reading are its RD: lines, those opened on import every test\'s', { skip: !python && 'needs python3 with pytest and coverage' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'proctor-pytest-reads-'));
  mkdirSync(join(dir, 'data'));
  writeFileSync(join(dir, 'data', 'conf.json'), '{}\n');
  writeFileSync(join(dir, 'data', 'books.json'), '[]\n');
  writeFileSync(join(dir, 'test_reads.py'), [
    'import json, os, pathlib',
    'CONF = json.loads(open("data/conf.json").read())',
    '',
    'def test_books():',
    '    assert json.loads(pathlib.Path("data/books.json").read_text()) == []',
    '',
    'def test_writes(tmp_path):',
    '    open("data/out.json", "w").write("1")',
    '    os.close(os.open("data/out2.json", os.O_WRONLY | os.O_CREAT))',
    '',
    'def test_plain():',
    '    assert CONF == {}',
    '',
  ].join('\n'));
  const file = join(dir, 'cov.lcov');
  const r = spawnSync('python3', ['-m', 'pytest', '-p', 'no:cacheprovider', '-p', 'no:terminal', '-p', 'pytest_proctor', 'test_reads.py'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PYTHONPATH: src, PROCTOR_COVERAGE: file } });
  assert.equal(r.status, 0, r.stdout);
  const reads = new Map<string, string[]>();
  let tn = '';
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.startsWith('TN:')) reads.set((tn = line.slice(3)), []);
    else if (line.startsWith('RD:')) reads.get(tn)!.push(line.slice(3).replace(`${dir}/`, ''));
  }
  assert.deepEqual(Object.fromEntries(reads), {
    'test_reads.py::test_books': ['data/books.json', 'data/conf.json'],
    'test_reads.py::test_writes': ['data/conf.json'],
    'test_reads.py::test_plain': ['data/conf.json'],
  });
});

test('pytest_proctor: the files pytest collects; a file that fails to collect fails, and the session stops as pytest stops it; a parameter id with ::', { skip: !python && 'needs python3 with pytest and coverage' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'proctor-pytest-'));
  mkdirSync(join(dir, 'tests', 'sub'), { recursive: true });
  writeFileSync(join(dir, 'pytest.ini'), '[pytest]\ntestpaths = tests\npython_files = test_*.py *_check.py\n');
  writeFileSync(join(dir, 'tests', 'conftest.py'), 'collect_ignore = ["test_legacy.py"]\n');
  writeFileSync(join(dir, 'tests', 'test_a.py'), 'import pytest\n\n@pytest.mark.parametrize("x", [1, 2], ids=["one two", "a::b"])\ndef test_param(x):\n    assert x\n\nclass TestK:\n    class TestIn:\n        def test_deep(self):\n            pass\n');
  writeFileSync(join(dir, 'tests', 'sub', 'math_check.py'), 'def test_custom():\n    pass\n');
  writeFileSync(join(dir, 'tests', 'test_legacy.py'), 'def test_ignored():\n    assert False\n');
  writeFileSync(join(dir, 'tests', 'test_broken.py'), 'import not_a_module\n\ndef test_never():\n    pass\n');
  writeFileSync(join(dir, 'tests', 'test_skipped.py'), 'import pytest\npytest.importorskip("not_installed_anywhere")\n\ndef test_never():\n    pass\n');
  const env = { ...process.env, PYTHONPATH: src };
  const plugin = ['-p', 'no:cacheprovider', '-p', 'no:terminal', '-p', 'pytest_proctor'];
  const listed = spawnSync('python3', ['-m', 'pytest', '--collect-only', ...plugin, '--proctor-files'], { cwd: dir, encoding: 'utf8', env });
  // as pytest's configuration has them: python_files, collect_ignore; and the one that fails to collect
  assert.equal(listed.status, 0);
  const files = listed.stdout.trim().split('\n');
  assert.deepEqual(files, ['tests/sub/math_check.py', 'tests/test_a.py', 'tests/test_broken.py', 'tests/test_skipped.py']);
  const head = [
    ['tests/test_broken.py', ['tests/test_broken.py'], 'failed', "ModuleNotFoundError: No module named 'not_a_module'"],
    ['tests/test_skipped.py', ['tests/test_skipped.py'], 'skipped', "could not import 'not_installed_anywhere': No module named 'not_installed_anywhere'"],
  ];
  const names = [['tests/sub/math_check.py', ['test_custom']], ['tests/test_a.py', ['test_param[one two]']], ['tests/test_a.py', ['test_param[a::b]']], ['tests/test_a.py', ['TestK', 'TestIn', 'test_deep']]];
  // as pytest: an error during collection stops the session before its tests run (exit 2); they did not run
  const r = spawnSync('python3', ['-m', 'pytest', ...plugin, ...files], { cwd: dir, encoding: 'utf8', env });
  assert.equal(r.status, 2);
  const cases = parseAll('tap', r.stdout, 'p').map((c) => [c.file, c.name, c.status, c.message ?? '']);
  assert.deepEqual(cases, [...head, ...names.map(([f, n]) => [f, n, 'skipped', 'the test did not run: 1 error during collection'])]);
  // unless the configuration says to go on, as pytest's does
  const on = spawnSync('python3', ['-m', 'pytest', ...plugin, '--continue-on-collection-errors', ...files], { cwd: dir, encoding: 'utf8', env });
  assert.equal(on.status, 1);
  assert.deepEqual(parseAll('tap', on.stdout, 'p').map((c) => [c.file, c.name, c.status, c.message ?? '']), [...head, ...names.map(([f, n]) => [f, n, 'passed', ''])]);
});

test('pytest_proctor: what runs on import, and the files opened then, go to the tests that import the file; what pytest or a plugin imports to every test', { skip: !python && 'needs python3 with pytest and coverage' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'proctor-pytest-imports-'));
  mkdirSync(join(dir, 'pkg'));
  mkdirSync(join(dir, 'data'));
  writeFileSync(join(dir, 'data', 'a.json'), '1\n');
  writeFileSync(join(dir, 'pkg', '__init__.py'), '');
  writeFileSync(join(dir, 'pkg', 'a.py'), 'A = 1\n\ndef fa():\n    return A\n');
  writeFileSync(join(dir, 'pkg', 'b.py'), 'from pkg import c\n\nB = 2\n\ndef fb():\n    return c.C\n');
  writeFileSync(join(dir, 'pkg', 'c.py'), 'C = 3\n');
  writeFileSync(join(dir, 'pkg', 'd.py'), 'D = 4\n');
  writeFileSync(join(dir, 'pkg', 'e.py'), 'E = 5\n');
  writeFileSync(join(dir, 'pkg', 'plug.py'), 'import pkg.e\n');
  writeFileSync(join(dir, 'pkg', 'data.py'), 'X = open("data/a.json").read()\n');
  writeFileSync(join(dir, 'conftest.py'), 'import pkg.d\n');
  writeFileSync(join(dir, 'test_a.py'), 'import pkg.data\nfrom pkg.a import fa\n\ndef test_a():\n    assert fa() == 1\n');
  writeFileSync(join(dir, 'test_b.py'), 'from pkg.b import fb\n\ndef test_b():\n    assert fb() == 3\n');
  // imports a.py as it runs (it was loaded already, when test_a.py was)
  writeFileSync(join(dir, 'test_lazy.py'), 'def test_lazy():\n    import pkg.a\n    assert pkg.a.A == 1\n');
  writeFileSync(join(dir, 'test_none.py'), 'def test_none():\n    pass\n');
  // a process it starts may import anything: all that ran or was opened on import
  writeFileSync(join(dir, 'test_spawn.py'), 'import subprocess, sys\n\ndef test_spawn():\n    subprocess.run([sys.executable, "-c", "pass"], check=True)\n');
  const file = join(dir, 'cov.lcov');
  const r = spawnSync('python3', ['-m', 'pytest', '-p', 'no:cacheprovider', '-p', 'no:terminal', '-p', 'pytest_proctor', '-p', 'pkg.plug', 'test_a.py', 'test_b.py', 'test_lazy.py', 'test_none.py', 'test_spawn.py'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: `${src}:${dir}`, PROCTOR_COVERAGE: file },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lcov = records(readFileSync(file, 'utf8'), dir);
  // the files of pkg with a line run, and the files read, by test
  const of = (t: string) => {
    const rs = lcov.get(t)!;
    const out: string[] = [];
    for (let i = 0; i < rs.length; i++) {
      if (rs[i].startsWith('RD:')) out.push(rs[i].slice(3).replace(`${dir}/`, ''));
      if (!rs[i].startsWith('SF:pkg/')) continue;
      const end = rs.indexOf('end_of_record', i);
      if (rs.slice(i + 1, end).some((l) => l.endsWith(',1'))) out.push(rs[i].slice(3));
    }
    return out.sort();
  };
  assert.deepEqual(of('test_a.py::test_a'), ['data/a.json', 'pkg/a.py', 'pkg/d.py', 'pkg/data.py', 'pkg/e.py', 'pkg/plug.py']);
  assert.deepEqual(of('test_b.py::test_b'), ['pkg/b.py', 'pkg/c.py', 'pkg/d.py', 'pkg/e.py', 'pkg/plug.py']);
  assert.deepEqual(of('test_lazy.py::test_lazy'), ['pkg/a.py', 'pkg/d.py', 'pkg/e.py', 'pkg/plug.py']);
  assert.deepEqual(of('test_none.py::test_none'), ['pkg/d.py', 'pkg/e.py', 'pkg/plug.py']);
  assert.deepEqual(of('test_spawn.py::test_spawn'), ['data/a.json', 'pkg/a.py', 'pkg/b.py', 'pkg/c.py', 'pkg/d.py', 'pkg/data.py', 'pkg/e.py', 'pkg/plug.py']);
});

test('pytest_proctor: when each test began (started_at), so that a unit is timed from its own start', { skip: !python && 'needs python3 with pytest and coverage' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'proctor-pytest-'));
  writeFileSync(join(dir, 'test_a.py'), 'import time\n\ndef test_one():\n    time.sleep(0.2)\n\ndef test_two():\n    time.sleep(0.1)\n');
  writeFileSync(join(dir, 'test_b.py'), 'import time, pytest\n\n@pytest.fixture\ndef slow():\n    time.sleep(0.15)\n\ndef test_three(slow):\n    pass\n');
  const t0 = Date.now();
  const r = spawnSync('python3', ['-m', 'pytest', '-p', 'no:cacheprovider', '-p', 'no:terminal', '-p', 'pytest_proctor', 'test_a.py', 'test_b.py'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PYTHONPATH: src } });
  const t1 = Date.now();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const cases = parseAll('tap', r.stdout, 'p');
  assert.deepEqual(cases.map((c) => c.name[0]), ['test_one', 'test_two', 'test_three']);
  // each from its setup (the fixture's time is its own), in the order they ran, one after the other
  for (const c of cases) assert.ok(c.startedAt! >= t0 && c.startedAt! + c.ms! <= t1 + 5, `${c.name}: ${c.startedAt} ${c.ms} in ${t0}..${t1}`);
  for (let i = 1; i < cases.length; i++) assert.ok(cases[i].startedAt! >= cases[i - 1].startedAt! + cases[i - 1].ms! - 5, `${cases[i].name} after ${cases[i - 1].name}`);
  assert.ok(cases[2].ms! >= 150);
  // a unit's start is its first test's
  const units = unitsOf(cases);
  assert.deepEqual(units.map((u) => [u.path, u.startedAt]), [['test_a.py', cases[0].startedAt], ['test_b.py', cases[2].startedAt]]);
});
