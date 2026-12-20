import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import type { Coverage } from '../src/coverage.ts';
import { TEXTS_HOOK, readV8 } from '../src/coverage.ts';
import { nodeOption, textsHook } from '../src/executor.ts';
import { common, decodeMappings, mapOfText } from '../src/sourcemap.ts';
import { tempDir } from './tmp.ts';

const transforms = process.allowedNodeEnvironmentFlags.has('--experimental-transform-types');
const sorted = (s: Set<number> | undefined) => [...(s ?? [])].sort((a, b) => a - b);
const lineSet = (c: Coverage) => Object.fromEntries([...c.lines].map(([f, s]) => [f, sorted(s)]));

// readV8 over a coverage directory in a process of its own: the TS transforms it does (node:module's, counted), the lines
const probe = (dir: string, cov: string, file: string) => {
  writeFileSync(join(dir, 'probe.mjs'), [
    "import module from 'node:module';",
    'let n = 0;',
    'module.stripTypeScriptTypes = () => (n++, undefined);',
    'const { readV8 } = await import(process.argv[2]);',
    'const [c] = readV8(process.argv[3], { suite: "s", root: process.argv[4], include: [process.argv[5]] });',
    'console.log(JSON.stringify({ n, lines: [...(c.lines.get(process.argv[5]) ?? [])].sort((a, b) => a - b) }));',
    '',
  ].join('\n'));
  const r = spawnSync(process.execPath, ['--no-warnings', 'probe.mjs', pathToFileURL(join(import.meta.dirname, '..', 'src', 'coverage.ts')).href, join(dir, cov), dir, file], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout) as { n: number; lines: number[] };
};
// a V8 coverage record of a directory: its scripts of files but the hook's, with no script ids; the source-map cache
const record = (dir: string) => JSON.parse(readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith('.json'))!), 'utf8')) as { result: { url: string; scriptId?: string }[]; 'source-map-cache': unknown };
// the scripts of the run's own: not ppr's hooks (src/node-reads-hook.cjs is in the processes the tests start under node-each)
// the hooks: this checkout's, and those of the ppr that runs this test, which its node-each gives the
// processes the test starts (another checkout's, when one ppr runs another's tests: §90)
const HOOK = /\/src\/node-(?:texts|reads)-hook\.cjs$/;
const mine = (j: ReturnType<typeof record>) => ({ result: j.result.filter((s) => s.url.startsWith('file:') && !HOOK.test(s.url)).map((s) => ({ ...s, scriptId: undefined })).sort((a, b) => (a.url < b.url ? -1 : 1)), cache: j['source-map-cache'] });

// a TS file whose code node's transform moves (an enum, a namespace, parameter properties)
const LIB = [
  'export enum Color {', // 1
  '  Red,', // 2
  '  Green,', // 3
  '}',
  'export namespace Geo {', // 5
  '  export const origin = 0;', // 6
  '  export function dist(a: number, b: number): number {', // 7
  '    return Math.abs(a - b);', // 8
  '  }',
  '}',
  'export class Box {', // 11
  '  constructor(private readonly w: number, public h: number) {}', // 12
  '  area(): number {', // 13
  '    return this.w * this.h;', // 14
  '  }',
  '  unused(): number {', // 16
  '    const x = this.w + 1;', // 17
  '    return x * 2;', // 18
  '  }',
  '}',
  'export function called(n: number): string {', // 21
  '  if (n > 100) {', // 22
  "    return 'big';", // 23
  '  }',
  '  return Color[Color.Green];', // 25
  '}',
  'export function never(): void {', // 27
  "  console.log('never');", // 28
  "  console.log('again');", // 29
  '}',
  '',
].join('\n');
const RUN = [1, 2, 3, 5, 6, 7, 8, 11, 12, 13, 14, 21, 22, 25];
const CODE = [1, 2, 3, 5, 6, 7, 8, 11, 12, 13, 14, 16, 17, 18, 21, 22, 23, 25, 27, 28, 29];
const MAIN = (from: string) => `import { Box, called, Geo } from '${from}';\nconsole.log(new Box(2, 3).area(), called(1), Geo.dist(1, 3));\n`;

const node = (dir: string, args: string[], cov?: string) => {
  const r = spawnSync(process.execPath, ['--no-warnings', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...(cov ? { NODE_V8_COVERAGE: join(dir, cov) } : {}) } });
  assert.equal(r.status, 0, r.stderr);
};
// the files of a coverage directory, without node's source-map-cache
const dropCache = (dir: string, from: string, to: string) => {
  mkdirSync(join(dir, to));
  for (const f of readdirSync(join(dir, from))) {
    const { 'source-map-cache': _, ...rest } = JSON.parse(readFileSync(join(dir, from, f), 'utf8'));
    writeFileSync(join(dir, to, f), JSON.stringify(rest));
  }
};

