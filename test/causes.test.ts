import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { causesOf, causesText, keyId, lineKeysOf, lineNow, type LineKey } from '../src/causes.ts';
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
  const dir = mkdtempSync(join(tmpdir(), 'pts-causes-'));
  try {
    const db = new ResultDb(join(dir, 'shard.sqlite'));
    const failing = ran(5, 6, 7);
    const passing = ran(5, 6, 9);
    db.recordSpectra('inv1', [
      { testId: 'r://tests/stock.rs#survives', variantHash: 'v', attempt: 0, ok: false, keys: failing },
      { testId: 'r://tests/stock.rs#survives', variantHash: 'v', attempt: 1, ok: true, keys: passing },
    ]);
    db.recordSpectra('inv2', [{ testId: 'r://tests/stock.rs#survives', variantHash: 'v', attempt: 0, ok: true, keys: passing }]);
    db.close();
    const main = new ResultDb(join(dir, 'main.sqlite'));
    assert.deepEqual(main.spectraTests(), []);
    main.merge([join(dir, 'shard.sqlite')]);
    assert.deepEqual(
      main.spectraTests().map((r) => ({ ...r })),
      [{ test_id: 'r://tests/stock.rs#survives', variant_hash: 'v' }],
    );
    const { spectra, keys } = main.spectraOf('r://tests/stock.rs#survives', 'v');
    assert.equal(spectra.length, 3);
    assert.deepEqual(
      causesOf(spectra, keys).lines.map((l) => [l.text, l.ef, l.ep]),
      [['stock - a', 1, 0]],
    );
    main.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
