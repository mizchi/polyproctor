import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { byRank, causesOf, causesText, keyId, keyText, lineKeysOf, lineNow, stackFrames, stackKeys, type LineKey } from '../src/causes.ts';
import { ResultDb } from '../src/resultdb.ts';

const RS = `pub fn race() -> u64 {
    7
}

pub fn concurrent_take(stock: u32, a: u32, b: u32) -> u32 {
    if race() < 15 {
        stock - a
    } else {
        stock - a - b
    }
}
`;
const file = 'src/lib.rs';
const ran = (...ls: number[]) => lineKeysOf(new Map([[file, new Set(ls)]]), (f) => (f === file ? RS : undefined));

test('causes: keys by block and text, closers left out', () => {
  const ks = ran(5, 6, 7, 10, 11);
  assert.deepEqual(
    ks.map((k) => [k.block, k.text]),
    [
      ['pub fn concurrent_take', 'pub fn concurrent_take(stock: u32, a: u32, b: u32) -> u32 {'],
      ['pub fn concurrent_take', 'if race() < 15 {'],
      ['pub fn concurrent_take', 'stock - a'],
    ],
  );
  // a file it cannot read: nothing
  assert.deepEqual(lineKeysOf(new Map([['gone.rs', new Set([1])]]), () => undefined), []);
  // another test file the process loaded: left out
  const two = new Map([
    [file, new Set([7])],
    ['tests/other.rs', new Set([1])],
  ]);
  const read = (f: string) => (f === file ? RS : 'use stock::take;\n');
  assert.deepEqual(
    lineKeysOf(two, read).map((k) => k.file),
    [file, 'tests/other.rs'],
  );
  assert.deepEqual(
    lineKeysOf(two, read, undefined, ['tests/other.rs']).map((k) => k.file),
    [file],
  );
  // another unit that is code too (src/lib.rs, which an integration test runs): kept, unless the
  // process ran one of its test declarations (loaded it as a test file)
  const lib = `${RS}\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn takes() {\n        assert_eq!(1, 1);\n    }\n}\n`;
  const py = 'from shop import lookup\n\nclass TestEmpty:\n    def test_nothing(self):\n        assert lookup("x") == 0\n';
  const read2 = (f: string) => (f === file ? lib : f === 'tests/test_shop.py' ? py : undefined);
  const with2 = (ls: Map<string, Set<number>>) => lineKeysOf(ls, read2, undefined, [file, 'tests/test_shop.py']).map((k) => `${k.file}:${k.text}`);
  assert.deepEqual(with2(new Map([[file, new Set([7])]])), [`${file}:stock - a`]);
  assert.deepEqual(with2(new Map([[file, new Set([7, 16])]])), []);
  assert.deepEqual(with2(new Map([['tests/test_shop.py', new Set([1, 3, 4])]])), []);
  // a file of test functions: pytest_proctor leaves it only the imports that ran on load (not the def
  // lines); those still say the process loaded it
  const net = 'from shop import fetch_catalog\n\n\ndef test_fetches_the_catalog():\n    assert fetch_catalog() == ["cup"]\n';
  assert.deepEqual(lineKeysOf(new Map([['tests/test_net.py', new Set([1])]]), () => net, undefined, ['tests/test_net.py']), []);
});