test('decodeMappings: per generated line, column, source, line and column, by their deltas', () => {
  // [0,0,0,0] [4,0,0,4] with a name; the next line [2,1,1,0] [5] (no source) [7,0,0,2]
  assert.deepEqual(decodeMappings('AAAA,IAAIA;ECCJ,G,EDDE'), [
    [
      [0, 0, 0, 0],
      [4, 0, 0, 4],
    ],
    [
      [2, 1, 1, 0],
      [7, 0, 0, 2],
    ],
  ]);
  assert.deepEqual(decodeMappings(';;AAAA'), [[], [], [[0, 0, 0, 0]]]);
  assert.throws(() => decodeMappings('A!'));
});

test('mapOfText: a map inline (base64, URI-encoded) or in a file beside the text', () => {
  const map = { version: 3, sources: ['a.ts'], mappings: 'AAAA' };
  assert.deepEqual(mapOfText(`x;\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}\n`)?.data, map);
  assert.deepEqual(mapOfText(`x;\n//# sourceMappingURL=data:application/json,${encodeURIComponent(JSON.stringify(map))}`)?.data, map);
  const dir = tempDir('proctor-sm-');
  writeFileSync(join(dir, 'a.js.map'), JSON.stringify(map));
  assert.deepEqual(mapOfText('x;\n//# sourceMappingURL=a.js.map\n', join(dir, 'a.js')), { data: map, at: join(dir, 'a.js.map') });
  assert.equal(mapOfText('x;\n//# sourceMappingURL=missing.js.map\n', join(dir, 'a.js')), undefined);
  assert.equal(mapOfText('x; // no map'), undefined);
});

test('readV8: a TS file node transformed (--experimental-transform-types), by its source map', { skip: !transforms }, () => {
  const dir = tempDir('proctor-sm-');
  writeFileSync(join(dir, 'lib.ts'), LIB);
  writeFileSync(join(dir, 'main.ts'), MAIN('./lib.ts'));
  node(dir, ['--experimental-transform-types', 'main.ts'], 'cov');
  const [c] = readV8(join(dir, 'cov'), { suite: 's', root: dir, include: ['lib.ts'] });
  // the transformed code's offsets on the TS text would run the class's unused method and never(), and miss line 25
  assert.deepEqual(lineSet(c), { 'lib.ts': RUN });
  assert.deepEqual(sorted(c.executable.get('lib.ts')), CODE);
});

test("readV8: a TS file node transformed, by the text the run wrote (src/node-texts-hook.cjs), not transformed again", { skip: !transforms }, () => {
  const dir = tempDir('proctor-sm-');
  writeFileSync(join(dir, 'lib.ts'), LIB);
  writeFileSync(join(dir, 'main.ts'), MAIN('./lib.ts'));
  // preloaded as ppr's executor does it, in two processes: the second finds the texts there
  const run = (cov: string, hook: boolean) => {
    const env = { ...process.env, NODE_V8_COVERAGE: join(dir, cov) };
    const r = spawnSync(process.execPath, ['--experimental-transform-types', 'main.ts'], { cwd: dir, encoding: 'utf8', env: { ...env, ...(hook ? textsHook(env) : {}) } });
    assert.equal(r.status, 0, r.stderr);
    return { out: r.stdout, err: r.stderr.replace(/\(node:\d+\)/g, '(node)') };
  };
  const bare = run('cov-bare', false);
  for (let i = 0; i < 2; i++) assert.deepEqual(run('cov', true), bare); // node's warning, once, as without the hook
  const files = readdirSync(join(dir, 'cov'));
  // lib.ts; main.ts by its path and by its URL (of no package type: CommonJS's loader first, then ES
  // modules'), the same text where node names both by the URL (24)
  assert.equal(files.filter((f) => f.endsWith('.texts')).length, Number(process.versions.node.split('.')[0]) === 24 ? 2 : 3);
  assert.equal(files.filter((f) => !f.endsWith('.texts') && !f.endsWith('.json')).length, 0);
  // what node records is what it records without the hook (the texts it ran, so their maps and ranges), and the hook's own script
  assert.deepEqual(mine(record(join(dir, 'cov'))), mine(record(join(dir, 'cov-bare'))));
  assert.ok(record(join(dir, 'cov')).result.some((s) => s.url === TEXTS_HOOK));
  mkdirSync(join(dir, 'cov-plain'));
  for (const f of files.filter((x) => x.endsWith('.json'))) writeFileSync(join(dir, 'cov-plain', f), readFileSync(join(dir, 'cov', f)));
  for (const d of ['cov', 'cov-plain']) {
    const [c] = readV8(join(dir, d), { suite: 's', root: dir, include: ['lib.ts'] });
    assert.deepEqual(lineSet(c), { 'lib.ts': RUN }, d);
    assert.deepEqual(sorted(c.executable.get('lib.ts')), CODE, d);
  }
  // no transform where the run wrote the texts
  assert.deepEqual(probe(dir, 'cov', 'lib.ts'), { n: 0, lines: RUN });
  assert.equal(probe(dir, 'cov-plain', 'lib.ts').n, 2);
  // main.ts's two texts, the same but for their maps' URL: as one
  assert.deepEqual(probe(dir, 'cov', 'main.ts'), { ...probe(dir, 'cov-plain', 'main.ts'), n: 0 });
  // the files of the coverage given one by one: the texts beside them
  const [c] = readV8(files.filter((f) => f.endsWith('.json')).map((f) => join(dir, 'cov', f)), { suite: 's', root: dir, include: ['lib.ts'] });
  assert.deepEqual(lineSet(c), { 'lib.ts': RUN });
});

