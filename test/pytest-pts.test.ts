import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const src = fileURLToPath(new URL('../src', import.meta.url));
const python = spawnSync('python3', ['-c', 'import pytest, coverage']).status === 0;

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'pts-pytest-'));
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
  const r = spawnSync('python3', ['-m', 'pytest', '-p', 'no:cacheprovider', '-p', 'no:terminal', '-p', 'pytest_pts', 'test_lib.py'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: src, PTS_COVERAGE: file, ...(tracer ? { PTS_COVERAGE_TRACER: tracer } : {}) },
  });
  return { r, lcov: records(readFileSync(file, 'utf8'), dir) };
}

test('pytest_pts: sys.monitoring gives the records coverage.py gives, a record per test', { skip: !python && 'needs python3 with pytest and coverage' }, () => {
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
