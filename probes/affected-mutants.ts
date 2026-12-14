// Does test selection by coverage (src/affected.ts) miss a test that a change breaks? On
// fixtures/shop: record the map from a clean full run, then for each mutant (a small edit of the
// shop's code, page or a comment) take the selection, run every test and the selected ones (no
// recording, no learning), and compare: every test the full run fails must be selected, and the
// selected run must fail the same tests. Times are the runs' wall times.
//
//   node probes/affected-mutants.ts [--reps N]     writes results/affected-mutants-<date>.{json,md}

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unitOfCase } from '../src/adapters.ts';
import type { MapEntry } from '../src/affected.ts';
import { loadMap, selectAffected } from '../src/affected.ts';
import type { Config, Unit } from '../src/model.ts';
import type { TestCase } from '../src/results.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const configPath = join(root, 'proctor.generic.json');
const config = JSON.parse(readFileSync(configPath, 'utf8')) as Config;
const SUITES = ['node-test', 'shop-e2e'];
const suites = config.suites.filter((s) => SUITES.includes(s.name));
const state = join(root, '.proctor/proctor.generic');
const mapFile = join(state, 'coverage-map.json');
const shop = join(root, 'fixtures/shop');

interface Mutant {
  id: string;
  file: string;
  from: string;
  to: string;
}
const M = (id: string, file: string, from: string, to: string): Mutant => ({ id, file, from, to });
const MUTANTS: Mutant[] = [
  M('price: qty ignored', 'src/price.mjs', 'sum += it.price * it.qty;', 'sum += it.price;'),
  M('price: tax rounds up', 'src/price.mjs', 'return Math.floor(amount * rate);', 'return Math.ceil(amount * rate);'),
  M('price: free shipping from above 5000', 'src/price.mjs', 'if (amount >= 5000) return 0;', 'if (amount > 5000) return 0;'),
  M('price: negative rate accepted', 'src/price.mjs', "if (rate < 0) throw new RangeError('negative tax rate');", 'if (rate < 0) return 0;'),
  M('price: a line inserted in tax', 'src/price.mjs', '  return Math.floor(amount * rate);', '  amount += 1;\n  return Math.floor(amount * rate);'),
  M('price: comment only', 'src/price.mjs', '// Prices in yen, integers.', '// Prices in yen (integers).'),
  M('coupon: unknown message', 'src/coupon.mjs', "error: 'unknown code'", "error: 'unknown coupon code'"),
  M('coupon: minimum message (no test runs it)', 'src/coupon.mjs', 'needs ${c.min} or more', 'needs ${c.min}+'),
  M('coupon: HALF is 40%', 'src/coupon.mjs', "HALF: { kind: 'percent', value: 50, min: 3000 }", "HALF: { kind: 'percent', value: 40, min: 3000 }"),
  M('coupon: fixed may go negative', 'src/coupon.mjs', 'return { total: Math.max(0, total - c.value) };', 'return { total: total - c.value };'),
  M('format: no minus sign', 'src/format.mjs', "(n < 0 ? '-' : '')", "(n < 0 ? '' : '')"),
  M('format: 1 items', 'src/format.mjs', 'return n === 1 ? `1 ${word}` : `${n} ${word}s`;', 'return n === 1 ? `1 ${word}s` : `${n} ${word}s`;'),
  M('cart: imports swapped', 'src/cart.mjs', "import { shipping, subtotal, tax } from './price.mjs';", "import { shipping as tax, subtotal, tax as shipping } from './price.mjs';"),
  M('cart: add replaces the quantity', 'src/cart.mjs', 'if (it) it.qty += qty;', 'if (it) it.qty = qty;'),
  M('cart: setQty on a missing sku is ignored', 'src/cart.mjs', 'if (!it) throw new Error(`no item ${sku}`);', 'if (!it) return;'),
  M('cart: count counts lines', 'src/cart.mjs', 'return this.items.reduce((a, x) => a + x.qty, 0);', 'return this.items.length;'),
  M('address: email kept as typed', 'src/address.mjs', 'return { ok: true, value: s.toLowerCase() };', 'return { ok: true, value: s };'),
  M('page: empty cart message', 'app.mjs', "li.textContent = 'Your cart is empty';", "li.textContent = 'Cart is empty';"),
  M('page: coupon error not shown', 'app.mjs', "$('error').textContent = t.error ?? '';", "$('error').textContent = '';"),
  M('page: imports a missing module', 'app.mjs', "import { plural, yen } from './src/format.mjs';", "import { plural, yen } from './src/format.mjs';\nimport './src/missing.mjs';"),
  M('page html: button label', 'index.html', 'Add tea</button>', 'Add green tea</button>'),
];