test('causes: Ochiai over the attempts; a branch only the failing ones take is the cause, the lines all take are not', () => {
  const failing = ran(1, 2, 5, 6, 7);
  const passing = ran(1, 2, 5, 6, 9);
  const keys = new Map([...failing, ...passing].map((k) => [keyId(k), k]));
  const sp = (ok: boolean, ks: LineKey[]) => ({ ok, keys: ks.map(keyId) });
  const c = causesOf([sp(false, failing), sp(false, failing), ...Array.from({ length: 6 }, () => sp(true, passing))], keys);
  assert.equal(c.failing, 2);
  assert.equal(c.passing, 6);
  assert.ok(Math.abs(c.floor - Math.sqrt(2 / 8)) < 1e-12);
  assert.deepEqual(
    c.lines.map((l) => [l.text, l.ef, l.ep, l.score]),
    [['stock - a', 2, 0, 1]],
  );
  // once a passing attempt takes it too, less, still above the floor
  const c2 = causesOf([sp(false, failing), sp(false, failing), sp(true, failing), ...Array.from({ length: 5 }, () => sp(true, passing))], keys);
  assert.equal(c2.lines[0].text, 'stock - a');
  assert.ok(c2.lines[0].score < 1 && c2.lines[0].score > c2.floor);
  // the same lines either way (timing): none
  const same = causesOf([sp(false, passing), sp(true, passing), sp(true, passing)], keys);
  assert.deepEqual(same.lines, []);
  assert.match(causesText('t', same, () => ''), /no line the failing ones ran more/);
  // passing attempts only: none, and it says so
  assert.match(causesText('t', causesOf([sp(true, passing)], keys), () => ''), /needs both/);
  // on code that both passed and failed: a break's attempts (code it only failed on) and a fix's
  // (code it only passed on) are left out; else the break's lines would rank first
  const broken = ran(1, 2, 5, 6, 9);
  const on = (code: string) => (x: { ok: boolean; keys: string[] }) => ({ ...x, code });
  const keys2 = new Map([...keys, ...broken.map((k) => [keyId(k), k] as const)]);
  const c3 = causesOf(
    [
      ...[sp(false, failing), sp(true, passing), sp(true, passing)].map(on('a')),
      ...[sp(false, broken), sp(false, broken), sp(false, broken)].map(on('b')),
      ...[sp(true, passing), sp(true, passing)].map(on('c')),
    ],
    keys2,
  );
  assert.deepEqual([c3.failing, c3.passing, c3.apart], [1, 2, 5]);
  assert.deepEqual(
    c3.lines.map((l) => [l.text, l.ef, l.ep]),
    [['stock - a', 1, 0]],
  );
  assert.match(causesText('t', c3, () => ''), /and 5 on code it did not both pass and fail on/);
});

test('causes: the pieces of a line (bisect points): a branch on the line the failing attempts take is the cause', () => {
  const ML = 'let restock s = s + 10\n\nlet take s a b =\n  if a > 0 then s - a else s - b\n';
  const f = 'lib/stock.ml';
  const at = (x: string) => ML.indexOf(x);
  // the points: restock's body (one on its line), take's body, its then and its else
  const ran = (ok: boolean, ...on: string[]) => {
    const pieces = new Map([[f, ['s + 10', 'if a', 's - a', 's - b'].map((x) => [at(x), on.includes(x)] as [number, boolean])]]);
    const lines = new Set(on.map((x) => ML.slice(0, at(x)).split('\n').length));
    return { ok, keys: lineKeysOf(new Map([[f, lines]]), () => ML, pieces) };
  };
  const failing = ran(false, 's + 10', 'if a', 's - a');
  // the line, and its pieces that ran; restock's line has one piece: no key for it
  assert.deepEqual(
    failing.keys.map((k) => [k.text, k.at]),
    [
      ['let restock s = s + 10', undefined],
      ['if a > 0 then s - a else s - b', undefined],
      ['if a > 0 then s - a else s - b', 0],
      ['if a > 0 then s - a else s - b', 14],
    ],
  );
  const passing = ran(true, 's + 10', 'if a', 's - b');
  const all = [failing, failing, passing, passing, passing];
  const keys = new Map(all.flatMap((x) => x.keys).map((k) => [keyId(k), k]));
  const c = causesOf(
    all.map((x) => ({ ok: x.ok, keys: x.keys.map(keyId) })),
    keys,
  );
  assert.deepEqual(
    c.lines.map((l) => [keyText(l), l.ef, l.ep, l.score]),
    [['if a > 0 then ▸s - a else s - b', 2, 0, 1]],
  );
  // a line only the failing attempts ran, all its pieces with it: the line, not its pieces again
  const both = ran(false, 'if a', 's - a', 's - b');
  const c2 = causesOf(
    [both, both, ran(true, 's + 10')].map((x) => ({ ok: x.ok, keys: x.keys.map(keyId) })),
    new Map(both.keys.map((k) => [keyId(k), k])),
  );
  assert.deepEqual(
    c2.lines.map((l) => [keyText(l), l.ef, l.ep]),
    [['if a > 0 then s - a else s - b', 2, 0]],
  );
  // the failing attempts ran both branches, the passing ones one: the other
  const c3 = causesOf(
    [both, both, passing].map((x) => ({ ok: x.ok, keys: x.keys.map(keyId) })),
    new Map([...both.keys, ...passing.keys].map((k) => [keyId(k), k])),
  );
  assert.deepEqual(
    c3.lines.map((l) => [keyText(l), l.ef, l.ep]),
    [['if a > 0 then ▸s - a else s - b', 2, 0]],
  );
});

