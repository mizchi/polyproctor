import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { CoverageMap } from '../src/affected.ts';
import { emptyMap, recordRun, unrunOf } from '../src/affected.ts';
import { blocksOf, codeDigest, declaredNames, innerFunctions, newFunctions, otherTests, ranBlocks, testOnlyBlocks } from '../src/blocks.ts';
import type { Coverage } from '../src/coverage.ts';
import type { SuiteSpec } from '../src/model.ts';
import { fileBlobs, ResultDb, testIdOf } from '../src/resultdb.ts';
import { capturedSourcesOf, relabeled, testSourcesOf, viewSourcesOf } from '../src/sources.ts';
import { tempDir } from './tmp.ts';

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
      ['class Cart extends Base > add', 22, 24, true],
      ["test 'a'", 27, 29, true],
      ["test 'b'", 30, 30, true],
    ],
  );
  // its text: without comments (a trailing one too, not the // in a string), blank lines and indent, the
  // blanks between tokens that are no code squeezed (§110)
  assert.equal(bs[2].text, 'export function total(items){\nreturn items.reduce((s,i) => s + i.price,0);\n}');
  assert.equal(bs[4].text, "const url = 'http://example.com';");
  assert.equal(bs[6].text.split('\n')[0], '@sealed');
  // the blocks a test ran: those that hold a line its coverage ran
  assert.deepEqual(ranBlocks(SRC, 'x.mjs', [9, 28]), ['export function total', "test 'a'"]);
  // the same id again: #2
  assert.deepEqual(
    blocksOf('test(name, () => {});\ntest(name, () => {});\n').map((b) => b.id),
    ['test', 'test#2'],
  );
  assert.deepEqual(ranBlocks(SRC, 'x.mjs', [1, 4, 99]), []);
});

test("a block's digest keeps through comments, re-indents and the blocks a test did not run", () => {
  // a test that ran total: the other blocks of code are unrun; new functions are not its either
  const unrun = blocksOf(SRC).filter((b) => b.code && b.id !== 'export function total').map((b) => b.id);
  const reach = (s: string, skip = unrun) => codeDigest(s, 'x.mjs', new Set([...skip, ...newFunctions(SRC, s, 'x.mjs')]));
  const d = reach(SRC);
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
    `${SRC}\nexport function unused() {\n  return 1;\n}\n`,
  ])
    assert.equal(reach(s), d, s);
  // new code: a change in total, an import, a re-export; a statement it ran at load; a new one (a test call runs on load)
  for (const s of [
    edit('s + i.price', 's + i.price * i.qty'),
    edit("import { x } from './x.mjs';", "import { x, z } from './x.mjs';"),
    edit("export { y } from './y.mjs';", "export { y } from './y2.mjs';"),
    edit("test('b', () => {});", "test('b', () => {});\ntest('c', () => {});"),
  ])
    assert.notEqual(reach(s), d, s);
  const ranUrl = unrun.filter((id) => id !== 'const url');
  assert.notEqual(reach(edit('http://example.com', 'http://example.org'), ranUrl), reach(SRC, ranUrl));
  // nothing unrun (no coverage of the file): all its code, still without comments
  assert.equal(codeDigest(edit('// a header comment', '// another'), 'x.mjs'), codeDigest(SRC, 'x.mjs'));
  assert.notEqual(codeDigest(edit('n * 0.1', 'n * 0.2'), 'x.mjs'), codeDigest(SRC, 'x.mjs'));
});

