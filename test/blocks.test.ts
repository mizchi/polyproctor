import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { CoverageMap } from '../src/affected.ts';
import { emptyMap, recordRun } from '../src/affected.ts';
import { blocksOf, codeDigest, ranBlocks } from '../src/blocks.ts';
import type { Coverage } from '../src/coverage.ts';
import type { SuiteSpec } from '../src/model.ts';
import { fileBlobs } from '../src/resultdb.ts';
import { testSourcesOf } from '../src/sources.ts';

const SRC = `// a header comment
import { x } from './x.mjs';
export { y } from './y.mjs';

/** the sum
 * of the prices */
export function total(items) {
  // in cents
  return items.reduce((s, i) => s + i.price, 0); // the sum
}

export const tax = (n) =>
  n * 0.1;

const url = 'http://example.com'; // the site

fetch(url)
.then((r) => r.json());

@sealed
class Cart extends Base {
  add(i) {
    return i;
  }
}

test('a', () => {
  total([]);
});
test('b', () => {});
`;

test('a block is a statement at the top of the file: comments, continuations and decorators begin none', () => {
  const bs = blocksOf(SRC);
  assert.deepEqual(
    bs.map((b) => [b.id, b.from, b.to, b.code]),
    [
      ['import', 2, 2, false],
      ['export', 3, 3, false],
      ['export function total', 7, 10, true],
      ['export const tax', 12, 13, true],
      ['const url', 15, 15, true],
      ['fetch', 17, 18, true],
      ['class Cart extends Base', 20, 25, true],
      ["test 'a'", 27, 29, true],
      ["test 'b'", 30, 30, true],
    ],
  );
  // its text: without comments (a trailing one too, not the // in a string), blank lines and indent
  assert.equal(bs[2].text, 'export function total(items) {\nreturn items.reduce((s, i) => s + i.price, 0);\n}');
  assert.equal(bs[4].text, "const url = 'http://example.com';");
  assert.equal(bs[6].text.split('\n')[0], '@sealed');
  // the blocks a test ran: those that hold a line its coverage ran
  assert.deepEqual(ranBlocks(SRC, [9, 28]), ['export function total', "test 'a'"]);
  // the same id again: #2
  assert.deepEqual(
    blocksOf('test(name, () => {});\ntest(name, () => {});\n').map((b) => b.id),
    ['test', 'test#2'],
  );
  assert.deepEqual(ranBlocks(SRC, [1, 4, 99]), []);
});

test("a block's digest keeps through comments, re-indents and the blocks a test did not run", () => {
  const ran = ['export function total'];
  const d = codeDigest(SRC, ran);
  const edit = (from: string, to: string) => {
    assert.ok(SRC.includes(from), from);
    return SRC.replace(from, to);
  };
  // not new code to a test that ran total
  for (const s of [
    edit('// a header comment', '// another header'),
    edit('  // in cents', '  // in the smallest unit of the currency\n  // (cents)'),
    edit('0); // the sum', '0); // the sum of the prices'),
    edit('  return items', '      return items'),
    edit('/** the sum', '\n\n/** the total'),
    edit('n * 0.1', 'n * 0.2'),
    edit("test('b', () => {});", "test('b', () => {});\ntest('c', () => {});"),
    `${SRC}\nexport function unused() {\n  return 1;\n}\n`,
  ])
    assert.equal(codeDigest(s, ran), d, s);
  // new code: a change in total, an import, a re-export; a statement it ran at load
  for (const s of [edit('s + i.price', 's + i.price * i.qty'), edit("import { x } from './x.mjs';", "import { x, z } from './x.mjs';"), edit("export { y } from './y.mjs';", "export { y } from './y2.mjs';")])
    assert.notEqual(codeDigest(s, ran), d, s);
  assert.notEqual(codeDigest(edit('http://example.com', 'http://example.org'), [...ran, 'const url']), codeDigest(SRC, [...ran, 'const url']));
  // without the blocks it ran (no coverage of the file): all its code, still without comments
  assert.equal(codeDigest(edit('// a header comment', '// another'), undefined), codeDigest(SRC));
  assert.notEqual(codeDigest(edit('n * 0.1', 'n * 0.2')), codeDigest(SRC));
});

