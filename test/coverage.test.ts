import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { Coverage } from '../src/coverage.ts';
import { atoms, codeLines, elfBuildId, globRe, profrawBinaryIds, jsPieceStarts, keys, minimalCover, overlap, parseBisect, readBisect, readCoverage, readCoveralls, readGoProfile, readIstanbul, readLcov, readV8, sourceCode, spanMinus, spanUnion, toLcov, unitVsE2e, v8Lines } from '../src/coverage.ts';
import { tempDir } from './tmp.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const lineSet = (c: Coverage) => Object.fromEntries([...c.lines].map(([f, ls]) => [f, [...ls].sort((a, b) => a - b)]));

test('globs: * within a directory, ** across them', () => {
  assert.ok(globRe('src/**').test('src/a/b.mjs'));
  assert.ok(globRe('src/**/*.mjs').test('src/b.mjs'));
  assert.ok(!globRe('src/*.mjs').test('src/a/b.mjs'));
  assert.ok(globRe('a?.js').test('ab.js'));
});

test('code lines: no blanks, comments, brackets or imports', () => {
  const src = ["import { x } from './x.mjs';", '', '// note', '/* a', '   b */', 'export function f(a) {', '  if (a) {', '    return 1; // one', '  }', '  return 2;', '}', ''].join('\n');
  assert.deepEqual([...codeLines(src).keys()], [6, 7, 8, 10]);
  const l8 = codeLines(src).get(8)!;
  assert.equal(src.slice(l8.first, l8.last + 1), 'return 1;');
});

test('code lines: comments and strings by the lexer, a line that goes on in a template literal is code', () => {
  const src = [
    "const web = (s) => /^https?:\\/\\//.test(s) && s.length > 8; // a URL", // 1: the // of the regex is code
    "run(); // don't", // 2: a quote after the comment
    'const sql = `', // 3
    '  // not a comment', // 4
    '/* nor this', // 5
    '  );', // 6
    "import x from 'y';", // 7: code in the string
    '`;', // 8
    'done(); /* after */', // 9
  ].join('\n');
  const text = (l: number, s = src, f = 'a.mjs') => {
    const c = codeLines(s, f).get(l);
    return c && s.slice(c.first, c.last + 1);
  };
  assert.deepEqual([...codeLines(src, 'a.mjs').keys()], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(text(1), "const web = (s) => /^https?:\\/\\//.test(s) && s.length > 8;");
  assert.equal(text(2), 'run();');
  assert.equal(text(9), 'done();');
  // a comment a tool reads is code; an import is none
  assert.deepEqual([...codeLines('#!/usr/bin/env node\nimport a from "a";\na();\n', 'b.mjs').keys()], [1, 3]);
  // TS by its parser; a source that does not parse, by the lines as before
  assert.deepEqual([...codeLines('const n: number = 1; // one\n', 'c.ts')].map(([l, c]) => [l, c.last]), [[1, 19]]);
  const bad = 'f( {\n  // c\n  `\n// in a string\n`;\n';
  assert.deepEqual([...codeLines(bad, 'd.js').keys()], [1, 3, 5]);
});

test('v8: lines and code from a real V8, the innermost range that holds the line', () => {
  const dir = tempDir('proctor-v8-');
  const src = [
    'export function used(x) {', // 1 runs: called
    '  if (x > 0) {', // 2 runs: the if, though its block may not
    "    return 'pos';", // 3 runs
    '  }',
    "  return 'neg';", // 5 never: the if returned
    '}',
    'export function unused() {', // 7 never called
    '  return 1;', // 8
    '}',
    'const arrow = () => {', // 10 declares: runs when called
    '  return 2;', // 11
    '};',
    'const t = (x) => (x ? 1 : 2);', // 13 runs (its condition's 2 does not)
    'used(1);', // 14
    't(true);', // 15
  ].join('\n');
  writeFileSync(join(dir, 'sample.mjs'), src);
  const r = spawnSync(process.execPath, [join(dir, 'sample.mjs')], { env: { ...process.env, NODE_V8_COVERAGE: join(dir, 'cov') } });
  assert.equal(r.status, 0);
  const [c] = readV8(join(dir, 'cov'), { suite: 's', root: dir, include: ['sample.mjs'] });
  assert.deepEqual(lineSet(c), { 'sample.mjs': [1, 2, 3, 13, 14, 15] });
  assert.deepEqual([...c.executable.get('sample.mjs')!].sort((a, b) => a - b), [1, 2, 3, 5, 7, 8, 10, 11, 13, 14, 15]);
  // the characters: on line 13 the 1 ran and the 2 did not
  const l13 = src.split('\n').slice(0, 12).join('\n').length + 1;
  const spans = c.spans!.get('sample.mjs')!;
  const ran = (i: number) => spans.some(([a, b]) => a <= i && i < b);
  assert.ok(ran(l13 + src.split('\n')[12].indexOf('1')));
  assert.ok(!ran(l13 + src.split('\n')[12].indexOf('2')));
});

test('v8: a line of a template literal is code, though it starts like a comment, and runs with its function', () => {
  const dir = tempDir('proctor-v8-tl-');
  const src = [
    'export function sql(t) {', // 1
    '  return `select *', // 2
    '// from a line that looks like a comment', // 3
    'from ${t}`;', // 4
    '}',
    'export function never() {', // 6
    '  return `x', // 7
    '/* y', // 8
    '`;', // 9
    '}',
    "sql('t');", // 11
  ].join('\n');
  writeFileSync(join(dir, 'tl.mjs'), src);
  const r = spawnSync(process.execPath, [join(dir, 'tl.mjs')], { env: { ...process.env, NODE_V8_COVERAGE: join(dir, 'cov') } });
  assert.equal(r.status, 0);
  const [c] = readV8(join(dir, 'cov'), { suite: 's', root: dir, include: ['tl.mjs'] });
  assert.deepEqual(lineSet(c), { 'tl.mjs': [1, 2, 3, 4, 11] });
  assert.deepEqual([...c.executable.get('tl.mjs')!].sort((a, b) => a - b), [1, 2, 3, 4, 6, 7, 8, 9, 11]);
});

test('v8: a ; or , that ends a line is of what holds it; a line that binds a function to a name runs when it is called', () => {
  const dir = tempDir('proctor-v8-semi-');
  const src = [
    'export const keyId = (k) =>', // 1 declares keyId, never called
    '  String(k)', // 2
    '    .slice(0, 16);', // 3 keyId's, though its ; is the module's
    'export const add = (a, b) => a + b;', // 4 add's
    'export const o = {', // 5 runs on load
    '  fn: (h) => h + 1,', // 6 fn's, though its , is the object's
    '  g: 2,', // 7 runs on load
    '};',
    'const holder = {};', // 9 runs
    'holder.cb = (e) => e;', // 10 cb's
    'export function f() {', // 11 runs
    '  const inner = (x) => x * 2;', // 12 inner's, never called
    '  const twice = (x) =>', // 13
    '    x * 2;', // 14 twice's
    '  const obj = { cb: (e) => e };', // 15 runs: obj is bound with f
    '  return obj && twice(1);', // 16 runs
    '}',
    'f();', // 18
  ].join('\n');
  writeFileSync(join(dir, 'semi.mjs'), src);
  const r = spawnSync(process.execPath, [join(dir, 'semi.mjs')], { env: { ...process.env, NODE_V8_COVERAGE: join(dir, 'cov') } });
  assert.equal(r.status, 0);
  const [c] = readV8(join(dir, 'cov'), { suite: 's', root: dir, include: ['semi.mjs'] });
  assert.deepEqual(lineSet(c), { 'semi.mjs': [5, 7, 9, 11, 13, 14, 15, 16, 18] });
  assert.deepEqual([...c.executable.get('semi.mjs')!].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16, 18]);
});

