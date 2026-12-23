import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { commandAdapter } from '../src/adapters.ts';
import type { CoverageMap, MapFile } from '../src/affected.ts';
import { codeHunks, codeOnly, diffLines, emptyMap, grepOf, inputFiles, recordRun, selectAffected, testParents, touches } from '../src/affected.ts';
import type { Coverage, Span } from '../src/coverage.ts';
import { readV8 } from '../src/coverage.ts';
import type { SuiteSpec } from '../src/model.ts';
import { tempDir } from './tmp.ts';

test('diff: hunks for a change, an insertion, a deletion, two apart', () => {
  assert.deepEqual(diffLines('a\nb\nc', 'a\nb\nc'), []);
  assert.deepEqual(diffLines('a\nb\nc', 'a\nB\nc'), [{ a: 1, b: 2, c: 1, d: 2 }]);
  assert.deepEqual(diffLines('a\nc', 'a\nb\nc'), [{ a: 1, b: 1, c: 1, d: 2 }]);
  assert.deepEqual(diffLines('a\nb\nc', 'a\nc'), [{ a: 1, b: 2, c: 1, d: 1 }]);
  assert.deepEqual(diffLines('a\nb\nc\nd\ne', 'a\nX\nc\nd\nY'), [
    { a: 1, b: 2, c: 1, d: 2 },
    { a: 4, b: 5, c: 4, d: 5 },
  ]);
});

test('diff: the hunks turn the old text into the new one, and keep a longest common subsequence', () => {
  let seed = 7;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed % n;
  };
  const lcs = (A: string[], B: string[]) => {
    const t = Array.from({ length: A.length + 1 }, () => Array.from({ length: B.length + 1 }, () => 0));
    for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) t[i][j] = A[i] === B[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
    return t[0][0];
  };
  for (let n = 0; n < 300; n++) {
    const A = Array.from({ length: rnd(12) }, () => 'abcd'[rnd(4)]);
    const B = Array.from({ length: rnd(12) }, () => 'abcd'[rnd(4)]);
    const hs = diffLines(A.join('\n'), B.join('\n'));
    const [a, b] = [A.join('\n').split('\n'), B.join('\n').split('\n')];
    const out: string[] = [];
    let i = 0;
    for (const h of hs) {
      out.push(...a.slice(i, h.a), ...b.slice(h.c, h.d));
      i = h.b;
    }
    out.push(...a.slice(i));
    assert.deepEqual(out, b, `${A} -> ${B}`);
    const kept = a.length - hs.reduce((x, h) => x + h.b - h.a, 0);
    assert.equal(kept, lcs(a, b), `${A} -> ${B}`);
  }
});

const SRC = ['// one function, two ways out', 'export function f(x) {', "  if (x > 0) return 'pos';", "  return 'neg';", '}', ''].join('\n');
const edit = (from: string, to: string) => {
  assert.equal(SRC.split(from).length, 2);
  return SRC.replace(from, to);
};

test('touches: lines a test ran, not comments, nor lines it did not run', () => {
  const pos: MapFile = { hash: '', lines: [2, 3] };
  assert.equal(touches('f.mjs', pos, SRC, edit('two ways out', 'two exits')), undefined);
  assert.equal(touches('f.mjs', pos, SRC, edit("'neg'", "'NEG'")), undefined);
  assert.deepEqual(touches('f.mjs', pos, SRC, edit("'pos'", "'POS'")), [3]);
  // a deleted line it ran
  assert.deepEqual(touches('f.mjs', pos, SRC, edit("  if (x > 0) return 'pos';\n", '')), [3]);
  // new code between lines: the code around it
  assert.deepEqual(touches('f.mjs', pos, SRC, edit("  return 'neg';", "  x = -x;\n  return 'neg';")), [3]);
  assert.equal(touches('f.mjs', { hash: '', lines: [] }, SRC, edit("  return 'neg';", "  x = -x;\n  return 'neg';")), undefined);
  // a blank line or a comment added is no code
  assert.equal(touches('f.mjs', pos, SRC, edit("  return 'neg';", "  // why\n\n  return 'neg';")), undefined);
});

test('touches: stringifying a C macro argument observes spaces between tokens', () => {
  const src = '#define SHOW(x) #x\nint main(void) { puts(SHOW(a + b)); }\n';
  const ran = { hash: '', lines: [2] };
  assert.deepEqual(touches('m.c', ran, src, src.replace('a + b', 'a+b')), [2]);
  // A definition can also come from a header. Skip parentheses in strings and comments.
  const header = '#include "show.h"\nshow /* ( */ (\n  nested(")", a+b)\n);\n';
  const withSpace = header.replace('a+b', 'a +b');
  const withComment = header.replace('a+b', 'a/* ) */+b');
  assert.deepEqual(codeHunks('m.cpp', header, withSpace), [{ a: 2, b: 3, c: 2, d: 3 }]);
  assert.deepEqual(codeHunks('m.cpp', header, withComment), [{ a: 2, b: 3, c: 2, d: 3 }]);
  assert.deepEqual(codeHunks('m.cpp', withSpace, withComment), []);
  assert.deepEqual(codeHunks('m.c', src, src.replace('a + b', 'a  +  b')), []);
  assert.deepEqual(codeHunks('m.c', 'int x = a + b;', 'int x=a+b;'), []);
  for (const call of ['factory()', 'show\\\n']) {
    const code = `#define show(x) #x\n#define factory() show\nconst char *s = ${call}(a + b);\n`;
    assert.equal(codeHunks('m.h', code, code.replace('a + b', 'a+b')).length, 1, call);
  }
});

test('touches: a new statement at the top of a module runs as it loads, for every test that loaded it, though the code around it did not run', () => {
  const ran: MapFile = { hash: '', lines: [] };
  // after the last function, which the test did not call
  assert.deepEqual(touches('f.mjs', ran, SRC, `${SRC}globalThis.flag = 1;\n`), [5]);
  assert.deepEqual(touches('f.py', ran, 'def f(x):\n    return x\n', 'def f(x):\n    return x\n\nREGISTRY.add(f)\n'), [3]);
  // in place of a function the test did not call
  assert.deepEqual(touches('f.mjs', ran, SRC, SRC.replace(/export function[^]*\}\n/, 'register();\n')), [1]);
  // what does not run as it loads: a new function, a class, a closing bracket, a function's body
  assert.equal(touches('f.mjs', ran, SRC, `${SRC}export function g() {\n  return 1;\n}\n`), undefined);
  assert.equal(touches('f.mjs', ran, SRC, `${SRC}class Box {\n  m() { return 1; }\n}\n`), undefined);
  assert.equal(touches('f.mjs', ran, SRC, edit("  return 'neg';", "  x = -x;\n  return 'neg';")), undefined);
  // a line edited in place, its changed characters not run (V8): as before
  const top = 'export const pick = (a) => (a ? 1 : 2);\n';
  assert.equal(touches('t.mjs', { hash: '', lines: [1], spans: [[0, 30]] }, top, top.replace('2)', '3)')), undefined);
  // not a language whose modules run their top on load
  assert.equal(touches('f.rs', ran, 'fn f() {}\n', 'fn f() {}\nstatic X: i32 = 1;\n'), undefined);
});

