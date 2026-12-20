// What a writer that works on part of the project runs (§87): the tests that reach its scope
// (--scope), the records of tests that ran while their files were written (stale), and a state made
// elsewhere taken into a new checkout (state import)

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { CoverageMap, MapEntry, SuiteChoice } from '../src/affected.ts';
import { emptyMap, gitIgnored, inScope, reachesScope, recordRun, scopeChoice, scopeText, selectAffected, writtenSince } from '../src/affected.ts';
import type { Coverage } from '../src/coverage.ts';
import { unionInto, v8Lines } from '../src/coverage.ts';
import type { HistoryData } from '../src/history.ts';
import type { SuiteSpec } from '../src/model.ts';
import { importHistory, importMap } from '../src/statemerge.ts';
import type { BatchRun } from '../src/executor.ts';
import { lostTests } from '../src/verdict.ts';
import { tempDir } from './tmp.ts';

const suite: SuiteSpec = { name: 's', adapter: 'command', cwd: '.', coverage: { format: 'v8', path: 'cov', inputs: ['src/**', 't/**', 'page.html'] } };
const cov = (unit: string, name: string[], files: Record<string, number[]>, extra: Partial<Coverage> = {}): Coverage => ({
  suite: 's',
  unit,
  name,
  lines: new Map(Object.entries(files).map(([f, ls]) => [f, new Set(ls)])),
  executable: new Map(Object.entries(files).map(([f]) => [f, new Set([1, 2])])),
  ok: true,
  ms: 100,
  ...extra,
});

// a project of two parts: auth/ and shop/, a test file each, and one test that runs both
function project() {
  const root = tempDir('proctor-scope-');
  for (const d of ['auth', 'shop', 't']) mkdirSync(join(root, d));
  const write = (f: string, text: string) => writeFileSync(join(root, f), text);
  write('auth/login.mjs', 'export function login(u) {\n  return u.length > 0;\n}\n');
  write('shop/cart.mjs', 'export function total(xs) {\n  return xs.length;\n}\n');
  write('t/auth.test.mjs', 'auth tests\n');
  write('t/shop.test.mjs', 'shop tests\n');
  write('page.html', '<p>hi</p>\n');
  const all = [
    cov('t/auth.test.mjs', ['login'], { 'auth/login.mjs': [1, 2] }),
    cov('t/shop.test.mjs', ['total'], { 'shop/cart.mjs': [1, 2] }),
    cov('t/shop.test.mjs', ['checkout'], { 'shop/cart.mjs': [1, 2], 'auth/login.mjs': [1, 2] }, { ms: 300 }),
  ];
  const map = recordRun(emptyMap(), all, { root, suites: [suite], wholeUnits: new Set(['s:t/auth.test.mjs', 's:t/shop.test.mjs']), wholeSuites: new Set(['s']) });
  const units = () => new Map([['s', ['t/auth.test.mjs', 't/shop.test.mjs']]]);
  const select = (m: CoverageMap = map) => selectAffected(m, { root, suites: [suite], units: units() });
  const scoped = (scope: string[], sel: SuiteChoice[] = select(), m: CoverageMap = map) => scopeChoice(m, sel, { root, suites: [suite], scope });
  const picked = (sel: SuiteChoice[]) => sel[0].units.map((u) => [u.unit, u.tests?.map((t) => t.join(' > '))]);
  return { root, write, all, map, select, scoped, picked };
}

test('inScope: a directory holds what is under it, a glob matches, any other path is one file; the empty path is the project', () => {
  assert.ok(inScope(['auth/'], 'auth/login.mjs'));
  assert.ok(inScope(['auth/'], 'auth/deep/x.mjs'));
  assert.ok(!inScope(['auth/'], 'authz/x.mjs'));
  assert.ok(inScope(['shop/cart.mjs'], 'shop/cart.mjs'));
  assert.ok(!inScope(['shop/cart.mjs'], 'shop/cart.mjs.bak'));
  assert.ok(inScope(['src/**/*.ts'], 'src/a/b.ts'));
  assert.ok(!inScope(['src/**/*.ts'], 'src/a/b.js'));
  assert.ok(inScope([''], 'anything/at/all'));
  assert.ok(!inScope([], 'auth/login.mjs'));
});