function cli(args: string[]): { runDir: string; out: string } {
  const r = spawnSync(process.execPath, [join(root, 'src/cli.ts'), 'run', '--config', configPath, '--only', SUITES.join(','), '--strategy', 'parallel', '--quiet', '--measure-cpu', ...args], { cwd: root, encoding: 'utf8', timeout: 300_000 });
  const out = `${r.stdout}\n${r.stderr}`;
  const m = /trace: (.+)\/trace\.json/.exec(out);
  return { runDir: m ? m[1] : '', out };
}

/** failing tests as map keys: suite, unit, name ([] where the map records the unit as a whole) */
function failures(runDir: string, entries: MapEntry[], units: Map<string, string[]>): string[] {
  if (!runDir || !existsSync(join(runDir, 'cases.json'))) return [];
  const cases = JSON.parse(readFileSync(join(runDir, 'cases.json'), 'utf8')) as TestCase[];
  const out = new Set<string>();
  for (const c of cases) {
    if (c.status !== 'failed') continue;
    const unit = unitOfCase(c.file, units.get(c.suite) ?? []) ?? c.file ?? '?';
    const named = entries.some((e) => e.suite === c.suite && e.unit === unit && e.name.length > 0);
    out.add(`${c.suite}:${unit}${named ? ` > ${c.name.join(' > ')}` : ''}`);
  }
  return [...out].sort();
}