test('touches: TS, a change to types alone is no code (type stripping erases it); one to code that bears a type is', () => {
  const ts = [
    'export interface Line {', // 1
    '  sku: string;', // 2
    '  qty: number;', // 3
    '}',
    'export function total(ls: Line[], unit: number): number {', // 5
    '  return ls.reduce((s, l) => s + l.qty * unit, 0);', // 6
    '}',
  ].join('\n');
  // a map from before: its V8 lines held the interface too, run with the module
  const ran: MapFile = { hash: '', lines: [1, 2, 3, 5, 6] };
  const ed = (a: string, b: string) => {
    assert.ok(ts.includes(a), a);
    return ts.replace(a, b);
  };
  assert.equal(touches('c.ts', ran, ts, ed('  qty: number;', '  qty: number | bigint;')), undefined);
  assert.equal(touches('c.ts', ran, ts, ed('  sku: string;\n', '  sku: string;\n  note?: string;\n')), undefined);
  // a type within a line of code: no code either
  assert.equal(touches('c.ts', ran, ts, ed('unit: number): number', 'unit: number): bigint')), undefined);
  assert.deepEqual(touches('c.ts', ran, ts, ed('l.qty * unit', 'l.qty * unit * 2')), [6]);
  assert.deepEqual(touches('c.ts', ran, ts, ed('(ls: Line[], unit: number)', '(ls: Line[], unit = 1)')), [5]);
  // as JS (the same text does not parse): by the lines, as before
  assert.deepEqual(touches('c.js', ran, ts, ed('  qty: number;', '  qty: number | bigint;')), [3]);
});

test('touches: TS, the types within a line of code are no code: annotations, type arguments, as, !, modifiers, implements', () => {
  const ts = [
    'export class Cart<T extends Item = Item> implements Totals {', // 1
    '  private readonly lines: T[] = [];', // 2
    '  constructor(public owner?: string) {}', // 3: a parameter property, code
    '  add(line: T, n?: number): this {', // 4
    '    this.lines.push({ ...line, qty: n ?? 1 } as T);', // 5
    '    return this;', // 6
    '  }',
    '  total(): number { // the sum', // 8
    '    return this.lines.reduce((s, l) => s + l.qty, 0)!;', // 9
    '  }',
    '}',
  ].join('\n');
  const ran: MapFile = { hash: '', lines: [1, 2, 3, 4, 5, 6, 8, 9] };
  const ed = (a: string, b: string) => {
    assert.ok(ts.includes(a), a);
    return ts.replace(a, b);
  };
  for (const [a, b] of [
    ['<T extends Item = Item>', '<T extends Item>'],
    [' implements Totals', ' implements Totals, Named'],
    [' implements Totals', ''],
    ['export class', 'export abstract class'],
    ['private readonly lines', 'protected lines'],
    ['private readonly lines', 'lines'],
    ['n?: number): this', 'n?: number | bigint): Cart<T>'],
    ['n?: number', 'n: number'],
    ['line: T,', 'line,'],
    [' as T)', ' as unknown as T)'],
    [' as T)', ')'],
    ['total(): number {', 'total() {'],
    ['0)!;', '0);'],
    ['(s, l) =>', '(s: number, l: T): number =>'],
    ['total(): number { // the sum', 'total(): bigint { // the total'],
  ])
    for (const f of [ran, { ...ran, spans: [[0, ts.length]] as Span[] }]) assert.equal(touches('c.ts', f, ts, ed(a, b)), undefined, `${a} -> ${b}`);
  // its code: a parameter property, a value
  assert.deepEqual(touches('c.ts', ran, ts, ed('public owner?', 'owner?')), [3]);
  assert.deepEqual(touches('c.ts', ran, ts, ed('n ?? 1 } as T', 'n ?? 2 } as T')), [5]);
  assert.deepEqual(touches('c.ts', ran, ts, ed('n?: number): this {', 'n = 1): this {')), [4]);
  // decorators: tsc's emitDecoratorMetadata emits the types of the class's members, which run then
  const svc = ['@Injectable()', 'export class Svc {', '  constructor(private repo: Repo) {}', '  find(id: string): Item { return this.repo.get(id); }', '}'].join('\n');
  const at: MapFile = { hash: '', lines: [1, 2, 3, 4] };
  assert.deepEqual(touches('s.ts', at, svc, svc.replace('repo: Repo', 'repo: OtherRepo')), [3]);
  assert.deepEqual(touches('s.ts', at, svc, svc.replace('): Item {', '): Thing {')), [4]);
  // a type test's types are what it tests; a file a test read, or an input, keeps them too (types false)
  const td = ['import { expectTypeOf } from "vitest";', 'expectTypeOf(total).returns.toEqualTypeOf<number>();'].join('\n');
  const td2 = td.replace('<number>', '<bigint>');
  assert.equal(codeHunks('t.ts', td, td2).length, 0);
  assert.equal(codeHunks('t.test-d.ts', td, td2).length, 1);
  assert.equal(codeHunks('t.ts', td, td2, false).length, 1);
});

test('touches: TS, a change to a const enum (no code: tsc erases it) touches every test that loaded the file, as an import', () => {
  const ts = [
    'export const enum Dir {', // 1
    '  Up = 1,', // 2
    '  Down,', // 3
    '}',
    'export enum G { C }', // 5
    'export function f(d: Dir) {', // 6
    '  return d === Dir.Up ? 1 : G.C;', // 7
    '}',
  ].join('\n');
  const ed = (a: string, b: string) => {
    assert.ok(ts.includes(a), a);
    return ts.replace(a, b);
  };
  // a test that loaded it and called f, and one that only loaded it: the const enum's values are f's
  for (const ran of [{ hash: '', lines: [5, 6, 7] }, { hash: '', lines: [5] }] as MapFile[]) {
    assert.deepEqual(touches('d.ts', ran, ts, ed('Up = 1', 'Up = 2')), [2]);
    assert.deepEqual(touches('d.ts', ran, ts, ed('  Down,', '  Down,\n  Left,')), [3]);
    assert.equal(touches('d.ts', ran, ts, ed('Up = 1,', 'Up = 1, // north')), undefined);
  }
  // an enum is code: the tests that ran its line
  assert.deepEqual(touches('d.ts', { hash: '', lines: [5, 6, 7] }, ts, ed('{ C }', '{ C = 5 }')), [5]);
});