test('readV8: the texts the run wrote of TS that node transformed itself (a CommonJS main, require, an import of CommonJS), not transformed again', { skip: !transforms }, () => {
  const dir = tempDir('proctor-sm-');
  writeFileSync(join(dir, 'lib.cts'), ['const Color = { Red: 0, Green: 1 } as const;', 'function called(n: number): string {', '  if (n > 100) {', "    return 'big';", '  }', '  return String(Color.Green);', '}', 'module.exports = { called };', ''].join('\n'));
  writeFileSync(join(dir, 'main.cts'), "const { called } = require('./lib.cts') as { called(n: number): string };\nconsole.log(called(1));\n");
  writeFileSync(join(dir, 'main.mts'), "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\nconsole.log(require('./lib.cts').called(1));\n");
  writeFileSync(join(dir, 'imp.mts'), "import lib from './lib.cts';\nconsole.log(lib.called(1));\n");
  // node 24 transforms CommonJS it imports twice (its translator, then Module.prototype._compile), its
  // record's map onto its first text: the hook leaves it to node, readV8 transforms it as without the hook
  const twice = Number(process.versions.node.split('.')[0]) === 24;
  for (const main of ['main.cts', 'main.mts', 'imp.mts']) {
    const run = (cov: string, hook: boolean) => {
      const env = { ...process.env, NODE_V8_COVERAGE: join(dir, cov) };
      const r = spawnSync(process.execPath, ['--experimental-transform-types', main], { cwd: dir, encoding: 'utf8', env: { ...env, ...(hook ? textsHook(env) : {}) } });
      return { status: r.status, out: r.stdout, err: r.stderr.replace(/\(node:\d+\)/g, '(node)') };
    };
    const bare = run(`cov-${main}-bare`, false);
    assert.equal(bare.status, 0, bare.err);
    assert.deepEqual(run(`cov-${main}`, true), bare, main); // the output, node's warning once
    assert.deepEqual(mine(record(join(dir, `cov-${main}`))), mine(record(join(dir, `cov-${main}-bare`))), main);
    const reTransformed = twice && main === 'imp.mts';
    assert.equal(readdirSync(join(dir, `cov-${main}`)).filter((f) => f.endsWith('.texts')).length, reTransformed ? 1 : 2, main);
    const without = probe(dir, `cov-${main}-bare`, 'lib.cts');
    assert.deepEqual(probe(dir, `cov-${main}`, 'lib.cts'), { n: reTransformed ? 1 : 0, lines: without.lines }, main);
    if (!reTransformed) assert.deepEqual(without, { n: 2, lines: [1, 2, 3, 6, 8] }, main);
  }
});

test('readV8: the texts the run wrote of TS that node compiles as loaded (re-exported, of a graph required), and of workers, not transformed again', { skip: !transforms }, () => {
  const dir = tempDir('proctor-sm-');
  // the frames under its code where it loads: node's (Module._compile, its handler, ...), as without the hook
  writeFileSync(join(dir, 'lib.cts'), ['const Color = { Red: 0, Green: 1 } as const;', 'const under: string = new Error().stack!.split("\\n").slice(2, 6).join("\\n");', 'function called(n: number): string {', '  if (n > 100) {', "    return 'big';", '  }', '  return String(Color.Green) + under;', '}', 'module.exports = { called };', ''].join('\n'));
  writeFileSync(join(dir, 're.cjs'), "module.exports = require('./lib.cts');\n");
  // imported CommonJS re-exports lib.cts: node reads its exports from the TS, compiles it later
  writeFileSync(join(dir, 'lex.mts'), "import r from './re.cjs';\nconsole.log(r.called(1));\n");
  // CommonJS of a graph required
  writeFileSync(join(dir, 'e.mts'), "import lib from './lib.cts';\nexport const v: string = lib.called(1);\n");
  writeFileSync(join(dir, 'graph.cts'), "console.log((require('./e.mts') as { v: string }).v);\n");
  // a worker of a file, then one of code to evaluate (TS: node transforms it, and warns, first)
  writeFileSync(join(dir, 'w.cts'), "const n: number = 1;\nconsole.log(require('./lib.cts').called(n));\n");
  writeFileSync(join(dir, 'workers.cjs'), "const { Worker } = require('node:worker_threads');\nnew Worker(__dirname + '/w.cts').on('exit', () => new Worker(\"const k: number = 2; console.log(require('./lib.cts').called(k));\", { eval: true }));\n");
  // all the records of a directory (one a thread)
  const records = (d: string) => readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => mine(JSON.parse(readFileSync(join(d, f), 'utf8')) as ReturnType<typeof record>)).map((j) => JSON.stringify(j)).sort();
  for (const main of ['lex.mts', 'graph.cts', 'workers.cjs']) {
    const run = (cov: string, hook: boolean) => {
      const env = { ...process.env, NODE_V8_COVERAGE: join(dir, cov) };
      const r = spawnSync(process.execPath, ['--experimental-transform-types', main], { cwd: dir, encoding: 'utf8', env: { ...env, ...(hook ? textsHook(env) : {}) } });
      return { status: r.status, out: r.stdout, err: r.stderr.replace(/\(node:\d+\)/g, '(node)') };
    };
    const bare = run(`cov-${main}-bare`, false);
    assert.equal(bare.status, 0, bare.err);
    assert.deepEqual(run(`cov-${main}`, true), bare, main); // the output (the stack under lib.cts's code), node's warnings
    assert.deepEqual(records(join(dir, `cov-${main}`)), records(join(dir, `cov-${main}-bare`)), main);
    assert.ok(readdirSync(join(dir, `cov-${main}`)).some((f) => f.endsWith('.texts')), main);
    const without = probe(dir, `cov-${main}-bare`, 'lib.cts');
    assert.ok(without.n > 0, main);
    assert.deepEqual(probe(dir, `cov-${main}`, 'lib.cts'), { n: 0, lines: without.lines }, main);
  }
});

