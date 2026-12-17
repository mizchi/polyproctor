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
  const dir = mkdtempSync(join(tmpdir(), 'proctor-node-each-'));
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
    "test('two subs', async (t) => { one(); await t.test('s1', () => { two(); }); await t.test('s2', () => { three(); }); });",
    'for (const i of [1, 2]) test(`made ${i}`, () => {});',
    '',
  ].join('\n'));
  // tests that run at once: their takes are not theirs alone
  writeFileSync(join(dir, 'b.test.mjs'), [
    "import { describe, it } from 'node:test';",
    "import { one, two } from './src/lib.mjs';",
    'const wait = (ms) => new Promise((r) => setTimeout(r, ms));',
    "describe('at once', { concurrency: true }, () => {",
    "  it('slow', async () => { await wait(30); one(); });",
    "  it('fast', async () => { await wait(5); two(); });",
    '});',
    '',
  ].join('\n'));
  return dir;
}

const run = (dir: string, args: string[] = [], files = ['a.test.mjs']) => spawnSync(process.execPath, [each, '--concurrency', '3', '--coverage', 'cov', ...args, '--', ...files], { cwd: dir, encoding: 'utf8' });
const names = (xs: { name: string[] }[]) => xs.map((x) => x.name.join(' > ')).sort();

test('node-each: a process per file, one TAP stream, coverage under the case it ran', () => {
  const dir = project();
  const r = run(dir);
  assert.equal(r.status, 1, 'a failing test fails the run');
  const cases = parseAll('tap', r.stdout, 'unit');
  assert.deepEqual(names(cases), ['group > deeper > inner b', 'group > inner a', 'made 1', 'made 2', 'top one', 'two subs > s1', 'two subs > s2', 'with sub > sub 1']);
  assert.equal(cases.find((c) => c.name.at(-1) === 'inner b')?.status, 'failed');
  assert.match(r.stdout, /^1\.\.\d+\n$/m);
  const cov = readV8(join(dir, 'cov'), { suite: 'unit', root: dir, include: ['src/**'], units: ['a.test.mjs'] });
  // each case, the computed titles and the subtests too
  assert.deepEqual(names(cov), names(cases));
  const lines = (n: string) => [...(cov.find((c) => c.name.join(' > ') === n)?.lines.get('src/lib.mjs') ?? [])].sort((x, y) => x - y);
  assert.deepEqual(lines('top one'), [1, 2]);
  assert.deepEqual(lines('group > inner a'), [4, 5]);
  assert.deepEqual(lines('with sub > sub 1'), [7, 8]);
  assert.deepEqual(lines('made 1'), []);
  // a subtest: what it ran, and what its parent ran itself
  assert.deepEqual(lines('two subs > s1'), [1, 2, 4, 5]);
  assert.deepEqual(lines('two subs > s2'), [1, 2, 7, 8]);
  assert.ok(cov.every((c) => c.unit === 'a.test.mjs'));
});

test('node-each: --grep runs the tests it matches', () => {
  const dir = project();
  const r = run(dir, ['--grep', 'top one|group deeper inner b|made 2']);
  const cases = parseAll('tap', r.stdout, 'unit');
  assert.deepEqual(names(cases), ['group > deeper > inner b', 'made 2', 'top one']);
  const cov = readV8(join(dir, 'cov'), { suite: 'unit', root: dir, include: ['src/**'], units: ['a.test.mjs'] });
  assert.deepEqual(names(cov), ['group > deeper > inner b', 'made 2', 'top one']);
});

test("node-each: --grep of a subtest under a test() runs its parent again (node runs no subtest of a parent it filtered out), with the parent's subtests", () => {
  const dir = project();
  const r = run(dir, ['--grep', 'two subs s1|group inner a|with sub sub 1']);
  const cases = parseAll('tap', r.stdout, 'unit');
  // the describe's member on its own; the test()s' subtests with their parents, all of their subtests
  assert.deepEqual(names(cases), ['group > inner a', 'two subs > s1', 'two subs > s2', 'with sub > sub 1']);
  const cov = readV8(join(dir, 'cov'), { suite: 'unit', root: dir, include: ['src/**'], units: ['a.test.mjs'] });
  assert.deepEqual(names(cov), names(cases));
  assert.deepEqual([...(cov.find((c) => c.name.join(' > ') === 'two subs > s1')?.lines.get('src/lib.mjs') ?? [])].sort((x, y) => x - y), [1, 2, 4, 5]);
  // a name none of whose words name a parent in the file (gone): no second process
  const gone = run(dir, ['--grep', 'gone away now']);
  assert.deepEqual(parseAll('tap', gone.stdout, 'unit'), []);
});