/** a suite n with a module of three functions and two test files: one calls total, one all three */
function project() {
  const root = mkdtempSync(join(tmpdir(), 'pts-blocks-'));
  const put = (f: string, s: string) => {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), s);
  };
  const cart = 'export function total(xs) {\n  return xs.length;\n}\n\nexport function reserve(n) {\n  return n - 1;\n}\n\nexport function reserveUnderLoad(n) {\n  return reserve(n);\n}\n';
  put('n/src/cart.mjs', cart);
  put('n/tests/price.test.mjs', "import { total } from '../src/cart.mjs';\ntotal([]);\n");
  put('n/tests/cart.test.mjs', "import { total, reserve, reserveUnderLoad } from '../src/cart.mjs';\ntotal([]);\n");
  const suite: SuiteSpec = { name: 'n', adapter: 'command', cwd: 'n', coverage: { format: 'v8', path: 'coverage', include: ['src/**'] } };
  const cov = (unit: string, lines: number[]): Coverage => ({ suite: 'n', unit, name: [], lines: new Map([['n/src/cart.mjs', new Set(lines)]]), executable: new Map([['n/src/cart.mjs', new Set([1, 2, 5, 6, 9, 10])]]), ok: true });
  const record = (map: CoverageMap, covs: Coverage[]) => recordRun(map, covs, { root, suites: [suite], wholeUnits: new Set(), wholeSuites: new Set() });
  const units = new Map([['n', ['tests/price.test.mjs', 'tests/cart.test.mjs']]]);
  const now = (map: CoverageMap, by?: 'lines' | 'files') => testSourcesOf({ root, suites: [suite], units, map, blob: fileBlobs(root, [join(root, 'n')]), suite: () => 'SUITE', by });
  return { root, put, cart, cov, record, now };
}
const PRICE = { suite: 'n', file: 'tests/price.test.mjs', name: ['the total'] };
const CART = { suite: 'n', file: 'tests/cart.test.mjs', name: ['reserves'] };

test('the map keeps the blocks a test ran over its runs on the same test file', () => {
  const p = project();
  const m = p.record(emptyMap(), [p.cov('tests/cart.test.mjs', [1, 2])]);
  const blocks = () => m.entries.find((e) => e.unit === 'tests/cart.test.mjs')!.files['n/src/cart.mjs'].blocks;
  assert.deepEqual(blocks(), ['export function total']);
  // a run that takes another branch: the union
  p.record(m, [p.cov('tests/cart.test.mjs', [5, 6])]);
  assert.deepEqual(blocks(), ['export function total', 'export function reserve']);
  // a block gone from the file goes
  p.put('n/src/cart.mjs', p.cart.replace('export function reserve(n) {\n  return n - 1;\n}\n', ''));
  p.record(m, [p.cov('tests/cart.test.mjs', [1, 2])]);
  assert.deepEqual(blocks(), ['export function total']);
  // a new test file: what it ran now only
  p.put('n/src/cart.mjs', p.cart);
  p.record(m, [p.cov('tests/cart.test.mjs', [5, 6])]);
  assert.deepEqual(blocks(), ['export function total', 'export function reserve']);
  p.put('n/tests/cart.test.mjs', "import { reserve } from '../src/cart.mjs';\nreserve(1);\n");
  p.record(m, [p.cov('tests/cart.test.mjs', [5, 6])]);
  assert.deepEqual(blocks(), ['export function reserve']);
  rmSync(p.root, { recursive: true, force: true });
});

test('by line, a change to a function a test does not call, or a comment, is no new code to it; by file it is', () => {
  const p = project();
  const m = p.record(emptyMap(), [p.cov('tests/price.test.mjs', [1, 2]), p.cov('tests/cart.test.mjs', [1, 2, 5, 6, 9, 10])]);
  // the digests, read now (a SourcesOf reads the files when it is first asked)
  const read = () => {
    const d = { lines: p.now(m), files: p.now(m, 'files') };
    const v = (t: typeof PRICE) => ({ lines: d.lines(t), files: d.files(t) });
    return { price: v(PRICE), cart: v(CART) };
  };
  const before = read();
  const after = (src: string) => {
    p.put('n/src/cart.mjs', src);
    return read();
  };
  const same = (by: 'lines' | 'files', a: typeof before, t: typeof PRICE) => (t === PRICE ? a.price[by] === before.price[by] : a.cart[by] === before.cart[by]);
  // a change in reserveUnderLoad: new code to cart's tests only
  let a = after(p.cart.replace('return reserve(n);', 'return reserve(n) && reserve(n);'));
  assert.deepEqual([same('lines', a, PRICE), same('lines', a, CART), same('files', a, PRICE), same('files', a, CART)], [true, false, false, false]);
  // a comment above total: new code to none, by line
  a = after(`// in the smallest unit of the currency\n${p.cart}`);
  assert.deepEqual([same('lines', a, PRICE), same('lines', a, CART), same('files', a, PRICE), same('files', a, CART)], [true, true, false, false]);
  // a change in total: to both
  a = after(p.cart.replace('xs.length', 'xs.length + 0'));
  assert.deepEqual([same('lines', a, PRICE), same('lines', a, CART)], [false, false]);
  // a new import in the module: to both (what it loads)
  a = after(`import './tax.mjs';\n${p.cart}`);
  assert.deepEqual([same('lines', a, PRICE), same('lines', a, CART)], [false, false]);
  // a new function: to neither (calling it changes a block); a new statement it runs on load: to both
  a = after(`${p.cart}\nexport function tax(n) {\n  return n;\n}\n`);
  assert.deepEqual([same('lines', a, PRICE), same('lines', a, CART)], [true, true]);
  a = after(`${p.cart}\nglobalThis.rate = 0.1;\n`);
  assert.deepEqual([same('lines', a, PRICE), same('lines', a, CART)], [false, false]);
  a = after(`${p.cart}\nexport const tax = (n) => n * rate;\n`);
  assert.deepEqual([same('lines', a, PRICE), same('lines', a, CART)], [false, false]);
  // a comment in a test file the coverage does not name: no new code; a test in it: new code to its tests
  p.put('n/src/cart.mjs', p.cart);
  p.put('n/tests/price.test.mjs', "import { total } from '../src/cart.mjs';\n// the total\ntotal([]);\n");
  assert.equal(p.now(m)(PRICE), before.price.lines);
  p.put('n/tests/price.test.mjs', "import { total } from '../src/cart.mjs';\ntotal([1]);\n");
  assert.notEqual(p.now(m)(PRICE), before.price.lines);
  assert.equal(p.now(m)(CART), before.cart.lines);
  // a JS file no coverage names (shared by the suite's tests): its code, without comments
  p.put('n/setup.mjs', 'globalThis.x = 1;\n');
  const d = p.now(m)(CART);
  p.put('n/setup.mjs', '// set up\nglobalThis.x = 1;\n');
  assert.equal(p.now(m)(CART), d);
  p.put('n/setup.mjs', 'globalThis.x = 2;\n');
  assert.notEqual(p.now(m)(CART), d);
  rmSync(p.root, { recursive: true, force: true });
});