test('v8: a line that binds a function and goes on into a callback runs when the function is called: not when what holds it does, nor only with the callback (what --scope of a closure counts from its head on, §90)', () => {
  const dir = tempDir('proctor-v8-cb-');
  const src = [
    'export function sim(nodes, held) {', // 1
    '  const ok = (n) => (n.m ?? []).every((x) => {', // 2 ok's (V8 gives the callback's range only once ok ran)
    '    return !held.has(x);', // 3 the callback's
    '  });',
    '  return nodes.filter((n) => ok(n)).length;', // 5
    '}',
    'sim(JSON.parse(process.argv[2]), new Set());', // 7
  ].join('\n');
  writeFileSync(join(dir, 'cb.mjs'), src);
  const ran = (arg: string, i: number) => {
    const r = spawnSync(process.execPath, [join(dir, 'cb.mjs'), arg], { env: { ...process.env, NODE_V8_COVERAGE: join(dir, `cov${i}`) } });
    assert.equal(r.status, 0);
    const [c] = readV8(join(dir, `cov${i}`), { suite: 's', root: dir, include: ['cb.mjs'] });
    return lineSet(c)['cb.mjs'];
  };
  assert.deepEqual(ran('[]', 0), [1, 5, 7]);
  // ok called with nothing to go over: its line, not the callback's
  assert.deepEqual(ran('[{}]', 1), [1, 2, 5, 7]);
  assert.deepEqual(ran('[{"m":[1]}]', 2), [1, 2, 3, 5, 7]);
  // node-each's take of a test after one that called ok (V8 has compiled the callback): sim ran, ok did not
  const lib = src.replace(/\nsim\(JSON[^\n]*$/, '\n');
  writeFileSync(join(dir, 'lib.mjs'), lib);
  const probe = [
    "import { Session } from 'node:inspector/promises';",
    'const s = new Session(); s.connect();',
    "await s.post('Profiler.enable');",
    "await s.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });",
    "const { sim } = await import('./lib.mjs');",
    "const take = async () => (await s.post('Profiler.takePreciseCoverage')).result.find((r) => r.url.endsWith('lib.mjs'))?.functions ?? [];",
    "sim([{ m: [1] }], new Set());",
    'await take();',
    'sim([], new Set());',
    'console.log(JSON.stringify(await take()));',
  ].join('\n');
  writeFileSync(join(dir, 'probe.mjs'), probe);
  const fns = JSON.parse(execFileSync(process.execPath, [join(dir, 'probe.mjs')], { cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_V8_COVERAGE: '' } })) as Parameters<typeof v8Lines>[1];
  assert.deepEqual([...v8Lines(lib, fns, 'lib.mjs').run].sort((a, b) => a - b), [1, 5]);
});