test('textsHook: a worker given an env of its own has its coverage (and the hook) all the same, and sees the env it was given', () => {
  const dir = tempDir('proctor-worker-env-');
  writeFileSync(join(dir, 'c.mjs'), 'export function c() {\n  return 7;\n}\n');
  writeFileSync(join(dir, 'w.mjs'), "import { c } from './c.mjs';\nconsole.log(c(), JSON.stringify(process.env));\n");
  // by an import of node:worker_threads and by a require
  writeFileSync(join(dir, 'main.mjs'), "import { Worker } from 'node:worker_threads';\nnew Worker(new URL('./w.mjs', import.meta.url), { env: { A: '1' } });\n");
  writeFileSync(join(dir, 'main.cjs'), "const { Worker } = require('node:worker_threads');\nnew Worker(require('node:path').join(__dirname, 'w.mjs'), { env: { NODE_OPTIONS: '--no-warnings' } });\n");
  const run = (main: string, hook: boolean) => {
    const cov = join(dir, `cov-${main}-${hook}`);
    const env = { ...process.env, NODE_V8_COVERAGE: cov };
    const r = spawnSync(process.execPath, [main], { cwd: dir, encoding: 'utf8', env: { ...env, ...(hook ? textsHook(env) : {}) } });
    const urls = readdirSync(cov).filter((f) => f.endsWith('.json')).flatMap((f) => (JSON.parse(readFileSync(join(cov, f), 'utf8')) as { result: { url: string }[] }).result.map((x) => x.url));
    return { status: r.status, out: r.stdout, c: urls.some((u) => u.endsWith('/c.mjs')) };
  };
  // node writes no coverage of a worker whose env has no NODE_V8_COVERAGE
  assert.deepEqual(run('main.mjs', false), { status: 0, out: '7 {"A":"1"}\n', c: false });
  assert.deepEqual(run('main.mjs', true), { status: 0, out: '7 {"A":"1"}\n', c: true });
  assert.deepEqual(run('main.cjs', true), { status: 0, out: '7 {"NODE_OPTIONS":"--no-warnings"}\n', c: true });
});

test("textsHook: NODE_OPTIONS to preload src/node-texts-hook.cjs (--require, ahead of the suite's own) where NODE_V8_COVERAGE is set, once", () => {
  const arg = nodeOption(`--require=${fileURLToPath(TEXTS_HOOK)}`);
  assert.deepEqual(textsHook({}), {});
  assert.deepEqual(textsHook({ NODE_V8_COVERAGE: 'cov' }), { NODE_OPTIONS: arg });
  // before the suite's preloads, so the hook sees the TS they load
  assert.deepEqual(textsHook({ NODE_V8_COVERAGE: 'cov', NODE_OPTIONS: '--max-old-space-size=512 --import=./setup.ts' }), { NODE_OPTIONS: `${arg} --max-old-space-size=512 --import=./setup.ts` });
  assert.deepEqual(textsHook({ NODE_V8_COVERAGE: 'cov', NODE_OPTIONS: arg }), {});
});