test('touches: a comment after code on its line is no code, nor one opened and closed in other hunks', () => {
  const pos: MapFile = { hash: '', lines: [2, 3, 4] };
  const spans: Span[] = [[0, SRC.length]];
  for (const f of [pos, { ...pos, spans }]) {
    // added, edited, removed
    const commented = edit("  return 'neg';", "  return 'neg'; // the rest");
    assert.equal(touches('f.mjs', f, SRC, commented), undefined);
    assert.equal(touches('f.mjs', f, commented, commented.replace('the rest', 'all else')), undefined);
    assert.equal(touches('f.mjs', f, commented, SRC), undefined);
    assert.equal(touches('f.mjs', f, SRC, edit("  if (x > 0) return 'pos';", "  if (x > 0) /* a */ return 'pos';")), undefined);
    // code with it, or a // in a string
    assert.deepEqual(touches('f.mjs', f, SRC, edit("  return 'neg';", "  return 'NEG'; // the rest")), [4]);
    assert.deepEqual(touches('f.mjs', f, SRC, edit("'neg'", "'neg // not a comment'")), [4]);
  }
  // a comment that opens in one hunk and closes in another comments out the lines between
  const out = edit("  if (x > 0) return 'pos';\n  return 'neg';", "  /*\n  if (x > 0) return 'pos';\n  */\n  return 'neg';");
  for (const spans of [undefined, [[0, SRC.length]] as Span[]]) {
    assert.deepEqual(touches('f.mjs', { ...pos, spans }, SRC, out), [3]);
    // and code where there was none, out of a comment: the code around it (as the test ran on it: 2 and 6)
    assert.deepEqual(touches('f.mjs', { hash: '', lines: [2, 6], spans }, out, SRC), [2, 6]);
  }
  // Python and Go, by lines
  const py = ['def f(x):', "    if x > 0: return 'pos'  # up", "    return '#neg'", ''].join('\n');
  const pyRan: MapFile = { hash: '', lines: [2, 3] };
  assert.equal(touches('a.py', pyRan, py, py.replace('# up', '# above zero')), undefined);
  assert.deepEqual(touches('a.py', pyRan, py, py.replace("'#neg'", "'#NEG'")), [3]);
  const go = ['package s', '', 'func F(x int) string {', '\tif x > 0 {', '\t\treturn "pos" // up', '\t}', '\treturn `neg', '// not a comment`', '}', ''].join('\n');
  const goRan: MapFile = { hash: '', lines: [4, 5, 7, 8] };
  assert.equal(touches('a.go', goRan, go, go.replace('// up', '// above zero')), undefined);
  assert.deepEqual(touches('a.go', goRan, go, go.replace('// not a comment', '// NOT a comment')), [8]);
});

test('touches: a new function under a new name touches nothing until something calls it', () => {
  // what every importer ran: the top-level statements around the insertion
  const js = ['const LIMIT = 10;', '', 'export function search(q) {', "  return q.split(' ').slice(0, LIMIT);", '}', ''].join('\n');
  const all: MapFile = { hash: '', lines: [1, 3, 4] };
  const at = (text: string, add: string) => text.replace('\n\n', `\n\n${add}\n\n`);
  assert.equal(touches('a.ts', all, js, at(js, '/** the words of a search */\nconst wordsOf = (q: string): string[] => q.split(/\\s+/);')), undefined);
  assert.equal(touches('a.ts', all, js, at(js, 'function wordsOf(q) {\n  return q.split(/\\s+/);\n}')), undefined);
  assert.equal(touches('a.ts', all, js, at(js, 'const LIMITS = (q) => q;\nconst search2 = (q) => LIMIT;')), undefined);
  // a name the old code used (a global it shadows), code that runs on import: the lines around it
  const uses = js.replace("q.split(' ')", 'words(q)');
  assert.deepEqual(touches('a.ts', all, uses, at(uses, 'const words = (q) => q.split(/\\s+/);')), [1, 3]);
  assert.deepEqual(touches('a.ts', all, js, at(js, 'const wordsOf = (q) => q.split(/\\s+/);\nconst ALL = wordsOf(\'a b\');')), [1, 3]);
  const py = ['LIMIT = 10', '', '', 'def search(q):', '    return q.split()[:LIMIT]', ''].join('\n');
  const pyAll: MapFile = { hash: '', lines: [1, 4, 5] };
  const pyAt = (add: string) => py.replace('\n\n\n', `\n\n\n${add}\n\n\n`);
  assert.equal(touches('a.py', pyAll, py, pyAt('def words(q):\n    return q.split()')), undefined);
  // a decorator runs on import
  assert.deepEqual(touches('a.py', pyAll, py, pyAt('@register\ndef words(q):\n    return q.split()')), [1, 4]);
  // Go: a function, not a method (it may make a type satisfy an interface)
  const go = ['package s', '', 'type T struct{}', '', 'func Search(q string) int {', '\treturn len(q)', '}', ''].join('\n');
  const goAll: MapFile = { hash: '', lines: [5, 6, 7] };
  const goAt = (add: string) => go.replace('type T struct{}\n\n', `type T struct{}\n\n${add}\n\n`);
  assert.equal(touches('a.go', goAll, go, goAt('func words(q string) []string {\n\treturn nil\n}')), undefined);
  assert.deepEqual(touches('a.go', goAll, go, goAt('func (T) String() string {\n\treturn "t"\n}')), [5]);
});

test('touches: with V8 spans, the characters a test ran within a line', () => {
  // x <= 0: the if ran, its return did not
  const ret = SRC.indexOf("return 'pos'");
  const end = ret + "return 'pos';".length;
  const spans: Span[] = [
    [SRC.indexOf('export'), ret],
    [end, SRC.lastIndexOf('}') + 1],
  ];
  const neg: MapFile = { hash: '', lines: [2, 3, 4], spans };
  assert.equal(touches('f.mjs', neg, SRC, edit("'pos'", "'POS'")), undefined);
  assert.deepEqual(touches('f.mjs', neg, SRC, edit('x > 0', 'x >= 0')), [3]);
  assert.deepEqual(touches('f.mjs', neg, SRC, edit("'neg'", "'NEG'")), [4]);
  // lines only: the whole line
  assert.deepEqual(touches('f.mjs', { hash: '', lines: [2, 3, 4] }, SRC, edit("'pos'", "'POS'")), [3]);
});

test('touches: an import or re-export, for every test that loaded the module', () => {
  const src = ["import { a } from './a.mjs';", 'import {', '  b,', "} from './b.mjs';", '', 'export function f() {', '  return a + b;', '}', "export { c } from './c.mjs';", ''].join('\n');
  // loaded, and ran no line V8 counts
  const loaded: MapFile = { hash: '', lines: [] };
  assert.deepEqual(touches('m.mjs', loaded, src, src.replace("'./a.mjs'", "'./a2.mjs'")), [1]);
  assert.deepEqual(touches('m.mjs', loaded, src, src.replace('  b,', '  b as b0,')), [3]);
  assert.deepEqual(touches('m.mjs', loaded, src, `import './side.mjs';\n${src}`), [1]);
  assert.deepEqual(touches('m.mjs', loaded, src, src.replace("export { c } from './c.mjs';\n", '')), [9]);
  // the function's code, not run: nothing
  assert.equal(touches('m.mjs', loaded, src, src.replace('a + b', 'a - b')), undefined);
  // only in JS and TS
  assert.equal(touches('m.py', loaded, 'import os\n', 'import sys\n'), undefined);
});

test('touches: require is code V8 counts: at the top of a module, every test that loaded it; in a function, those that called it', () => {
  const dir = tempDir('ppr-require-');
  const src = ["const b = require('./b.cjs');", 'function lazy() {', "  const c = require('./c.cjs');", '  return c.v;', '}', 'module.exports = { f: () => b.v + 1, lazy };', ''].join('\n');
  writeFileSync(join(dir, 'a.cjs'), src);
  writeFileSync(join(dir, 'b.cjs'), 'module.exports = { v: 1 };\n');
  writeFileSync(join(dir, 'c.cjs'), 'module.exports = { v: 2 };\n');
  writeFileSync(join(dir, 't.cjs'), "const a = require('./a.cjs');\nrequire('node:assert').equal(a.f(), 2);\n");
  const r = spawnSync(process.execPath, ['t.cjs'], { cwd: dir, env: { ...process.env, NODE_V8_COVERAGE: join(dir, 'cov') } });
  assert.equal(r.status, 0, String(r.stderr));
  const [c] = readV8(join(dir, 'cov'), { suite: 's', root: dir, unit: 't.cjs', name: ['t'] });
  const lines = [...c.lines.get('a.cjs')!];
  const f: MapFile = { hash: '', lines };
  assert.deepEqual(touches('a.cjs', f, src, src.replace("'./b.cjs'", "'./b2.cjs'")), [1]);
  assert.equal(touches('a.cjs', f, src, src.replace("'./c.cjs'", "'./c2.cjs'")), undefined);
});