test('v8: TS by type stripping, a const with a type declares its function; the types after a line\'s code are not what holds it', () => {
  const dir = tempDir('proctor-v8-tstail-');
  const src = [
    'type Scorer = (x: number) => number;',
    'type Span = { ms?: number };',
    'export const scored: Scorer = (x) => {', // 3 scored's
    '  return x;',
    '};',
    'export const periodStart = (span: Span, index: number) =>',
    '  index * span.ms!;', // 7 periodStart's, though V8 has the ! as a blank of the module's
    'export const typedFn: (x: number) => number = (x) =>', // 8 typedFn's
    '  x + 1;',
    'export const cast = (x: unknown) =>',
    '  String(x) as string;', // 11 cast's
    'export function used() {',
    '  return 1;',
    '}',
    'used();',
  ].join('\n');
  writeFileSync(join(dir, 'tail.ts'), src);
  const r = spawnSync(process.execPath, [join(dir, 'tail.ts')], { env: { ...process.env, NODE_V8_COVERAGE: join(dir, 'cov') } });
  assert.equal(r.status, 0, r.stderr.toString());
  const [c] = readV8(join(dir, 'cov'), { suite: 's', root: dir, include: ['tail.ts'] });
  assert.deepEqual(lineSet(c), { 'tail.ts': [12, 13, 15] });
});

test('v8: a class field (static, #private, with TS modifiers and a type) and a const whose type has = in its type parameters declare their functions (§91)', () => {
  const dir = tempDir('proctor-v8-fields-');
  const src = [
    'type Fn<T> = (x: T) => T;',
    'export class K {', // 2 runs
    '  static add = (a: number, b: number) =>', // 3 add's: the class's static initializer runs, add is never called
    '    a + b;',
    '  #inc = (x: number) =>', // 5 #inc's: new K() runs the fields' initializer
    '    x + 1;',
    '  private readonly twice: Fn<number> = (x) =>', // 7 twice's
    '    x * 2;',
    '  run() {', // 9 runs
    '    return 1;', // 10 runs
    '  }',
    '}',
    'export const gen: <T = string>(x: T) => T = (x) =>', // 13 gen's
    '  x;',
    'new K().run();', // 15
  ].join('\n');
  writeFileSync(join(dir, 'fields.ts'), src);
  const r = spawnSync(process.execPath, [join(dir, 'fields.ts')], { env: { ...process.env, NODE_V8_COVERAGE: join(dir, 'cov') } });
  assert.equal(r.status, 0, r.stderr.toString());
  const [c] = readV8(join(dir, 'cov'), { suite: 's', root: dir, include: ['fields.ts'] });
  assert.deepEqual(lineSet(c), { 'fields.ts': [2, 9, 10, 15] });
});

test('v8: a suite symlink inside its target keeps the same unit with logical and canonical URLs', () => {
  const dir = realpathSync(tempDir('proctor-v8-link-'));
  const cwd = join(dir, 'alias');
  symlinkSync(dir, cwd, 'junction');
  mkdirSync(join(dir, 'test'));
  const unit = join('test', 'main.mjs');
  writeFileSync(join(dir, unit), "import '../dep.mjs';\n");
  writeFileSync(join(dir, 'dep.mjs'), 'export const n = 1;\n');
  for (const flags of [[], ['--preserve-symlinks', '--preserve-symlinks-main']]) {
    const cov = join(dir, 'cov-' + flags.length);
    execFileSync(process.execPath, [...flags, join(cwd, unit)], { env: { ...process.env, NODE_V8_COVERAGE: cov } });
    const cs = readV8(cov, { root: dir, cwd, suite: 's', units: [unit], include: ['dep.mjs'] });
    assert.deepEqual(cs.map((c) => c.unit), [unit], flags.join(' '));
    assert.deepEqual(lineSet(cs[0]), { [join('alias', 'dep.mjs')]: [1] });
  }
});