interface Result {
  wallMs: number;
  batches: { cpu?: { cpuMs?: number; serviceCpuMs?: number } }[];
}
const resultOf = (runDir: string) => (runDir && existsSync(join(runDir, 'result.json')) ? (JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8')) as Result) : undefined);
const wallOf = (runDir: string) => resultOf(runDir)?.wallMs ?? NaN;
/** CPU of the run's processes and of its services' share, ms */
const cpuOf = (runDir: string) => resultOf(runDir)?.batches.reduce((a, b) => a + (b.cpu?.cpuMs ?? 0) + (b.cpu?.serviceCpuMs ?? 0), 0) ?? NaN;

// a clean map: one full run, recorded
for (const m of MUTANTS) if (readFileSync(join(shop, m.file), 'utf8').split(m.from).length !== 2) throw new Error(`${m.id}: "${m.from}" is not in ${m.file} once`);
const base = cli(['--no-learn']);
if (!base.runDir) throw new Error(`the recording run failed:\n${base.out}`);
copyFileSync(mapFile, join(state, 'coverage-map.baseline.json'));
const map = loadMap(mapFile);
const unitsAll = new Map(Object.entries(JSON.parse(readFileSync(join(state, 'units.json'), 'utf8')) as Record<string, Unit[]>).map(([s, us]) => [s, us.map((u) => u.path)]));
const units = new Map([...unitsAll].filter(([s]) => SUITES.includes(s)));
const fullClean = wallOf(base.runDir);
const msOf = (es: MapEntry[]) => es.reduce((a, e) => a + (e.ms ?? 0), 0);
const allMs = msOf(map.entries);

const rows: Record<string, unknown>[] = [];
for (const m of MUTANTS) {
  const path = join(shop, m.file);
  const orig = readFileSync(path, 'utf8');
  try {
    writeFileSync(path, orig.replace(m.from, m.to));
    const sel = selectAffected(map, { root, suites, units });
    const selected = new Set<string>();
    let wholeSuite = false;
    for (const c of sel) {
      if (c.whole) wholeSuite = true;
      for (const u of c.units) {
        const es = map.entries.filter((e) => e.suite === c.suite && e.unit === u.unit);
        if (!u.tests) {
          selected.add(`${c.suite}:${u.unit}`);
          for (const e of es) selected.add(`${c.suite}:${u.unit}${e.name.length ? ` > ${e.name.join(' > ')}` : ''}`);
        } else for (const t of u.tests) selected.add(`${c.suite}:${u.unit} > ${t.join(' > ')}`);
      }
    }
    const full = cli(['--no-learn', '--no-record']);
    const failFull = failures(full.runDir, map.entries, units);
    const selEntries = map.entries.filter((e) => sel.some((c) => c.suite === e.suite && (c.whole || c.units.some((u) => u.unit === e.unit && (!u.tests || u.tests.some((t) => t.join('\0') === e.name.join('\0')))))));
    const nSelected = sel.reduce((a, c) => a + (c.whole ? map.entries.filter((e) => e.suite === c.suite).length : c.units.reduce((x, u) => x + (u.tests?.length ?? Math.max(1, map.entries.filter((e) => e.suite === c.suite && e.unit === u.unit).length)), 0)), 0);
    const aff = nSelected ? cli(['--no-learn', '--no-record', '--affected']) : { runDir: '', out: '' };
    const failAff = failures(aff.runDir, map.entries, units);
    const missed = failFull.filter((f) => !selected.has(f) && !selected.has(f.replace(/ > .*$/, '')));
    const row = {
      mutant: m.id,
      selected: nSelected,
      of: map.entries.length,
      wholeSuite,
      failFull,
      failAffected: failAff,
      missed,
      selectedTestMs: msOf(selEntries),
      allTestMs: allMs,
      fullMs: wallOf(full.runDir),
      affectedMs: nSelected ? wallOf(aff.runDir) : 0,
      fullCpuMs: cpuOf(full.runDir),
      affectedCpuMs: nSelected ? cpuOf(aff.runDir) : 0,
      reasons: sel.flatMap((c) => (c.whole ? [`${c.suite}: ${c.whole}`] : c.units.flatMap((u) => u.reasons.map((r) => `${c.suite}:${u.unit}: ${r}`)))),
    };
    rows.push(row);
    console.error(`${m.id}: selected ${nSelected}/${map.entries.length}, full fails ${failFull.length}, affected fails ${failAff.length}, missed ${missed.length}, wall ${(row.fullMs / 1000).toFixed(1)}s -> ${(row.affectedMs / 1000).toFixed(1)}s, cpu ${(row.fullCpuMs / 1000).toFixed(1)}s -> ${(row.affectedCpuMs / 1000).toFixed(1)}s`);
  } finally {
    writeFileSync(path, orig);
  }
}
copyFileSync(join(state, 'coverage-map.baseline.json'), mapFile);

const date = new Date().toISOString().slice(0, 10);
writeFileSync(join(root, `results/affected-mutants-${date}.json`), JSON.stringify({ fullCleanMs: fullClean, tests: map.entries.length, allTestMs: allMs, rows }, null, 2));
const md = [
  `# Test selection by coverage against mutants of fixtures/shop (${date})`,
  '',
  `${map.entries.length} recorded tests (node:test per file, Playwright per test), ${(allMs / 1000).toFixed(1)}s of test time as recorded. A clean full run took ${(fullClean / 1000).toFixed(1)}s.`,
  'Each mutant: the selection, every test run (fails), the selected tests run (fails). Missed: a test the full run fails that the selection left out.',
  'Test time: the recorded time of the selected tests. Wall and CPU (the runs\' processes and their services\' share): the full run, then the selected one.',
  '',
  '| mutant | selected | test time | full run fails | selected run fails | missed | wall | CPU |',
  '|---|---:|---:|---|---|---:|---:|---:|',
  ...rows.map((r: any) => `| ${r.mutant} | ${r.selected}/${r.of}${r.wholeSuite ? ' (a suite whole)' : ''} | ${(r.selectedTestMs / 1000).toFixed(2)}s | ${r.failFull.length ? r.failFull.join('<br>') : '-'} | ${r.failAffected.length ? r.failAffected.join('<br>') : '-'} | ${r.missed.length} | ${(r.fullMs / 1000).toFixed(1)}s → ${(r.affectedMs / 1000).toFixed(1)}s | ${(r.fullCpuMs / 1000).toFixed(1)}s → ${(r.affectedCpuMs / 1000).toFixed(1)}s |`),
  '',
  '## Why each was selected',
  '',
  ...rows.flatMap((r: any) => [`- ${r.mutant}: ${r.reasons.length ? r.reasons.join('; ') : 'nothing'}`]),
].join('\n');
writeFileSync(join(root, `results/affected-mutants-${date}.md`), md + '\n');
console.log(md);
