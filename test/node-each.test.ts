import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readV8 } from '../src/coverage.ts';
import { grepOf } from '../src/affected.ts';
import { parseAll } from '../src/results.ts';
import { tempDir } from './tmp.ts';

const each = fileURLToPath(new URL('../src/node-each.mjs', import.meta.url));

function project() {
  const dir = tempDir('proctor-node-each-');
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

test('node-each: a name with a backslash or a # is the same in its TAP case, its coverage and its --grep (§95)', () => {
  const dir = project();
  writeFileSync(join(dir, 'c.test.mjs'), [
    "import { test } from 'node:test';",
    "import { one, two } from './src/lib.mjs';",
    String.raw`test('blob <n>\\0 # one', () => { one(); });`,
    String.raw`test('parent \\ p', async (t) => { await t.test('child # \\x', () => { two(); }); });`,
    "test('plain', () => {});",
    '',
  ].join('\n'));
  const r = run(dir, [], ['c.test.mjs']);
  assert.equal(r.status, 0, r.stderr);
  const cases = parseAll('tap', r.stdout, 'unit');
  // (a backslash stayed doubled until §95: no record of the test had its case's name)
  assert.deepEqual(names(cases), ['blob <n>\\0 # one', 'parent \\ p > child # \\x', 'plain']);
  const cov = readV8(join(dir, 'cov'), { suite: 'unit', root: dir, include: ['src/**'], units: ['c.test.mjs'] });
  assert.deepEqual(names(cov), names(cases));
  // its --grep, as a retry or a selection writes it from the case, runs it
  const again = run(dir, ['--grep', grepOf([cases.find((c) => c.name[0].startsWith('blob'))!.name])], ['c.test.mjs']);
  assert.deepEqual(names(parseAll('tap', again.stdout, 'unit')), ['blob <n>\\0 # one']);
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

test('node-each: what the processes a test starts ran is the test\'s, with the env they inherit or an env of their own', () => {
  const dir = project();
  writeFileSync(join(dir, 'src', 'two.mjs'), "import { two } from './lib.mjs';\ntwo();\n");
  writeFileSync(join(dir, 'src', 'three.mjs'), "import { three } from './lib.mjs';\nthree();\n");
  writeFileSync(join(dir, 'c.test.mjs'), [
    "import assert from 'node:assert/strict';",
    "import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';",
    "import { promisify } from 'node:util';",
    "import { test } from 'node:test';",
    "import { one } from './src/lib.mjs';",
    "test('in process', () => { one(); });",
    "test('a child', () => { assert.equal(spawnSync(process.execPath, ['src/two.mjs']).status, 0); });",
    "test('an env of its own', () => { execFileSync(process.execPath, ['src/three.mjs'], { env: { PATH: process.env.PATH } }); });",
    "test('a child it waits for', async () => { await new Promise((r) => spawn(process.execPath, ['src/two.mjs'], { stdio: 'ignore' }).on('close', r)); });",
    // node's own promisified form ({ stdout, stderr }), through the env it is given
    "test('promisified', async () => { const { stdout } = await promisify(execFile)(process.execPath, ['src/three.mjs'], { env: {} }); assert.equal(stdout, ''); });",
    "test('none', () => {});",
    '',
  ].join('\n'));
  const r = run(dir, [], ['c.test.mjs']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const cov = readV8(join(dir, 'cov'), { suite: 'unit', root: dir, include: ['src/**'], units: ['c.test.mjs'] });
  const lines = (n: string, f = 'src/lib.mjs') => [...(cov.find((c) => c.name.join(' > ') === n)?.lines.get(f) ?? [])].sort((x, y) => x - y);
  assert.deepEqual(lines('in process'), [1, 2]);
  assert.deepEqual(lines('a child'), [4, 5]);
  assert.deepEqual(lines('a child', 'src/two.mjs'), [2]);
  assert.deepEqual(lines('an env of its own'), [7, 8]);
  assert.deepEqual(lines('a child it waits for'), [4, 5]);
  assert.deepEqual(lines('promisified'), [7, 8]);
  assert.deepEqual(lines('none'), []);
  // --no-children: the test's process alone
  const alone = spawnSync(process.execPath, [each, '--coverage', 'cov-alone', '--no-children', '--', 'c.test.mjs'], { cwd: dir, encoding: 'utf8' });
  assert.equal(alone.status, 0, alone.stdout + alone.stderr);
  const own = readV8(join(dir, 'cov-alone'), { suite: 'unit', root: dir, include: ['src/**'], units: ['c.test.mjs'] });
  assert.deepEqual([...(own.find((c) => c.name.join(' > ') === 'a child')?.lines.get('src/lib.mjs') ?? [])], []);
  assert.deepEqual([...(own.find((c) => c.name.join(' > ') === 'in process')?.lines.get('src/lib.mjs') ?? [])].sort((x, y) => x - y), [1, 2]);
});

test('node-each: what a process a test starts with a coverage directory of its own ran is the test\'s too, and stays in that directory (§96)', () => {
  const dir = project();
  writeFileSync(join(dir, 'src', 'two.mjs'), "import { two } from './lib.mjs';\ntwo();\n");
  writeFileSync(join(dir, 'src', 'three.mjs'), "import { three } from './lib.mjs';\nthree();\n");
  writeFileSync(join(dir, 'src', 'fails.mjs'), "import { one } from './lib.mjs';\none();\nprocess.exit(3);\n");
  // a process it starts (in the test's directory) that starts one with a directory of its own: that one's
  // stays there alone (only the test's own child_process is wrapped; src/node-reads-hook.cjs does not, §79)
  writeFileSync(join(dir, 'src', 'mid.mjs'), "import { spawnSync } from 'node:child_process';\nspawnSync(process.execPath, ['src/three.mjs'], { env: { ...process.env, NODE_V8_COVERAGE: 'own-mid' } });\n");
  writeFileSync(join(dir, 'c.test.mjs'), [
    "import assert from 'node:assert/strict';",
    "import { execFileSync, spawn, spawnSync } from 'node:child_process';",
    "import { readdirSync, rmSync } from 'node:fs';",
    "import { test } from 'node:test';",
    // the test reads its own and removes it: what was linked stays the test's
    "const own = (d) => { const n = readdirSync(d).filter((f) => f.startsWith('coverage-')).length; rmSync(d, { recursive: true }); return n; };",
    "test('its own, waited for', () => { spawnSync(process.execPath, ['src/two.mjs'], { env: { ...process.env, NODE_V8_COVERAGE: 'own-a' } }); assert.equal(own('own-a'), 1); });",
    "test('its own, as it ends', async () => { await new Promise((r) => spawn(process.execPath, ['src/three.mjs'], { env: { ...process.env, NODE_V8_COVERAGE: 'own-b' }, stdio: 'ignore' }).on('close', r)); assert.equal(own('own-b'), 1); });",
    "test('its own, one that fails', () => { assert.throws(() => execFileSync(process.execPath, ['src/fails.mjs'], { env: { ...process.env, NODE_V8_COVERAGE: 'own-c' } })); assert.equal(own('own-c'), 1); });",
    "test('one of a process it starts', () => { spawnSync(process.execPath, ['src/mid.mjs']); assert.equal(own('own-mid'), 1); });",
    "test('none', () => {});",
    '',
  ].join('\n'));
  const r = run(dir, [], ['c.test.mjs']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const cov = readV8(join(dir, 'cov'), { suite: 'unit', root: dir, include: ['src/**'], units: ['c.test.mjs'] });
  const lines = (n: string, f = 'src/lib.mjs') => [...(cov.find((c) => c.name.join(' > ') === n)?.lines.get(f) ?? [])].sort((x, y) => x - y);
  // until §96, none of these: node wrote them where node-each did not look
  assert.deepEqual(lines('its own, waited for'), [4, 5]);
  assert.deepEqual(lines('its own, as it ends'), [7, 8]);
  assert.deepEqual(lines('its own, one that fails'), [1, 2]);
  assert.deepEqual(lines('one of a process it starts'), []);
  assert.deepEqual(lines('one of a process it starts', 'src/mid.mjs'), [2]);
  assert.deepEqual(lines('none'), []);
});

test('node-each: the files the processes a test starts read are its reads: by the env they inherit or one of their own, theirs, their workers\', one killed', () => {
  const dir = project();
  mkdirSync(join(dir, 'data'));
  for (const f of ['a.json', 'b.txt', 'c.txt', 'd.txt', 'e.txt', 'f.txt', 'g.txt']) writeFileSync(join(dir, 'data', f), '{}\n');
  // by an ES import of node:fs, by a require, relative to the child's own cwd
  writeFileSync(join(dir, 'src', 'read.mjs'), "import { readFileSync } from 'node:fs';\nreadFileSync(process.argv[2]);\n");
  writeFileSync(join(dir, 'src', 'req.cjs'), "require('../data/a.json');\n");
  writeFileSync(join(dir, 'src', 'parent.mjs'), "import { spawnSync } from 'node:child_process';\nspawnSync(process.execPath, ['src/read.mjs', 'data/d.txt']);\n");
  writeFileSync(join(dir, 'src', 'wread.mjs'), "import { readFileSync } from 'node:fs';\nimport { workerData } from 'node:worker_threads';\nreadFileSync(workerData);\n");
  writeFileSync(join(dir, 'src', 'worker.mjs'), "import { Worker } from 'node:worker_threads';\nnew Worker(new URL('./wread.mjs', import.meta.url), { workerData: 'data/e.txt' });\n");
  writeFileSync(join(dir, 'src', 'hold.mjs'), "import { readFileSync } from 'node:fs';\nreadFileSync('data/f.txt');\nconsole.log('read');\nsetInterval(() => {}, 1000);\n");
  writeFileSync(join(dir, 'k.test.mjs'), [
    "import assert from 'node:assert/strict';",
    "import { execFileSync, spawn, spawnSync } from 'node:child_process';",
    "import { test } from 'node:test';",
    "test('a child', () => { assert.equal(spawnSync(process.execPath, ['src/read.mjs', 'data/b.txt']).status, 0); });",
    "test('an env of its own', () => { execFileSync(process.execPath, ['src/req.cjs'], { env: { PATH: process.env.PATH } }); });",
    "test('its NODE_OPTIONS', () => { execFileSync(process.execPath, ['src/read.mjs', 'data/g.txt'], { env: { ...process.env, NODE_OPTIONS: '--no-warnings' } }); });",
    "test('its cwd', () => { assert.equal(spawnSync(process.execPath, ['../src/read.mjs', 'c.txt'], { cwd: 'data' }).status, 0); });",
    "test('a grandchild', () => { assert.equal(spawnSync(process.execPath, ['src/parent.mjs']).status, 0); });",
    "test('a worker', () => { assert.equal(spawnSync(process.execPath, ['src/worker.mjs']).status, 0); });",
    "test('killed', async () => { const c = spawn(process.execPath, ['src/hold.mjs'], { stdio: ['ignore', 'pipe', 'inherit'] }); await new Promise((r) => c.stdout.once('data', r)); c.kill('SIGKILL'); await new Promise((r) => c.on('close', r)); });",
    "test('none', () => {});",
    '',
  ].join('\n'));
  const r = run(dir, [], ['k.test.mjs']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const readsIn = (d: string) => {
    const cov = readV8(join(dir, d), { suite: 'unit', root: dir, include: ['src/**'], units: ['k.test.mjs'] });
    return (n: string) => [...(cov.find((c) => c.name.join(' > ') === n)?.reads ?? [])].filter((f) => f.startsWith('data/')).sort();
  };
  const reads = readsIn('cov');
  assert.deepEqual(reads('a child'), ['data/b.txt']);
  assert.deepEqual(reads('an env of its own'), ['data/a.json']);
  assert.deepEqual(reads('its NODE_OPTIONS'), ['data/g.txt']);
  assert.deepEqual(reads('its cwd'), ['data/c.txt']);
  assert.deepEqual(reads('a grandchild'), ['data/d.txt']);
  assert.deepEqual(reads('a worker'), ['data/e.txt']);
  assert.deepEqual(reads('killed'), ['data/f.txt']);
  assert.deepEqual(reads('none'), []);
  // --no-children: the test's process alone
  const alone = spawnSync(process.execPath, [each, '--coverage', 'cov-alone', '--no-children', '--', 'k.test.mjs'], { cwd: dir, encoding: 'utf8' });
  assert.equal(alone.status, 0, alone.stdout + alone.stderr);
  assert.deepEqual(readsIn('cov-alone')('a child'), []);
});

test("node-each: its work directory is in the batch's temporary directory (PROCTOR_TMP), gone when it ends", () => {
  const dir = project();
  const tmp = tempDir('proctor-node-each-tmp-');
  writeFileSync(join(dir, 'w.test.mjs'), "import assert from 'node:assert/strict';\nimport { readdirSync } from 'node:fs';\nimport { test } from 'node:test';\ntest('sees it', () => { assert.ok(readdirSync(process.env.PROCTOR_TMP).some((f) => f.startsWith('proctor-node-each-'))); });\n");
  const r = spawnSync(process.execPath, [each, '--coverage', 'cov', '--', 'w.test.mjs'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PROCTOR_TMP: tmp } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(readdirSync(tmp), []);
});

test("node-each in a test node-each runs: the outer test has all the inner tests ran (each inner take reset V8's counts), the inner tests theirs", () => {
  const dir = project();
  mkdirSync(join(dir, 'data'));
  writeFileSync(join(dir, 'data', 'x.txt'), 'x\n');
  writeFileSync(join(dir, 'data', 'y.txt'), 'y\n');
  writeFileSync(join(dir, 'src', 'read.mjs'), "import { readFileSync } from 'node:fs';\nreadFileSync(process.argv[2]);\n");
  // the inner tests read, in their process and by a child
  writeFileSync(join(dir, 'inner.test.mjs'), "import { spawnSync } from 'node:child_process';\nimport { readFileSync } from 'node:fs';\nimport { test } from 'node:test';\nimport { one, two } from './src/lib.mjs';\ntest('i1', () => { one(); readFileSync('data/x.txt'); });\ntest('i2', () => { two(); spawnSync(process.execPath, ['src/read.mjs', 'data/y.txt']); });\n");
  writeFileSync(join(dir, 'outer.test.mjs'), [
    "import assert from 'node:assert/strict';",
    "import { spawnSync } from 'node:child_process';",
    "import { test } from 'node:test';",
    `test('nested', () => { assert.equal(spawnSync(process.execPath, [${JSON.stringify(each)}, '--coverage', 'cov-inner', '--', 'inner.test.mjs']).status, 0); });`,
    '',
  ].join('\n'));
  const r = run(dir, [], ['outer.test.mjs']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const outer = readV8(join(dir, 'cov'), { suite: 'unit', root: dir, include: ['src/**'], units: ['outer.test.mjs', 'inner.test.mjs'] });
  assert.deepEqual([...(outer.find((c) => c.name.join(' > ') === 'nested')?.lines.get('src/lib.mjs') ?? [])].sort((x, y) => x - y), [1, 2, 4, 5]);
  const inner = readV8(join(dir, 'cov-inner'), { suite: 'unit', root: dir, include: ['src/**'], units: ['inner.test.mjs'] });
  const lines = (n: string) => [...(inner.find((c) => c.name.join(' > ') === n)?.lines.get('src/lib.mjs') ?? [])].sort((x, y) => x - y);
  assert.deepEqual(lines('i1'), [1, 2]);
  assert.deepEqual(lines('i2'), [4, 5]);
  // and their reads
  const reads = (cs: typeof inner, n: string) => [...(cs.find((c) => c.name.join(' > ') === n)?.reads ?? [])].filter((f) => f.startsWith('data/')).sort();
  assert.deepEqual(reads(outer, 'nested'), ['data/x.txt', 'data/y.txt']);
  assert.deepEqual(reads(inner, 'i1'), ['data/x.txt']);
  assert.deepEqual(reads(inner, 'i2'), ['data/y.txt']);
});

test('node-each: a TS file node transformed (--experimental-transform-types), by the maps the hook writes', { skip: !process.allowedNodeEnvironmentFlags.has('--experimental-transform-types') }, () => {
  const dir = tempDir('proctor-node-each-');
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

test('node-each: a file that does not load fails as its file (node gives its failure no location in one process), §97', () => {
  const dir = tempDir('proctor-node-load-');
  writeFileSync(join(dir, 'm.mjs'), 'export const x = 1;\n');
  writeFileSync(join(dir, 'a.test.mjs'), "import { nope } from './m.mjs';\nimport { test } from 'node:test';\ntest('t', () => { nope(); });\n");
  writeFileSync(join(dir, 'b.test.mjs'), "import { test } from 'node:test';\ntest('ok', () => {});\n");
  const r = spawnSync(process.execPath, [each, '--', 'a.test.mjs', 'b.test.mjs'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const cs = parseAll('tap', r.stdout, 'unit', { relative: (p) => p.replace(`${dir}/`, '') });
  assert.deepEqual(cs.map((c) => [c.file, c.name, c.status]), [['a.test.mjs', ['a.test.mjs'], 'failed'], ['b.test.mjs', ['ok'], 'passed']]);
});

test('node-test-reporter: when each test started (started_at), from its own process when the files run in processes, else as it is dequeued', () => {
  const reporter = fileURLToPath(new URL('../src/node-test-reporter.mjs', import.meta.url));
  const dir = tempDir('proctor-node-started-');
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

test("node-test-reporter: what node reports as it happens, from the files beside a test's, between the test's point and its start, does not lose its start (§102)", async () => {
  // (its import adds the started hook to this process's flags: as they were, for the tests after)
  const flags = [...process.execArgv];
  const { default: tap } = await import('../src/node-test-reporter.mjs');
  process.execArgv.splice(0, Infinity, ...flags);
  const point = (name: string, n: number) => ({ name, nesting: 0, testNumber: n, file: '/r/a.test.mjs', line: n, column: 1, details: { duration_ms: 1, type: 'test' } });
  const started = (ms: number, nesting = 0) => ({ type: 'test:diagnostic', data: { message: `proctor:started_at ${ms}`, nesting, file: '/r/a.test.mjs' } });
  const b = (type: string, name: string, nesting = 0) => ({ type, data: { name, nesting, file: '/r/b.test.mjs' } });
  // the order node gave once with three files in processes of their own, on a busy machine
  const events = [
    { type: 'test:start', data: point('a1', 1) },
    { type: 'test:pass', data: point('a1', 1) },
    b('test:enqueue', 'b2s', 1),
    b('test:dequeue', 'b2s', 1),
    b('test:complete', 'b2s', 1),
    started(1000),
    { type: 'test:start', data: point('a2', 2) },
    { type: 'test:pass', data: point('a2', 2) },
    { type: 'test:stdout', data: { message: 'out', file: '/r/a.test.mjs' } },
    b('test:complete', 'b.test.mjs'),
    started(2000),
    { type: 'test:plan', data: { nesting: 0, count: 2 } },
  ];
  let out = '';
  for await (const s of tap((async function* () { yield* events; })())) out += s;
  const cs = parseAll('tap', out, 'unit');
  assert.deepEqual(cs.map((c) => [c.name.join(' > '), c.startedAt]), [['a1', 1000], ['a2', 2000]], out);
  assert.ok(!out.includes('proctor:started_at') && !out.includes('b2s'), out);
});