test('v8: a script another record ran transformed, with its map, maps nothing of a record that ran the file as it is', () => {
  const dir = tempDir('proctor-v8-twice-');
  const src = ['export class R {', '  constructor() {', '    this.n = 0;', '  }', '  version() {', "    return 'v2';", '  }', '}', 'export const plain = (s) => String(s)'].join('\n');
  writeFileSync(join(dir, 'r.mjs'), src);
  writeFileSync(join(dir, 'main.mjs'), "import { R } from './r.mjs';\nvoid R;\n");
  const r = spawnSync(process.execPath, [join(dir, 'main.mjs')], { env: { ...process.env, NODE_V8_COVERAGE: join(dir, 'cov') } });
  assert.equal(r.status, 0);
  const url = pathToFileURL(realpathSync(join(dir, 'r.mjs'))).href;
  const [raw] = readdirSync(join(dir, 'cov'));
  const script = JSON.parse(readFileSync(join(dir, 'cov', raw), 'utf8')).result.find((x: { url: string }) => x.url === url);
  assert.ok(script, `no V8 script for ${url}`);
  mkdirSync(join(dir, 'recs'));
  // the first: another process's loader ran r.mjs transformed (a longer text, all on its first line) with a map
  const transformed = { url, functions: [{ functionName: '', isBlockCoverage: true, ranges: [{ startOffset: 0, endOffset: 900, count: 1 }] }] };
  const cache = { [url]: { lineLengths: [900], data: { version: 3, sources: [url], names: [], mappings: 'AAAA,IAAI,KAAK' } } };
  writeFileSync(join(dir, 'recs', '000001.json'), JSON.stringify({ result: [transformed], 'source-map-cache': cache, test: { file: 't.test.mjs', name: ['transformed'] } }));
  // the second: a test that only loaded it, as it is
  writeFileSync(join(dir, 'recs', '000002.json'), JSON.stringify({ result: [script], test: { file: 't.test.mjs', name: ['loaded'] } }));
  const o = { suite: 's', root: dir, include: ['r.mjs'] };
  const loaded = (cs: Coverage[]) => [...(cs.find((c) => c.name[0] === 'loaded')!.lines.get('r.mjs') ?? [])].sort((a, b) => a - b);
  const alone = loaded(readV8([join(dir, 'recs', '000002.json')], o));
  assert.deepEqual(alone, [1]);
  assert.deepEqual(loaded(readV8(join(dir, 'recs'), o)), alone);
});

test('code lines: TS, what type stripping erases is no code; an enum, a field, a namespace of values are', () => {
  const src = [
    'export interface Cart {', // 1
    '  items: string[];', // 2
    '}',
    'type Id = string;', // 4
    'export type { Cart as C };', // 5
    'declare const g: number;', // 6
    'export function f(a: string): void;', // 7: an overload
    'export function f(a: unknown): void {', // 8
    '  return (a as Id) && undefined;', // 9
    '}',
    'class K {', // 11
    '  declare d: number;', // 12
    '  total!: number;', // 13: a field, defined when K is
    '  m(): void;', // 14
    '  m() {}', // 15
    '  [k: string]: unknown;', // 16
    '}',
    'export function long(', // 18
    '  a: {', // 19: the parameter's name
    '    b: string;', // 20
    '  },', // 21
    '): Promise<', // 22
    '  void', // 23
    '> {', // 24
    '  return Promise.resolve(a);', // 25
    '}',
    'enum E {', // 27
    '  a,', // 28
    '}',
    'namespace T { export type U = 1; }', // 30
    'namespace V { export const w = 1; }', // 31
  ].join('\n');
  assert.deepEqual([...codeLines(src, 'a.ts').keys()], [8, 9, 11, 13, 15, 18, 19, 24, 25, 27, 28, 31]);
  // the same text as JS does not parse: by the lines, as before
  assert.ok(codeLines(src, 'a.js').has(2));
});

test('code lines: TS, a const enum is no code (tsc erases it); an enum is, and declare is a type', () => {
  const src = [
    'export const enum Dir {', // 1
    '  Up = 1,',
    '  Down,',
    '}',
    'const enum E { A }', // 5
    'declare const enum F { B }', // 6
    'enum G { C }', // 7
    'export function f(d: Dir) {', // 8
    '  const enum Local { X = 2 }', // 9
    '  return d === Dir.Up ? E.A + Local.X : G.C;', // 10
    '}',
  ].join('\n');
  assert.deepEqual([...codeLines(src, 'a.ts').keys()], [7, 8, 10]);
});