test("node-each: a file whose tests ran at once gets the file's coverage; the others theirs", () => {
  const dir = project();
  const r = run(dir, [], ['a.test.mjs', 'b.test.mjs']);
  assert.deepEqual(names(parseAll('tap', r.stdout, 'unit')).filter((x) => x.startsWith('at once')), ['at once > fast', 'at once > slow']);
  const cov = readV8(join(dir, 'cov'), { suite: 'unit', root: dir, include: ['src/**'], units: ['a.test.mjs', 'b.test.mjs'] });
  const b = cov.filter((c) => c.unit === 'b.test.mjs');
  assert.deepEqual(names(b), ['']);
  assert.deepEqual([...(b[0].lines.get('src/lib.mjs') ?? [])].sort((x, y) => x - y), [1, 2, 4, 5]);
  assert.equal(cov.filter((c) => c.unit === 'a.test.mjs').length, 8);
});

test('node-each: the files each test reads through node:fs, those read on load for every test', () => {
  const dir = project();
  mkdirSync(join(dir, 'data'));
  writeFileSync(join(dir, 'data', 'books.json'), '[]\n');
  writeFileSync(join(dir, 'data', 'prices.json'), '{}\n');
  writeFileSync(join(dir, 'data', 'conf.json'), '{}\n');
  writeFileSync(join(dir, 'r.test.mjs'), [
    "import { test } from 'node:test';",
    "import fs, { readFileSync, writeFileSync } from 'node:fs';",
    "import { readFile } from 'node:fs/promises';",
    "readFileSync('data/conf.json', 'utf8');",
    "test('books', () => { readFileSync('data/books.json', 'utf8'); });",
    "test('prices', async () => { await readFile(new URL('./data/prices.json', import.meta.url)); fs.openSync('data/books.json', 'r'); });",
    "test('writes', () => { writeFileSync('data/out.json', '1'); fs.openSync('data/out2.json', 'w'); });",
    '',
  ].join('\n'));
  const r = run(dir, [], ['r.test.mjs']);
  assert.equal(r.status, 0, r.stdout);
  const cov = readV8(join(dir, 'cov'), { suite: 'unit', root: dir, include: ['src/**'], units: ['r.test.mjs'] });
  const reads = (n: string) => [...(cov.find((c) => c.name.join(' > ') === n)?.reads ?? [])].filter((f) => f.startsWith('data/')).sort();
  assert.deepEqual(reads('books'), ['data/books.json', 'data/conf.json']);
  assert.deepEqual(reads('prices'), ['data/books.json', 'data/conf.json', 'data/prices.json']);
  // a file opened for writing is no input
  assert.deepEqual(reads('writes'), ['data/conf.json']);
});