test('reachesScope: code it ran or a file it read in the scope, or its test file; not a file it loaded and ran nothing of', () => {
  const e = (files: MapEntry['files']): MapEntry => ({ suite: 's', unit: 't/x.test.mjs', name: ['x'], ok: true, files, at: '' });
  assert.ok(reachesScope(e({ 'auth/login.mjs': { hash: 'h', lines: [1] } }), 't/x.test.mjs', ['auth/']));
  assert.ok(!reachesScope(e({ 'auth/login.mjs': { hash: 'h', lines: [] } }), 't/x.test.mjs', ['auth/']));
  assert.ok(reachesScope(e({ 'auth/users.json': { hash: 'h', lines: [], read: true } }), 't/x.test.mjs', ['auth/']));
  assert.ok(reachesScope(e({}), 't/x.test.mjs', ['t/']));
  assert.ok(!reachesScope(e({ 'shop/cart.mjs': { hash: 'h', lines: [1] } }), 't/x.test.mjs', ['auth/']));
  // V8: whether it ran a function of the file, not only its top level (the import, a const)
  assert.ok(!reachesScope(e({ 'auth/login.mjs': { hash: 'h', lines: [1, 2], spans: [[0, 9]], fn: 0 } }), 't/x.test.mjs', ['auth/']));
  assert.ok(reachesScope(e({ 'auth/login.mjs': { hash: 'h', lines: [1, 2, 5], spans: [[0, 9]], fn: 1 } }), 't/x.test.mjs', ['auth/']));
  assert.ok(reachesScope(e({ 'auth/data.json': { hash: 'h', lines: [], read: true, fn: 0 } }), 't/x.test.mjs', ['auth/']));
});

test('v8Lines called: a function of the file ran, not only its top level; a file with no function, any of it', () => {
  const src = "import x from './x.mjs';\nexport const n = 1;\nexport function login(u) {\n  return u.length > 0;\n}\n";
  const at = src.indexOf('function');
  const fns = (count: number) => [
    { functionName: '', ranges: [{ startOffset: 0, endOffset: src.length, count: 1 }], isBlockCoverage: true },
    { functionName: 'login', ranges: [{ startOffset: at, endOffset: src.indexOf('}\n', at) + 1, count }], isBlockCoverage: true },
  ];
  const loaded = v8Lines(src, fns(0), 'a.mjs');
  // the import is no code line; the const ran, as it does on any load
  assert.deepEqual([[...loaded.run], loaded.called], [[2], false]);
  const ran = v8Lines(src, fns(1), 'a.mjs');
  assert.deepEqual([[...ran.run].sort(), ran.called], [[2, 3, 4], true]);
  const flat = 'export const n = 1;\n';
  assert.equal(v8Lines(flat, [{ functionName: '', ranges: [{ startOffset: 0, endOffset: flat.length, count: 1 }] }], 'b.mjs').called, true);
  assert.equal(v8Lines(flat, [{ functionName: '', ranges: [{ startOffset: 0, endOffset: flat.length, count: 0 }] }], 'b.mjs').called, false);
});

test('recordRun keeps fn of a V8 file: 1 for one it called, 0 for one it loaded; none for other formats', () => {
  const root = tempDir('proctor-fn-');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/a.mjs'), 'export function a() {\n  return 1;\n}\n');
  writeFileSync(join(root, 'src/b.mjs'), 'export function b() {\n  return 2;\n}\n');
  writeFileSync(join(root, 'src/c.py'), 'def c():\n    return 3\n');
  const c = cov('t/x.test.mjs', ['x'], { 'src/a.mjs': [1, 2], 'src/b.mjs': [], 'src/c.py': [1] }, { spans: new Map([['src/a.mjs', [[0, 30]]], ['src/b.mjs', [[0, 6]]]]), called: new Set(['src/a.mjs']) });
  const m = recordRun(emptyMap(), [c], { root, suites: [suite], wholeUnits: new Set(), wholeSuites: new Set() });
  assert.deepEqual([m.entries[0].files['src/a.mjs'].fn, m.entries[0].files['src/b.mjs'].fn, m.entries[0].files['src/c.py'].fn], [1, 0, undefined]);
  rmSync(root, { recursive: true, force: true });
});