test('nodeOption: one argument of NODE_OPTIONS as node reads it (blanks, quotes, backslashes in a path)', () => {
  assert.equal(nodeOption('--require=/a/b.cjs'), '--require=/a/b.cjs');
  assert.equal(nodeOption('--require=/a b/"c"\\d.cjs'), '"--require=/a b/\\"c\\"\\\\d.cjs"');
  const at = tempDir('proctor sm "q" ');
  for (const f of ['h.cjs', 'h\\x.cjs']) {
    writeFileSync(join(at, f), `process.stdout.write(${JSON.stringify(f)});\n`);
    const r = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: `${nodeOption(`--require=${join(at, f)}`)} --max-old-space-size=512` } });
    assert.equal(r.stdout, f, r.stderr);
  }
});

test("readV8: a build's output, by the map in it or beside it, onto its sources; the output itself not counted", { skip: !transforms }, () => {
  const dir = tempDir('proctor-sm-');
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'dist'));
  writeFileSync(join(dir, 'src', 'lib.ts'), LIB);
  writeFileSync(join(dir, 'build.mjs'), [
    "import { stripTypeScriptTypes } from 'node:module';",
    "import { readFileSync, writeFileSync } from 'node:fs';",
    "const out = stripTypeScriptTypes(readFileSync('src/lib.ts', 'utf8'), { mode: 'transform', sourceMap: true, sourceUrl: '../src/lib.ts' });",
    "writeFileSync('dist/inline.mjs', out);",
    'const m = /\\/\\/# sourceMappingURL=data:application\\/json;base64,(\\S+)\\s*$/.exec(out);',
    "writeFileSync('dist/beside.mjs', out.replace(m[0], '//# sourceMappingURL=beside.mjs.map\\n'));",
    "writeFileSync('dist/beside.mjs.map', Buffer.from(m[1], 'base64').toString());",
    '',
  ].join('\n'));
  node(dir, ['build.mjs']);
  for (const out of ['inline', 'beside']) {
    writeFileSync(join(dir, `${out}.mjs`), MAIN(`./dist/${out}.mjs`));
    node(dir, [`${out}.mjs`], `cov-${out}`);
    // node's own cache of the map (NODE_V8_COVERAGE keeps it), and without it the output's text on disk
    dropCache(dir, `cov-${out}`, `cov-${out}-text`);
    for (const d of [`cov-${out}`, `cov-${out}-text`]) {
      const [c] = readV8(join(dir, d), { suite: 's', root: dir, include: ['src/**', 'dist/**'] });
      assert.deepEqual(lineSet(c), { 'src/lib.ts': RUN }, d);
    }
  }
  // a unit built to dist/ (node --test dist/x.test.js): the unit, its sources not counted
  const [u] = readV8(join(dir, 'cov-inline'), { suite: 's', root: dir, include: ['src/**'], units: ['dist/inline.mjs'] });
  assert.equal(u.unit, 'dist/inline.mjs');
  assert.deepEqual(lineSet(u), {});
});

test("readV8: a build that joins a function's lines (oxc-transform, as ppr's dist): the line that declares it runs when it is called, not on load (§92)", async () => {
  const dir = tempDir('proctor-sm-oxc-');
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'dist'));
  const lib = [
    'export const keyId = (k: { a: string }) =>', // 1 keyId's: never called
    '  String(k.a)',
    '    .slice(0, 16);',
    'export const used = (n: number) =>', // 4 used's
    '  n + 1;',
    '',
  ].join('\n');
  writeFileSync(join(dir, 'src', 'lib.ts'), lib);
  const { transform } = await import('oxc-transform');
  const r = await transform(join(dir, 'src', 'lib.ts'), lib, { sourcemap: true });
  // the build joins each function onto one line: its start maps into the source's head
  assert.match(r.code, /export const keyId = \(k\) => String\(k\.a\)\.slice\(0, 16\);/);
  writeFileSync(join(dir, 'dist', 'lib.js.map'), JSON.stringify({ ...r.map, sources: ['../src/lib.ts'] }));
  writeFileSync(join(dir, 'dist', 'lib.js'), `${r.code}\n//# sourceMappingURL=lib.js.map\n`);
  writeFileSync(join(dir, 'package.json'), '{ "type": "module" }\n');
  writeFileSync(join(dir, 'main.mjs'), "import { used } from './dist/lib.js';\nused(1);\n");
  node(dir, ['main.mjs'], 'cov');
  const [c] = readV8(join(dir, 'cov'), { suite: 's', root: dir, include: ['src/**'] });
  assert.deepEqual(lineSet(c), { 'src/lib.ts': [4, 5] });
});

