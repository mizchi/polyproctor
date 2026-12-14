import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Coverage } from '../src/coverage.ts';
import { readV8 } from '../src/coverage.ts';
import { decodeMappings, mapOfText } from '../src/sourcemap.ts';

const transforms = process.allowedNodeEnvironmentFlags.has('--experimental-transform-types');
const sorted = (s: Set<number> | undefined) => [...(s ?? [])].sort((a, b) => a - b);
const lineSet = (c: Coverage) => Object.fromEntries([...c.lines].map(([f, s]) => [f, sorted(s)]));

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
  const dir = mkdtempSync(join(tmpdir(), 'proctor-sm-'));
  writeFileSync(join(dir, 'a.js.map'), JSON.stringify(map));
  assert.deepEqual(mapOfText('x;\n//# sourceMappingURL=a.js.map\n', join(dir, 'a.js')), { data: map, at: join(dir, 'a.js.map') });
  assert.equal(mapOfText('x;\n//# sourceMappingURL=missing.js.map\n', join(dir, 'a.js')), undefined);
  assert.equal(mapOfText('x; // no map'), undefined);
});

test('readV8: a TS file node transformed (--experimental-transform-types), by its source map', { skip: !transforms }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'proctor-sm-'));
  writeFileSync(join(dir, 'lib.ts'), LIB);
  writeFileSync(join(dir, 'main.ts'), MAIN('./lib.ts'));
  node(dir, ['--experimental-transform-types', 'main.ts'], 'cov');
  const [c] = readV8(join(dir, 'cov'), { suite: 's', root: dir, include: ['lib.ts'] });
  // the transformed code's offsets on the TS text would run the class's unused method and never(), and miss line 25
  assert.deepEqual(lineSet(c), { 'lib.ts': RUN });
  assert.deepEqual(sorted(c.executable.get('lib.ts')), CODE);
});

test("readV8: a build's output, by the map in it or beside it, onto its sources; the output itself not counted", { skip: !transforms }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'proctor-sm-'));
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

test("readV8: a script's source kept in the file (a dev server's transformed TS, as the browser ran it), its unit by the map's sources", { skip: !transforms }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'proctor-sm-'));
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