// a project: two sources, two test files, a page no coverage names
function project() {
  const root = tempDir('proctor-aff-');
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 't'));
  writeFileSync(join(root, 'src/a.mjs'), SRC);
  writeFileSync(join(root, 'src/b.mjs'), 'export const b = () => 1;\n');
  writeFileSync(join(root, 't/a.test.mjs'), 'a tests\n');
  writeFileSync(join(root, 't/b.test.mjs'), 'b tests\n');
  writeFileSync(join(root, 'page.html'), '<p>hi</p>\n');
  const suite: SuiteSpec = { name: 's', adapter: 'command', cwd: '.', coverage: { format: 'v8', path: 'cov', inputs: ['src/**', 't/**', 'page.html'] } };
  const cov = (unit: string, name: string[], files: Record<string, number[]>, ok = true, ms = 100): Coverage => ({
    suite: 's',
    unit,
    name,
    lines: new Map(Object.entries(files).map(([f, ls]) => [f, new Set(ls)])),
    executable: new Map(Object.entries(files).map(([f]) => [f, new Set([1, 2, 3, 4])])),
    ok,
    ms,
  });
  const all = [cov('t/a.test.mjs', ['a pos'], { 'src/a.mjs': [2, 3] }), cov('t/a.test.mjs', ['a neg'], { 'src/a.mjs': [2, 3, 4], 'src/b.mjs': [1] }, true, 200), cov('t/b.test.mjs', ['b'], { 'src/b.mjs': [1] }, true, 50)];
  const units = () => new Map([['s', ['t/a.test.mjs', 't/b.test.mjs', ...(existsSync(join(root, 't/c.test.mjs')) ? ['t/c.test.mjs'] : [])]]]);
  const map = recordRun(emptyMap(), all, { root, suites: [suite], wholeUnits: new Set(['s:t/a.test.mjs', 's:t/b.test.mjs']), wholeSuites: new Set(['s']) });
  const select = (m: CoverageMap = map) => selectAffected(m, { root, suites: [suite], units: units() })[0];
  const write = (f: string, text: string) => writeFileSync(join(root, f), text);
  return { root, suite, cov, all, map, select, write };
}
test('select: nothing changed, nothing runs; a suite with no coverage or no record runs whole', () => {
  const p = project();
  const c = p.select();
  assert.equal(c.whole, undefined);
  assert.deepEqual(c.units, []);
  assert.equal(c.skipped.length, 3);
  const plain = { ...p.suite, coverage: undefined };
  assert.equal(selectAffected(p.map, { root: p.root, suites: [plain], units: new Map([['s', ['t/a.test.mjs']]]) })[0].whole, 'no coverage');
  assert.equal(p.select(emptyMap()).whole, 'not recorded yet');
  // a comment only
  p.write('src/a.mjs', edit('two ways out', 'two exits'));
  assert.deepEqual(p.select().units, []);
});

test('select: the tests whose lines changed, by name within a unit, the unit whole when all of it', () => {
  const p = project();
  p.write('src/a.mjs', edit("'neg'", "'NEG'"));
  const c = p.select();
  assert.deepEqual(
    c.units.map((u) => [u.unit, u.tests, u.ms, u.wholeMs]),
    [['t/a.test.mjs', [['a neg']], 200, 300]],
  );
  assert.match(c.units[0].reasons[0], /^a neg: src\/a\.mjs:4$/);
  p.write('src/a.mjs', SRC);
  p.write('src/b.mjs', 'export const b = () => 2;\n');
  assert.deepEqual(
    p.select().units.map((u) => [u.unit, u.tests]),
    [
      ['t/a.test.mjs', [['a neg']]],
      ['t/b.test.mjs', undefined],
    ],
  );
  // a line both ran: the unit whole
  p.write('src/b.mjs', 'export const b = () => 1;\n');
  p.write('src/a.mjs', edit('x > 0', 'x >= 0'));
  assert.deepEqual(
    p.select().units.map((u) => [u.unit, u.tests]),
    [['t/a.test.mjs', undefined]],
  );
});

test('select: a changed or new test file, a failure, a changed input no coverage names', () => {
  const p = project();
  p.write('t/b.test.mjs', 'b tests, more\n');
  assert.deepEqual(
    p.select().units.map((u) => [u.unit, u.reasons]),
    [['t/b.test.mjs', ['test file changed']]],
  );
  p.write('t/b.test.mjs', 'b tests\n');
  p.write('t/c.test.mjs', 'c tests\n');
  assert.deepEqual(
    p.select().units.map((u) => [u.unit, u.reasons]),
    [['t/c.test.mjs', ['new test file']]],
  );
  rmSync(join(p.root, 't/c.test.mjs'));
  // b failed in a run of b alone: it runs again, the rest stays as it was
  const failed = recordRun(structuredClone(p.map), [p.cov('t/b.test.mjs', ['b'], { 'src/b.mjs': [1] }, false)], { root: p.root, suites: [p.suite], wholeUnits: new Set(['s:t/b.test.mjs']), wholeSuites: new Set() });
  assert.equal(failed.entries.length, 3);
  assert.deepEqual(
    p.select(failed).units.map((u) => [u.unit, u.reasons]),
    [['t/b.test.mjs', ['b: failed last time']]],
  );
  p.write('page.html', '<p>hello</p>\n');
  const c = p.select();
  assert.match(c.whole ?? '', /page\.html/);
  assert.equal(c.units.length, 2);
});

test('record: entries replaced by key, gone when their unit ran whole without them, snapshots collected', () => {
  const p = project();
  // 5 files: two sources, two test files, the page (inventory)
  assert.equal(Object.keys(p.map.snapshots).length, 5);
  const m = structuredClone(p.map);
  // a ran only 'a pos' (a filtered run): 'a neg' stays
  recordRun(m, [p.all[0]], { root: p.root, suites: [p.suite], wholeUnits: new Set(), wholeSuites: new Set() });
  assert.deepEqual(m.entries.map((e) => e.name.join()).sort(), ['a neg', 'a pos', 'b']);
  // a ran whole and 'a neg' is gone from it
  recordRun(m, [p.all[0]], { root: p.root, suites: [p.suite], wholeUnits: new Set(['s:t/a.test.mjs']), wholeSuites: new Set() });
  assert.deepEqual(m.entries.map((e) => e.name.join()).sort(), ['a pos', 'b']);
  // a source changes and everything runs again: the old snapshot goes
  p.write('src/a.mjs', edit("'neg'", "'NEG'"));
  recordRun(m, p.all, { root: p.root, suites: [p.suite], wholeUnits: new Set(['s:t/a.test.mjs', 's:t/b.test.mjs']), wholeSuites: new Set(['s']) });
  assert.equal(m.entries.length, 3);
  assert.equal(Object.keys(m.snapshots).length, 5);
  assert.ok(Object.values(m.snapshots).includes(edit("'neg'", "'NEG'")));
  assert.ok(!Object.values(m.snapshots).includes(SRC));
  assert.deepEqual(p.select(m).units, []);
});