test("readV8: a script's source kept in the file (a dev server's transformed TS, as the browser ran it), its unit by the map's sources", { skip: !transforms }, () => {
  const dir = tempDir('proctor-sm-');
  mkdirSync(join(dir, 'web'));
  mkdirSync(join(dir, 'gen'));
  writeFileSync(join(dir, 'web', 'lib.ts'), LIB);
  writeFileSync(join(dir, 'build.mjs'), [
    "import { stripTypeScriptTypes } from 'node:module';",
    "import { readFileSync, writeFileSync } from 'node:fs';",
    "writeFileSync('gen/lib.mjs', stripTypeScriptTypes(readFileSync('web/lib.ts', 'utf8'), { mode: 'transform', sourceMap: true, sourceUrl: 'lib.ts' }));",
    '',
  ].join('\n'));
  node(dir, ['build.mjs']);
  writeFileSync(join(dir, 'main.mjs'), MAIN('./gen/lib.mjs'));
  node(dir, ['main.mjs'], 'cov');
  // as a browser's coverage of http://localhost:5173/lib.ts would be: served from web/, the text served in it
  const source = readFileSync(join(dir, 'gen', 'lib.mjs'), 'utf8');
  mkdirSync(join(dir, 'pw'));
  for (const f of readdirSync(join(dir, 'cov'))) {
    const j = JSON.parse(readFileSync(join(dir, 'cov', f), 'utf8'));
    const result = j.result.filter((s: { url: string }) => s.url.endsWith('/gen/lib.mjs')).map((s: object) => ({ ...s, url: 'http://localhost:5173/lib.ts', source }));
    if (result.length) writeFileSync(join(dir, 'pw', f), JSON.stringify({ result }));
  }
  const [c] = readV8(join(dir, 'pw'), { suite: 'e2e', root: dir, webRoot: 'web', include: ['web/**'] });
  assert.deepEqual(lineSet(c), { 'web/lib.ts': RUN });
  // the unit among the map's sources: the source is the unit, and not counted
  const [u] = readV8(join(dir, 'pw'), { suite: 'e2e', root: dir, webRoot: 'web', include: ['web/**'], units: ['web/lib.ts'] });
  assert.equal(u.unit, 'web/lib.ts');
  assert.deepEqual(lineSet(u), {});
});

test('common: the pairs a shortest edit keeps, in order', () => {
  const lcs = (a: string[], b: string[]) => {
    const t = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => 0));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
    return t[0][0];
  };
  assert.deepEqual(common(['(', 'a', ',', 'b', ')'], ['(', 'a', ':', 'number', ',', 'b', ':', 'T', ')']), [
    [0, 0],
    [1, 1],
    [2, 4],
    [3, 5],
    [4, 8],
  ]);
  assert.deepEqual(common([], ['x']), []);
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % 4;
  for (let k = 0; k < 200; k++) {
    const a = Array.from({ length: rnd() * 3 + rnd() }, () => 'abcd'[rnd()]);
    const b = Array.from({ length: rnd() * 3 + rnd() }, () => 'abcd'[rnd()]);
    const ps = common(a, b)!;
    assert.equal(ps.length, lcs(a, b));
    ps.forEach(([x, y], i) => {
      assert.equal(a[x], b[y]);
      if (i) assert.ok(x > ps[i - 1][0] && y > ps[i - 1][1]);
    });
  }
  assert.equal(common(['a', 'b'], ['c', 'd'], 1), undefined);
});

test('readV8: down to the tokens the transformed text shares with its source, where a branch on a line did not run', { skip: !transforms }, () => {
  const dir = tempDir('proctor-sm-');
  const src = [
    'export enum Mode { A, B }',
    'export function pick(n: number): string {',
    "  return n > 0 ? 'pos' : String(-n);",
    '}',
    'export const twice = (n: number): number => (n > 10 ? n * 2 : n);',
    'export function guard(x: number | undefined): number {',
    '  if (x === undefined) { return -1; }',
    '  return x ?? 0;',
    '}',
    'pick(1); twice(1); guard(3);',
    '',
  ].join('\n');
  writeFileSync(join(dir, 'tern.ts'), src);
  node(dir, ['--experimental-transform-types', 'tern.ts'], 'cov');
  const [c] = readV8(join(dir, 'cov'), { suite: 's', root: dir, include: ['tern.ts'] });
  const spans = c.spans!.get('tern.ts')!;
  // V8's ranges that did not run start at the operator: `? n * 2`, `?? 0`; the map has a segment a statement
  const ran = (s: string) => spans.some(([a, b]) => src.indexOf(s) >= a && src.indexOf(s) < b);
  for (const s of ["'pos'", 'n > 10', ': n)', 'return x', 'pick(1)']) assert.ok(ran(s), s);
  for (const s of [': String(-n)', '? n * 2', '{ return -1; }', '?? 0']) assert.ok(!ran(s), s);
  // a read again (its mappers kept, for the same texts) reads the same
  const [again] = readV8(join(dir, 'cov'), { suite: 's', root: dir, include: ['tern.ts'] });
  assert.deepEqual(again, c);
});