test('v8: TS by node type stripping, the lines of types neither code nor run', () => {
  const dir = tempDir('proctor-v8-ts-');
  const src = [
    'interface Box {', // 1
    '  size: number;', // 2
    '}',
    'type Size = Box["size"];', // 4
    'export function area(b: Box): Size {', // 5
    '  return b.size * b.size;', // 6
    '}',
    'export function unused(): number {', // 8
    '  return 0;', // 9
    '}',
    'area({ size: 2 } as Box);', // 11
  ].join('\n');
  writeFileSync(join(dir, 'box.ts'), src);
  const r = spawnSync(process.execPath, [join(dir, 'box.ts')], { env: { ...process.env, NODE_V8_COVERAGE: join(dir, 'cov') } });
  assert.equal(r.status, 0, String(r.stderr));
  const [c] = readV8(join(dir, 'cov'), { suite: 's', root: dir, include: ['box.ts'] });
  assert.deepEqual(lineSet(c), { 'box.ts': [5, 6, 11] });
  assert.deepEqual([...c.executable.get('box.ts')!].sort((a, b) => a - b), [5, 6, 8, 9, 11]);
});

test('jsPieceStarts: branches and bodies, and the lead of the lines that hold them', () => {
  const src = ['const a = c ? x : y;', 'if (q) throw e;', 'f(a ?? b, (d = 1) => d);', 'g();'].join('\n');
  const at = jsPieceStarts(src, 'p.ts')!;
  const rows = src.split('\n');
  const off = (l: number, s: string) => rows.slice(0, l - 1).join('\n').length + (l > 1 ? 1 : 0) + rows[l - 1].indexOf(s);
  assert.deepEqual(at, [off(1, 'const'), off(1, 'x'), off(1, 'y'), off(2, 'if'), off(2, 'throw'), off(3, 'f('), off(3, 'b,'), off(3, '1)'), off(3, 'd);')]);
  assert.equal(jsPieceStarts('const = ;', 'bad.js'), undefined);
});

test('v8 pieces: the branch a test took on a line, from a real V8', () => {
  const dir = tempDir('proctor-v8-pieces-');
  const src = ['export function pick(c) {', '  const v = c ? "one" : "two";', '  if (!c) throw new Error(v);', '  return v;', '}', ''].join('\n');
  writeFileSync(join(dir, 'lib.mjs'), src);
  for (const c of ['true', 'false']) {
    writeFileSync(join(dir, `run-${c}.mjs`), `import { pick } from './lib.mjs';\ntry { pick(${c}); } catch {}\n`);
    spawnSync(process.execPath, [join(dir, `run-${c}.mjs`)], { env: { ...process.env, NODE_V8_COVERAGE: join(dir, `cov-${c}`) } });
  }
  const pieces = (c: string, pieces?: boolean) => readV8(join(dir, `cov-${c}`), { suite: 's', root: dir, include: ['lib.mjs'], ...(pieces ? { pieces } : {}) })[0].pieces?.get('lib.mjs');
  const text = (ps: [number, boolean][]) => ps.map(([at, ran]) => `${src.slice(at).match(/^[^\s;:]+/)![0]}${ran ? '' : '-'}`);
  assert.equal(pieces('true'), undefined, 'only when asked');
  assert.deepEqual(text(pieces('true', true)!), ['export', '{', 'const', '"one"', '"two"-', 'if', 'throw-', 'return']);
  assert.deepEqual(text(pieces('false', true)!), ['export', '{', 'const', '"one"-', '"two"', 'if', 'throw', 'return-']);
});

test('lcov: a record per file, a test per TN, paths from the cwd, include', () => {
  const lcov = ['TN:a', 'SF:src/x.js', 'DA:1,1', 'DA:2,0', 'end_of_record', 'TN:b', 'SF:src/x.js', 'DA:2,3', 'end_of_record', 'TN:b', 'SF:test/x.test.js', 'DA:1,1', 'end_of_record'].join('\n');
  const cs = readLcov(lcov, { suite: 'u', root: '/r', cwd: '/r/pkg', include: ['src/**'] });
  assert.deepEqual(cs.map((c) => [c.name, lineSet(c)]), [
    [['a'], { 'pkg/src/x.js': [1] }],
    [['b'], { 'pkg/src/x.js': [2] }],
  ]);
  assert.deepEqual([...cs[0].executable.get('pkg/src/x.js')!], [1, 2]);
});