test('node-each: a TS file node transformed (--experimental-transform-types), by the maps the hook writes', { skip: !process.allowedNodeEnvironmentFlags.has('--experimental-transform-types') }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'proctor-node-each-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'lib.ts'), [
    'export enum Size {', // 1
    '  S,', // 2
    '  L,', // 3
    '}',
    'export class Box {', // 5
    '  constructor(private readonly w: number) {}', // 6
    '  area(): number {', // 7
    '    return this.w * this.w;', // 8
    '  }',
    '}',
    'export function label(n: number): string {', // 11
    '  if (n > 100) {', // 12
    "    return 'big';", // 13
    '  }',
    '  return Size[Size.S];', // 15
    '}',
    '',
  ].join('\n'));
  writeFileSync(join(dir, 't.test.ts'), [
    "import { test } from 'node:test';",
    "import { Box, label } from './src/lib.ts';",
    "test('area', () => { new Box(2).area(); });",
    "test('big', () => { label(1000); });",
    "test('small', () => { label(1); });",
    '',
  ].join('\n'));
  const r = spawnSync(process.execPath, [each, '--coverage', 'cov', '--', 't.test.ts'], { cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '--experimental-transform-types --no-warnings' } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const cov = readV8(join(dir, 'cov'), { suite: 'unit', root: dir, include: ['src/**'], units: ['t.test.ts'] });
  const lines = (n: string) => [...(cov.find((c) => c.name.join(' > ') === n)?.lines.get('src/lib.ts') ?? [])].sort((x, y) => x - y);
  // the file's load (the enum, the class) for each, and what each ran
  assert.deepEqual(lines('area'), [1, 2, 3, 5, 6, 7, 8]);
  assert.deepEqual(lines('big'), [1, 2, 3, 5, 11, 12, 13]);
  assert.deepEqual(lines('small'), [1, 2, 3, 5, 11, 12, 15]);
});

test('node-test-reporter: when each test started (started_at), from its own process when the files run in processes, else as it is dequeued', () => {
  const reporter = fileURLToPath(new URL('../src/node-test-reporter.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'proctor-node-started-'));
  const sleeps = (name: string, ms: number[]) => [
    "import { test } from 'node:test';",
    'const wait = (ms) => new Promise((r) => setTimeout(r, ms));',
    ...ms.map((m, i) => `test('${name}${i + 1}', async () => { await wait(${m}); });`),
    '',
  ].join('\n');
  writeFileSync(join(dir, 'a.test.mjs'), sleeps('a', [300, 300]));
  writeFileSync(join(dir, 'b.test.mjs'), `${sleeps('b', [200])}test('b2', async (t) => { await new Promise((r) => setTimeout(r, 100)); await t.test('b2s', () => {}); });\n`);
  // a test's own child process: the flags it is given are the test's, without the reporter's hook
  writeFileSync(join(dir, 'c.test.mjs'), [
    "import { test } from 'node:test';",
    "import { execFileSync } from 'node:child_process';",
    "const flags = process.execArgv.filter((x) => !/^--(experimental-)?test/.test(x));",
    "test('child', () => { const o = execFileSync(process.execPath, [...flags, '-p', 'process.execArgv.join(\" \")'], { encoding: 'utf8' }); if (o.includes('node-test-started')) throw new Error(o); });",
    '',
  ].join('\n'));
  for (const isolation of [[], ['--experimental-test-isolation=none']]) {
    const t0 = Date.now();
    // (not as a child of this test's runner: that one writes its events for its parent)
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));
    const r = spawnSync(process.execPath, ['--test', ...isolation, `--test-reporter=${reporter}`, '--test-concurrency=3', 'a.test.mjs', 'b.test.mjs', 'c.test.mjs'], { cwd: dir, encoding: 'utf8', env });
    const t1 = Date.now();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(!r.stdout.includes('proctor:started_at'), r.stdout);
    const cs = parseAll('tap', r.stdout, 'unit');
    const at = Object.fromEntries(cs.map((c) => [c.name.join(' > '), c.startedAt]));
    // (b2 is the group of its subtest, not a case)
    assert.deepEqual(Object.keys(at).sort(), ['a1', 'a2', 'b1', 'b2 > b2s', 'child']);
    for (const [n, s] of Object.entries(at)) assert.ok(s !== undefined && s >= t0 && s <= t1, `${n} ${s} in [${t0}, ${t1}]`);
    // in a file, one after the other; b2's subtest after b1 and b2's own wait
    assert.ok(at.a2! - at.a1! >= 290, `${at.a2! - at.a1!}`);
    assert.ok(at['b2 > b2s']! - at.b1! >= 290, `${at['b2 > b2s']! - at.b1!}`);
    // files in processes of their own run side by side: b1 starts with a1, not after a's 600ms
    if (!isolation.length) assert.ok(Math.abs(at.b1! - at.a1!) < 200, `${at.b1! - at.a1!}`);
    else assert.ok(at.b1! - at.a1! >= 590, `${at.b1! - at.a1!}`);
  }
});