test('grep: test names as one escaped alternation; the command drops a {grep} argument without one', () => {
  const g = grepOf([['a', 'b (1)'], ['c.d']]);
  assert.equal(g, 'a b \\(1\\)|c\\.d');
  assert.ok(new RegExp(g).test('a b (1)'));
  assert.ok(!new RegExp(g).test('cxd'));
  const a = commandAdapter({ run: ['r', '--grep={grep}', '{units}'], format: 'tap' }, '/R');
  assert.deepEqual(a.invocation('/c', ['u'], 1, '/o').argv, ['r', 'u']);
  assert.deepEqual(a.invocation('/c', ['u'], 1, '/o', g).argv, ['r', `--grep=${g}`, 'u']);
});

test('select: not JS, a const no coverage counts selects the tests whose code names it', () => {
  const root = tempDir('proctor-aff-rs-');
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'tests'));
  const lib = 'pub const RESTOCK: u32 = 10;\npub const OTHER: u32 = 5;\n\npub fn restock(s: u32) -> u32 {\n    s + RESTOCK\n}\n\npub fn take(s: u32) -> u32 {\n    s - 1\n}\n';
  writeFileSync(join(root, 'src/lib.rs'), lib);
  writeFileSync(join(root, 'tests/stock.rs'), 'use stock::*;\n\n#[test]\nfn restock_twice() {\n    assert_eq!(restock(restock(0)), 20);\n}\n\n#[test]\nfn takes() {\n    assert_eq!(take(1), 0);\n}\n');
  const suite: SuiteSpec = { name: 'r', adapter: 'command', cwd: '.', coverage: { format: 'lcov', path: 'cov', inputs: ['src/**', 'tests/**'] } };
  const cov = (name: string, ran: number[]): Coverage => ({
    suite: 'r',
    unit: 'tests/stock.rs',
    name: [name],
    lines: new Map([['src/lib.rs', new Set(ran)]]),
    executable: new Map([['src/lib.rs', new Set([4, 5, 6, 8, 9, 10])]]),
    ok: true,
    ms: 10,
  });
  const map = recordRun(emptyMap(), [cov('restock_twice', [4, 5, 6]), cov('takes', [8, 9, 10])], { root, suites: [suite], wholeUnits: new Set(['r:tests/stock.rs']), wholeSuites: new Set(['r']) });
  const units = new Map([['r', ['tests/stock.rs']]]);
  const select = (unmeasured?: boolean) => selectAffected(map, { root, suites: [suite], units, ...(unmeasured === false ? { unmeasured } : {}) })[0];
  const names = (c: ReturnType<typeof select>) => c.units.flatMap((u) => u.picks.map((p) => p.name.join(' > ')));
  try {
    writeFileSync(join(root, 'src/lib.rs'), lib.replace('RESTOCK: u32 = 10', 'RESTOCK: u32 = 11'));
    assert.deepEqual(names(select()), ['restock_twice']);
    assert.match(select().units[0].reasons[0], /src\/lib\.rs:1/);
    // before the rule: no coverage counts line 1, so nothing ran it
    assert.deepEqual(names(select(false)), []);
    // a const no test's code names
    writeFileSync(join(root, 'src/lib.rs'), lib.replace('OTHER: u32 = 5', 'OTHER: u32 = 6'));
    assert.deepEqual(names(select()), []);
    // code the coverage counts stays with the coverage: only the test that ran it
    writeFileSync(join(root, 'src/lib.rs'), lib.replace('s - 1', 's - 2'));
    assert.deepEqual(names(select()), ['takes']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('select: not JS, a const a test names in its own code selects that test, not the others of its file (§91)', () => {
  const root = tempDir('proctor-aff-rs-own-');
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'tests'));
  const lib = 'pub const OTHER: u32 = 5;\n\npub fn take(s: u32) -> u32 {\n    s - 1\n}\n';
  writeFileSync(join(root, 'src/lib.rs'), lib);
  writeFileSync(join(root, 'tests/stock.rs'), 'use stock::*;\n\n#[test]\nfn other_is_five() {\n    assert_eq!(OTHER + take(1), 5);\n}\n\n#[test]\nfn takes() {\n    assert_eq!(take(1), 0);\n}\n');
  const suite: SuiteSpec = { name: 'r', adapter: 'command', cwd: '.', coverage: { format: 'lcov', path: 'cov', inputs: ['src/**', 'tests/**'] } };
  // both ran take, and only take: the coverage measures no line of OTHER
  const cov = (name: string): Coverage => ({
    suite: 'r',
    unit: 'tests/stock.rs',
    name: [name],
    lines: new Map([['src/lib.rs', new Set([3, 4, 5])]]),
    executable: new Map([['src/lib.rs', new Set([3, 4, 5])]]),
    ok: true,
    ms: 10,
  });
  const map = recordRun(emptyMap(), [cov('other_is_five'), cov('takes')], { root, suites: [suite], wholeUnits: new Set(['r:tests/stock.rs']), wholeSuites: new Set(['r']) });
  const units = new Map([['r', ['tests/stock.rs']]]);
  const names = () => selectAffected(map, { root, suites: [suite], units })[0].units.flatMap((u) => u.picks.map((p) => p.name.join(' > ')));
  try {
    // the test file as the test ran, its own block: other_is_five names OTHER, takes does not
    writeFileSync(join(root, 'src/lib.rs'), lib.replace('OTHER: u32 = 5', 'OTHER: u32 = 6'));
    assert.deepEqual(names(), ['other_is_five']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('select: a test file whose blocks are read, coverage per test: only the tests whose own blocks changed', () => {
  const root = tempDir('proctor-aff-unit-');
  mkdirSync(join(root, 'src'));
  const lib = `/// How many items a restock adds.
pub const RESTOCK: u32 = 10;

pub fn restock(s: u32) -> u32 {
    s + RESTOCK
}

pub fn race() -> u64 {
    7
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restock_adds() {
        assert_eq!(restock(5), 15);
    }

    #[test]
    fn race_is_in_range() {
        assert!(race() < 100);
    }
}
`;
  writeFileSync(join(root, 'src/lib.rs'), lib);
  const suite: SuiteSpec = { name: 'r', adapter: 'command', cwd: '.', coverage: { format: 'llvm', path: 'cov', inputs: ['src/**'] } };
  const cov = (name: string[], ran: number[]): Coverage => ({
    suite: 'r',
    unit: 'src/lib.rs',
    name,
    lines: new Map([['src/lib.rs', new Set(ran)]]),
    executable: new Map([['src/lib.rs', new Set([4, 5, 6, 8, 9, 10, 17, 18, 19, 22, 23, 24])]]),
    ok: true,
    ms: 10,
  });
  const map = recordRun(emptyMap(), [cov(['tests', 'restock_adds'], [4, 5, 6, 17, 18, 19]), cov(['tests', 'race_is_in_range'], [8, 9, 10, 22, 23, 24])], { root, suites: [suite], wholeUnits: new Set(['r:src/lib.rs']), wholeSuites: new Set(['r']) });
  const units = new Map([['r', ['src/lib.rs']]]);
  const select = (unitBlocks?: boolean) => selectAffected(map, { root, suites: [suite], units, ...(unitBlocks === false ? { unitBlocks } : {}) })[0];
  const names = (c: ReturnType<typeof select>) => c.units.flatMap((u) => (u.tests ?? (u.picks.length ? u.picks.map((p) => p.name) : [])).map((n) => n.join(' > ')));
  const write = (t: string) => writeFileSync(join(root, 'src/lib.rs'), t);
  try {
    // a comment: nothing, by the blocks or by the code without comments (§45)
    write(lib.replace('How many items a restock adds', 'How many items one restock adds'));
    assert.deepEqual(select().units, []);
    assert.deepEqual(select(false).units, []);
    // before the blocks, a change of code the test does not reach: the unit whole
    write(lib.replace('assert!(race() < 100)', 'assert!(race() < 101)'));
    assert.deepEqual(names(select()), ['tests > race_is_in_range']);
    assert.equal(select(false).units[0].reasons[0], 'test file changed');
    // one test's body: that test
    write(lib.replace('assert_eq!(restock(5), 15)', 'assert_eq!(restock(5), 16)'));
    assert.deepEqual(names(select()), ['tests > restock_adds']);
    assert.match(select().units[0].reasons[0], /test file changed: src\/lib\.rs:18/);
    assert.equal(select().units[0].picks[0].kind, 'unit');
    // the const only one test's code names: that test
    write(lib.replace('RESTOCK: u32 = 10', 'RESTOCK: u32 = 11'));
    assert.deepEqual(names(select()), ['tests > restock_adds']);
    // code both ran: both (by their lines, as any source)
    write(lib.replace('    use super::*;\n', '    use super::*;\n    use std::fmt;\n'));
    assert.deepEqual(names(select()).sort(), ['tests > race_is_in_range', 'tests > restock_adds']);
    // a new test: the unit whole, so that it runs
    write(lib.replace('    #[test]\n    fn race_is_in_range', '    #[test]\n    fn restock_twice() {\n        assert_eq!(restock(restock(0)), 20);\n    }\n\n    #[test]\n    fn race_is_in_range'));
    assert.equal(select().units[0].reasons[0], 'test file changed');
    // a renamed test too
    write(lib.replace('fn race_is_in_range', 'fn race_is_small'));
    assert.equal(select().units[0].reasons[0], 'test file changed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('affected: inputs reach beside the suite with .., and !glob leaves files out', () => {
  const root = tempDir('proctor-inputs-');
  try {
    for (const f of ['app/src/a.go', 'app/src/a_test.go', 'app/go.mod', 'contracts/quotes/x.json', 'contracts/notes.md', 'other/b.go']) {
      mkdirSync(join(root, f, '..'), { recursive: true });
      writeFileSync(join(root, f), 'x\n');
    }
    const suite = (inputs?: string[]) => ({ name: 's', adapter: 'command' as const, cwd: 'app', ...(inputs ? { coverage: { format: 'go' as const, path: 'c', inputs } } : {}) });
    assert.deepEqual(inputFiles(root, suite()), ['app/go.mod', 'app/src/a.go', 'app/src/a_test.go']);
    assert.deepEqual(inputFiles(root, suite(['**', '../contracts/quotes/**', '!**/*_test.go'])), ['app/go.mod', 'app/src/a.go', 'contracts/quotes/x.json']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('affected: an input whose comments alone changed runs nothing; its code, or a file of unknown comments, the suite whole', () => {
  const root = tempDir('proctor-inputs-code-');
  try {
    const files: Record<string, string> = {
      'src/a.mjs': 'export const a = () => 1;\n',
      't/a.test.mjs': 'a tests\n',
      'srv/main.rs': '/// The bulk threshold.\n#[derive(Debug)]\nstruct S;\nconst BULK: u32 = 5; // copies\n',
      'srv/style.css': '/* ink */\n.ink { color: #222; }\n',
      'page.html': '<!-- hi -->\n<p>hi</p>\n',
      'ci.yml': 'run: |\n  # step one\n  make # all\n',
      'docs.py': 's = """\n# a heading\n"""\n',
      Dockerfile: 'FROM node:22\nRUN <<EOF\n# the setup\nnpm ci\nEOF\n',
      'db/schema.sql': "CREATE TABLE b (t text DEFAULT '-- none');\n",
      'lib/q.rb': 'Q = <<~SQL\n  # the rows\n  SELECT 1\nSQL\n',
      'App.java': 'class App {\n  String q = """\n    // the rows\n    """;\n}\n',
      'tool.pl': 'print 1;\n',
    };
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(join(root, f, '..'), { recursive: true });
      writeFileSync(join(root, f), text);
    }
    const suite: SuiteSpec = { name: 's', adapter: 'command', cwd: '.', coverage: { format: 'v8', path: 'cov', inputs: ['**'] } };
    const cov: Coverage = { suite: 's', unit: 't/a.test.mjs', name: ['a'], lines: new Map([['src/a.mjs', new Set([1])]]), executable: new Map([['src/a.mjs', new Set([1])]]), ok: true, ms: 10 };
    const map = recordRun(emptyMap(), [cov], { root, suites: [suite], wholeUnits: new Set(['s:t/a.test.mjs']), wholeSuites: new Set(['s']) });
    const whole = () => selectAffected(map, { root, suites: [suite], units: new Map([['s', ['t/a.test.mjs']]]) })[0].whole;
    const write = (f: string, text: string) => writeFileSync(join(root, f), text);
    assert.equal(whole(), undefined);
    // a doc comment reworded, a comment line and a blank line added: no code changed
    write('srv/main.rs', '/// The bulk threshold: copies of one book.\n\n// tuned in 2026\n#[derive(Debug)]\nstruct S;\nconst BULK: u32 = 5; // copies\n');
    assert.equal(whole(), undefined);
    // an attribute is code; a comment after code on its line is not (src/comments.ts), but the code before it is
    write('srv/main.rs', '/// The bulk threshold.\n#[derive(Debug, Clone)]\nstruct S;\nconst BULK: u32 = 5; // copies\n');
    assert.match(whole() ?? '', /srv\/main\.rs/);
    write('srv/main.rs', '/// The bulk threshold.\n#[derive(Debug)]\nstruct S;\nconst BULK: u32 = 5; // units\n');
    assert.equal(whole(), undefined);
    write('srv/main.rs', '/// The bulk threshold.\n#[derive(Debug)]\nstruct S;\nconst BULK: u32 = 6; // units\n');
    assert.match(whole() ?? '', /srv\/main\.rs/);
    write('srv/main.rs', files['srv/main.rs']);
    write('srv/style.css', '/*\n * the ink\n */\n.ink { color: #222; }\n');
    assert.equal(whole(), undefined);
    write('srv/style.css', '.ink { color: #111; }\n');
    assert.match(whole() ?? '', /srv\/style\.css/);
    write('srv/style.css', files['srv/style.css']);
    // HTML: its comments, not an attribute's text
    write('page.html', '<!-- hello -->\n<p>hi</p>\n');
    assert.equal(whole(), undefined);
    write('page.html', '<!-- hello -->\n<p title="<!-- x -->">hi</p>\n');
    assert.match(whole() ?? '', /page\.html/);
    write('page.html', files['page.html']);
    // a line that starts as a comment does but is in a string (a YAML block scalar, a Python string): code
    write('ci.yml', 'run: |\n  # step one\n  make # every target\n');
    assert.match(whole() ?? '', /ci\.yml/);
    // a comment on the block scalar's own line is one
    write('ci.yml', 'run: |  # the build\n  # step one\n  make # all\n');
    assert.equal(whole(), undefined);
    write('ci.yml', '# the build\nrun: |\n  # step one\n  make # all\n');
    assert.equal(whole(), undefined);
    write('ci.yml', files['ci.yml']);
    write('docs.py', 's = """\n# the heading\n"""\n');
    assert.match(whole() ?? '', /docs\.py/);
    write('docs.py', files['docs.py']);
    // a Dockerfile's comment, not a here-document's line; SQL's, not a string's
    write('Dockerfile', '# the image\nFROM node:22\nRUN <<EOF\n# the setup\nnpm ci\nEOF\n');
    assert.equal(whole(), undefined);
    write('Dockerfile', 'FROM node:22\nRUN <<EOF\n# setup\nnpm ci\nEOF\n');
    assert.match(whole() ?? '', /Dockerfile/);
    write('Dockerfile', files.Dockerfile);
    write('db/schema.sql', "-- the books\nCREATE TABLE b (t text DEFAULT '-- none'); -- a title\n");
    assert.equal(whole(), undefined);
    write('db/schema.sql', "CREATE TABLE b (t text DEFAULT '-- no');\n");
    assert.match(whole() ?? '', /schema\.sql/);
    write('db/schema.sql', files['db/schema.sql']);
    // Ruby's and Java's comments, not a here-document's or a text block's lines; Perl's not known
    write('lib/q.rb', '# the query\nQ = <<~SQL # rows\n  # the rows\n  SELECT 1\nSQL\n');
    assert.equal(whole(), undefined);
    write('lib/q.rb', 'Q = <<~SQL\n  # rows\n  SELECT 1\nSQL\n');
    assert.match(whole() ?? '', /q\.rb/);
    write('lib/q.rb', files['lib/q.rb']);
    write('App.java', '/** the app */\nclass App {\n  String q = """\n    // the rows\n    """; // rows\n}\n');
    assert.equal(whole(), undefined);
    write('App.java', 'class App {\n  String q = """\n    // rows\n    """;\n}\n');
    assert.match(whole() ?? '', /App\.java/);
    write('App.java', files['App.java']);
    write('tool.pl', '# a note\nprint 1;\n');
    assert.match(whole() ?? '', /tool\.pl/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  assert.equal(codeOnly('a.py', '# note\nx = 1  # one\n\n'), 'x = 1  # one');
  assert.equal(codeOnly('a.ml', '(* a\n   b *) let x = 1\n'), 'let x = 1');
  assert.equal(codeOnly('a.html', '<p>'), undefined);
});

test('affected: a test file whose comments alone changed runs nothing, its tests found by their declarations or not', () => {
  const root = tempDir('proctor-unit-comments-');
  try {
    const write = (f: string, text: string) => {
      mkdirSync(join(root, f, '..'), { recursive: true });
      writeFileSync(join(root, f), text);
    };
    const unit = (cases: string, note: string) => `import { test } from 'node:test';\nimport { a } from '../src/a.mjs';\n// cases from a table\nfor (const n of [${cases}]) test(\`case \${n}\`, () => a()); // ${note}\n`;
    write('src/a.mjs', 'export const a = () => 1;\n');
    write('t/a.test.mjs', unit('1, 2', 'one each'));
    const suite: SuiteSpec = { name: 's', adapter: 'command', cwd: '.', coverage: { format: 'v8', path: 'cov', perTest: true } };
    const cov = (n: number): Coverage => ({ suite: 's', unit: 't/a.test.mjs', name: [`case ${n}`], lines: new Map([['src/a.mjs', new Set([1])]]), executable: new Map([['src/a.mjs', new Set([1])]]), ok: true, ms: 10 });
    const map = recordRun(emptyMap(), [cov(1), cov(2)], { root, suites: [suite], wholeUnits: new Set(['s:t/a.test.mjs']), wholeSuites: new Set(['s']) });
    const select = () => selectAffected(map, { root, suites: [suite], units: new Map([['s', ['t/a.test.mjs']]]) })[0].units.map((u) => u.reasons[0]);
    assert.deepEqual(select(), []);
    // the titles are made at run time: no test is found by its declaration, so a change of code runs the file whole
    write('t/a.test.mjs', unit('1, 2', 'one test each'));
    assert.deepEqual(select(), []);
    write('t/a.test.mjs', unit('1, 2', 'one each').replace('// cases from a table\n', '/* cases\n   from a table */\n'));
    assert.deepEqual(select(), []);
    write('t/a.test.mjs', unit('1, 2, 3', 'one each'));
    assert.deepEqual(select(), ['test file changed']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('affected: a file a test read touches that test when it changes, whole; it is no input for the suite', () => {
  const root = tempDir('proctor-reads-');
  try {
    const files: Record<string, string> = {
      'src/a.mjs': 'export const a = () => 1;\n',
      't/a.test.mjs': 'a tests\n',
      'data/books.json': '[{"title": "The River Promise"}]\n',
      'data/rates.yaml': '# rates\nus: 7.25\n',
      'data/other.json': '{}\n',
    };
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(join(root, f, '..'), { recursive: true });
      writeFileSync(join(root, f), text);
    }
    const suite: SuiteSpec = { name: 's', adapter: 'command', cwd: '.', coverage: { format: 'v8', path: 'cov', inputs: ['**'] } };
    const cov = (name: string, reads: string[]): Coverage => ({ suite: 's', unit: 't/a.test.mjs', name: [name], lines: new Map([['src/a.mjs', new Set([1])]]), executable: new Map([['src/a.mjs', new Set([1])]]), ok: true, ms: 10, reads: new Set(reads) });
    // a read of code it ran stays the code's (lines); a path outside the project is the reader's to drop
    const map = recordRun(emptyMap(), [cov('books', ['data/books.json', 'src/a.mjs']), cov('rates', ['data/rates.yaml']), cov('plain', [])], {
      root,
      suites: [suite],
      wholeUnits: new Set(['s:t/a.test.mjs']),
      wholeSuites: new Set(['s']),
    });
    const books = map.entries.find((e) => e.name[0] === 'books')!;
    assert.deepEqual(books.files['data/books.json'], { hash: books.files['data/books.json'].hash, lines: [], read: true });
    assert.equal(books.files['src/a.mjs'].read, undefined);
    const select = () => selectAffected(map, { root, suites: [suite], units: new Map([['s', ['t/a.test.mjs']]]) })[0];
    const write = (f: string, text: string) => writeFileSync(join(root, f), text);
    write('data/books.json', '[{"title": "The River Promises"}]\n');
    let c = select();
    assert.equal(c.whole, undefined);
    assert.deepEqual(c.units.map((u) => [u.unit, u.tests, u.reasons]), [['t/a.test.mjs', [['books']], ['books: data/books.json (read)']]]);
    assert.equal(c.units[0].picks[0].kind, 'input');
    write('data/books.json', files['data/books.json']);
    // a comment in a file of known comments: nothing
    write('data/rates.yaml', '# the rates\nus: 7.25\n');
    assert.deepEqual(select().units, []);
    write('data/rates.yaml', '# rates\nus: 7.5\n');
    assert.deepEqual(select().units.map((u) => u.tests), [[['rates']]]);
    write('data/rates.yaml', files['data/rates.yaml']);
    // a file no test read: the inputs rule, the suite whole
    write('data/other.json', '{"x": 1}\n');
    c = select();
    assert.match(c.whole ?? '', /data\/other\.json/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('affected: a test file the runner read (no coverage of its lines) still selects the test whose body changed', () => {
  const root = tempDir('proctor-read-unit-');
  const spec = "import { test } from 'node:test';\nimport { a } from '../src/a.mjs';\n\ntest('one', () => {\n  a(1);\n});\n\ntest('two', () => {\n  a(2);\n});\n";
  try {
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 't'));
    writeFileSync(join(root, 'src/a.mjs'), 'export const a = (n) => n;\n');
    writeFileSync(join(root, 't/a.test.mjs'), spec);
    const suite: SuiteSpec = { name: 's', adapter: 'command', cwd: '.', coverage: { format: 'v8', path: 'cov', include: ['src/**'], inputs: ['src/**', 't/**'] } };
    // coverage of src/ only; the node fs hook saw the runner read the test file
    const cov = (name: string): Coverage => ({ suite: 's', unit: 't/a.test.mjs', name: [name], lines: new Map([['src/a.mjs', new Set([1])]]), executable: new Map([['src/a.mjs', new Set([1])]]), ok: true, ms: 10, reads: new Set(['t/a.test.mjs']) });
    const map = recordRun(emptyMap(), [cov('one'), cov('two')], { root, suites: [suite], wholeUnits: new Set(['s:t/a.test.mjs']), wholeSuites: new Set(['s']) });
    assert.equal(map.entries[0].files['t/a.test.mjs'].read, true);
    const select = () => selectAffected(map, { root, suites: [suite], units: new Map([['s', ['t/a.test.mjs']]]) })[0].units.map((u) => u.tests);
    // its body: that test (it was none: every block of the file read as one the test did not run)
    writeFileSync(join(root, 't/a.test.mjs'), spec.replace('a(2)', 'a(3)'));
    assert.deepEqual(select(), [[['two']]]);
    // a comment in it: nothing
    writeFileSync(join(root, 't/a.test.mjs'), spec.replace('  a(1);', '  a(1); // the first'));
    assert.deepEqual(select(), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('testParents: a subtest of a test() runs when its parent is named too; a describe\'s member by itself (as node runs them)', () => {
  const text = [
    "import { test, describe, it } from 'node:test';",
    "test('two subs', async (t) => {",
    "  await t.test('s1', () => {});",
    "  await t.test('s2', () => {});",
    '});',
    "describe('group', () => {",
    "  it('inner a', () => {});",
    "  it('inner b', () => {});",
    '});',
    "test.describe('pw group', () => {});",
    "test('other', () => {});",
  ].join('\n');
  const names = [['two subs', 's1'], ['group', 'inner a'], ['pw group', 'x'], ['other']];
  assert.deepEqual(testParents(text, names), ['^two subs$']);
  // a nested test() under a describe: the first test() ancestor; t.test of a deeper one, and quotes of either kind
  assert.deepEqual(testParents('describe("d", () => { it("mid", async (t) => { await t.test(`leaf`) }) })', [['d', 'mid', 'leaf']]), ['^mid$']);
  assert.deepEqual(testParents("test.only('a (1)', async (t) => {})", [['a (1)', 'b']]), ['^a \\(1\\)$']);
  const dir = tempDir('proctor-parents-');
  try {
    writeFileSync(join(dir, 'a.test.mjs'), text);
    // (not as a child of the node --test this runs under)
    const { NODE_TEST_CONTEXT: _, ...env0 } = process.env;
    const ran = (grep: string) =>
      [...spawnSync(process.execPath, ['--test', '--test-reporter=tap', `--test-name-pattern=${grep}`, 'a.test.mjs'], { cwd: dir, encoding: 'utf8', env: env0 }).stdout.matchAll(/^\s*ok \d+ - (.+)$/gm)].map((m) => m[1]).sort();
    const grep = grepOf(names.slice(0, 2));
    assert.deepEqual(ran(grep), ['group', 'inner a']);
    assert.deepEqual(ran([grep, ...testParents(text, names)].join('|')), ['group', 'inner a', 's1', 's2', 'two subs']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("touches: a trailing blank, a blank line, an indent in a string (an inline snapshot) touch the test that ran its line; the code's none (§110)", () => {
  const src = ['export function render() {', '  return `<ul>', '  <li>a</li>', '</ul>`;', '}', ''].join('\n');
  const ed = (a: string, b: string) => {
    assert.ok(src.includes(a), a);
    return src.replace(a, b);
  };
  const ran: MapFile = { hash: '', lines: [1, 2, 3, 4, 5] };
  for (const f of [ran, { ...ran, spans: [[0, src.length]] as Span[] }]) {
    assert.deepEqual(touches('r.js', f, src, ed('<ul>', '<ul>  ')), [2]);
    assert.deepEqual(touches('r.js', f, src, ed('<ul>\n', '<ul>\n\n')), [2]);
    assert.deepEqual(touches('r.js', f, src, ed('<ul>\n', '<ul>\n   \n')), [2]);
    assert.deepEqual(touches('r.js', f, src, ed('  <li>', '    <li>')), [3]);
    // the code's: a blank line, blanks at a line's end
    assert.equal(touches('r.js', f, src, ed('{\n', '{\n\n')), undefined);
    assert.equal(touches('r.js', f, src, ed('{\n', '{  \n')), undefined);
    assert.equal(touches('r.js', f, src, ed('`;\n', '`;  \n')), undefined);
  }
  // a blank line out of a string, and back: the hunk begins at the line it followed
  const two = ed('<ul>\n', '<ul>\n\n\n');
  assert.deepEqual(codeHunks('r.js', two, src), [{ a: 1, b: 4, c: 1, d: 2 }]);
  assert.deepEqual(codeHunks('r.js', two, ed('<ul>\n', '<ul>\n\n')), [{ a: 1, b: 4, c: 1, d: 3 }]);
  assert.deepEqual(codeHunks('r.js', two, ed('<ul>\n', '<ul>\n \n')), [{ a: 1, b: 4, c: 1, d: 3 }]);
  // Python's, Go's
  const py = 'def f():\n    return """a\n    b\n"""\n';
  assert.deepEqual(touches('p.py', { hash: '', lines: [1, 2, 3, 4] }, py, py.replace('a\n', 'a\n\n')), [2]);
  assert.equal(touches('p.py', { hash: '', lines: [1, 2, 3, 4] }, py, py.replace('f():\n', 'f():\n\n')), undefined);
  const go = 'package p\n\nfunc F() string {\n\treturn `a\nb`\n}\n';
  assert.deepEqual(touches('p.go', { hash: '', lines: [3, 4, 5, 6] }, go, go.replace('`a', '`a\t')), [4]);
  // TS: a template literal type's, which type stripping erases, change no code
  const tt = 'type A = `a\nb`;\nexport const x = 1;\n';
  assert.equal(codeHunks('t.ts', tt, tt.replace('a\n', 'a  \n\n')).length, 0);
  assert.equal(codeHunks('t.ts', tt, tt.replace('a\n', 'a  \n\n'), false).length, 1);
});