test('go cover profile and istanbul JSON', () => {
  const prof = ['mode: set', 'example.com/m/a/a.go:3.20,5.2 1 1', 'example.com/m/a/a.go:7.2,8.10 2 0', 'example.com/m/b/b.go:1.1,1.9 1 1'].join('\n');
  const [g] = readGoProfile(prof, { suite: 'go', root: '/r', cwd: '/r/go', goModule: 'example.com/m', include: ['a/**'] });
  assert.deepEqual(lineSet(g), { 'go/a/a.go': [3, 4, 5] });
  assert.deepEqual([...g.executable.get('go/a/a.go')!], [3, 4, 5, 7, 8]);
  const ist = JSON.stringify({ '/r/web/src/a.ts': { path: '/r/web/src/a.ts', statementMap: { 0: { start: { line: 2 } }, 1: { start: { line: 4 } } }, s: { 0: 5, 1: 0 } } });
  const [i] = readIstanbul(ist, { suite: 'v', root: '/r', cwd: '/r/web' });
  assert.deepEqual(lineSet(i), { 'web/src/a.ts': [2] });
});

test('spans: union and difference', () => {
  assert.deepEqual(spanUnion([[0, 3], [10, 12]], [[2, 5], [12, 14]]), [[0, 5], [10, 14]]);
  assert.deepEqual(spanMinus([[0, 10], [20, 30]], [[2, 4], [8, 22], [25, 26]]), [[0, 2], [4, 8], [22, 25], [26, 30]]);
});

test('minimal cover: the cheapest tests that keep every piece, the kept suites first', () => {
  const s = (...xs: string[]) => new Set(xs);
  const tests = [
    { id: 'e1', suite: 'e', set: s('a', 'b', 'c', 'd'), ms: 400 },
    { id: 'u1', suite: 'u', set: s('a', 'b'), ms: 2 },
    { id: 'u2', suite: 'u', set: s('c'), ms: 2 },
    { id: 'u3', suite: 'u', set: s('a'), ms: 1 },
    { id: 'e2', suite: 'e', set: s('d', 'x'), ms: 300 },
  ];
  const any = minimalCover(tests);
  assert.deepEqual(new Set(any.kept), s('u1', 'u2', 'e2'));
  assert.equal(any.savedMs, 401);
  const keepE = minimalCover(tests, ['e']);
  assert.deepEqual(new Set(keepE.dropped.map((d) => d.id)), s('u1', 'u2', 'u3'));
});

test('atoms: V8 code split at every boundary, lines where a format has none', () => {
  const mk = (suite: string, sp: [number, number][], lines: number[]): Coverage => ({ suite, name: [suite], lines: new Map([['f.js', new Set(lines)]]), executable: new Map([['f.js', new Set([1, 2])]]), spans: new Map([['f.js', sp]]) });
  const [a, b] = atoms([mk('a', [[0, 10]], [1]), mk('b', [[5, 15]], [1, 2])]);
  assert.deepEqual([...a], ['f.js@0-5', 'f.js@5-10']);
  assert.deepEqual([...b], ['f.js@5-10', 'f.js@10-15']);
  // one coverage of the file without spans: the file is compared on lines
  const [c] = atoms([mk('a', [[0, 10]], [1]), { suite: 'l', name: [], lines: new Map([['f.js', new Set([2])]]), executable: new Map() }]);
  assert.deepEqual([...c], ['f.js:1']);
});