test('causes: the places a failure names: V8, Python, OCaml, pytest, Go and Rust frames; not the runtime, not the test location', () => {
  const known = new Set(['src/cart.mjs', 'tests/cart.test.mjs', 'src/shop.py', 'tests/test_shop.py', 'test/test_stock.ml', 'stock_test.go', 'src/lib.rs']);
  const resolve = (p: string) => {
    const r = p.replace(/^file:\/\/\/R\//, '').replace(/^\/R\//, '');
    return known.has(r) ? r : undefined;
  };
  const node = [
    'duration_ms: 0.7',
    'location: /R/tests/cart.test.mjs:9:1',
    'error: only 2 left',
    'stack: |-',
    '  Error: only 2 left',
    '      at reserve (file:///R/src/cart.mjs:6:26)',
    '      at reserveUnderLoad (file:///R/src/cart.mjs:13:10)',
    '      at TestContext.<anonymous> (file:///R/tests/cart.test.mjs:9:63)',
    '      at Test.runInAsyncScope (node:async_hooks:214:14)',
    '      at Test.run (node:internal/test_runner/test:1047:25)',
  ].join('\n');
  assert.deepEqual(stackFrames(node, resolve), [
    { file: 'src/cart.mjs', line: 6, column: 26 },
    { file: 'src/cart.mjs', line: 13, column: 10 },
    { file: 'tests/cart.test.mjs', line: 9, column: 63 },
  ]);
  const py = 'Traceback (most recent call last):\n  File "/R/src/shop.py", line 12, in lookup\n    raise KeyError(name)\ntests/test_shop.py:5: AssertionError';
  assert.deepEqual(stackFrames(py, resolve), [
    { file: 'src/shop.py', line: 12 },
    { file: 'tests/test_shop.py', line: 5 },
  ]);
  assert.deepEqual(stackFrames('File "test/test_stock.ml", line 5, characters 59-65:', resolve), [{ file: 'test/test_stock.ml', line: 5 }]);
  assert.deepEqual(stackFrames('    stock_test.go:13: got 1, want 0', resolve), [{ file: 'stock_test.go', line: 13 }]);
  assert.deepEqual(stackFrames("thread 'takes' panicked at src/lib.rs:7:9:\nassertion failed", resolve), [{ file: 'src/lib.rs', line: 7, column: 9 }]);
  // a file not of the project: none
  assert.deepEqual(stackFrames('at f (file:///usr/lib/node_modules/x/index.js:1:1)', resolve), []);
});

test('causes: frames whose paths hold spaces, Windows paths, and generated code moved onto its sources', () => {
  const known = new Set(['my dir/src/cart.mjs', 'my dir/tests/t.py', 'pkg dir/stock.go', 'src/lib.rs', 'src/a.ts', 'my dir/notes.txt']);
  const resolve = (p: string) => {
    const r = decodeURIComponent(p.replace(/^file:\/\/\/R\//, '').replace(/^\/R\//, '').replace(/^C:\/R\//, ''));
    return known.has(r) ? r : undefined;
  };
  const rows = [
    '    at reserve (/R/my dir/src/cart.mjs:6:26)',
    '    at /R/my dir/src/cart.mjs:13:10',
    '    at async run (file:///R/my%20dir/src/cart.mjs:20:3)',
    'my dir/tests/t.py:5: AssertionError',
    '\t/R/pkg dir/stock.go:12 +0x1d',
    "thread 'takes' panicked at src/lib.rs:7:9:",
    '    at f (C:\\R\\my dir\\src\\cart.mjs:30:1)',
    'see /R/my dir/notes.txt:4 for more',
  ].join('\n');
  assert.deepEqual(stackFrames(rows, resolve), [
    { file: 'my dir/src/cart.mjs', line: 6, column: 26 },
    { file: 'my dir/src/cart.mjs', line: 13, column: 10 },
    { file: 'my dir/src/cart.mjs', line: 20, column: 3 },
    { file: 'my dir/tests/t.py', line: 5 },
    { file: 'pkg dir/stock.go', line: 12 },
    { file: 'src/lib.rs', line: 7, column: 9 },
    { file: 'my dir/src/cart.mjs', line: 30, column: 1 },
    { file: 'my dir/notes.txt', line: 4 },
  ]);
  // dist/a.js, built from src/a.ts (its map beside it): the place in src/a.ts
  const dir = mkdtempSync(join(tmpdir(), 'ppr-frames-'));
  mkdirSync(join(dir, 'dist'));
  mkdirSync(join(dir, 'src'));
  // generated line 1 col 0 -> source line 3 col 2 (0-based: 2, 2); "AAEE" = [0, 0, 2, 2]
  writeFileSync(join(dir, 'dist/a.js.map'), JSON.stringify({ version: 3, sources: ['../src/a.ts'], mappings: 'AAEE' }));
  writeFileSync(join(dir, 'dist/a.js'), 'throw new Error("x");\n//# sourceMappingURL=a.js.map\n');
  writeFileSync(join(dir, 'src/a.ts'), '// a\n\n  throw new Error("x");\n');
  const inDir = (p: string) => {
    const r = p.startsWith(dir) ? p.slice(dir.length + 1) : p;
    return ['dist/a.js', 'src/a.ts'].includes(r) ? r : undefined;
  };
  const read = (f: string) => readFileSync(join(dir, f), 'utf8');
  assert.deepEqual(stackFrames(`    at Object.<anonymous> (${dir}/dist/a.js:1:7)`, inDir, { read, root: dir }), [{ file: 'src/a.ts', line: 3, column: 3 }]);
  // without the texts: where it ran
  assert.deepEqual(stackFrames(`    at Object.<anonymous> (${dir}/dist/a.js:1:7)`, inDir), [{ file: 'dist/a.js', line: 1, column: 7 }]);
  // a hidden map (dist/b.js names none; dist/b.js.map beside it): read too
  writeFileSync(join(dir, 'dist/b.js.map'), JSON.stringify({ version: 3, file: 'b.js', sources: ['../src/a.ts'], mappings: 'AAEE' }));
  writeFileSync(join(dir, 'dist/b.js'), 'throw new Error("x");\n');
  const inDirB = (p: string) => inDir(p) ?? (p === join(dir, 'dist/b.js') ? 'dist/b.js' : undefined);
  assert.deepEqual(stackFrames(`    at Object.<anonymous> (${dir}/dist/b.js:1:7)`, inDirB, { read, root: dir }), [{ file: 'src/a.ts', line: 3, column: 3 }]);
  // a map beside it of another file, or of a longer text (another build): not read
  writeFileSync(join(dir, 'dist/b.js.map'), JSON.stringify({ version: 3, file: 'c.js', sources: ['../src/a.ts'], mappings: 'AAEE' }));
  assert.deepEqual(stackFrames(`    at Object.<anonymous> (${dir}/dist/b.js:1:7)`, inDirB, { read, root: dir }), [{ file: 'dist/b.js', line: 1, column: 7 }]);
  writeFileSync(join(dir, 'dist/b.js.map'), JSON.stringify({ version: 3, sources: ['../src/a.ts'], mappings: 'AAEE;;;;AACA' }));
  assert.deepEqual(stackFrames(`    at Object.<anonymous> (${dir}/dist/b.js:1:7)`, inDirB, { read, root: dir }), [{ file: 'dist/b.js', line: 1, column: 7 }]);
});

// fixtures/flaky/node/src/cart.mjs: the stale read (`stock - 1`) is the cause, the throw in reserve
// the symptom; the failing attempts run both and the passing ones neither
const CART = `export function total(items) {
  return items.reduce((a, i) => a + i.price * i.qty, 0);
}

export function reserve(stock, qty) {
  if (qty > stock) throw new Error(\`only \${stock} left\`);
  return stock - qty;
}

// Another request may take the last items between the check and the update: 15% of the time here.
export function reserveUnderLoad(stock, qty) {
  const seen = Math.random() < 0.15 ? stock - 1 : stock;
  return reserve(seen, qty);
}
`;
const cart = 'src/cart.mjs';
const NODE_STACK = 'error: only 2 left\nstack: |-\n  Error: only 2 left\n      at reserve (file:///R/src/cart.mjs:6:26)\n      at reserveUnderLoad (file:///R/src/cart.mjs:13:10)\n      at Test.run (node:internal/test_runner/test:1047:25)';

test('causes: of one score, the lines the failing attempts\' stacks name (the symptom) come after the rest (the cause)', () => {
  const off = (x: string) => CART.indexOf(x);
  // V8's pieces: reserve's check and its throw, reserveUnderLoad's read and its two arms
  const attempt = (ok: boolean, lines: number[], on: string[]) => {
    const pieces = new Map([[cart, ['if (qty', 'throw', 'const seen', 'stock - 1', 'stock;'].map((x) => [off(x), on.includes(x)] as [number, boolean])]]);
    return { ok, keys: lineKeysOf(new Map([[cart, new Set(lines)]]), (f) => (f === cart ? CART : undefined), pieces) };
  };
  const failing = attempt(false, [5, 6, 11, 12, 13], ['if (qty', 'throw', 'const seen', 'stock - 1']);
  const passing = attempt(true, [5, 6, 7, 11, 12, 13], ['if (qty', 'const seen', 'stock;']);
  const text = (f: string) => (f === cart ? CART : undefined);
  const frames = stackFrames(NODE_STACK, (p) => (p === `file:///R/${cart}` ? cart : undefined));
  // the frame's line, and of its pieces the one its column is in: the throw, not the check
  const st = stackKeys(failing.keys, frames, text);
  const byId = new Map(failing.keys.map((k) => [keyId(k), k]));
  assert.deepEqual(
    st.map((id) => keyText(byId.get(id)!)),
    ['if (qty > stock) throw new Error(`only ${stock} left`);', 'if (qty > stock) ▸throw new Error(`only ${stock} left`);', 'return reserve(seen, qty);'],
  );
  // no column: all the line's pieces
  assert.equal(stackKeys(failing.keys, [{ file: cart, line: 6 }], text).length, 3);
  const keys = new Map([...failing.keys, ...passing.keys].map((k) => [keyId(k), k]));
  const sp = (x: { ok: boolean; keys: LineKey[] }, stack?: string[]) => ({ ok: x.ok, keys: x.keys.map(keyId), ...(stack ? { stack } : {}) });
  const passes = Array.from({ length: 6 }, () => sp(passing));
  // without the stacks the two tie at 1, and the throw comes first (it ran first)
  const plain = causesOf([sp(failing), sp(failing), ...passes], keys);
  assert.deepEqual(
    plain.lines.map((l) => [keyText(l), l.score, l.stack]),
    [
      ['if (qty > stock) ▸throw new Error(`only ${stock} left`);', 1, 0],
      ['const seen = Math.random() < 0.15 ? ▸stock - 1 : stock;', 1, 0],
    ],
  );
  assert.equal(byRank(plain.lines[0], plain.lines[1]), 0);
  // with them, the read the stack does not name first; the scores stay
  const c = causesOf([sp(failing, st), sp(failing, st), ...passes], keys);
  assert.deepEqual(
    c.lines.map((l) => [keyText(l), l.score, l.stack]),
    [
      ['const seen = Math.random() < 0.15 ? ▸stock - 1 : stock;', 1, 0],
      ['if (qty > stock) ▸throw new Error(`only ${stock} left`);', 1, 2],
    ],
  );
  assert.ok(byRank(c.lines[0], c.lines[1]) < 0);
  assert.match(causesText('t', c, () => ''), /failing 2\/2, passing 0\/6; where 2 of the failing failed, by their stack\)$/);
  // a higher score stays first, stack or not
  const once = causesOf([sp(failing, st), sp(attempt(false, [5, 6, 11, 12, 13], ['if (qty', 'throw', 'const seen', 'stock;']), st), ...passes], keys);
  assert.deepEqual(
    once.lines.map((l) => [keyText(l), l.ef]),
    [
      ['if (qty > stock) ▸throw new Error(`only ${stock} left`);', 2],
      ['const seen = Math.random() < 0.15 ? ▸stock - 1 : stock;', 1],
    ],
  );
});

test('causes: a key finds its line after an edit moves it, not a line of the same text in another block', () => {
  const k = ran(7)[0];
  assert.equal(lineNow(k, RS), 7);
  const moved = `// a comment\n\n${RS}pub fn other(stock: u32, a: u32) -> u32 {\n    stock - a\n}\n`;
  assert.equal(lineNow(k, moved), 9);
  assert.equal(lineNow(k, RS.replace('stock - a\n', 'stock - a - 0\n')), undefined);
  assert.equal(lineNow(k, undefined), undefined);
});

test('causes: the results DB keeps the spectra, and a merge carries them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'proctor-causes-'));
  try {
    const db = new ResultDb(join(dir, 'shard.sqlite'));
    const failing = [...ran(5, 6, 7), { file, block: 'pub fn concurrent_take', text: 'stock - a', at: 0 }];
    const passing = ran(5, 6, 9);
    db.recordSpectra('inv1', [
      { testId: 'r://tests/stock.rs#survives', variantHash: 'v', attempt: 0, ok: false, keys: failing, stack: [keyId(failing[2])] },
      { testId: 'r://tests/stock.rs#survives', variantHash: 'v', attempt: 1, ok: true, keys: passing },
    ]);
    db.recordSpectra('inv2', [{ testId: 'r://tests/stock.rs#survives', variantHash: 'v', attempt: 0, ok: true, keys: passing }]);
    db.close();
    // a shard of before the stacks: its spectra come without one
    const old = new ResultDb(join(dir, 'old.sqlite'));
    old.recordSpectra('inv0', [{ testId: 'r://tests/stock.rs#survives', variantHash: 'v', attempt: 0, ok: false, keys: failing }]);
    old.close();
    const raw = new DatabaseSync(join(dir, 'old.sqlite'));
    raw.exec('ALTER TABLE spectra DROP COLUMN stack');
    raw.close();
    const main = new ResultDb(join(dir, 'main.sqlite'));
    assert.deepEqual(main.spectraTests(), []);
    main.merge([join(dir, 'shard.sqlite'), join(dir, 'old.sqlite')]);
    assert.deepEqual(
      main.spectraTests().map((r) => ({ ...r })),
      [{ test_id: 'r://tests/stock.rs#survives', variant_hash: 'v' }],
    );
    const { spectra, keys } = main.spectraOf('r://tests/stock.rs#survives', 'v');
    assert.equal(spectra.length, 4);
    // the failing attempt's stack comes back with it
    assert.deepEqual(
      spectra.map((s) => [s.ok, s.stack]),
      [
        [false, null],
        [true, null],
        [true, null],
        [false, [keyId(failing[2])]],
      ],
    );
    assert.deepEqual(
      causesOf(spectra, keys).lines.map((l) => [l.text, l.ef, l.ep, l.stack]),
      [['stock - a', 2, 0, 1]],
    );
    // and an old DB opened again gets the column
    new ResultDb(join(dir, 'old.sqlite')).close();
    const again = new DatabaseSync(join(dir, 'old.sqlite'));
    assert.ok((again.prepare('PRAGMA table_info(spectra)').all() as { name: string }[]).some((c) => c.name === 'stack'));
    again.close();
    // a piece's offset comes back with its key
    assert.deepEqual(
      [...keys.values()].filter((k) => k.at !== undefined),
      [{ file, block: 'pub fn concurrent_take', text: 'stock - a', at: 0 }],
    );
    main.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
