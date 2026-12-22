import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CoverageMap, MapEntry } from '../src/affected.ts';
import type { HistoryData } from '../src/history.ts';
import { counterSum, importMap, merge3, mergeHistory, mergeMaps } from '../src/statemerge.ts';
import { tempDir } from './tmp.ts';

test('merge3: a record one state changed is taken, several: the most observed, removed by all that changed it: gone', () => {
  const base = { a: { n: 1, ms: 10 }, b: { n: 1, ms: 20 }, c: { n: 1, ms: 30 }, d: { n: 1, ms: 40 } };
  const s1 = { ...base, a: { n: 2, ms: 11 }, c: { n: 2, ms: 31 } };
  const s2 = { ...base, c: { n: 5, ms: 35 }, e: { n: 1, ms: 50 } } as Record<string, { n: number; ms: number }>;
  delete s2.d;
  assert.deepEqual(merge3(base, [s1, s2]), { a: { n: 2, ms: 11 }, b: { n: 1, ms: 20 }, c: { n: 5, ms: 35 }, e: { n: 1, ms: 50 } });
});

test('counterSum: the base plus every state\'s increase', () => {
  assert.deepEqual(counterSum([{ num: 3, den: 5 }, { num: 2, den: 4 }], { num: 1, den: 2 }), { num: 4, den: 7 });
  assert.deepEqual(counterSum([{ n: 1, f: 0 }, { n: 2, f: 1 }], undefined), { n: 3, f: 1 });
});

test('mergeHistory: units from the machine that ran them, the co-failure sums added, a suite stat by its larger sample', () => {
  const base: HistoryData = { units: { 'a:x': { ms: 100, n: 3, fails: 0 } }, overhead: { a: { obs: [{ x: 1, r: 1 }], a: 500, b: 10 } }, services: {}, coFail: { num: 1, den: 2 } };
  const m1: HistoryData = { ...base, units: { ...base.units, 'a:x': { ms: 120, n: 4, fails: 0 } }, overhead: { a: { obs: [{ x: 1, r: 1 }, { x: 2, r: 2 }], a: 510, b: 11 } }, coFail: { num: 2, den: 4 } };
  const m2: HistoryData = { ...base, units: { ...base.units, 'b:y': { ms: 50, n: 1, fails: 1 } }, overhead: { a: { obs: [{ x: 1, r: 1 }, { x: 2, r: 2 }, { x: 3, r: 3 }], a: 490, b: 9 } }, coFail: { num: 1.5, den: 3 } };
  const h = mergeHistory(base, [m1, m2]);
  assert.deepEqual(h.units, { 'a:x': { ms: 120, n: 4, fails: 0 }, 'b:y': { ms: 50, n: 1, fails: 1 } });
  assert.equal(h.overhead.a.a, 490);
  assert.deepEqual(h.coFail, { num: 2.5, den: 5 });
});

test('mergeHistory: the cores lost on the machine are one record, the changed one with the most observations', () => {
  const base: HistoryData = { units: {}, overhead: {}, services: {}, machine: { lostCores: 0.2, cpus: 4, n: 3 } };
  const m1: HistoryData = { ...base, machine: { lostCores: 0.3, cpus: 4, n: 6 } };
  const m2: HistoryData = { ...base, machine: { lostCores: 0.1, cpus: 8, n: 1 } };
  // field by field it would take m2's cpus beside m1's lostCores
  assert.deepEqual(mergeHistory(base, [m1, m2]).machine, { lostCores: 0.3, cpus: 4, n: 6 });
  assert.deepEqual(mergeHistory(base, [base, m2]).machine, m2.machine);
  assert.deepEqual(mergeHistory(base, [base, base]).machine, base.machine);
});