test('unit beside e2e on the shop: node:test V8 per file, Chromium V8 per test (recorded)', () => {
  // test/data/coverage: what proctor.generic.json's node-test and shop-e2e wrote for fixtures/shop,
  // its file URLs moved to /repo (put back here), its http URLs on port 4173
  const tmp = tempDir('proctor-cov-');
  const node = join(tmp, 'node');
  mkdirSync(node);
  for (const f of readdirSync(join(root, 'test/data/coverage/node')))
    writeFileSync(join(node, f), readFileSync(join(root, 'test/data/coverage/node', f), 'utf8').replaceAll('file:///repo/', pathToFileURL(root + '/').href));
  const cwd = join(root, 'fixtures/shop');
  const units = readdirSync(join(cwd, 'unit')).map((f) => `unit/${f}`);
  const include = ['src/**', 'app.mjs'];
  const covs = [
    ...readV8(node, { suite: 'unit', root, cwd, include, units }),
    ...readV8(join(root, 'test/data/coverage/playwright'), { suite: 'e2e', root, cwd, webRoot: '.', include }),
  ];
  assert.deepEqual(covs.map((c) => c.unit).sort(), ['e2e/cart.spec.ts', 'e2e/cart.spec.ts', 'e2e/checkout.spec.ts', 'e2e/coupon.spec.ts', 'e2e/coupon.spec.ts', ...units].sort());
  const r = overlap(covs, sourceCode(root, cwd, include));
  assert.deepEqual(r.unrun, { 'fixtures/shop/src/coupon.mjs': [14] });
  assert.deepEqual(r.files.find((f) => f.file === 'fixtures/shop/app.mjs')!.bySuite, { unit: 0, e2e: 30 });
  const v = unitVsE2e(covs, 'unit', 'e2e', root);
  assert.deepEqual(v.e2eOnlyFiles, ['fixtures/shop/app.mjs']);
  // e2e runs every line of these unit tests; within them, only the unit tests take the branches
  assert.deepEqual(
    v.unitCoveredByE2e.map((t) => [t.id, t.notInE2e.map((x) => `${x.line} ${x.text}`)]),
    [
      ['unit:unit/format.test.mjs', ["5 ? '-'"]],
      ['unit:unit/price.test.mjs', ["10 throw new RangeError('negative tax rate');"]],
      ['unit:unit/smoke.test.mjs', []],
    ],
  );
  // logic only the e2e reaches: a unit test to write
  assert.deepEqual(
    v.logicOnlyE2e.map((t) => [t.id, t.code.map((x) => `${x.file}:${x.line} ${x.text}`)]),
    [['e2e:e2e/coupon.spec.ts > an unknown coupon is refused', ["fixtures/shop/src/coupon.mjs:12 return { total, error: 'unknown code' };"]]],
  );
  assert.deepEqual(v.unitAddsNothing.map((t) => t.id), ['unit:unit/smoke.test.mjs']);
  assert.deepEqual(new Set(v.e2eAddsNothing.map((t) => t.id)), new Set(['e2e:e2e/cart.spec.ts > shows an empty cart', 'e2e:e2e/checkout.spec.ts > totals two kinds of item with tax and free shipping', 'e2e:e2e/coupon.spec.ts > a coupon lowers the total']));
  // merged as LCOV: every code line of every file, run or not
  const lcov = toLcov(covs);
  assert.match(lcov, /SF:fixtures\/shop\/src\/coupon\.mjs\n(?:DA:\d+,\d\n)*DA:14,0\n/);
  assert.equal(keys(readLcov(lcov, { suite: 'm', root })[0].lines).size, r.total.run);
});

test('lcov: a TN that starts with a unit names the unit and the test (pytest node ids)', () => {
  const text = 'TN:tests/test_shop.py::TestCart::test_adds\nSF:shop.py\nDA:1,1\nDA:2,0\nend_of_record\nTN:tests/test_shop.py::test_lookup\nSF:shop.py\nDA:1,1\nDA:2,1\nend_of_record\nTN:other::x\nSF:shop.py\nDA:1,1\nend_of_record\n';
  const covs = readLcov(text, { suite: 'py', root: '/r', cwd: '/r', units: ['tests/test_shop.py'] });
  assert.deepEqual(
    covs.map((c) => [c.unit, c.name, [...c.lines.get('shop.py')!]]),
    [
      ['tests/test_shop.py', ['TestCart', 'test_adds'], [1]],
      ['tests/test_shop.py', ['test_lookup'], [1, 2]],
      [undefined, ['other::x'], [1]],
    ],
  );
});

test('coveralls and bisect: a test per file or directory that names it; a line of bisect runs when a point on it ran', () => {
  const dir = tempDir('proctor-cov-');
  mkdirSync(join(dir, 'lib'));
  writeFileSync(join(dir, 'lib/stock.ml'), 'let restock_by = 10\n\nlet take s a b = if a > 0 then s - a else s - b\n');
  // coveralls: a count or null per line
  mkdirSync(join(dir, 'cov'));
  writeFileSync(join(dir, 'cov/0001.json'), JSON.stringify({ test: { file: 'src/a_test.mbt', name: ['adds'] }, source_files: [{ name: 'src/a.mbt', coverage: [null, 0, 2, null] }] }));
  const [c] = readCoveralls(join(dir, 'cov'), { suite: 'm', root: dir, cwd: dir });
  assert.deepEqual([c.unit, c.name, [...c.lines.get('src/a.mbt')!], [...c.executable.get('src/a.mbt')!]], ['src/a_test.mbt', ['adds'], [3], [2, 3]]);
  // bisect: offsets 34 (then, line 3) ran and 50 (else, line 3) did not; a directory without test.json is not a test's
  const src = readFileSync(join(dir, 'lib/stock.ml'), 'utf8');
  const at = (s: string) => src.indexOf(s);
  const file = `BISECT-COVERAGE-4 1 12 lib/stock.ml 2 ${at('s - a')} ${at('s - b')} 2 1 0`;
  assert.deepEqual(parseBisect(file), [{ file: 'lib/stock.ml', points: [at('s - a'), at('s - b')], counts: [1, 0] }]);
  for (const d of ['b/0001', 'b/harness']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'b/0001/bisect1.coverage'), file);
  writeFileSync(join(dir, 'b/0001/test.json'), JSON.stringify({ file: 'test/test_stock.ml', name: ['takes'] }));
  writeFileSync(join(dir, 'b/harness/bisect2.coverage'), file);
  const bs = readBisect(join(dir, 'b'), { suite: 'o', root: dir, cwd: dir });
  assert.deepEqual(
    bs.map((x) => [x.unit, x.name, [...x.lines.get('lib/stock.ml')!], [...x.executable.get('lib/stock.ml')!]]),
    [['test/test_stock.ml', ['takes'], [3], [3]]],
  );
  // its pieces: where each point begins, as characters, and whether it ran
  assert.deepEqual(bs[0].pieces?.get('lib/stock.ml'), [
    [at('s - a'), true],
    [at('s - b'), false],
  ]);
  // bytes are not characters: a comment with an é before them moves the bytes by one more
  writeFileSync(join(dir, 'lib/stock.ml'), `(* é *)\n${src}`);
  const b = (s: string) => Buffer.byteLength(`(* é *)\n${src.slice(0, at(s))}`);
  writeFileSync(join(dir, 'b/0001/bisect1.coverage'), `BISECT-COVERAGE-4 1 12 lib/stock.ml 2 ${b('s - a')} ${b('s - b')} 2 1 0`);
  const [u] = readBisect(join(dir, 'b'), { suite: 'o', root: dir, cwd: dir });
  assert.deepEqual(u.pieces?.get('lib/stock.ml'), [
    [at('s - a') + 8, true],
    [at('s - b') + 8, false],
  ]);
  assert.deepEqual([...u.lines.get('lib/stock.ml')!], [4]);
});