test('scope after a rebase: what only the others changed is left to them, by name; a test that reaches the scope and their change stays', () => {
  const p = project();
  // the others changed shop/ (a rebase brought it): --affected runs both of shop's tests
  p.write('shop/cart.mjs', 'export function total(xs) {\n  return xs.length + 0;\n}\n');
  assert.deepEqual(p.picked(p.select()), [['t/shop.test.mjs', undefined]]);
  // with auth/ as the scope: checkout (it runs auth/ too) stays, total is left out
  const r = p.scoped(['auth/']);
  assert.deepEqual(p.picked(r.sel), [['t/shop.test.mjs', ['checkout']]]);
  assert.deepEqual(r.left, [{ suite: 's', unit: 't/shop.test.mjs', name: ['total'], ms: 100 }]);
  assert.ok(r.sel[0].skipped.some((t) => t.name[0] === 'total'));
  assert.match(scopeText(r, ['auth/']), /^scope auth\/: 1 units kept; 1 selected tests left out that reach none of it \(0\.1s of their time when they last ran\): t\/shop\.test\.mjs \[total\]$/);
  // the reasons and the risk are the kept tests' own
  assert.match(r.sel[0].units[0].reasons.join(), /^checkout: shop\/cart\.mjs:2$/);
  // a scope of shop/ keeps it all; one nothing reaches leaves it all out
  assert.deepEqual(p.picked(p.scoped(['shop/']).sel), [['t/shop.test.mjs', undefined]]);
  assert.deepEqual(p.picked(p.scoped(['docs/']).sel), []);
  assert.equal(p.scoped(['docs/']).left.length, 2);
  rmSync(p.root, { recursive: true, force: true });
});

test('scope keeps a unit whole when its test file is in it, when nothing is recorded of it, or when its test file changed beyond the records', () => {
  const p = project();
  p.write('shop/cart.mjs', 'export function total(xs) {\n  return xs.length + 0;\n}\n');
  // its test file in the scope
  assert.deepEqual(p.picked(p.scoped(['t/shop.test.mjs']).sel), [['t/shop.test.mjs', undefined]]);
  // nothing recorded yet: every unit, none left out
  const none = p.scoped(['auth/'], p.select(emptyMap()), emptyMap());
  assert.deepEqual(p.picked(none.sel), [
    ['t/auth.test.mjs', undefined],
    ['t/shop.test.mjs', undefined],
  ]);
  assert.equal(none.left.length, 0);
  assert.equal(none.sel[0].whole, 'not recorded yet');
  // the others' test file changed (a test none of the records has may be in it): whole
  p.write('shop/cart.mjs', 'export function total(xs) {\n  return xs.length;\n}\n');
  p.write('t/shop.test.mjs', 'shop tests, and a new one\n');
  assert.deepEqual(p.picked(p.select()), [['t/shop.test.mjs', undefined]]);
  assert.deepEqual(p.picked(p.scoped(['auth/']).sel), [['t/shop.test.mjs', undefined]]);
  rmSync(p.root, { recursive: true, force: true });
});

test('scope narrows a suite that runs whole for an input no coverage names to the tests that reach it', () => {
  const p = project();
  p.write('page.html', '<p>changed</p>\n');
  const sel = p.select();
  assert.match(sel[0].whole ?? '', /^changed: page\.html/);
  const r = p.scoped(['auth/'], sel);
  assert.deepEqual(p.picked(r.sel), [
    ['t/auth.test.mjs', undefined],
    ['t/shop.test.mjs', ['checkout']],
  ]);
  assert.match(r.sel[0].whole ?? '', /; what reaches the scope$/);
  rmSync(p.root, { recursive: true, force: true });
});

