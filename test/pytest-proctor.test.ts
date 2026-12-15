import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseAll } from '../src/results.ts';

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
