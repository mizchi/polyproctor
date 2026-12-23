// What a writer that works on part of the project runs (§87): the tests that reach its scope
// (--scope), the records of tests that ran while their files were written (stale), and a state made
// elsewhere taken into a new checkout (state import)

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { CoverageMap, MapEntry, SuiteChoice } from '../src/affected.ts';
import { emptyMap, gitIgnored, inScope, linesBefore, partLines, partsOf, reachesScope, recordRun, scopeChoice, scopePart, scopeText, selectAffected, writtenSince } from '../src/affected.ts';
import { innerFunctions } from '../src/blocks.ts';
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
  assert.ok(!reachesScope(e({ 'auth/login.mjs': { hash: 'h', lines: [1, 2], spans: [[0, 9]], calls: 0 } }), 't/x.test.mjs', ['auth/']));
  assert.ok(reachesScope(e({ 'auth/login.mjs': { hash: 'h', lines: [1, 2, 5], spans: [[0, 9]], calls: 1 } }), 't/x.test.mjs', ['auth/']));
  assert.ok(reachesScope(e({ 'auth/data.json': { hash: 'h', lines: [], read: true, calls: 0 } }), 't/x.test.mjs', ['auth/']));
  // §87's fn, wrong for most tests after the first of a process: not read, the lines say
  const old = { hash: 'h', lines: [1, 2], spans: [[0, 9]], fn: 0 } as MapEntry['files'][string];
  assert.ok(reachesScope(e({ 'auth/login.mjs': old }), 't/x.test.mjs', ['auth/']));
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