test("a map from before blocks: a file's blocks from its snapshot and lines", () => {
  const p = project();
  const m = p.record(emptyMap(), [p.cov('tests/price.test.mjs', [1, 2])]);
  const d = p.now(m)(PRICE);
  for (const e of m.entries) for (const f of Object.values(e.files)) delete f.blocks;
  assert.equal(p.now(m)(PRICE), d);
  // and with no snapshot either: all the file's code
  for (const e of m.entries) for (const f of Object.values(e.files)) f.hash = 'gone';
  p.put('n/src/cart.mjs', p.cart.replace('return n - 1;', 'return n - 2;'));
  const d1 = p.now(m)(PRICE);
  p.put('n/src/cart.mjs', `// a note\n${p.cart.replace('return n - 1;', 'return n - 2;')}`);
  assert.equal(p.now(m)(PRICE), d1);
  p.put('n/src/cart.mjs', p.cart);
  assert.notEqual(p.now(m)(PRICE), d1);
  rmSync(p.root, { recursive: true, force: true });
});

test("in a test's own test file, another test's body is no new code to it; a helper they share is", () => {
  const p = project();
  const m = p.record(emptyMap(), [p.cov('tests/cart.test.mjs', [1, 2, 5, 6, 9, 10])]);
  const file = (more = '', reserves = 'reserve(2);', helper = 'const n = 1;') =>
    `import { test } from 'node:test';\nimport { reserve } from '../src/cart.mjs';\n${helper}\n${more}test('reserves', () => {\n  ${reserves}\n});\ntest('reserves under load', () => {\n  reserve(n);\n});\n`;
  const RESERVES = { ...CART, name: ['reserves'] };
  const LOAD = { ...CART, name: ['reserves under load'] };
  const read = () => {
    const d = p.now(m);
    return [d(RESERVES), d(LOAD)];
  };
  p.put('n/tests/cart.test.mjs', file());
  const [r0, l0] = read();
  assert.notEqual(r0, l0);
  // the body of one test: new code to it only
  p.put('n/tests/cart.test.mjs', file('', 'reserve(3);'));
  assert.deepEqual(read().map((d, i) => d === [r0, l0][i]), [false, true]);
  // a test added above them: to neither (titles, not places, name the blocks)
  p.put('n/tests/cart.test.mjs', file("test('another', () => {});\n"));
  assert.deepEqual(read(), [r0, l0]);
  // what the file runs for all of them: to both
  p.put('n/tests/cart.test.mjs', file('', 'reserve(2);', 'const n = 2;'));
  assert.deepEqual(read().map((d, i) => d === [r0, l0][i]), [false, false]);
  // titles computed in a loop: no block is known to be another test's, so the whole file
  p.put('n/tests/cart.test.mjs', "import { test } from 'node:test';\nfor (const n of [1, 2]) test(`reserves ${n}`, () => {});\n");
  const d = p.now(m);
  const e = d({ ...CART, name: ['reserves 1'] });
  p.put('n/tests/cart.test.mjs', "import { test } from 'node:test';\nfor (const n of [1, 2, 3]) test(`reserves ${n}`, () => {});\n");
  assert.notEqual(p.now(m)({ ...CART, name: ['reserves 1'] }), e);
  rmSync(p.root, { recursive: true, force: true });
});