test('mergeMaps: entries by test (the latest when several), snapshots pruned, risk tallies added', () => {
  const e = (unit: string, hash: string, at: string): MapEntry => ({ suite: 's', unit, name: ['t'], ok: true, files: { 'src/a.ts': { hash, lines: [1] } }, at });
  const base: CoverageMap = { version: 1, snapshots: { h0: 'old', h9: 'gone' }, entries: [e('u1.ts', 'h0', '1'), e('u2.ts', 'h0', '1'), e('u3.ts', 'h9', '1')], inventory: {}, history: { kinds: { line: { n: 1, f: 0 } }, tests: {}, idle: {}, files: {}, lines: {} } };
  const m1: CoverageMap = { ...base, snapshots: { ...base.snapshots, h1: 'one' }, entries: [e('u1.ts', 'h1', '2'), base.entries[1]], history: { ...base.history!, kinds: { line: { n: 2, f: 1 } } } };
  const m2: CoverageMap = { ...base, snapshots: { ...base.snapshots, h2: 'two' }, entries: [...base.entries, e('u4.ts', 'h2', '3')], history: { ...base.history!, kinds: { line: { n: 3, f: 0 } } } };
  const m = mergeMaps(base, [m1, m2]);
  // u3 went in m1 (it ran whole there) and m2 left it as it was
  assert.deepEqual(m.entries.map((x) => [x.unit, x.files['src/a.ts'].hash]), [['u1.ts', 'h1'], ['u2.ts', 'h0'], ['u4.ts', 'h2']]);
  assert.deepEqual(Object.keys(m.snapshots).sort(), ['h0', 'h1', 'h2']);
  assert.deepEqual(m.history!.kinds.line, { n: 4, f: 1 });
  // the changed lines' tally (§99) too: what each machine added to the base's, or a machine's alone
  const c = (h: CoverageMap, changed: { n: number; f: number }): CoverageMap => ({ ...h, history: { ...h.history!, changed } });
  assert.deepEqual(mergeMaps(c(base, { n: 10, f: 1 }), [c(m1, { n: 14, f: 2 }), c(m2, { n: 11, f: 1 })]).history!.changed, { n: 15, f: 2 });
  assert.deepEqual(mergeMaps(base, [c(m1, { n: 3, f: 1 })]).history!.changed, { n: 3, f: 1 });
  assert.equal(mergeMaps(base, [m1, m2]).history!.changed, undefined);
  // the line observations' tallies, named or not (§100), as the changed lines'
  const t = (h: CoverageMap, named: { n: number; f: number }, plain: { n: number; f: number }): CoverageMap => ({ ...h, history: { ...h.history!, named, plain } });
  const mt = mergeMaps(t(base, { n: 2, f: 0 }, { n: 8, f: 1 }), [t(m1, { n: 5, f: 1 }, { n: 20, f: 1 }), t(m2, { n: 3, f: 0 }, { n: 9, f: 2 })]).history!;
  assert.deepEqual([mt.named, mt.plain], [{ n: 6, f: 1 }, { n: 21, f: 2 }]);
  // a state imported from elsewhere keeps them too, the one of more observations (§99's changed was lost)
  const im = importMap(c(t(base, { n: 2, f: 0 }, { n: 8, f: 1 }), { n: 4, f: 1 }), c(t(m1, { n: 5, f: 1 }, { n: 20, f: 1 }), { n: 3, f: 0 })).map.history!;
  assert.deepEqual([im.changed, im.named, im.plain], [{ n: 4, f: 1 }, { n: 5, f: 1 }, { n: 20, f: 1 }]);
});

test('binDirs: node_modules/.bin from the directory up, nearest first, then proctor\'s own', async () => {
  const { mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { binDirs, PKG } = await import('../src/adapters.ts');
  const top = tempDir('ppr-bins-');
  mkdirSync(join(top, 'node_modules/.bin'), { recursive: true });
  mkdirSync(join(top, 'apps/web/node_modules/.bin'), { recursive: true });
  mkdirSync(join(top, 'apps/web/src'), { recursive: true });
  const dirs = binDirs(join(top, 'apps/web/src'));
  assert.deepEqual(dirs.slice(0, 2), [join(top, 'apps/web/node_modules/.bin'), join(top, 'node_modules/.bin')]);
  assert.equal(dirs.at(-1), join(PKG, 'node_modules/.bin'));
});