test('readV8: a bundle with an index map (sections); what it shook out ran not', { skip: !transforms }, () => {
  const dir = tempDir('proctor-sm-');
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'dist'));
  writeFileSync(join(dir, 'src', 'lib.ts'), LIB);
  writeFileSync(join(dir, 'src', 'use.ts'), 'console.log(new Box(2, 3).area(), called(1), Geo.dist(1, 3));\n');
  // as a bundler would: lib.ts without never() (nothing uses it; it comes last, so the rest keeps its
  // offsets), then use.ts; one map of two sections
  writeFileSync(join(dir, 'bundle.mjs'), [
    "import { stripTypeScriptTypes } from 'node:module';",
    "import { readFileSync, writeFileSync } from 'node:fs';",
    'const part = (code, url) => {',
    "  const out = stripTypeScriptTypes(code, { mode: 'transform', sourceMap: true, sourceUrl: url });",
    '  const at = out.lastIndexOf("//# sourceMappingURL=data:application/json;base64,");',
    "  return { code: out.slice(0, at).replace(/\\n*$/, '\\n'), map: JSON.parse(Buffer.from(out.slice(at).split(',')[1], 'base64').toString()) };",
    '};',
    "const lib = readFileSync('src/lib.ts', 'utf8');",
    "const a = part(lib.slice(0, lib.indexOf('export function never')), '../src/lib.ts');",
    "const b = part(readFileSync('src/use.ts', 'utf8'), '../src/use.ts');",
    "const lines = a.code.split('\\n').length - 1;",
    "writeFileSync('dist/bundle.mjs.map', JSON.stringify({ version: 3, sections: [{ offset: { line: 0, column: 0 }, map: a.map }, { offset: { line: lines, column: 0 }, map: b.map }] }));",
    "writeFileSync('dist/bundle.mjs', `${a.code}${b.code}//# sourceMappingURL=bundle.mjs.map\\n`);",
    '',
  ].join('\n'));
  node(dir, ['bundle.mjs']);
  node(dir, ['dist/bundle.mjs'], 'cov');
  dropCache(dir, 'cov', 'cov-text');
  for (const d of ['cov', 'cov-text']) {
    const [c] = readV8(join(dir, d), { suite: 's', root: dir, include: ['src/**'] });
    // never() (27-29) is code, and did not run: it is not in the bundle
    assert.deepEqual(lineSet(c), { 'src/lib.ts': RUN, 'src/use.ts': [1] }, d);
    assert.deepEqual(sorted(c.executable.get('src/lib.ts')), CODE, d);
  }
});

test("readV8: a script with no map whose text is not the file's counts the file whole; node's type stripping (a sourceURL after the text) fits", { skip: !transforms }, () => {
  const dir = tempDir('proctor-sm-');
  mkdirSync(join(dir, 'web'));
  writeFileSync(join(dir, 'web', 'lib.ts'), LIB);
  writeFileSync(join(dir, 'gen.mjs'), MAIN('./web/lib.ts'));
  node(dir, ['--experimental-transform-types', 'gen.mjs'], 'cov');
  // as a browser's coverage of a dev server's TS, without the map: the offsets are the transformed text's
  mkdirSync(join(dir, 'pw'));
  for (const f of readdirSync(join(dir, 'cov'))) {
    const j = JSON.parse(readFileSync(join(dir, 'cov', f), 'utf8'));
    const result = j.result.filter((s: { url: string }) => s.url.endsWith('/web/lib.ts')).map((s: object) => ({ ...s, url: 'http://localhost:5173/lib.ts' }));
    if (result.length) writeFileSync(join(dir, 'pw', f), JSON.stringify({ result }));
  }
  const [c] = readV8(join(dir, 'pw'), { suite: 'e2e', root: dir, webRoot: 'web', include: ['web/**'] });
  assert.deepEqual(lineSet(c), { 'web/lib.ts': CODE });
  // strip-only: the text node ran is the file's, types blanked, and "\n\n//# sourceURL=<url>"
  writeFileSync(join(dir, 'strip.ts'), 'export function f(a: string): string {\n  return a;\n}\nexport function g(): number {\n  return 1;\n}\nf("x");\n');
  node(dir, ['strip.ts'], 'cov-strip');
  const [s] = readV8(join(dir, 'cov-strip'), { suite: 's', root: dir, include: ['strip.ts'] });
  assert.deepEqual(lineSet(s), { 'strip.ts': [1, 2, 7] });
});