/** a suite n with a module of three functions and two test files: one calls total, one all three */
function project() {
  const root = tempDir('proctor-blocks-');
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

test('the map keeps the blocks a test did not run, in none of its runs on the same test file', () => {
  const p = project();
  const m = p.record(emptyMap(), [p.cov('tests/cart.test.mjs', [1, 2])]);
  const unrun = () => m.entries.find((e) => e.unit === 'tests/cart.test.mjs')!.files['n/src/cart.mjs'].unrun;
  assert.deepEqual(unrun(), ['export function reserve', 'export function reserveUnderLoad']);
  // a run that takes another branch: what it ran in either is its
  p.record(m, [p.cov('tests/cart.test.mjs', [5, 6])]);
  assert.deepEqual(unrun(), ['export function reserveUnderLoad']);
  // a block gone from the file goes
  p.put('n/src/cart.mjs', p.cart.replace('export function reserve(n) {\n  return n - 1;\n}\n', ''));
  p.record(m, [p.cov('tests/cart.test.mjs', [1, 2])]);
  assert.deepEqual(unrun(), ['export function reserveUnderLoad']);
  // a block new to the file: unrun when it did not run it now
  p.put('n/src/cart.mjs', p.cart);
  p.record(m, [p.cov('tests/cart.test.mjs', [1, 2])]);
  assert.deepEqual(unrun(), ['export function reserve', 'export function reserveUnderLoad']);
  // a new test file: what it did not run now only
  p.record(m, [p.cov('tests/cart.test.mjs', [5, 6])]);
  assert.deepEqual(unrun(), ['export function reserveUnderLoad']);
  p.put('n/tests/cart.test.mjs', "import { reserve } from '../src/cart.mjs';\nreserve(1);\n");
  p.record(m, [p.cov('tests/cart.test.mjs', [9, 10])]);
  assert.deepEqual(unrun(), ['export function total', 'export function reserve']);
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
  // a function bound to a name is a function; a value computed on load is a statement
  a = after(`${p.cart}\nexport const tax = (n) => n * rate;\n`);
  assert.deepEqual([same('lines', a, PRICE), same('lines', a, CART)], [true, true]);
  a = after(`${p.cart}\nexport const tax = Number(rate);\n`);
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

test("a map from before unrun: a file's blocks from its snapshot and lines", () => {
  const p = project();
  const m = p.record(emptyMap(), [p.cov('tests/price.test.mjs', [1, 2])]);
  const d = p.now(m)(PRICE);
  for (const e of m.entries) for (const f of Object.values(e.files)) delete f.unrun;
  assert.equal(p.now(m)(PRICE), d);
  // and from 28, the blocks it ran
  for (const e of m.entries) for (const f of Object.values(e.files)) f.blocks = ['export function total'];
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

const ids = (src: string, file: string) => blocksOf(src, file).map((b) => [b.id, b.from, b.to]);

test('Python: decorators go with their def, docstrings and # are comments, else goes on, indent is code', () => {
  const py = `"""The shop."""
import os  # the os

RATE = 0.1


@cache
def lookup(sku):
    """Find a sku."""
    # by its code
    return db[sku]


def total(xs):
    try:
        return sum(xs)
    except TypeError:
        return 0
try:
    import fast
except ImportError:
    fast = None

query = (
    """SELECT 1"""
)


class TestCart:
    def test_adds(self):
        assert total([1]) == 1


def test_lookup():
    assert lookup('a')
`;
  assert.deepEqual(ids(py, 'shop.py'), [
    ['import os', 2, 2],
    ['RATE', 4, 4],
    ['def lookup', 7, 11],
    ['def total', 14, 18],
    ['try', 19, 22],
    ['query', 24, 26],
    ['class TestCart', 29, 31],
    ['class TestCart > def test_adds', 30, 31],
    ['def test_lookup', 34, 35],
  ]);
  const b = blocksOf(py, 'shop.py');
  // a docstring and a comment are not its text; its indent is
  assert.equal(b[2].text, '@cache\ndef lookup(sku):\n    return db[sku]');
  // a string that is an argument is code
  assert.equal(b[5].text, 'query = (\n    """SELECT 1"""\n)');
  // new functions: a def without decorators (one with them runs them on import)
  assert.deepEqual(newFunctions(py, `${py}\n@cache\ndef a():\n    pass\n\ndef b():\n    pass\n`, 'shop.py'), ['def b']);
  // the other tests: by their function's or class's name
  assert.deepEqual([...otherTests(py, 'tests/test_shop.py', ['TestCart', 'test_adds'])], ['def test_lookup']);
  assert.deepEqual([...otherTests(py, 'tests/test_shop.py', ['test_lookup[a]'])], ['class TestCart', 'class TestCart > def test_adds']);
  // a comment or a docstring keeps the digest; a re-indent does not
  const d = codeDigest(py, 'shop.py');
  assert.equal(codeDigest(py.replace('"""Find a sku."""', '"""Find a sku by its code."""').replace('# by its code', '# by code'), 'shop.py'), d);
  assert.notEqual(codeDigest(py.replace('    return db[sku]', '      return db[sku]'), 'shop.py'), d);
});

test('Rust: attributes go with their item, comments nest, mod tests is a test module', () => {
  const rs = `//! The stock.
use std::sync::Mutex;

/// How many a restock adds.
pub const RESTOCK: u32 = 10;

#[derive(Debug)]
pub struct Stock<T> {
    n: T,
}

impl<T: Copy> Stock<T> {
    pub fn get(&self) -> T {
        self.n
    }
}

pub fn restock(n: u32) -> u32 {
    /* add /* nested */ the */ n + RESTOCK
}

pub fn race<F>(f: F)
where
    F: Fn(),
{
    f()
}

#[cfg(test)]
mod tests {
    #[test]
    fn adds() {}
}
`;
  assert.deepEqual(ids(rs, 'src/lib.rs'), [
    ['use std::sync::Mutex', 2, 2],
    ['pub const RESTOCK', 5, 5],
    ['pub struct Stock', 7, 10],
    ['impl Stock', 12, 16],
    ['impl Stock > pub fn get', 13, 15],
    ['pub fn restock', 18, 20],
    ['pub fn race', 22, 27],
    ['mod tests', 29, 33],
    ['mod tests > fn adds', 31, 32],
  ]);
  assert.equal(blocksOf(rs, 'src/lib.rs')[5].text, 'pub fn restock(n: u32) -> u32{\nn + RESTOCK\n}');
  const tests = '#[test]\nfn takes() {}\n\n#[test]\nfn survives() {\n    race(|| {});\n}\n';
  assert.deepEqual(ids(tests, 'tests/stock.rs'), [
    ['fn takes', 1, 2],
    ['fn survives', 4, 7],
  ]);
  assert.deepEqual([...otherTests(tests, 'tests/stock.rs', ['survives'])], ['fn takes']);
  assert.deepEqual([...otherTests(rs, 'src/lib.rs', ['tests::adds'])], []);
  assert.deepEqual(newFunctions(rs, `${rs}\npub fn more() -> u32 {\n    1\n}\n\npub const MORE: u32 = 1;\n`, 'src/lib.rs'), ['pub fn more']);
});

test('MoonBit: ///| and // are comments, test blocks by their title, methods by their path', () => {
  const mbt = `///|
pub const RESTOCK : Int = 10

///|
pub fn restock(n : Int) -> Int {
  // add
  n + RESTOCK
}

///|
fn Stock::take(self : Stock) -> Int {
  self.n
}

///|
fn Stock::put(self : Stock) -> Int {
  self.n
}

///|
test "restock adds" {
  assert_eq(restock(1), 11)
}

///|
test "take" {
  ignore(1)
}
`;
  assert.deepEqual(ids(mbt, 'src/stock_test.mbt'), [
    ['pub const RESTOCK', 2, 2],
    ['pub fn restock', 5, 8],
    ['fn Stock::take', 11, 13],
    ['fn Stock::put', 16, 18],
    ['test "restock adds"', 21, 23],
    ['test "take"', 26, 28],
  ]);
  assert.deepEqual([...otherTests(mbt, 'src/stock_test.mbt', ['restock adds'])], ['test "take"']);
});

test('OCaml: (* *) nest, and/in/| go on, let () = test by its title, let f by its name', () => {
  const ml = `(* The stock. (* nested *) *)
type stock = { mutable n : int }

let restock_by = 10

let restock s =
  s.n <- s.n + restock_by

let rec even n =
  n = 0 || odd (n - 1)
and odd n =
  n <> 0 && even (n - 1)

let () = test "restock adds" (fun () ->
  let s = { n = 0 } in
  restock s;
  assert (s.n = 10))

let () = test "even" (fun () -> assert (even 2))
`;
  assert.deepEqual(ids(ml, 'test/test_stock.ml'), [
    ['type stock', 2, 2],
    ['let restock_by', 4, 4],
    ['let restock', 6, 7],
    ['let rec even', 9, 12],
    ["let () 'restock adds'", 14, 17],
    ["let () 'even'", 19, 19],
  ]);
  assert.deepEqual([...otherTests(ml, 'test/test_stock.ml', ['even'])], ["let () 'restock adds'"]);
  // a change to a function's parameters keeps its id: it is no new function
  assert.deepEqual(newFunctions(ml, ml.replace('let restock s =\n  s.n <- s.n', 'let restock t =\n  t.n <- t.n'), 'lib/stock.ml'), []);
  assert.deepEqual(newFunctions(ml, `${ml}\nlet more x = x\n\nlet limit = 3\n`, 'lib/stock.ml'), ['let more']);
});

test('Rust: a const no block the test reaches names is not its; one that a const it reaches names is', () => {
  const root = tempDir('proctor-blocks-rs-');
  const put = (f: string, s: string) => {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), s);
  };
  const lib = 'pub const BASE: u32 = 5;\n\npub const RESTOCK: u32 = BASE * 2;\n\npub fn restock(n: u32) -> u32 {\n    n + RESTOCK\n}\n\npub fn race() -> u32 {\n    1\n}\n';
  put('r/src/lib.rs', lib);
  put('r/tests/stock.rs', 'use r::*;\n\n#[test]\nfn restocks() {\n    restock(1);\n}\n\n#[test]\nfn races() {\n    race();\n}\n');
  const suite: SuiteSpec = { name: 'r', adapter: 'cargo', cwd: 'r', coverage: { format: 'llvm', path: 'coverage' } };
  // coverage per binary: both tests ran restock and race; one ran race only
  const cov = (lines: number[]): Coverage => ({ suite: 'r', unit: 'tests/stock.rs', name: [], lines: new Map([['r/src/lib.rs', new Set(lines)], ['r/tests/stock.rs', new Set([4, 5, 9, 10])]]), executable: new Map([['r/src/lib.rs', new Set([5, 6, 9, 10])], ['r/tests/stock.rs', new Set([4, 5, 9, 10])]]), ok: true });
  const units = new Map([['r', ['tests/stock.rs']]]);
  const now = (map: CoverageMap) => testSourcesOf({ root, suites: [suite], units, map, blob: fileBlobs(root, [join(root, 'r')]), suite: () => 'SUITE' });
  const RESTOCKS = { suite: 'r', file: 'tests/stock.rs', name: ['restocks'] };
  const RACES = { suite: 'r', file: 'tests/stock.rs', name: ['races'] };
  for (const [lines, changes] of [
    [[5, 6, 9, 10], [false, false]],
    [[9, 10], [true, true]],
  ] as const) {
    const m = recordRun(emptyMap(), [cov([...lines])], { root, suites: [suite], wholeUnits: new Set(), wholeSuites: new Set() });
    const d0 = now(m);
    const before = [d0(RESTOCKS), d0(RACES)];
    put('r/src/lib.rs', lib.replace('BASE: u32 = 5', 'BASE: u32 = 6'));
    const d1 = now(m);
    // restock ran: RESTOCK and BASE are new code to both; it did not: to neither
    assert.deepEqual([d1(RESTOCKS) === before[0], d1(RACES) === before[1]], changes);
    put('r/src/lib.rs', lib);
  }
  rmSync(root, { recursive: true, force: true });
});

test("the members of a class, a describe, an impl, a mod, a module are blocks of their own; a line is its innermost block's", () => {
  const js = `import { describe, test } from 'node:test';
class Cart {
  static rate = 0.1;
  constructor(items) {
    this.items = items;
  }
  total() {
    return this.items.length;
  }
  get size() {
    return 1;
  }
}
describe('cart', () => {
  beforeEach(() => {});
  test('adds', () => {
    new Cart([]).total();
  });
  describe('empty', () => {
    test('adds', () => {});
  });
});
describe('other', () => {
  test('adds', () => {});
});
`;
  assert.deepEqual(ids(js, 'cart.test.mjs'), [
    ['import', 1, 1],
    ['class Cart', 2, 13],
    ['class Cart > static rate', 3, 3],
    ['class Cart > constructor', 4, 6],
    ['class Cart > total', 7, 9],
    ['class Cart > get size', 10, 12],
    ["describe 'cart'", 14, 22],
    ["describe 'cart' > beforeEach", 15, 15],
    ["describe 'cart' > test 'adds'", 16, 18],
    ["describe 'cart' > describe 'empty'", 19, 21],
    ["describe 'cart' > describe 'empty' > test 'adds'", 20, 20],
    ["describe 'other'", 23, 25],
    ["describe 'other' > test 'adds'", 24, 24],
  ]);
  // a container's text is its header and closer
  assert.equal(blocksOf(js, 'cart.test.mjs')[1].text, 'class Cart{\n}');
  assert.deepEqual(ranBlocks(js, 'cart.test.mjs', [2, 8, 13, 17]), ['class Cart', 'class Cart > total', "describe 'cart' > test 'adds'"]);
  // a new method runs nothing until called; a new field runs on construction, a new test on load
  const more = js.replace('  get size() {', '  clear() {\n    this.items = [];\n  }\n  x = make();\n  get size() {').replace("  beforeEach(() => {});\n", "  beforeEach(() => {});\n  test('removes', () => {});\n");
  assert.deepEqual(newFunctions(js, more, 'cart.test.mjs'), ['class Cart > clear']);
  // another test's: by the titles from the top, so a test of the same title in another describe is too
  assert.deepEqual(
    [...otherTests(js, 'cart.test.mjs', ['cart', 'adds'])],
    ["describe 'cart' > describe 'empty'", "describe 'cart' > describe 'empty' > test 'adds'", "describe 'other'", "describe 'other' > test 'adds'"],
  );
  assert.deepEqual([...otherTests(js, 'cart.test.mjs', ['cart', 'empty', 'adds'])], ["describe 'cart' > test 'adds'", "describe 'other'", "describe 'other' > test 'adds'"]);
  // a change to one method is no change to another's digest
  const skip = new Set(['class Cart > total']);
  assert.equal(codeDigest(js.replace('return 1;', 'return 2;'), 'cart.mjs', new Set(['class Cart > get size'])), codeDigest(js, 'cart.mjs', new Set(['class Cart > get size'])));
  assert.notEqual(codeDigest(js.replace('return 1;', 'return 2;'), 'cart.mjs', skip), codeDigest(js, 'cart.mjs', skip));

  const py = `class TestCart:
    rate = 0.1

    @staticmethod
    def make():
        return 1

    def test_adds(self):
        assert self.make() == 1

    class TestEmpty:
        def test_adds(self):
            pass
`;
  assert.deepEqual(ids(py, 'tests/test_cart.py'), [
    ['class TestCart', 1, 13],
    ['class TestCart > rate', 2, 2],
    ['class TestCart > def make', 4, 6],
    ['class TestCart > def test_adds', 8, 9],
    ['class TestCart > class TestEmpty', 11, 13],
    ['class TestCart > class TestEmpty > def test_adds', 12, 13],
  ]);
  assert.deepEqual([...otherTests(py, 'tests/test_cart.py', ['TestCart', 'test_adds'])], ['class TestCart > class TestEmpty', 'class TestCart > class TestEmpty > def test_adds']);

  const rs = `pub struct Stock {
    n: u32,
}

impl Stock {
    pub const MAX: u32 = 9;

    pub fn get(&self) -> u32 {
        self.n
    }
}

pub trait Restock {
    fn restock(&mut self);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn helper() -> u32 {
        1
    }

    #[test]
    fn gets() {
        assert_eq!(helper(), 1);
    }
}
`;
  assert.deepEqual(ids(rs, 'src/lib.rs'), [
    ['pub struct Stock', 1, 3],
    ['impl Stock', 5, 11],
    ['impl Stock > pub const MAX', 6, 6],
    ['impl Stock > pub fn get', 8, 10],
    ['pub trait Restock', 13, 15],
    ['pub trait Restock > fn restock', 14, 14],
    ['mod tests', 17, 29],
    ['mod tests > use super::*', 19, 19],
    ['mod tests > fn helper', 21, 23],
    ['mod tests > fn gets', 25, 28],
  ]);
  assert.deepEqual([...testOnlyBlocks(rs, 'src/lib.rs')], ['mod tests', 'mod tests > use super::*', 'mod tests > fn helper', 'mod tests > fn gets']);
  assert.deepEqual([...otherTests(rs, 'src/lib.rs', ['tests', 'gets'])], []);

  const ml = `module Stock = struct
  let size = 3

  let take s = s - 1
end

let () = test "takes" (fun () -> assert (Stock.take 1 = 0))
`;
  assert.deepEqual(ids(ml, 'test/test_stock.ml'), [
    ['module Stock', 1, 5],
    ['module Stock > let size', 2, 2],
    ['module Stock > let take', 4, 4],
    ["let () 'takes'", 7, 7],
  ]);
});

test("the members of a function called where it is written (the file's code in an IIFE) and of an object of members are blocks", () => {
  const js = `(function (root) {
  var rate = 2;
  function used(a) {
    return a * rate;
  }
  function unused(a) {
    return a - 1;
  }
  root.used = used;
})(this);
Object.assign(Cart.prototype, {
  total() {
    return 1;
  },
  add: function (x) {
    this.items.push(x);
  },
  tax: 0.1,
});
module.exports = {
  helper: (x) => x + 1,
};
`;
  assert.deepEqual(ids(js, 'lib.js'), [
    ['(', 1, 10],
    ['( > var rate', 2, 2],
    ['( > function used', 3, 5],
    ['( > function unused', 6, 8],
    ['( > root.used', 9, 9],
    ['Object.assign', 11, 19],
    ['Object.assign > total', 12, 14],
    ['Object.assign > add', 15, 17],
    ['Object.assign > tax', 18, 18],
    ['module.exports', 20, 22],
    ['module.exports > helper', 21, 21],
  ]);
  // what V8 runs of it (used and total called): not unused, add
  assert.deepEqual(ranBlocks(js, 'lib.js', [1, 2, 3, 4, 9, 10, 11, 12, 13, 18, 19, 20, 21, 22]), ['(', '( > var rate', '( > function used', '( > root.used', 'Object.assign', 'Object.assign > total', 'Object.assign > tax', 'module.exports', 'module.exports > helper']);
  // an AMD module's factory
  assert.deepEqual(ids("define(['dep'], function (dep) {\n  function a() {}\n  return { a };\n});\n", 'amd.js'), [['define', 1, 4], ['define > function a', 2, 2], ['define > return', 3, 3]]);
  // a function's body is no container: its statements are its
  assert.equal(blocksOf('function f(a) {\n  if (a) {\n    g();\n  }\n}\n', 'f.js').length, 1);
  // a new function in the IIFE and a new method of the object run nothing until called
  const more = js.replace('  root.used = used;', '  function more() {}\n  root.used = used;').replace('  tax: 0.1,', '  clear() {\n    this.items = [];\n  },\n  n: make(),\n  tax: 0.1,');
  assert.deepEqual(newFunctions(js, more, 'lib.js'), ['( > function more', 'Object.assign > clear']);
  // a const whose function's parameters start on the next line is a function too; a value in parentheses is not (§91)
  const one = 'export const a = 1;\n';
  assert.deepEqual(newFunctions(one, `${one}export const wrap = (\n  x,\n) => x;\nexport const total = (\n  1 + 2\n);\n`, 'w.js'), ['export const wrap']);
  // and one whose head starts its parameters, one whose parameters call (§92); a call that goes on is not,
  // nor a function called where it is written (it runs as the file loads)
  assert.deepEqual(
    newFunctions(one, `${one}export const pair = (a,\n  b,\n) => [a, b];\nexport const at = (t = Date.now()) => t;\nexport const list = make(1,\n  2,\n);\nexport const once = (() => {\n  return 1;\n})();\n`, 'w.js'),
    ['export const pair', 'export const at'],
  );
  // a function in parentheses as a value is one, called where it is written is none; calls three deep;
  // one assigned at the top (not bound) runs as the file loads (§93)
  assert.deepEqual(
    newFunctions(one, `${one}export const wrapped = ((x) => {\n  return x;\n}) as (x: number) => number;\nexport const ran = ((x) => {\n  return x;\n})(1);\nexport const deep = (t = f(g(h()))) => t;\nglobalThis.fetch = ((x) => {\n  return x;\n}) as typeof fetch;\nexport const bound = (function () {\n  return this;\n}).bind(ctx);\nexport const one = ((x) => {\n  return x;\n}).call(null, 1);\n`, 'w.ts'),
    ['export const wrapped', 'export const deep', 'export const bound'],
  );
});

test('a map from before members were blocks: what is in a block it did not run is unrun, in one it ran is not; nothing carries', () => {
  const root = tempDir('proctor-blocks-bv-');
  mkdirSync(join(root, 'n/src'), { recursive: true });
  mkdirSync(join(root, 'n/tests'), { recursive: true });
  const src = 'export class Cart {\n  total() {\n    return 1;\n  }\n  clear() {\n    return 0;\n  }\n}\n\nexport class Other {\n  run() {\n    return 2;\n  }\n}\n';
  writeFileSync(join(root, 'n/src/cart.mjs'), src);
  writeFileSync(join(root, 'n/tests/cart.test.mjs'), 'x();\n');
  const suite: SuiteSpec = { name: 'n', adapter: 'command', cwd: 'n', coverage: { format: 'v8', path: 'coverage' } };
  const cov = (lines: number[]): Coverage => ({ suite: 'n', unit: 'tests/cart.test.mjs', name: [], lines: new Map([['n/src/cart.mjs', new Set(lines)]]), executable: new Map([['n/src/cart.mjs', new Set([1, 2, 3, 5, 6, 10, 11, 12])]]), ok: true });
  const m = recordRun(emptyMap(), [cov([1, 3, 10])], { root, suites: [suite], wholeUnits: new Set(), wholeSuites: new Set() });
  const mf = m.entries[0].files['n/src/cart.mjs'];
  assert.deepEqual([mf.unrun, mf.bv], [['export class Cart > clear', 'export class Other > run'], 2]);
  // as an older map had it: the blocks at the top, Other unrun
  const old = { ...mf, unrun: ['export class Other'], bv: undefined };
  assert.deepEqual([...unrunOf(m, 'n/src/cart.mjs', old)!], ['export class Other', 'export class Other > run']);
  // its next run carries nothing of it: clear is unrun now that this run did not run it
  m.entries[0].files['n/src/cart.mjs'] = old;
  recordRun(m, [cov([1, 3, 10])], { root, suites: [suite], wholeUnits: new Set(), wholeSuites: new Set() });
  assert.deepEqual(m.entries[0].files['n/src/cart.mjs'].unrun, ['export class Cart > clear', 'export class Other > run']);
  rmSync(root, { recursive: true, force: true });
});

test('Rust: an integration test does not reach the unit tests of the crate it tests', () => {
  const root = tempDir('proctor-blocks-cfg-');
  const put = (f: string, s: string) => {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), s);
  };
  const lib = 'pub fn restock(n: u32) -> u32 {\n    n + 1\n}\n\n#[cfg(test)]\nmod tests {\n    use super::*;\n\n    #[test]\n    fn adds() {\n        assert_eq!(restock(1), 2);\n    }\n}\n';
  put('r/src/lib.rs', lib);
  put('r/tests/stock.rs', 'use r::*;\n\n#[test]\nfn restocks() {\n    restock(1);\n}\n');
  const suite: SuiteSpec = { name: 'r', adapter: 'cargo', cwd: 'r', coverage: { format: 'llvm', path: 'coverage' } };
  // the integration binary measures restock only; the lib's measures its tests too
  const covs: Coverage[] = [
    { suite: 'r', unit: 'tests/stock.rs', name: ['restocks'], lines: new Map([['r/src/lib.rs', new Set([1, 2])], ['r/tests/stock.rs', new Set([4, 5])]]), executable: new Map([['r/src/lib.rs', new Set([1, 2])], ['r/tests/stock.rs', new Set([4, 5])]]), ok: true },
    { suite: 'r', unit: 'src/lib.rs', name: ['tests', 'adds'], lines: new Map([['r/src/lib.rs', new Set([1, 2, 10, 11])]]), executable: new Map([['r/src/lib.rs', new Set([1, 2, 10, 11])]]), ok: true },
  ];
  const m = recordRun(emptyMap(), covs, { root, suites: [suite], wholeUnits: new Set(), wholeSuites: new Set() });
  const units = new Map([['r', ['tests/stock.rs', 'src/lib.rs']]]);
  const now = () => testSourcesOf({ root, suites: [suite], units, map: m, blob: fileBlobs(root, [join(root, 'r')]), suite: () => 'SUITE' });
  const RESTOCKS = { suite: 'r', file: 'tests/stock.rs', name: ['restocks'] };
  const ADDS = { suite: 'r', file: 'src/lib.rs', name: ['tests', 'adds'] };
  const d = now();
  const before = [d(RESTOCKS), d(ADDS)];
  put('r/src/lib.rs', lib.replace('    use super::*;\n', '    use super::*;\n    use std::fmt;\n'));
  const d1 = now();
  assert.deepEqual([d1(RESTOCKS) === before[0], d1(ADDS) === before[1]], [true, false]);
  rmSync(root, { recursive: true, force: true });
});

test('Go: methods by their receiver, Test functions by their name, consts and types by name, init runs on load', () => {
  const go = `// Package stock keeps stock.
package stock

import (
	"fmt"
	"time"
)

// Restock is how many a restock adds.
const Restock = 10

const (
	Low  = 1
	High = 9
)

var zero int

var started = time.Now()

type Stock struct {
	n int
}

func init() {
	fmt.Println("loaded")
}

func (s *Stock) Take(n int) int {
	/* a block comment */
	return s.n - n
}

func Map[T any](xs []T) []T {
	return xs
}

func TestTake(t *testing.T) {
	_ = (&Stock{}).Take(1)
}
`;
  assert.deepEqual(ids(go, 'stock_test.go'), [
    ['package stock', 2, 2],
    ['import', 4, 7],
    ['const Restock', 10, 10],
    ['const', 12, 15],
    ['var zero int', 17, 17],
    ['var started', 19, 19],
    ['type Stock struct', 21, 23],
    ['func init', 25, 27],
    ['func Stock.Take', 29, 32],
    ['func Map', 34, 36],
    ['func TestTake', 38, 40],
  ]);
  const bs = blocksOf(go, 'stock_test.go');
  assert.deepEqual(
    bs.map((b) => declaredNames(b, 'stock.go')),
    [undefined, undefined, ['Restock'], ['Low', 'High'], ['zero'], undefined, ['Stock'], undefined, undefined, undefined, undefined],
  );
  assert.deepEqual(newFunctions(go, `${go}\nfunc init() {\n}\n\nfunc (s Stock) Put() {\n}\n`, 'stock.go'), ['func Stock.Put']);
  assert.deepEqual([...otherTests(`${go}\nfunc TestPut(t *testing.T) {\n}\n`, 'stock_test.go', ['TestTake'])], ['func TestPut']);
  assert.deepEqual([...otherTests(`${go}\nfunc TestPut(t *testing.T) {\n}\n`, 'stock_test.go', ['TestPut', 'one'])], ['func TestTake']);
});

test('a label stays while the code is the same under what the map knows now, though the digest moves as coverage learns', () => {
  const p = project();
  // a run that ran total only; then one that also ran reserve (a branch it takes on some runs)
  const m = p.record(emptyMap(), [p.cov('tests/cart.test.mjs', [1, 2])]);
  const units = new Map([['n', ['tests/price.test.mjs', 'tests/cart.test.mjs']]]);
  const suite: SuiteSpec = { name: 'n', adapter: 'command', cwd: 'n', coverage: { format: 'v8', path: 'coverage', include: ['src/**'] } };
  const o = { root: p.root, suites: [suite], units, map: m };
  const run = () => capturedSourcesOf({ ...o, blob: fileBlobs(p.root, [join(p.root, 'n')]), suite: () => 'SUITE' });
  const first = run();
  const d1 = first.sources(CART)!;
  const db = new ResultDb(':memory:');
  db.record({ id: 'r1', startedAt: 0, wallMs: 1, config: 'c', ok: true, retries: 0 }, [], [{ ...CART, verdict: 'passed', attempts: ['passed'] }] as never, { variant: () => ({}), sources: () => d1 });
  const { view, texts } = first.view();
  db.recordView('r1', view, texts, () => undefined);
  assert.equal(db.textOf(view.blobs['n/src/cart.mjs']), p.cart);
  p.record(m, [p.cov('tests/cart.test.mjs', [5, 6])]);
  const label = () => {
    const fresh = run().sources;
    const again = viewSourcesOf(db.viewOf('r1')!, (b) => db.textOf(b), o);
    return { digest: fresh(CART), label: relabeled(fresh, { idOf: testIdOf, past: (id) => db.labelsOf(id).map((l) => ({ sources: l.sources, again: () => again })) })(CART) };
  };
  // the map knows more (reserve is the test's): a new digest, the code the same, the label stays
  let l = label();
  assert.notEqual(l.digest, d1);
  assert.equal(l.label, d1);
  // a change to reserve, which the test now reaches: new code, a new label
  p.put('n/src/cart.mjs', p.cart.replace('return n - 1;', 'return n - 2;'));
  l = label();
  assert.equal(l.label, l.digest);
  assert.notEqual(l.label, d1);
  // a change to reserveUnderLoad, which it still does not: the label stays
  p.put('n/src/cart.mjs', p.cart.replace('return reserve(n);', 'return reserve(n + 0);'));
  assert.equal(label().label, d1);
  db.close();
  rmSync(p.root, { recursive: true, force: true });
});

test('comments and strings are lexed exactly: a // in a regex is code, a line in a string or comment begins no block', () => {
  const ids = (s: string, f: string) => blocksOf(s, f).map((b) => [b.id, b.from, b.to]);
  const same = (a: string, b: string, f: string) => codeDigest(a, f) === codeDigest(b, f);
  // JS: the // that ends an escaped slash in a regex is no comment; the code after it is code
  const re = 'const web = (s) => /^https?:\\/\\//.test(s) && s.length > 8; // a URL\nexport function f(s) {\n  return web(s);\n}\n';
  assert.equal(blocksOf(re, 'a.js')[0].text, 'const web = (s) => /^https?:\\/\\//.test(s) && s.length > 8;');
  assert.ok(!same(re, re.replace('> 8', '> 9'), 'a.js'));
  assert.ok(same(re, re.replace('// a URL', '// an address'), 'a.js'));
  // a template literal's lines at column 0, a block comment's: no block of their own
  const tl = 'export const sql = `\nselect * from t\nwhere a = 1\n`;\n/*\nexport function old() {}\n*/\nexport function g() {\n  return sql;\n}\n';
  assert.deepEqual(ids(tl, 'b.ts'), [['export const sql', 1, 4], ['export function g', 8, 10]]);
  assert.ok(!same(tl, tl.replace('a = 1', 'a = 2'), 'b.ts'));
  // code made in a template literal, with what is inside its ${}: the statement that writes it
  const gen = "write('a.ts', `// a\n${imports}\nexport function ${fn}() {\n  return \\`${name}\\`;\n}\n`);\nwrite('b.ts', '');\n";
  assert.deepEqual(ids(gen, 'gen.mjs'), [["write 'a.ts'", 1, 6], ["write 'b.ts'", 7, 7]]);
  // Rust: a raw string's
  const rs = 'pub fn f() -> &\'static str {\n    r#"\nfn not_a_block() {} // in the string\n"#\n}\npub fn g() {} // g\n';
  assert.deepEqual(ids(rs, 'a.rs'), [['pub fn f', 1, 5], ['pub fn g', 6, 6]]);
  assert.ok(!same(rs, rs.replace('// in the string', '// still in it'), 'a.rs'));
  assert.ok(same(rs, rs.replace('// g', '// gg'), 'a.rs'));
  // Python: a docstring is a comment, a triple-quoted string that is a value is code (its lines too)
  const py = 'def f():\n    """doc\n    more"""\n    x = """\nnot doc\n"""\n    return x  # c\n\n\nclass A:\n    """A doc"""\n    y = 1\n';
  assert.deepEqual(
    blocksOf(py, 'a.py').map((b) => [b.id, b.text]),
    [
      ['def f', 'def f():\n    x = """\nnot doc\n"""\n    return x'],
      ['class A', 'class A:'],
      ['class A > y', '    y = 1'],
    ],
  );
  assert.ok(same(py, py.replace('more"""', 'and more"""'), 'a.py'));
  assert.ok(!same(py, py.replace('not doc', 'not a doc'), 'a.py'));
  // Go: an example's // Output: is what go test checks, code; a comment elsewhere is not
  const go = 'package a\n\nimport "fmt"\n\nfunc ExampleF() {\n\tfmt.Println(1)\n\t// Output: 1\n}\n\nfunc g() {} // g\n';
  assert.ok(!same(go, go.replace('Output: 1', 'Output: 2'), 'a_test.go'));
  assert.ok(same(go, go.replace('// g', '// gg'), 'a_test.go'));
  // a comment a tool reads is code: #! is a block; a Go directive goes with the declaration after it
  assert.deepEqual(ids('#!/usr/bin/env node\nmain();\n', 'c.mjs'), [['#!/usr/bin/env node', 1, 1], ['main', 2, 2]]);
  const emb = '//go:build linux\n\npackage a\n\nimport _ "embed"\n\n//go:embed a.txt\nvar a string // the text\n';
  assert.deepEqual(ids(emb, 'a.go'), [['package a', 1, 3], ['import _ "embed"', 5, 5], ['var a string', 7, 8]]);
  assert.equal(blocksOf(emb, 'a.go')[2].text, '//go:embed a.txt\nvar a string');
  assert.ok(!same(emb, emb.replace('a.txt', 'b.txt'), 'a.go'));
  // after #!, a module's docstring is still one
  assert.deepEqual(blocksOf('#!/usr/bin/env python3\n"""The module."""\nimport os\n', 'a.py').map((b) => b.id), ['#!/usr/bin/env python3', 'import os']);
  // a source that does not parse: by the lines, as before
  const bad = 'export function f( {\n  return 1; // c\n}\nexport const x = 1;\n';
  assert.deepEqual(ids(bad, 'u.js'), [['export function f', 1, 3], ['export const x', 4, 4]]);
  assert.ok(same(bad, bad.replace('// c', '// d'), 'u.js'));
});

test("TS: a block's text is without the types type stripping erases; the ids and heads keep them, as do a decorated class's", () => {
  const src = [
    'export interface Item {', // 1
    '  qty: number;',
    '}',
    'export class Cart<T extends Item> implements Totals {', // 4
    '  private readonly lines: T[] = [];', // 5
    '  total(): number {', // 6
    '    return this.lines.reduce((s, l) => s + l.qty, 0) as number;',
    '  }',
    '}',
    'export function sum(a: number, b?: number): number {', // 10
    '  return a + (b ?? 0);',
    '}',
  ].join('\n');
  const bs = blocksOf(src, 'c.ts');
  assert.deepEqual(
    bs.map((b) => [b.id, b.text]),
    [
      ['export interface Item', ''],
      ['export class Cart implements Totals', 'export class Cart{\n}'],
      ['export class Cart implements Totals > private readonly lines', 'lines = [];'],
      ['export class Cart implements Totals > total', 'total(){\nreturn this.lines.reduce((s,l) => s + l.qty,0);\n}'],
      ['export function sum', 'export function sum(a,b){\nreturn a + (b ?? 0);\n}'],
    ],
  );
  assert.equal(bs[1].head, 'export class Cart<T extends Item> implements Totals {');
  const same = (a: string, b: string) => {
    assert.ok(src.includes(a), a);
    return codeDigest(src, 'c.ts') === codeDigest(src.replace(a, b), 'c.ts');
  };
  // types only: the same digest, an interface added or changed too
  assert.ok(same('  qty: number;', '  qty: number | bigint;\n  sku?: string;'));
  assert.ok(same('export interface Item {', 'export type Id = string;\nexport interface Item {'));
  assert.ok(same('b?: number): number', 'b?: bigint): bigint'));
  assert.ok(same('private readonly lines', 'protected lines'));
  assert.ok(same(' as number;', ';'));
  // code: another digest
  assert.ok(!same('(b ?? 0)', '(b ?? 1)'));
  assert.ok(!same('b?: number)', 'b = 0)'));
  // a decorated class's member types may be emitted (emitDecoratorMetadata): they stay
  const svc = ['@Injectable()', 'export class Svc {', '  constructor(private repo: Repo) {}', '}'].join('\n');
  assert.notEqual(codeDigest(svc, 's.ts'), codeDigest(svc.replace(': Repo', ': OtherRepo'), 's.ts'));
});

test("a generator method is a member of its own, not the method before it going on; a product's `*` goes on (§94)", () => {
  const js = [
    'class Rows {', // 1
    '  first() {', // 2
    '    return 1;', // 3
    '  }', // 4
    '  *all() {', // 5: went on the `}` before, as a product (first was 2-10)
    '    yield 1;', // 6
    '  }', // 7
    '  *[Symbol.iterator]() {', // 8
    '    yield* this.all();', // 9
    '  }', // 10
    '}', // 11
    'const area = 2', // 12
    '* 3;', // 13: a product still
    'export function make() {', // 14
    '  class Box {', // 15
    '    open() {', // 16
    '      return 1;', // 17
    '    }', // 18
    '    *gen() {', // 19
    '      yield 1;', // 20
    '    }', // 21
    '  }', // 22
    '  return Box;', // 23
    '}', // 24
  ].join('\n');
  assert.deepEqual(ids(js, 'rows.mjs'), [
    ['class Rows', 1, 11],
    ['class Rows > first', 2, 4],
    ['class Rows > *all', 5, 7],
    ['class Rows > *[Symbol.iterator]', 8, 10],
    ['const area', 12, 13],
    ['export function make', 14, 24],
  ]);
  assert.deepEqual(
    innerFunctions(js, 'rows.mjs').map((f) => [f.id, f.from, f.to]),
    [
      ['export function make > class Box > open', 16, 18],
      ['export function make > class Box > *gen', 19, 21],
    ],
  );
});

test("blocks: a string's blanks at a line's ends and its blank lines are in a block's text (an inline snapshot's); the code's are not (§110)", () => {
  const t = ["test('renders', () => {", '  expect(render()).toMatchInlineSnapshot(`', '    <ul>', '      <li>a</li>', '    </ul>', '  `);', '});', ''].join('\n');
  const same = (a: string, f = 'r.test.js', b = t) => codeDigest(a, f) === codeDigest(b, f);
  assert.equal(blocksOf(t, 'r.test.js')[0].text, "test('renders',() => {\nexpect(render()).toMatchInlineSnapshot(`\n    <ul>\n      <li>a</li>\n    </ul>\n  `);\n});");
  assert.ok(!same(t.replace('<ul>\n', '<ul>  \n')));
  assert.ok(!same(t.replace('<ul>\n', '<ul>\n\n')));
  assert.ok(!same(t.replace('<ul>\n\n', '<ul>\n'), 'r.test.js', t.replace('<ul>\n', '<ul>\n\n')));
  assert.ok(!same(t.replace('<ul>\n', '<ul>\n  \n'), 'r.test.js', t.replace('<ul>\n', '<ul>\n\n')));
  assert.ok(!same(t.replace('      <li>', '        <li>')));
  assert.ok(!same(t.replace('  `);', '`);')));
  // the code's blank lines, blanks and indent: no change, as before
  assert.ok(same(t.replace("() => {\n", '() => {\n\n  ')));
  assert.ok(same(t.replace('`);\n', '`);   \n')));
  assert.ok(same(t.replace('  expect(', '    expect(')));
  // Python's indent is code; its string's blank line a change; a docstring's no code of a block, as before
  const py = 'def f():\n    """Doc\n    more"""\n    return """a\n    b"""\n';
  assert.ok(!same(py.replace('a\n', 'a\n\n'), 'p.py', py));
  assert.ok(same(py.replace('Doc\n', 'Doc\n\n'), 'p.py', py));
});