test('stale: a file written after the run began makes the records of the tests that ran it stale, and they run again; an output git ignores does not', async () => {
  const p = project();
  const units = new Map([['s', ['t/auth.test.mjs', 't/shop.test.mjs']]]);
  const whole = { wholeUnits: new Set(['s:t/auth.test.mjs', 's:t/shop.test.mjs']), wholeSuites: new Set(['s']) };
  await new Promise((r) => setTimeout(r, 100));
  // the run began after the project was written; auth/login.mjs was written while it went on
  const since = Date.now();
  p.write('auth/login.mjs', 'export function login(u) {\n  return u.length > 1;\n}\n');
  const m = recordRun(structuredClone(p.map), p.all, { root: p.root, suites: [suite], ...whole, since, ignored: () => new Set() });
  assert.deepEqual(
    m.entries.filter((e) => e.stale).map((e) => [e.name[0], e.stale]),
    [
      ['login', ['auth/login.mjs']],
      ['checkout', ['auth/login.mjs']],
    ],
  );
  // they run again, saying why, though their records hold the files as they are now
  let sel = selectAffected(m, { root: p.root, suites: [suite], units });
  assert.deepEqual(p.picked(sel), [
    ['t/auth.test.mjs', undefined],
    ['t/shop.test.mjs', ['checkout']],
  ]);
  assert.deepEqual(sel[0].units[0].reasons, ['login: written while it ran: auth/login.mjs']);
  // the next run records them as they are: nothing stale, nothing to run
  const next = recordRun(structuredClone(m), p.all, { root: p.root, suites: [suite], ...whole, since: Date.now() + 1000 });
  assert.ok(next.entries.every((e) => !e.stale));
  assert.deepEqual(p.picked(selectAffected(next, { root: p.root, suites: [suite], units })), []);
  // the files ignored says are outputs (a build the run made) are taken as they are
  const outs = recordRun(structuredClone(p.map), p.all, { root: p.root, suites: [suite], ...whole, since, ignored: (fs) => new Set(fs) });
  assert.ok(outs.entries.every((e) => !e.stale));
  // an inventory input written while the run went on is not known: the suite runs whole next time
  p.write('page.html', '<p>during</p>\n');
  const inv = recordRun(structuredClone(p.map), p.all, { root: p.root, suites: [suite], ...whole, since, ignored: () => new Set() });
  assert.equal(inv.inventory.s['page.html'], '');
  sel = selectAffected(inv, { root: p.root, suites: [suite], units });
  assert.match(sel[0].whole ?? '', /^changed: page\.html/);
  rmSync(p.root, { recursive: true, force: true });
});

test('writtenSince: a write after the time, not one before it; a file that is gone was not written', () => {
  const dir = tempDir('proctor-written-');
  writeFileSync(join(dir, 'a'), 'x');
  assert.ok(writtenSince(dir, 'a', Date.now() - 10_000));
  assert.ok(!writtenSince(dir, 'a', Date.now() + 10_000));
  assert.ok(!writtenSince(dir, 'gone', 0));
  rmSync(dir, { recursive: true, force: true });
});

test('gitIgnored: the files git ignores, of those given; none outside a repository', () => {
  const dir = tempDir('proctor-ignored-');
  assert.deepEqual([...gitIgnored(dir, ['out/x.js'])], []);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  writeFileSync(join(dir, '.gitignore'), 'out/\n');
  mkdirSync(join(dir, 'out'));
  writeFileSync(join(dir, 'out/x.js'), '1');
  writeFileSync(join(dir, 'src.js'), '1');
  assert.deepEqual([...gitIgnored(dir, ['out/x.js', 'src.js'])], ['out/x.js']);
  assert.deepEqual([...gitIgnored(dir, [])], []);
  rmSync(dir, { recursive: true, force: true });
});

test('importMap: a new checkout takes the other state\'s records; a newer record wins, but one of this checkout that failed stays; inventory is one side\'s', () => {
  const e = (name: string, at: string, ok = true, hash = 'h1'): MapEntry => ({ suite: 's', unit: 't/a.test.mjs', name: [name], ok, files: { 'src/a.mjs': { hash, lines: [1] } }, at });
  const map = (entries: MapEntry[], inventory: CoverageMap['inventory'] = {}): CoverageMap => ({ version: 1, snapshots: { h1: 'one', h2: 'two', h3: 'three' }, entries, inventory });
  // into an empty state: all of it
  const fresh = importMap(emptyMap(), map([e('a', '2026-12-01'), e('b', '2026-12-01')], { s: { 'page.html': 'h3' } }));
  assert.deepEqual([fresh.map.entries.map((x) => x.name[0]), fresh.taken, fresh.kept], [['a', 'b'], 2, 0]);
  assert.deepEqual(fresh.map.inventory, { s: { 'page.html': 'h3' } });
  assert.deepEqual(Object.keys(fresh.map.snapshots).sort(), ['h1', 'h3']);
  // both have them: the newer, but a failure here stays; this one's inventory
  const mine = map([e('a', '2026-12-02', true, 'h2'), e('b', '2026-12-03', false, 'h2'), e('c', '2026-12-01')], { s: { 'page.html': 'h2' } });
  const other = map([e('a', '2026-12-05'), e('b', '2026-12-05'), e('c', '2026-11-01', true, 'h3')], { s: { 'page.html': 'h3' }, t: { 'x.json': 'h1' } });
  const r = importMap(mine, other);
  assert.deepEqual(
    r.map.entries.map((x) => [x.name[0], x.at, x.ok]),
    [
      ['a', '2026-12-05', true],
      ['b', '2026-12-03', false],
      ['c', '2026-12-01', true],
    ],
  );
  assert.deepEqual([r.taken, r.kept], [1, 2]);
  assert.deepEqual(r.map.inventory, { s: { 'page.html': 'h2' }, t: { 'x.json': 'h1' } });
});