test("v8Lines called from V8's takes after the first: no range of the file's own, a function called with one in it not", () => {
  // what V8 gives (node-each-hook.mjs takes between tests, each take resets the counts): a take after
  // the module loaded leaves out its own range, and a function that did not run unless its parent did
  const dir = tempDir('ppr-called-');
  try {
    const src = "const N = 3;\nexport function dotfile(p) {\n  if (!p) return false;\n  const ps = p.split('/');\n  return ps.some((x) => x.startsWith('.'));\n}\nexport function other(x) {\n  return [x].map((y) => y + N);\n}\n";
    writeFileSync(join(dir, 'lib.mjs'), src);
    const probe = [
      "import { Session } from 'node:inspector/promises';",
      'const s = new Session(); s.connect();',
      "await s.post('Profiler.enable');",
      "await s.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });",
      "const lib = await import('./lib.mjs');",
      "const take = async () => (await s.post('Profiler.takePreciseCoverage')).result.find((r) => r.url.endsWith('lib.mjs'))?.functions ?? [];",
      'const out = [await take()];',
      "lib.dotfile('');", // dotfile called, its arrow not
      'out.push(await take());',
      "lib.dotfile('a/.b'); lib.other(1);",
      'out.push(await take());',
      'out.push(await take());',
      'console.log(JSON.stringify(out));',
    ].join('\n');
    writeFileSync(join(dir, 'probe.mjs'), probe);
    const takes = JSON.parse(execFileSync(process.execPath, [join(dir, 'probe.mjs')], { cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_V8_COVERAGE: '' } })) as Parameters<typeof v8Lines>[1][];
    const [load, first, both, none] = takes.map((fns) => v8Lines(src, fns, 'lib.mjs'));
    // loading it: its top level, no function
    assert.deepEqual([[...load.run], load.called], [[1], false]);
    assert.ok(!takes[1].some((f) => f.functionName === '' && f.ranges[0].startOffset === 0), "the take has no range of the file's own");
    // dotfile called, its arrow not (V8 gives the arrow: its parent ran): before §88 dotfile, with no
    // range of the file's own around it, was no function of it, the arrow with no count made it loaded only
    assert.deepEqual([[...first.run].sort(), first.called], [[2, 3], true]);
    assert.deepEqual([[...both.run].sort((a, b) => a - b), both.called], [[2, 3, 4, 5, 7, 8], true]);
    assert.deepEqual([[...none.run], none.called], [[], false]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('recordRun keeps calls of a V8 file: 1 for one it called, 0 for one it loaded; none for other formats', () => {
  const root = tempDir('proctor-fn-');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/a.mjs'), 'export function a() {\n  return 1;\n}\n');
  writeFileSync(join(root, 'src/b.mjs'), 'export function b() {\n  return 2;\n}\n');
  writeFileSync(join(root, 'src/c.py'), 'def c():\n    return 3\n');
  const c = cov('t/x.test.mjs', ['x'], { 'src/a.mjs': [1, 2], 'src/b.mjs': [], 'src/c.py': [1] }, { spans: new Map([['src/a.mjs', [[0, 30]]], ['src/b.mjs', [[0, 6]]]]), called: new Set(['src/a.mjs']) });
  const m = recordRun(emptyMap(), [c], { root, suites: [suite], wholeUnits: new Set(), wholeSuites: new Set() });
  assert.deepEqual([m.entries[0].files['src/a.mjs'].calls, m.entries[0].files['src/b.mjs'].calls, m.entries[0].files['src/c.py'].calls], [1, 0, undefined]);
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

test('scopePart: a file with an extension, then : and what of it; a directory, a glob, a file whole are none', () => {
  assert.deepEqual(scopePart('src/a.ts:total'), { file: 'src/a.ts', sel: 'total' });
  assert.deepEqual(scopePart('src/fsck.rs:Foo::bar'), { file: 'src/fsck.rs', sel: 'Foo::bar' });
  assert.deepEqual(scopePart('src/a.b/c.rs:3-9'), { file: 'src/a.b/c.rs', sel: '3-9' });
  for (const p of ['src/', 'src/a.ts', 'src/*.ts', 'Makefile:all', '']) assert.equal(scopePart(p), undefined, p);
});

test('partLines: the lines of what a name names, a member by its container, lines by number; not what runs when the file loads', () => {
  const ts = 'export function total(xs) {\n  return xs.length;\n}\n\nclass Cart {\n  add(x) {\n    return x;\n  }\n}\nconst tax = (x) => {\n  return x * 2;\n};\n';
  const ls = (src: string, file: string, sel: string) => {
    const r = partLines(src, file, sel);
    return r && [...r];
  };
  assert.deepEqual(ls(ts, 'a.ts', 'total'), [1, 2, 3]);
  assert.deepEqual(ls(ts, 'a.ts', 'Cart.add'), [6, 7, 8]);
  assert.deepEqual(ls(ts, 'a.ts', 'add'), [6, 7, 8]);
  assert.deepEqual(ls(ts, 'a.ts', 'Cart'), [5, 6, 7, 8, 9]);
  assert.deepEqual(ls(ts, 'a.ts', 'tax'), [10, 11, 12]);
  assert.equal(ls(ts, 'a.ts', 'nothing'), undefined);
  assert.equal(ls(ts, 'a.ts', 'Other.add'), undefined);
  assert.deepEqual(ls(ts, 'a.ts', '2-3'), [2, 3]);
  assert.deepEqual(ls(ts, 'a.ts', '11'), [11]);
  for (const bad of ['0', '5-3', '99']) assert.equal(ls(ts, 'a.ts', bad), undefined, bad);
  // Rust: impl Foo > fn bar as Foo::bar; an attribute is not what a call runs
  const rs = 'pub struct Foo;\nimpl Foo {\n  #[inline]\n  pub fn bar(&self) -> u8 {\n    1\n  }\n}\n#[cfg(test)]\nmod tests {\n  #[test]\n  fn t() {}\n}\n';
  assert.deepEqual(ls(rs, 'src/lib.rs', 'Foo::bar'), [4, 5, 6]);
  assert.deepEqual(ls(rs, 'src/lib.rs', 'tests::t'), [11]);
  // Python: a decorator and the def run when the module loads; the body when it is called
  const py = '@cache\ndef rate(x):\n    return x * 2\n\ndef one(): return 1\n';
  assert.deepEqual(ls(py, 'm.py', 'rate'), [3]);
  assert.deepEqual(ls(py, 'm.py', 'one'), [5]);
  // a file whose blocks are not read: lines only
  assert.equal(ls('a\nb\n', 'notes.txt', 'a'), undefined);
  assert.deepEqual(ls('a\nb\n', 'notes.txt', '1-2'), [1, 2]);
});

test('innerFunctions: the functions inside a function, a method or a test, by the statement that binds each, in each language', () => {
  const ids = (src: string, file: string) => innerFunctions(src, file).map((f) => `${f.from}-${f.to}@${f.body} ${f.id}`);
  const js = [
    'export function outer(xs) {', // 1
    '  const add = (a, b) => a + b;', // 2
    '  function helper(x) {', // 3
    '    const step = async (y) => {', // 4
    '      return y + 1;', // 5
    '    };', // 6
    '    return step(x);', // 7
    '  }', // 8
    '  if (xs.length) {', // 9
    '    this.cb = (e) => {', // 10
    '      return e;', // 11
    '    };', // 12
    '  }', // 13
    '  type Props = {', // 14
    '    onClick: (e: Event) => void;', // 15
    '  };', // 16
    '  const n = xs.map((x) => x + 1);', // 17
    '  return {', // 18
    '    onClick: (e) => {', // 19
    '      return add(e, n);', // 20
    '    },', // 21
    '  };', // 22
    '}', // 23
    'class Cart {', // 24
    '  total() {', // 25
    '    const sum = function () {', // 26
    '      return 1;', // 27
    '    };', // 28
    '  }', // 29
    '}', // 30
    "test('adds', () => {", // 31
    '  const make = () => {', // 32
    '    return 1;', // 33
    '  };', // 34
    '});', // 35
    '',
  ].join('\n');
  // JS/TS: from its head, which V8 runs when it is called (§90); a type's member, a call's callback with no name: none
  assert.deepEqual(ids(js, 'a.ts'), [
    '2-2@2 export function outer > const add',
    '3-8@3 export function outer > function helper',
    '4-6@4 export function outer > function helper > const step',
    '10-12@10 export function outer > this.cb',
    '19-21@19 export function outer > onClick',
    '26-28@26 class Cart > total > const sum',
    "32-34@32 test 'adds' > const make",
  ]);
  // JS/TS: an arrow function whose parameters start on the next line, to the line that closes them (§91);
  // a parenthesized value that goes on to the next line is none
  const open = [
    'export function outer() {', // 1
    '  const wrapped = async (', // 2
    '    a,', // 3
    '    b = 1,', // 4
    '  ): Promise<number> => {', // 5
    '    return a + b;', // 6
    '  };', // 7
    '  const total = (', // 8
    '    1 + 2', // 9
    '  );', // 10
    '  this.on = <T,>(', // 11
    '    e: T,', // 12
    '  ) => e;', // 13
    '  return wrapped(total);', // 14
    '}', // 15
    '',
  ].join('\n');
  assert.deepEqual(ids(open, 'w.ts'), ['2-7@2 export function outer > const wrapped', '11-13@11 export function outer > this.on']);
  // and those whose head starts the parameters (`(a,`), or whose parameters call (`b = f()`), on one line or more (§92)
  const calls = [
    'export function outer() {', // 1
    '  const first = (a,', // 2
    '    b,', // 3
    '  ) => a + b;', // 4
    '  const later = (a = now(), b = [].concat(a)) => a;', // 5
    '  const both = async (', // 6
    '    a = now(),', // 7
    '  ) => {', // 8
    '    return a;', // 9
    '  };', // 10
    '  const called = make(a,', // 11
    '    b,', // 12
    '  );', // 13
    '  const once = (async () => {', // 14: called where it is written, no function
    '    return 1;', // 15
    '  })();', // 16
    '  const deep = (b = f(g(h()))) => b;', // 17: calls three deep (§93)
    '  const cast = ((x: number) => {', // 18: a function in parentheses, as a type (§93)
    '    return x;', // 19
    '  }) as (x: number) => number;', // 20
    '  const bound = (function () {', // 21: bound, a function too (§94)
    '    return this;', // 22
    '  }).bind(ctx);', // 23
    '  const one = ((x) => x).call(null, 1);', // 24: called where it is written
    '  return first(later(), both(), called, once, deep, cast, bound, one);', // 25
    '}', // 26
    '',
  ].join('\n');
  assert.deepEqual(ids(calls, 'w.ts'), [
    '2-4@2 export function outer > const first',
    '5-5@5 export function outer > const later',
    '6-10@6 export function outer > const both',
    '17-17@17 export function outer > const deep',
    '18-20@18 export function outer > const cast',
    '21-23@21 export function outer > const bound',
  ]);
  // Python: a def (its decorator with it), a lambda; Rust: a closure, a nested fn, move; Go, MoonBit, OCaml
  const py = 'def outer(xs):\n    key = lambda x: x[1]\n\n    @wraps(f)\n    def inner(y):\n        return y\n    return inner\n';
  assert.deepEqual(ids(py, 'm.py'), ['2-2@2 def outer > key', '4-6@6 def outer > def inner']);
  const rs = 'fn run(xs: &[u8]) -> u8 {\n  let hex = |b: u8| b + 1;\n  let mut next = move || {\n    1\n  };\n  fn twice(x: u8) -> u8 {\n    x * 2\n  }\n  twice(hex(next()))\n}\n';
  assert.deepEqual(ids(rs, 'src/lib.rs'), ['2-2@2 fn run > let hex', '3-5@4 fn run > let mut next', '6-8@7 fn run > fn twice']);
  const go = 'package a\n\nfunc Run() int {\n\tinc := func(x int) int {\n\t\treturn x + 1\n\t}\n\tvar dec = func(x int) int { return x - 1 }\n\treturn inc(dec(1))\n}\n';
  assert.deepEqual(ids(go, 'a.go'), ['4-6@5 func Run > inc', '7-7@7 func Run > var dec']);
  const mbt = 'fn run() -> Int {\n  fn twice(x : Int) -> Int {\n    x * 2\n  }\n  let inc = fn(x) { x + 1 }\n  twice(inc(1))\n}\n';
  assert.deepEqual(ids(mbt, 'a.mbt'), ['2-4@3 fn run > fn twice', '5-5@5 fn run > let inc']);
  const ml = 'let run x =\n  let twice y =\n    y * 2\n  in\n  twice x\n';
  assert.deepEqual(ids(ml, 'a.ml'), ['2-4@3 let run > let twice']);
  // a file whose blocks are not read: none
  assert.deepEqual(innerFunctions('a\n', 'notes.txt'), []);
});

test('partLines of a function inside another: by its name, under the names of what holds it, from its first line that runs when called', () => {
  const ts = 'export function outer(xs) {\n  const add = (a, b) => a + b;\n  const fee = (x) => {\n    return x * 2;\n  };\n  return add(fee(1), 2);\n}\nexport function other() {\n  const fee = () => {\n    return 0;\n  };\n}\n';
  const ls = (sel: string) => {
    const r = partLines(ts, 'a.ts', sel);
    return r && [...r].sort((a, b) => a - b);
  };
  // JS/TS: from its head, which V8 runs when it is called (§90: its code may start there); a one-line one, its line
  assert.deepEqual(ls('outer.fee'), [3, 4, 5]);
  assert.deepEqual(ls('outer::fee'), [3, 4, 5]);
  assert.deepEqual(ls('outer > fee'), [3, 4, 5]);
  assert.deepEqual(ls('outer.add'), [2]);
  // a name alone: every function of that name, inside one or not
  assert.deepEqual(ls('fee'), [3, 4, 5, 9, 10, 11]);
  assert.deepEqual(ls('other.fee'), [9, 10, 11]);
  // what holds it: all of it, the function inside too
  assert.deepEqual(ls('outer'), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(ls('other.add'), undefined);
  // Rust: a closure of a method, by its type and the method's name; its body, not its head (a closure's
  // head runs where it is written)
  const rs = 'struct S;\nimpl S {\n  pub fn of(x: &[u8]) -> u8 {\n    let mut entry = || -> Option<u8> {\n      Some(1)\n    };\n    entry().unwrap_or(0)\n  }\n}\n';
  assert.deepEqual([...partLines(rs, 'src/lib.rs', 'S::of::entry')!], [5, 6]);
  assert.deepEqual([...partLines(rs, 'src/lib.rs', 'of.entry')!], [5, 6]);
});

test('a method inside a function, an object\'s or a class\'s, is a function inside it, under the name of what holds it; V8 runs its head when it is called (§94)', () => {
  const src = [
    'export function make(n) {', // 1
    '  const api = {', // 2: holds what is in it
    '    async get(x) {', // 3
    '      return x + n;', // 4
    '    },', // 5
    '    put: (y) => y,', // 6
    '  };', // 7
    '  class Box {', // 8
    '    constructor(v) {', // 9
    '      this.v = v;', // 10
    '    }', // 11
    '    open() {', // 12
    '      return this.v;', // 13
    '    }', // 14
    '  }', // 15
    '  while (n > 9) {', // 16: a statement, no method
    '    n--;', // 17
    '  }', // 18
    '  switch (n) {', // 19
    '    case 0:', // 20
    '      return api;', // 21
    '  }', // 22
    '  return {', // 23: an object of no name: its methods are the function's
    '    size(x) {', // 24
    '      return x;', // 25
    '    },', // 26
    '    box: new Box(n),', // 27
    '  };', // 28
    '}', // 29
    '',
  ].join('\n');
  assert.deepEqual(
    innerFunctions(src, 'm.mjs').map((f) => `${f.from}-${f.to}@${f.head} ${f.id}`),
    [
      '3-5@3 export function make > const api > async get',
      '6-6@6 export function make > const api > put',
      '9-11@9 export function make > class Box > constructor',
      '12-14@12 export function make > class Box > open',
      '24-26@24 export function make > size',
    ],
  );
  const ls = (sel: string) => {
    const r = partLines(src, 'm.mjs', sel);
    return r && [...r].sort((a, b) => a - b);
  };
  assert.deepEqual(ls('make.api.get'), [3, 4, 5]);
  assert.deepEqual(ls('make.get'), [3, 4, 5]);
  assert.deepEqual(ls('make.Box.open'), [12, 13, 14]);
  assert.deepEqual(ls('make.size'), [24, 25, 26]);
  // V8: a method's range starts at its head, so the head line runs when the method does, not when
  // what holds it is made
  const dir = tempDir('proctor-scope-method-');
  writeFileSync(join(dir, 'm.mjs'), src);
  const ran = (call: string) => {
    const out = join(dir, `cov-${call.length}`);
    execFileSync(process.execPath, ['--input-type=module', '-e', `import { make } from './m.mjs';\n${call}`], { cwd: dir, env: { ...process.env, NODE_V8_COVERAGE: out } });
    const script = readdirSync(out)
      .flatMap((f) => (JSON.parse(readFileSync(join(out, f), 'utf8')) as { result: { url: string; functions: Parameters<typeof v8Lines>[1] }[] }).result)
      .find((x) => x.url.endsWith('/m.mjs'))!;
    const run = v8Lines(src, script.functions, 'm.mjs').run;
    return [3, 4, 9, 10, 12, 24, 25].filter((l) => run.has(l));
  };
  assert.deepEqual(ran('make(1);'), [9, 10]);
  assert.deepEqual(ran('make(1).size(2); await make(0).get(1);'), [3, 4, 9, 10, 24, 25]);
  rmSync(dir, { recursive: true, force: true });
});

test('linesBefore: lines of the file now as the lines of the file as it was; a changed line as the lines it replaced, an added one as none', () => {
  const was = 'a\nb\nc\nd\n';
  assert.deepEqual([...linesBefore(was, was, [2, 4])], [2, 4]);
  // two lines added above: what follows is two lines down now
  const now = 'x\ny\na\nb\nC\nd\n';
  assert.deepEqual([...linesBefore(was, now, [3, 4, 6])].sort(), [1, 2, 4]);
  // the added lines come from nothing; the changed one from the one it replaced
  assert.deepEqual([...linesBefore(was, now, [1, 2])], []);
  assert.deepEqual([...linesBefore(was, now, [5])], [3]);
  // lines taken out above
  assert.deepEqual([...linesBefore('p\nq\na\nb\n', 'a\nb\n', [1, 2])], [3, 4]);
});

test('partsOf: a part names its lines as a record ran the file, through its snapshot; with none, the file as it is now (§95)', () => {
  const root = tempDir('proctor-parts-');
  const was = 'export function f() {\n  return a;\n}\n';
  const now = `const a = 1;\n${was}`;
  writeFileSync(join(root, 'm.mjs'), now);
  const map = emptyMap();
  map.snapshots.h = was;
  const at = partsOf(map, root, ['m.mjs:f'])!;
  const lines = [...partLines(now, 'm.mjs', 'f')!];
  assert.ok(lines.length);
  // no snapshot of the file: its lines now (until §95 no test said so: a shift of them went unseen)
  assert.deepEqual([...at('m.mjs', undefined)!], lines);
  assert.deepEqual([...at('m.mjs', 'gone')!], lines);
  // a snapshot from before the line above it: the same lines, one up
  assert.deepEqual([...at('m.mjs', 'h')!], lines.map((l) => l - 1));
  // a file no part names
  assert.equal(at('n.mjs', undefined), undefined);
  rmSync(root, { recursive: true, force: true });
});

test('scope of a function: the tests whose records ran its lines, where the others\' changes moved them; a change of theirs outside it keeps nothing', () => {
  const root = tempDir('proctor-scope-fn-');
  mkdirSync(join(root, 'shop'));
  mkdirSync(join(root, 't'));
  const write = (f: string, text: string) => writeFileSync(join(root, f), text);
  const cart = 'export function total(xs) {\n  return xs.length;\n}\n\nexport function tax(x) {\n  return x * 2;\n}\n';
  write('shop/cart.mjs', cart);
  write('t/shop.test.mjs', 'shop tests\n');
  const all = [
    cov('t/shop.test.mjs', ['total'], { 'shop/cart.mjs': [1, 2] }),
    cov('t/shop.test.mjs', ['tax'], { 'shop/cart.mjs': [5, 6] }),
    cov('t/shop.test.mjs', ['both'], { 'shop/cart.mjs': [1, 2, 5, 6] }),
  ];
  const map = recordRun(emptyMap(), all, { root, suites: [suite], wholeUnits: new Set(['s:t/shop.test.mjs']), wholeSuites: new Set(['s']) });
  const units = new Map([['s', ['t/shop.test.mjs']]]);
  const kept = (scope: string[]) => {
    const r = scopeChoice(map, selectAffected(map, { root, suites: [suite], units }), { root, suites: [suite], scope });
    return { kept: r.sel[0].units.map((u) => u.tests?.map((t) => t.join(' > ')).sort() ?? 'whole'), left: r.left.map((t) => t.name.join(' > ')).sort() };
  };
  // the others changed total and put a line above it (a rebase); my change is in tax
  write('shop/cart.mjs', 'export const RATE = 2;\nexport function total(xs) {\n  return xs.length + 0;\n}\n\nexport function tax(x) {\n  return x * 3;\n}\n');
  // without a scope: all three
  assert.deepEqual(selectAffected(map, { root, suites: [suite], units })[0].units.map((u) => u.picks.length), [3]);
  // tax (now lines 6-8, lines 5-7 when they ran): tax and both, not total, which only their change touched
  assert.deepEqual(kept(['shop/cart.mjs:tax']), { kept: [['both', 'tax']], left: ['total'] });
  assert.deepEqual(kept(['shop/cart.mjs:6-8']), { kept: [['both', 'tax']], left: ['total'] });
  // total: total and both; tax, which my change touched and which runs nothing of total, is left out
  assert.deepEqual(kept(['shop/cart.mjs:total']), { kept: [['both', 'total']], left: ['tax'] });
  // the file whole: all of them; a part and a file together: what either keeps
  assert.deepEqual(kept(['shop/cart.mjs']).kept, ['whole']);
  assert.deepEqual(kept(['shop/cart.mjs:tax', 'shop/']).kept, ['whole']);
  // what is not there now names nothing
  assert.deepEqual(kept(['shop/cart.mjs:gone']).kept, []);
  rmSync(root, { recursive: true, force: true });
});

test('scope of a function of a test file no record measures: its tests whole; of a file no record has, none, and the line says so (§91)', () => {
  const root = tempDir('proctor-scope-own-');
  mkdirSync(join(root, 'shop'));
  mkdirSync(join(root, 't'));
  const write = (f: string, text: string) => writeFileSync(join(root, f), text);
  write('shop/cart.mjs', 'export function total(xs) {\n  return xs.length;\n}\n');
  write('t/shop.test.mjs', "function helper(xs) {\n  return xs;\n}\ntest('total', () => {});\ntest('none', () => {});\n");
  write('t/help.mjs', 'export function made() {\n  return [];\n}\n');
  // the coverage's include is src/ and shop/: the test files are not measured
  const all = [cov('t/shop.test.mjs', ['total'], { 'shop/cart.mjs': [1, 2] }), cov('t/shop.test.mjs', ['none'], {})];
  const map = recordRun(emptyMap(), all, { root, suites: [suite], wholeUnits: new Set(['s:t/shop.test.mjs']), wholeSuites: new Set(['s']) });
  write('shop/cart.mjs', 'export function total(xs) {\n  return xs.length + 0;\n}\n');
  const units = new Map([['s', ['t/shop.test.mjs']]]);
  const r = (scope: string[]) => scopeChoice(map, selectAffected(map, { root, suites: [suite], units }), { root, suites: [suite], scope });
  // which of its tests call helper, no record says: what was selected of the file stays as it was
  const own = r(['t/shop.test.mjs:helper']);
  const sel = selectAffected(map, { root, suites: [suite], units });
  assert.deepEqual(sel[0].units.map((u) => u.picks.map((p) => p.name.join(' > '))), [['total']]);
  assert.deepEqual(own.sel[0].units, sel[0].units);
  assert.deepEqual(own.left, []);
  assert.equal(own.unseen, undefined);
  // a helper file no record ran or read: no test reaches it, and the scope's line says why
  const help = r(['t/help.mjs:made']);
  assert.deepEqual(help.sel[0].units, []);
  assert.deepEqual(help.unseen, ['t/help.mjs']);
  assert.match(scopeText(help, ['t/help.mjs:made']), /no record ran or read t\/help\.mjs \(outside the coverage's include\?\), so no test reaches its part: give the test files that use it$/);
  rmSync(root, { recursive: true, force: true });
});

test('scope of a function inside another: the tests that called it, not those that ran only what holds it', () => {
  const root = tempDir('proctor-scope-inner-');
  mkdirSync(join(root, 'shop'));
  mkdirSync(join(root, 't'));
  const write = (f: string, text: string) => writeFileSync(join(root, f), text);
  // V8: a line that declares a function takes its count; plain never calls off
  write('shop/cart.mjs', 'export function total(xs, coupon) {\n  const off = (x) => {\n    return x - 1;\n  };\n  return coupon ? off(xs.length) : xs.length;\n}\n');
  write('t/shop.test.mjs', 'shop tests\n');
  const map = recordRun(
    emptyMap(),
    [cov('t/shop.test.mjs', ['plain'], { 'shop/cart.mjs': [1, 5] }), cov('t/shop.test.mjs', ['coupon'], { 'shop/cart.mjs': [1, 2, 3, 5] })],
    { root, suites: [suite], wholeUnits: new Set(['s:t/shop.test.mjs']), wholeSuites: new Set(['s']) },
  );
  const units = new Map([['s', ['t/shop.test.mjs']]]);
  const kept = (scope: string[]) => {
    const r = scopeChoice(map, selectAffected(map, { root, suites: [suite], units }), { root, suites: [suite], scope });
    return { kept: r.sel[0].units.map((u) => u.tests?.map((t) => t.join(' > ')).sort() ?? 'whole'), left: r.left.map((t) => t.name.join(' > ')).sort() };
  };
  // the others changed what total returns, a line above it; mine is in off
  write('shop/cart.mjs', '// the cart\nexport function total(xs, coupon) {\n  const off = (x) => {\n    return x - 2;\n  };\n  return coupon ? off(xs.length) : xs.length + 0;\n}\n');
  // total: both, and so the file runs whole
  assert.deepEqual(kept(['shop/cart.mjs:total']), { kept: ['whole'], left: [] });
  assert.deepEqual(kept(['shop/cart.mjs:total.off']), { kept: [['coupon']], left: ['plain'] });
  assert.deepEqual(kept(['shop/cart.mjs:off']), { kept: [['coupon']], left: ['plain'] });
  assert.deepEqual(kept(['shop/cart.mjs:total.gone']).kept, []);
  rmSync(root, { recursive: true, force: true });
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

test('what git ignores is an output, not a change: a checkout without a fixture\'s Cargo.lock or dist/ selects nothing; an input named as it is stays one', () => {
  const root = tempDir('proctor-outputs-');
  for (const d of ['src', 't', 'fx', 'dist']) mkdirSync(join(root, d));
  const write = (f: string, text: string) => writeFileSync(join(root, f), text);
  write('.gitignore', 'fx/Cargo.lock\ndist/\nlocal.json\n');
  write('src/a.mjs', 'export const a = () => 1;\n');
  write('t/a.test.mjs', 'a tests\n');
  write('fx/Cargo.toml', '[package]\n');
  // what cargo writes in the fixture, what a build writes and the test reads (bin/ppr.mjs reads dist/ to see it is stale)
  write('fx/Cargo.lock', 'v1\n');
  write('dist/a.js', 'built\n');
  write('local.json', '{"a":1}\n');
  execFileSync('git', ['init', '-q'], { cwd: root });
  const s: SuiteSpec = { name: 's', adapter: 'command', cwd: '.', coverage: { format: 'v8', path: 'cov', inputs: ['src/**', 't/**', 'fx/**', 'local.json'] } };
  const map = recordRun(emptyMap(), [cov('t/a.test.mjs', ['a'], { 'src/a.mjs': [1] }, { reads: new Set(['dist/a.js']) })], { root, suites: [s], wholeUnits: new Set(['s:t/a.test.mjs']), wholeSuites: new Set(['s']) });
  assert.deepEqual(Object.keys(map.inventory.s).sort(), ['fx/Cargo.lock', 'fx/Cargo.toml', 'local.json', 'src/a.mjs', 't/a.test.mjs']);
  assert.ok(map.entries[0].files['dist/a.js']?.read);
  const units = new Map([['s', ['t/a.test.mjs']]]);
  const picked = (o: { ignored?: (fs: string[]) => Set<string> } = {}) => {
    const c = selectAffected(map, { root, suites: [s], units, ...o })[0];
    return c.whole ?? c.units.map((u) => u.reasons.join('; '));
  };
  // a new checkout (another's state imported): neither is there yet
  rmSync(join(root, 'fx/Cargo.lock'));
  rmSync(join(root, 'dist'), { recursive: true });
  assert.deepEqual(picked(), []);
  // they were the change if git did not ignore them
  assert.equal(picked({ ignored: () => new Set() }), "changed: fx/Cargo.lock (no test's coverage names it)");
  assert.deepEqual(picked({ ignored: (fs) => new Set(fs.filter((f) => f.startsWith('fx/'))) }), ['a: dist/a.js removed']);
  // built again with other content, written again: still outputs
  mkdirSync(join(root, 'dist'));
  write('dist/a.js', 'built again\n');
  write('fx/Cargo.lock', 'v2\n');
  assert.deepEqual(picked(), []);
  // what inputs names as it is, ignored or not, is an input; so is what git does not ignore
  write('local.json', '{"a":2}\n');
  assert.equal(picked(), "changed: local.json (no test's coverage names it)");
  write('local.json', '{"a":1}\n');
  write('fx/Cargo.toml', '[package]\nname = "fx"\n');
  assert.equal(picked(), "changed: fx/Cargo.toml (no test's coverage names it)");
  rmSync(root, { recursive: true, force: true });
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

test('--shard-plan keeps the named tests in scope and checks the assignment even when nothing is affected', () => {
  const dir = nodeProject();
  const plan = ppr(dir, ['shards', '1', '--out', 'split.json']);
  assert.equal(plan.status, 0, plan.stderr);
  const args = ['run', '--shard', '1/1', '--shard-plan', 'split.json'];
  const baseline = ppr(dir, ['run']);
  assert.equal(baseline.status, 0, baseline.stderr);
  const scoped = ppr(dir, [...args, '--scope', 'auth', '--no-record']);
  assert.equal(scoped.status, 0, scoped.stderr);
  assert.match(scoped.stdout, /verdicts: 2 passed, 0 failed/);
  const empty = ppr(dir, [...args, '--affected']);
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stderr, /nothing to run/);

  // A full run has already recorded a newly added unit. The assignment still lacks it.
  writeFileSync(join(dir, 'test/new.test.mjs'), readFileSync(join(dir, 'test/auth.test.mjs')));
  const updated = ppr(dir, ['run']);
  assert.equal(updated.status, 0, updated.stderr);
  const stale = ppr(dir, [...args, '--affected']);
  assert.equal(stale.status, 2, stale.stderr);
  assert.match(stale.stderr, /^error: --shard-plan .*new\.test\.mjs/m);
});

test('a test that ran with no coverage of its own is recorded so, and --affected and --scope keep it until one is (§95)', () => {
  const dir = nodeProject();
  // a title with a line break: TAP writes it with a space, its coverage has it as it is, so no coverage
  // is the case's (until §95 it left no record, and nothing said so)
  writeFileSync(join(dir, 'test/odd.test.mjs'), "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { total } from '../shop/cart.mjs';\ntest('two\\nlines', () => assert.equal(total([1]), 1));\n");
  let r = ppr(dir, ['run']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^coverage: 1 tests ran with no coverage of their own \(test\/odd\.test\.mjs two lines\): --affected and --scope keep them until a run records theirs$/m);
  const map = JSON.parse(readFileSync(join(dir, '.proctor', 'cfg', 'coverage-map.json'), 'utf8')) as CoverageMap;
  // with its outcome and its time, as a test with coverage has (§96: no test looked at its ms)
  assert.deepEqual(map.entries.filter((e) => e.uncovered).map((e) => [e.unit, e.name, Object.keys(e.files), e.ok, typeof e.ms]), [['test/odd.test.mjs', ['two lines'], [], true, 'number']]);
  // nothing changed: it alone, for what it reaches no record says
  r = ppr(dir, ['affected']);
  assert.match(r.stdout, /^affected: 1 of 3 units; 3 recorded tests left out/m);
  assert.match(r.stdout, /^ {2}test\/odd\.test\.mjs p=[\d.]+: two lines: no coverage of its own when it last ran$/m);
  // a scope it may or may not reach keeps it
  r = ppr(dir, ['affected', '--scope', 'auth/login.mjs:login']);
  assert.match(r.stdout, /^ {2}test\/odd\.test\.mjs p=/m);
  // and it runs: the run that has its coverage replaces the record (here none comes again)
  r = ppr(dir, ['run', '--affected']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^coverage: 1 tests ran with no coverage of their own/m);
});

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
  // a function of a file: the tests that ran it (login: login and checkout; nothing of shop)
  r = ppr(dir, ['affected', '--scope', 'auth/login.mjs:login']);
  assert.match(r.stderr, /^scope auth\/login\.mjs:login: 1 units kept; 1 selected tests left out that reach none of it .*: test\/shop\.test\.mjs \[total\]$/m);
  r = ppr(dir, ['affected', '--scope', 'shop/cart.mjs:1-3']);
  assert.match(r.stderr, /^scope shop\/cart\.mjs:1-3: 1 units kept; 0 selected tests left out/m);
  r = ppr(dir, ['run', '--scope', 'auth/login.mjs:logout']);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /^error: --scope: auth\/login\.mjs has nothing named logout$/m);
  // a name two functions have: both are the scope, and it says which; with its outer, one (§93)
  writeFileSync(join(dir, 'auth/twice.mjs'), 'export function a() {\n  const check = (x) => {\n    return x;\n  };\n  return check(1);\n}\nexport function b() {\n  const check = (x) => {\n    return !x;\n  };\n  return check(0);\n}\n');
  r = ppr(dir, ['affected', '--scope', 'auth/twice.mjs:check']);
  assert.match(r.stderr, /^--scope auth\/twice\.mjs:check names 2, each in the scope: export function a > const check; export function b > const check \(to take one, name what holds it: outer\.inner\)$/m);
  r = ppr(dir, ['affected', '--scope', 'auth/twice.mjs:b.check']);
  assert.doesNotMatch(r.stderr, /names \d/);
  rmSync(join(dir, 'auth/twice.mjs'));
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