test("llvm: a binary's build id, as llvm-profdata names a profile's binary", { skip: process.platform !== 'linux' }, () => {
  assert.match(elfBuildId(process.execPath) ?? '', /^[0-9a-f]{16,}$/);
  assert.equal(elfBuildId(join(import.meta.dirname, 'coverage.test.ts')), undefined);
});

test("llvm: a raw profile's binary ids, from its header (no llvm-profdata show)", () => {
  const dir = tempDir('proctor-profraw-');
  const id = 'e0f32d59c97a5f7e3b0ed261f8f5726a6bec9e73';
  const raw = (version: number, fields: number, ids: string[]) => {
    const idBytes = ids.map((x) => {
      const b = Buffer.from(x, 'hex');
      const len = Buffer.alloc(8);
      len.writeBigUInt64LE(BigInt(b.length));
      return Buffer.concat([len, b, Buffer.alloc((8 - (b.length % 8)) % 8)]);
    });
    const h = Buffer.alloc(fields * 8);
    h.writeBigUInt64LE(0xff6c70726f667281n, 0);
    // the version's high bits are flags (an instrumentation variant)
    h.writeBigUInt64LE(BigInt(version) | (1n << 56n), 8);
    h.writeBigUInt64LE(BigInt(idBytes.reduce((a, b) => a + b.length, 0)), 16);
    return Buffer.concat([h, ...idBytes, Buffer.alloc(64)]);
  };
  const file = (name: string, b: Buffer) => (writeFileSync(join(dir, name), b), join(dir, name));
  assert.deepEqual(profrawBinaryIds(file('v10.profraw', raw(10, 16, [id]))), [id]);
  assert.deepEqual(profrawBinaryIds(file('v8.profraw', raw(8, 11, [id, '0102']))), [id, '0102']);
  // a version it does not know, or not a profile: undefined (llvm-profdata show then)
  assert.equal(profrawBinaryIds(file('v11.profraw', raw(11, 18, [id]))), undefined);
  assert.equal(profrawBinaryIds(file('x.profraw', Buffer.from('not a profile at all, not at all'))), undefined);
});

test('go: a directory of profiles, a test per subdirectory that names it (src/go-tap.mjs)', () => {
  const dir = tempDir('proctor-go-cov-');
  writeFileSync(join(dir, 'go.mod'), 'module proctor/x\n');
  for (const [n, name, count] of [['0001', 'TestA', 1], ['0002', 'TestB', 0]] as const) {
    mkdirSync(join(dir, 'cov', n), { recursive: true });
    writeFileSync(join(dir, 'cov', n, 'cover.out'), `mode: count\nproctor/x/a.go:3.20,5.2 1 ${count}\nproctor/x/a.go:7.14,9.2 1 1\n`);
    writeFileSync(join(dir, 'cov', n, 'test.json'), JSON.stringify({ file: 'a_test.go', name: [name] }));
  }
  const covs = readCoverage('go', join(dir, 'cov'), { root: dir, suite: 'g', cwd: dir });
  assert.deepEqual(
    covs.map((c) => [c.unit, c.name, [...c.lines.get('a.go')!], [...c.executable.get('a.go')!].length]),
    [
      ['a_test.go', ['TestA'], [3, 4, 5, 7, 8, 9], 6],
      ['a_test.go', ['TestB'], [7, 8, 9], 6],
    ],
  );
});