test('importHistory: a record either has; both, the one of more observations, this one\'s on a tie', () => {
  const h = (units: Record<string, unknown>): HistoryData => ({ units, overhead: {}, services: {} }) as unknown as HistoryData;
  const r = importHistory(h({ a: { n: 5 }, b: { n: 1 }, c: { n: 2, mine: true } }), h({ a: { n: 9 }, b: { n: 1, theirs: true }, d: { n: 1 } }));
  assert.deepEqual(r.units, { a: { n: 9 }, b: { n: 1 }, c: { n: 2, mine: true }, d: { n: 1 } });
});

test('unionInto: a test\'s coverage from two binaries is what either ran', () => {
  const a = cov('tests/agent.rs', ['t'], { 'tests/agent.rs': [3, 4] }, { reads: new Set(['tests/data.txt']) });
  const b = cov('tests/agent.rs', ['t'], { 'src/main.rs': [10], 'tests/agent.rs': [5] });
  unionInto(a, b);
  assert.deepEqual(
    [...a.lines].map(([f, ls]) => [f, [...ls].sort((x, y) => x - y)]),
    [
      ['tests/agent.rs', [3, 4, 5]],
      ['src/main.rs', [10]],
    ],
  );
  assert.deepEqual([...(a.reads ?? [])], ['tests/data.txt']);
});

// ---- the command line ----------------------------------------------------------------------------

const PPR = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ppr.mjs');
const ppr = (cwd: string, args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [PPR, ...args, '--config', 'cfg.json', '--no-kpi'], { cwd, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: '', CI: '', GITHUB_ACTIONS: '', ...env } });

// node:test files through node-each (per-test coverage): auth's, shop's, and one that runs both
function nodeProject(): string {
  const dir = tempDir('proctor-scope-cli-');
  for (const d of ['auth', 'shop', 'test']) mkdirSync(join(dir, d));
  const w = (f: string, text: string) => writeFileSync(join(dir, f), text);
  w('auth/login.mjs', 'export function login(u) {\n  return u.length > 0;\n}\n');
  w('shop/cart.mjs', 'export function total(xs) {\n  return xs.length;\n}\n');
  w('test/auth.test.mjs', "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { login } from '../auth/login.mjs';\ntest('login', () => assert.ok(login('a')));\n");
  w(
    'test/shop.test.mjs',
    "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { total } from '../shop/cart.mjs';\nimport { login } from '../auth/login.mjs';\ntest('total', () => assert.equal(total([1]), 1));\ntest('checkout', () => assert.ok(login('a') && total([1]) === 1));\n",
  );
  w(
    'cfg.json',
    JSON.stringify({
      cores: 2,
      suites: [
        {
          name: 'unit',
          adapter: 'command',
          cwd: '.',
          defaultWorkers: 2,
          command: { run: ['node', '{ppr}/src/node-each.mjs', '--concurrency={workers}', '--coverage={out}/coverage', '--grep={grep}', '--', '{units}'], discover: { glob: 'test/*.test.mjs' }, format: 'tap' },
          coverage: { format: 'v8', path: 'coverage', include: ['auth/**', 'shop/**'], role: 'unit', inputs: ['auth/**', 'shop/**', 'test/**'] },
        },
      ],
    }),
  );
  return dir;
}

