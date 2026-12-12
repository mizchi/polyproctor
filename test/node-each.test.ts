import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readV8 } from '../src/coverage.ts';
import { parseAll } from '../src/results.ts';

const each = fileURLToPath(new URL('../src/node-each.mjs', import.meta.url));

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'pts-node-each-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'lib.mjs'), ['export function one() {', '  return 1;', '}', 'export function two() {', '  return 2;', '}', 'export function three() {', '  return 3;', '}', ''].join('\n'));
  writeFileSync(join(dir, 'a.test.mjs'), [
    "import { test, describe, it } from 'node:test';",
    "import { one, two, three } from './src/lib.mjs';",
    "test('top one', () => { one(); });",
    "describe('group', () => {",
    "  it('inner a', () => { two(); });",
    "  describe('deeper', () => { it('inner b', () => { throw new Error('x'); }); });",
    '});',
    "test('with sub', async (t) => { await t.test('sub 1', () => { three(); }); });",
    'for (const i of [1, 2]) test(`made ${i}`, () => {});',
    '',
  ].join('\n'));
  return dir;
}

const run = (dir: string, ...args: string[]) => spawnSync(process.execPath, [each, '--concurrency', '3', '--coverage', 'cov', ...args, '--', 'a.test.mjs'], { cwd: dir, encoding: 'utf8' });
const names = (xs: { name: string[] }[]) => xs.map((x) => x.name.join(' > ')).sort();

test('node-each: a process per test, one TAP stream, coverage under the case it ran', () => {
  const dir = project();
  const r = run(dir);
  assert.equal(r.status, 1, 'a failing test fails the run');
  const cases = parseAll('tap', r.stdout, 'unit');
  assert.deepEqual(names(cases), ['group > deeper > inner b', 'group > inner a', 'made 1', 'made 2', 'top one', 'with sub > sub 1']);
  assert.equal(cases.find((c) => c.name.at(-1) === 'inner b')?.status, 'failed');
  assert.match(r.stdout, /^1\.\.\d+\n$/m);
  const cov = readV8(join(dir, 'cov'), { suite: 'unit', root: dir, include: ['src/**'], units: ['a.test.mjs'] });
  // the describe written on one line is the test it holds; the computed titles share one process
  assert.deepEqual(names(cov), ['', 'group > deeper > inner b', 'group > inner a', 'top one', 'with sub > sub 1']);
  const lines = (n: string) => [...(cov.find((c) => c.name.join(' > ') === n)?.lines.get('src/lib.mjs') ?? [])].sort((x, y) => x - y);
  assert.deepEqual(lines('top one'), [1, 2]);
  assert.deepEqual(lines('group > inner a'), [4, 5]);
  assert.deepEqual(lines('with sub > sub 1'), [7, 8]);
  assert.deepEqual(lines(''), []);
  assert.ok(cov.every((c) => c.unit === 'a.test.mjs'));
});

test('node-each: --grep runs the tests it matches, those the source hides among them', () => {
  const dir = project();
  const r = run(dir, '--grep', 'top one|group deeper inner b');
  const cases = parseAll('tap', r.stdout, 'unit');
  assert.deepEqual(names(cases), ['group > deeper > inner b', 'top one']);
  const cov = readV8(join(dir, 'cov'), { suite: 'unit', root: dir, include: ['src/**'], units: ['a.test.mjs'] });
  assert.deepEqual(names(cov), ['group > deeper > inner b', 'top one']);
});
