import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { CoverageMap } from '../src/affected.ts';
import { emptyMap } from '../src/affected.ts';
import type { SuiteSpec } from '../src/model.ts';
import { blobHash, fileBlobs, sourcesOf } from '../src/resultdb.ts';
import { testSourcesOf } from '../src/sources.ts';
import { tempDir } from './tmp.ts';

/** a suite n: two test files, each loading its module and a shared one, and a data file no coverage names */
function project() {
  const root = tempDir('proctor-sources-');
  const put = (f: string, s: string) => {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), s);
  };
  put('n/src/a.mjs', 'export const a = 1;\n');
  put('n/src/b.mjs', 'export const b = 2;\n');
  put('n/src/shared.mjs', 'export const s = 3;\n');
  put('n/data.json', '{"x": 1}\n');
  put('n/tests/a.test.mjs', "import '../src/a.mjs';\n");
  put('n/tests/b.test.mjs', "import '../src/b.mjs';\n");
  const map: CoverageMap = emptyMap();
  const entry = (unit: string, name: string[], files: string[]) => ({ suite: 'n', unit, name, ok: true, files: Object.fromEntries(files.map((f) => [f, { hash: 'h', lines: [1] }])), at: '' });
  map.entries.push(entry('tests/a.test.mjs', [], ['n/src/a.mjs', 'n/src/shared.mjs']), entry('tests/b.test.mjs', [], ['n/src/b.mjs', 'n/src/shared.mjs']));
  const suites: SuiteSpec[] = [{ name: 'n', adapter: 'command', cwd: 'n', coverage: { format: 'v8', path: 'coverage' } }];
  const units = new Map([['n', ['tests/a.test.mjs', 'tests/b.test.mjs']]]);
  // the digests as the code is now (a new reading of the files each time)
  const now = () => testSourcesOf({ root, suites, units, map, blob: fileBlobs(root, [join(root, 'n')]), suite: () => 'SUITE' });
  return { root, put, map, now };
}
const A = { suite: 'n', file: 'tests/a.test.mjs', name: ['adds'] };
const B = { suite: 'n', file: 'tests/b.test.mjs', name: ['bumps'] };

test('a blob hash is git\'s: sha1 of "blob <length>\\0<content>"', () => {
  assert.equal(blobHash(Buffer.from('hello\n')), 'ce013625030ba8dba906f756967f9e9ca394464a');
});

test("a test's digest changes with the files it touches, not with another test's", () => {
  const p = project();
  const d0 = p.now();
  assert.notEqual(d0(A), d0(B));
  assert.deepEqual(d0.files(A), { own: ['n/src/a.mjs', 'n/src/shared.mjs', 'n/tests/a.test.mjs'], shared: ['n/data.json'] });
  // a's module: a only
  p.put('n/src/a.mjs', 'export const a = 10;\n');
  const d1 = p.now();
  assert.notEqual(d1(A), d0(A));
  assert.equal(d1(B), d0(B));
  // b's test file: b only
  p.put('n/tests/b.test.mjs', "import '../src/b.mjs';\nexport const more = 1;\n");
  const d2 = p.now();
  assert.equal(d2(A), d1(A));
  assert.notEqual(d2(B), d1(B));
  // a module both load: both
  p.put('n/src/shared.mjs', 'export const s = 30;\n');
  const d3 = p.now();
  assert.ok(d3(A) !== d2(A) && d3(B) !== d2(B));
  // a file no coverage names (who reads data.json?): every test
  p.put('n/data.json', '{"x": 2}\n');
  const d4 = p.now();
  assert.ok(d4(A) !== d3(A) && d4(B) !== d3(B));
  // and back: the same code, the same digest
  p.put('n/data.json', '{"x": 1}\n');
  assert.equal(p.now()(A), d3(A));
  rmSync(p.root, { recursive: true, force: true });
});

test("a test the map has no entry for keeps its suite's digest; a test's own entry comes before its file's", () => {
  const p = project();
  p.put('n/tests/c.test.mjs', '');
  assert.equal(p.now()({ suite: 'n', file: 'tests/c.test.mjs', name: ['new'] }), 'SUITE');
  assert.equal(p.now()({ suite: 'other', file: 'x', name: ['y'] }), 'SUITE');
  // a test with coverage of its own (one file per test, as from a browser): only its files
  p.map.entries.push({ suite: 'n', unit: 'tests/a.test.mjs', name: ['adds'], ok: true, files: { 'n/src/b.mjs': { hash: 'h', lines: [1] } }, at: '' });
  const d = p.now();
  assert.deepEqual(d.files(A)!.own, ['n/src/b.mjs', 'n/tests/a.test.mjs']);
  assert.deepEqual(d.files({ ...A, name: ['another'] })!.own, ['n/src/a.mjs', 'n/src/shared.mjs', 'n/tests/a.test.mjs']);
  rmSync(p.root, { recursive: true, force: true });
});

test('the sources digest: an untracked link to a directory, and a repository inside, as git takes them (they do not stop the run)', () => {
  const root = tempDir('proctor-blobs-');
  const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'ignore' });
  git(root, 'init', '-q', '.');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'a.mjs'), 'export const a = 1;\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'init');
  // node_modules a link to another checkout's (git lists a link to a directory as the link), and an inner repository
  mkdirSync(join(root, 'elsewhere'));
  symlinkSync(join(root, 'elsewhere'), join(root, 'src', 'node_modules'));
  mkdirSync(join(root, 'src', 'inner'));
  git(join(root, 'src', 'inner'), 'init', '-q', '.');
  writeFileSync(join(root, 'src', 'inner', 'x.txt'), 'x');
  const d1 = sourcesOf(root, [join(root, 'src')]).get(join(root, 'src'));
  assert.ok(d1, 'a digest, not an error');
  const blob = fileBlobs(root, [join(root, 'src')]);
  assert.equal(blob('src/node_modules'), blobHash(Buffer.from(join(root, 'elsewhere'))), "a link's blob is its target, as git's");
  assert.equal(blob('src/inner'), 'directory');
  // the link elsewhere: another digest; what is inside the inner repository: none of this one's
  rmSync(join(root, 'src', 'node_modules'));
  symlinkSync(join(root, 'src', 'inner'), join(root, 'src', 'node_modules'));
  const d2 = sourcesOf(root, [join(root, 'src')]).get(join(root, 'src'));
  assert.notEqual(d2, d1);
  writeFileSync(join(root, 'src', 'inner', 'x.txt'), 'y');
  assert.equal(sourcesOf(root, [join(root, 'src')]).get(join(root, 'src')), d2);
  assert.equal(blob('src/gone.mjs'), 'deleted');
});