test('run --scope: every test that reaches the scope; with --affected, what of the change reaches it; state import gives a new checkout the record', () => {
  const dir = nodeProject();
  let r = ppr(dir, ['run']);
  assert.equal(r.status, 0, r.stderr);
  // without --affected: the tests that reach auth/ (login, checkout), not total
  r = ppr(dir, ['run', '--scope', 'auth/', '--reporter', 'tap']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^scope auth\/: 2 units kept; 1 selected tests left out that reach none of it \([\d.]+s of their time when they last ran\): test\/shop\.test\.mjs \[total\]$/m);
  // a batch of a whole unit and some tests of another: node-each runs each file's own (PROCTOR_GREPS)
  assert.deepEqual((r.stdout.match(/^ {8}ok \d+ - \w+$/gm) ?? []).map((l) => l.trim().replace(/^ok \d+ - /, '')).sort(), ['checkout', 'login']);
  // the others changed shop/ (a rebase): --affected runs total and checkout; with the scope, checkout
  writeFileSync(join(dir, 'shop/cart.mjs'), 'export function total(xs) {\n  return xs.length + 0;\n}\n');
  r = ppr(dir, ['affected']);
  assert.match(r.stdout, /^affected: 1 of 2 units; 1 recorded tests left out/m);
  r = ppr(dir, ['affected', '--scope', 'auth']);
  assert.match(r.stderr, /^scope auth\/: 1 units kept; 1 selected tests left out that reach none of it .*: test\/shop\.test\.mjs \[total\]$/m);
  assert.match(r.stdout, /^ {2}test\/shop\.test\.mjs \[checkout\] p=[\d.]+: checkout: shop\/cart\.mjs:2$/m);
  // an empty scope is none; one outside the project is a usage error
  r = ppr(dir, ['affected', '--scope', '']);
  assert.doesNotMatch(r.stderr, /^scope/m);
  r = ppr(dir, ['run', '--scope', '../elsewhere/']);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /^error: --scope: \.\.\/elsewhere\/ is outside the project/m);
  // a new checkout (a copy without .proctor) takes the state in, and selects as the first one does
  const copy = tempDir('proctor-scope-copy-');
  for (const f of ['auth/login.mjs', 'shop/cart.mjs', 'test/auth.test.mjs', 'test/shop.test.mjs', 'cfg.json']) {
    mkdirSync(dirname(join(copy, f)), { recursive: true });
    writeFileSync(join(copy, f), readFileSync(join(dir, f)));
  }
  r = ppr(copy, ['affected']);
  assert.match(r.stdout, /not recorded yet/);
  r = ppr(copy, ['state', 'import', join(dir, '.proctor', 'cfg')]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^imported .* into .*: 3 tests in the coverage map \(3 records taken, 0 of this one's kept: newer, or failed here\)/m);
  r = ppr(copy, ['affected', '--scope', 'auth/']);
  assert.match(r.stdout, /^ {2}test\/shop\.test\.mjs \[checkout\] p=[\d.]+: checkout: shop\/cart\.mjs:2$/m);
  r = ppr(copy, ['state', 'import', join(copy, 'nothing')]);
  assert.equal(r.status, 2, r.stderr);
  rmSync(copy, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

test('lostTests: the tests a batch ran to its end was to run by name and gave no result, not those of a batch that ended otherwise', () => {
  const run = (id: string, units: { path: string; tests?: string[][] }[], more: Partial<BatchRun> = {}): BatchRun =>
    ({ batch: { id, suite: 's', units: units.map((u) => ({ suite: 's', ...u })) }, startMs: 0, endMs: 1, code: 0, units: [], residualMs: 0, ...more }) as unknown as BatchRun;
  const cases = [
    { suite: 's', file: 'src/lib.rs', name: ['width', 'tests', 'a'], status: 'passed' as const },
    { suite: 's', file: 'tests/t.rs', name: ['c'], status: 'failed' as const },
  ];
  const batches = [
    run('b1', [{ path: 'src/lib.rs', tests: [['width', 'tests', 'a'], ['gitcli', 'tests', 'spoken']] }, { path: 'src/main.rs' }, { path: 'tests/t.rs', tests: [['c']] }]),
    // killed by --bail, or failed as a whole: its tests' results are not all there to give
    run('b2', [{ path: 'tests/u.rs', tests: [['d']] }], { stopped: true }),
    run('b3', [{ path: 'tests/v.rs', tests: [['e']] }], { error: 'timed out' }),
    run('b4', [{ path: 'tests/w.rs', tests: [['f']] }], { retries: [run('b4', [{ path: 'tests/w.rs', tests: [['f']] }], { error: 'exit 101', attempt: 1 })] }),
  ];
  assert.deepEqual(lostTests(batches, cases), ['src/lib.rs [gitcli > tests > spoken]']);
  assert.deepEqual(lostTests(batches.slice(0, 1), [...cases, { suite: 's', file: 'src/lib.rs', name: ['gitcli', 'tests', 'spoken'], status: 'passed' }]), []);
  // the same name in another suite or file is not its result
  assert.deepEqual(lostTests(batches.slice(0, 1), [...cases, { suite: 'other', file: 'src/lib.rs', name: ['gitcli', 'tests', 'spoken'], status: 'passed' }]), ['src/lib.rs [gitcli > tests > spoken]']);
});