test('readV8: a class a bundle shook out ran its load-time code (its head, static members), not its methods or fields', { skip: !transforms }, () => {
  const dir = tempDir('proctor-sm-');
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'dist'));
  writeFileSync(join(dir, 'src', 'lib.ts'), [
    'export function used(): number {', // 1
    '  return 1;', // 2
    '}',
    'export class Gone {', // 4
    '  static count = 0;', // 5
    '  static {', // 6
    '    Gone.count = 1;', // 7
    '  }',
    '  size = 2;', // 9
    '  grow(): number {', // 10
    '    return this.size * 2;', // 11
    '  }',
    '}',
    'export const late = (): number => {', // 14
    '  return 3;', // 15
    '};',
    'export const LIMIT = 10;', // 17
    '',
  ].join('\n'));
  writeFileSync(join(dir, 'src', 'use.ts'), 'console.log(used());\n');
  // lib.ts up to the class (nothing uses what follows), then use.ts
  writeFileSync(join(dir, 'bundle.mjs'), [
    "import { stripTypeScriptTypes } from 'node:module';",
    "import { readFileSync, writeFileSync } from 'node:fs';",
    'const part = (code, url) => {',
    "  const out = stripTypeScriptTypes(code, { mode: 'transform', sourceMap: true, sourceUrl: url });",
    '  const at = out.lastIndexOf("//# sourceMappingURL=data:application/json;base64,");',
    "  return { code: out.slice(0, at).replace(/\\n*$/, '\\n'), map: JSON.parse(Buffer.from(out.slice(at).split(',')[1], 'base64').toString()) };",
    '};',
    "const lib = readFileSync('src/lib.ts', 'utf8');",
    "const a = part(lib.slice(0, lib.indexOf('export class Gone')), '../src/lib.ts');",
    "const b = part(readFileSync('src/use.ts', 'utf8'), '../src/use.ts');",
    "const lines = a.code.split('\\n').length - 1;",
    "writeFileSync('dist/bundle.mjs.map', JSON.stringify({ version: 3, sections: [{ offset: { line: 0, column: 0 }, map: a.map }, { offset: { line: lines, column: 0 }, map: b.map }] }));",
    "writeFileSync('dist/bundle.mjs', `${a.code}${b.code}//# sourceMappingURL=bundle.mjs.map\\n`);",
    '',
  ].join('\n'));
  node(dir, ['bundle.mjs']);
  node(dir, ['dist/bundle.mjs'], 'cov');
  const [c] = readV8(join(dir, 'cov'), { suite: 's', root: dir, include: ['src/**'] });
  // an edit to what runs at load (a static member, a constant) can keep it in the bundle: it ran; what
  // runs when called (a method, an instance field, an arrow's body) did not
  assert.deepEqual(lineSet(c), { 'src/lib.ts': [1, 2, 4, 5, 6, 7, 14, 17], 'src/use.ts': [1] });
});

test('readV8: the code a transform made ran not, but says nothing of the source its map points to (a namespace merged into one before it)', { skip: !transforms }, () => {
  const dir = tempDir('proctor-sm-');
  const src = [
    'export namespace Geo {',
    '  export const a = 1;',
    '}',
    'export namespace Geo {',
    '  export const b = 2;',
    '}',
    'console.log(Geo.a + Geo.b);',
    '',
  ].join('\n');
  writeFileSync(join(dir, 'ns.ts'), src);
  node(dir, ['--experimental-transform-types', 'ns.ts'], 'cov');
  const [c] = readV8(join(dir, 'cov'), { suite: 's', root: dir, include: ['ns.ts'] });
  // `(Geo || (Geo = {}))` of the second ran not past `||`: Geo was there; the map puts it on `Geo {`
  const at = src.lastIndexOf('Geo {');
  assert.ok(c.spans!.get('ns.ts')!.some(([a, b]) => at >= a && at < b));
  assert.deepEqual(lineSet(c), { 'ns.ts': [1, 2, 4, 5, 7] });
});

test("readV8: a script with no map fits the file where its functions' names are where V8 ran them; a BOM CommonJS keeps and ESM drops", { skip: !transforms }, () => {
  const dir = tempDir('proctor-sm-');
  // the same length, other names: as a dev server's text of another file
  const ran = 'export function alpha(n) {\n  if (n) return 1;\n  return 2;\n}\nalpha(1);\n';
  writeFileSync(join(dir, 'a.mjs'), ran);
  node(dir, ['a.mjs'], 'cov');
  writeFileSync(join(dir, 'a.mjs'), ran.replaceAll('alpha', 'omega'));
  const [c] = readV8(join(dir, 'cov'), { suite: 's', root: dir, include: ['a.mjs'] });
  assert.deepEqual(lineSet(c), { 'a.mjs': [1, 2, 3, 5] });
  // V8's offsets in a text with a BOM: CommonJS's include it, ESM's are after it
  const body = 'function f(n) {\n  if (n) return 1;\n  return 2;\n}\nf(1);\n';
  writeFileSync(join(dir, 'b.cjs'), `\uFEFF${body}`);
  writeFileSync(join(dir, 'b.mjs'), `\uFEFFexport ${body}`);
  node(dir, ['b.cjs'], 'cov-cjs');
  node(dir, ['b.mjs'], 'cov-esm');
  for (const f of ['b.cjs', 'b.mjs']) {
    const [b] = readV8(join(dir, f === 'b.cjs' ? 'cov-cjs' : 'cov-esm'), { suite: 's', root: dir, include: [f] });
    assert.deepEqual(lineSet(b), { [f]: [1, 2, 5] }, f);
    const text = readFileSync(join(dir, f), 'utf8');
    // `return 1;` ran, to its `;`
    const semi = text.indexOf('return 1;') + 8;
    assert.ok(b.spans!.get(f)!.some(([x, y]) => semi >= x && semi < y), f);
  }
});
