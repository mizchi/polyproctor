// Does running the tests most likely to fail first (src/risk.ts, --order fail-first) find a
// failure sooner? On fixtures/shop, with the mutants of probes/affected-mutants.ts and more edits of
// the same lines (some harmless, some not, so that a line's history says something):
//
// 1. a clean full run of node-test and shop-e2e records the coverage map;
// 2. per mutant: the selection the map makes (no file written), and the tests it fails (a full run
//    with the mutant applied, nothing recorded): the truth;
// 3. offline, per mutant that fails a test: the history learned from what the other mutants'
//    selected tests did (leave-one-out; also a stream, each mutant once in a random order, learning
//    from the ones before), the selected tests on one worker in each policy's order, and the time
//    until the first failing test ends (recorded test times), as a share of all of them;
// 4. real runs, per mutant that fails a test: the leave-one-out history in the map, --affected with
//    --order makespan and with --order fail-first (optimized, nothing learned or recorded): when the
//    first failure was known, and the end.
//
//   node probes/fail-first-mutants.ts [--reps N] [--no-runs] [--truth FILE]   writes results/fail-first-mutants-<date>.{json,md}
//
// --truth: the failing tests of the mutants FILE (an earlier result) has, instead of running them again
// --cores N: the real runs plan for N cores (results/fail-first-mutants-<date>-cores<N>.*)
// --only-contested: real runs only for the mutants where a selected test passes beside a failing one

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { unitOfCase } from '../src/adapters.ts';
import type { CoverageMap, SuiteChoice } from '../src/affected.ts';
import { loadMap, observationsOf, selectAffected } from '../src/affected.ts';
import type { Config, Unit } from '../src/model.ts';
import type { TestCase } from '../src/results.ts';
import type { RiskHistory, RiskLevel } from '../src/risk.ts';
import { emptyHistory, observe, riskOf, testKey } from '../src/risk.ts';

const { values: flags } = parseArgs({ options: { reps: { type: 'string', default: '2' }, 'no-runs': { type: 'boolean', default: false }, perms: { type: 'string', default: '200' }, truth: { type: 'string' }, cores: { type: 'string' }, 'only-contested': { type: 'boolean', default: false } } });
const REPS = Number(flags.reps);
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const configPath = join(root, 'proctor.generic.json');
const config = JSON.parse(readFileSync(configPath, 'utf8')) as Config;
const SUITES = ['node-test', 'shop-e2e'];
const suites = config.suites.filter((s) => SUITES.includes(s.name));
const state = join(root, '.proctor/proctor.generic');
const mapFile = join(state, 'coverage-map.json');
const shopRel = 'fixtures/shop';
const shop = join(root, shopRel);

interface Mutant {
  id: string;
  file: string;
  from: string;
  to: string;
}
const M = (id: string, file: string, from: string, to: string): Mutant => ({ id, file, from, to });
const QTY = 'sum += it.price * it.qty;';
const TAX = 'return Math.floor(amount * rate);';
const SHIP = 'if (amount >= 5000) return 0;';
const MINUS = "return (n < 0 ? '-' : '') + '¥' + s;";
const PLURAL = 'return n === 1 ? `1 ${word}` : `${n} ${word}s`;';
const COUNT = 'return this.items.reduce((a, x) => a + x.qty, 0);';
const EMAIL = 'return { ok: true, value: s.toLowerCase() };';
const UNKNOWN = "if (!c) return { total, error: 'unknown code' };";
const HALF = "HALF: { kind: 'percent', value: 50, min: 3000 }";
const ADD = 'if (it) it.qty += qty;';
const EMPTY = "li.textContent = 'Your cart is empty';";
const ERROR = "$('error').textContent = t.error ?? '';";
const COUNTL = "$('count').textContent = plural(cart.count(), 'item');";
const TOTALL = '$(\'total\').textContent = yen(t.total);';
const MUTANTS: Mutant[] = [
  // probes/affected-mutants.ts
  M('price: qty ignored', 'src/price.mjs', QTY, 'sum += it.price;'),
  M('price: tax rounds up', 'src/price.mjs', TAX, 'return Math.ceil(amount * rate);'),
  M('price: free shipping from above 5000', 'src/price.mjs', SHIP, 'if (amount > 5000) return 0;'),
  M('price: negative rate accepted', 'src/price.mjs', "if (rate < 0) throw new RangeError('negative tax rate');", 'if (rate < 0) return 0;'),
  M('price: a line inserted in tax', 'src/price.mjs', `  ${TAX}`, `  amount += 1;\n  ${TAX}`),
  M('price: comment only', 'src/price.mjs', '// Prices in yen, integers.', '// Prices in yen (integers).'),
  M('coupon: unknown message', 'src/coupon.mjs', "error: 'unknown code'", "error: 'unknown coupon code'"),
  M('coupon: minimum message (no test runs it)', 'src/coupon.mjs', 'needs ${c.min} or more', 'needs ${c.min}+'),
  M('coupon: HALF is 40%', 'src/coupon.mjs', HALF, "HALF: { kind: 'percent', value: 40, min: 3000 }"),
  M('coupon: fixed may go negative', 'src/coupon.mjs', 'return { total: Math.max(0, total - c.value) };', 'return { total: total - c.value };'),
  M('format: no minus sign', 'src/format.mjs', "(n < 0 ? '-' : '')", "(n < 0 ? '' : '')"),
  M('format: 1 items', 'src/format.mjs', PLURAL, 'return n === 1 ? `1 ${word}s` : `${n} ${word}s`;'),
  M('cart: imports swapped', 'src/cart.mjs', "import { shipping, subtotal, tax } from './price.mjs';", "import { shipping as tax, subtotal, tax as shipping } from './price.mjs';"),
  M('cart: add replaces the quantity', 'src/cart.mjs', ADD, 'if (it) it.qty = qty;'),
  M('cart: setQty on a missing sku is ignored', 'src/cart.mjs', 'if (!it) throw new Error(`no item ${sku}`);', 'if (!it) return;'),
  M('cart: count counts lines', 'src/cart.mjs', COUNT, 'return this.items.length;'),
  M('address: email kept as typed', 'src/address.mjs', EMAIL, 'return { ok: true, value: s };'),
  M('page: empty cart message', 'app.mjs', EMPTY, "li.textContent = 'Cart is empty';"),
  M('page: coupon error not shown', 'app.mjs', ERROR, "$('error').textContent = '';"),
  M('page: imports a missing module', 'app.mjs', "import { plural, yen } from './src/format.mjs';", "import { plural, yen } from './src/format.mjs';\nimport './src/missing.mjs';"),
  M('page html: button label', 'index.html', 'Add tea</button>', 'Add green tea</button>'),
  // more edits of the same lines: the same behaviour written another way, or another bug
  M('price: qty first (same)', 'src/price.mjs', QTY, 'sum += it.qty * it.price;'),
  M('price: qty doubled', 'src/price.mjs', QTY, 'sum += it.price * it.qty * 2;'),
  M('price: rate first (same)', 'src/price.mjs', TAX, 'return Math.floor(rate * amount);'),
  M('price: trunc (same here)', 'src/price.mjs', TAX, 'return Math.trunc(amount * rate);'),
  M('price: shipping test negated (same)', 'src/price.mjs', SHIP, 'if (!(amount < 5000)) return 0;'),
  M('price: free shipping from 7000', 'src/price.mjs', SHIP, 'if (amount >= 7000) return 0;'),
  M('format: double quotes (same)', 'src/format.mjs', MINUS, 'return (n < 0 ? "-" : "") + "¥" + s;'),
  M('format: space after the sign', 'src/format.mjs', MINUS, "return (n < 0 ? '-' : '') + '¥ ' + s;"),
  M('format: n for 1 (same)', 'src/format.mjs', PLURAL, 'return n === 1 ? `${n} ${word}` : `${n} ${word}s`;'),
  M('cart: count renamed (same)', 'src/cart.mjs', COUNT, 'return this.items.reduce((n, it) => n + it.qty, 0);'),
  M('cart: add spelled out (same)', 'src/cart.mjs', ADD, 'if (it) it.qty = it.qty + qty;'),
  M('address: fields swapped (same)', 'src/address.mjs', EMAIL, 'return { value: s.toLowerCase(), ok: true };'),
  M('coupon: undefined check (same)', 'src/coupon.mjs', UNKNOWN, "if (c === undefined) return { total, error: 'unknown code' };"),
  M('coupon: HALF fields swapped (same)', 'src/coupon.mjs', HALF, "HALF: { kind: 'percent', min: 3000, value: 50 }"),
  M('page: double quotes (same)', 'app.mjs', EMPTY, 'li.textContent = "Your cart is empty";'),
  M('page: || for ?? (same)', 'app.mjs', ERROR, "$('error').textContent = t.error || '';"),
  // lines of the page that only the e2e tests run: another bug on each, and two more lines
  M('page: empty cart message with a period', 'app.mjs', EMPTY, "li.textContent = 'Your cart is empty.';"),
  M('page: coupon error in capitals', 'app.mjs', ERROR, "$('error').textContent = (t.error ?? '').toUpperCase();"),
  M('page: count as pieces', 'app.mjs', COUNTL, "$('count').textContent = plural(cart.count(), 'piece');"),
  M('page: count of lines', 'app.mjs', COUNTL, "$('count').textContent = plural(cart.items.length, 'item');"),
  M('page: count, template literal (same)', 'app.mjs', COUNTL, "$('count').textContent = plural(cart.count(), `item`);"),
  M('page: total shows the subtotal', 'app.mjs', TOTALL, "$('total').textContent = yen(t.sub);"),
  M('page: total plus shipping again', 'app.mjs', TOTALL, "$('total').textContent = yen(t.total + t.ship);"),
  M('page: total by index (same)', 'app.mjs', TOTALL, "$('total').textContent = yen(t['total']);"),
];

function cli(args: string[]): { runDir: string; out: string } {
  const r = spawnSync(process.execPath, [join(root, 'src/cli.ts'), 'run', '--config', configPath, '--only', SUITES.join(','), '--quiet', '--no-learn', ...args], { cwd: root, encoding: 'utf8', timeout: 300_000 });
  const out = `${r.stdout}\n${r.stderr}`;
  const m = /trace: (.+)\/trace\.json/.exec(out);
  return { runDir: m ? m[1] : '', out };
}
const json = <T>(p: string): T | undefined => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : undefined);
interface Result {
  wallMs: number;
  ok: boolean;
  firstFailureMs?: number;
  batches: { batch: { id: string; units: Unit[] }; code: number; units: { path: string; ok: boolean }[] }[];
}

const base = cli(['--strategy', 'parallel']);
if (!base.runDir) throw new Error(`the recording run failed:\n${base.out}`);
copyFileSync(mapFile, join(state, 'coverage-map.baseline.json'));
const map: CoverageMap = loadMap(mapFile);
delete map.history;
const unitsAll = new Map(Object.entries(JSON.parse(readFileSync(join(state, 'units.json'), 'utf8')) as Record<string, Unit[]>).map(([s, us]) => [s, us.map((u) => u.path)]));
const units = new Map([...unitsAll].filter(([s]) => SUITES.includes(s)));
const msOf = new Map(map.entries.map((e) => [testKey(e.suite, e.unit, e.name), e.ms ?? 0]));

/** the failing tests of a run, as map keys (a unit whose runner failed with no failed case: its tests) */
function failures(runDir: string): Set<string> {
  const out = new Set<string>();
  const cases = json<TestCase[]>(join(runDir, 'cases.json')) ?? [];
  for (const c of cases) {
    if (c.status !== 'failed') continue;
    const unit = unitOfCase(c.file, units.get(c.suite) ?? []) ?? c.file ?? '?';
    const named = map.entries.some((e) => e.suite === c.suite && e.unit === unit && e.name.length > 0);
    out.add(testKey(c.suite, unit, named ? c.name : []));
  }
  for (const b of json<Result>(join(runDir, 'result.json'))?.batches ?? [])
    if (b.code !== 0 && !cases.some((c) => c.status === 'failed' && (c as TestCase & { batch?: string }).batch === b.batch.id))
      for (const u of b.batch.units) for (const e of map.entries.filter((x) => x.suite === u.suite && x.unit === u.path)) out.add(testKey(e.suite, e.unit, e.name));
  return out;
}

const readWith = (m: Mutant) => (f: string) => {
  if (f === `${shopRel}/${m.file}`) return readFileSync(join(shop, m.file), 'utf8').replace(m.from, m.to);
  return existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : undefined;
};
const selectionOf = (m: Mutant, h?: RiskHistory): SuiteChoice[] => selectAffected({ ...map, ...(h ? { history: h } : {}) }, { root, suites, units, read: readWith(m) });

/** the selected tests: key, kind, touched lines */
const picksOf = (sel: SuiteChoice[]) => sel.flatMap((c) => c.units.flatMap((u) => u.picks.map((p) => ({ key: testKey(c.suite, u.unit, p.name), kind: p.kind, touched: p.touched, ms: msOf.get(testKey(c.suite, u.unit, p.name)) ?? 0 }))));

// ---- the truth ---------------------------------------------------------------------------------

for (const m of MUTANTS) if (readFileSync(join(shop, m.file), 'utf8').split(m.from).length !== 2) throw new Error(`${m.id}: "${m.from}" is not in ${m.file} once`);
interface Truth {
  m: Mutant;
  sel: SuiteChoice[];
  failing: Set<string>;
  selected: number;
}
const truths: Truth[] = [];
function withMutant<T>(m: Mutant, f: () => T): T {
  const path = join(shop, m.file);
  const orig = readFileSync(path, 'utf8');
  try {
    writeFileSync(path, orig.replace(m.from, m.to));
    return f();
  } finally {
    writeFileSync(path, orig);
  }
}
try {
  const known = new Map((flags.truth ? (json<{ mutants: { mutant: string; failing: string[] }[] }>(flags.truth)?.mutants ?? []) : []).map((x) => [x.mutant, new Set(x.failing.map((l) => l.replaceAll(' > ', '\0')))]));
  for (const m of MUTANTS) {
    const sel = selectionOf(m);
    const failing = known.get(m.id) ?? failures(withMutant(m, () => cli(['--strategy', 'parallel', '--no-record'])).runDir);
    const selected = picksOf(sel).length;
    const missed = [...failing].filter((k) => !picksOf(sel).some((p) => p.key === k));
    if (missed.length) console.error(`${m.id}: the selection misses ${missed.map((k) => k.replaceAll('\0', ' > ')).join(', ')}`);
    truths.push({ m, sel, failing, selected });
    console.error(`${m.id}: selected ${selected}, fails ${failing.size}`);
  }

  // ---- offline: the order on one worker ---------------------------------------------------------

  type Policy = 'alphabetical' | 'longest first' | 'shortest first' | RiskLevel | 'oracle';
  const POLICIES: Policy[] = ['alphabetical', 'longest first', 'shortest first', 'kind', 'test', 'file', 'line', 'oracle'];
  const learn = (others: Truth[]) => {
    const h = emptyHistory();
    for (const t of others) {
      const ran = picksOf(t.sel).map((p) => {
        const [suite, unit, ...name] = p.key.split('\0');
        return { suite, unit, name, ok: !t.failing.has(p.key) };
      });
      observe(h, observationsOf(t.sel, ran));
    }
    return h;
  };
  /** the time until the first failing test ends, as a share of all the selected tests' time */
  function firstFailureShare(t: Truth, h: RiskHistory, policy: Policy, suite?: string): number {
    const ps = picksOf(t.sel).filter((p) => !suite || p.key.startsWith(`${suite}\0`));
    const total = ps.reduce((a, p) => a + p.ms, 0);
    const t1 = (p: (typeof ps)[number]) => Math.max(1, p.ms);
    const p = (x: (typeof ps)[number]) => (policy === 'oracle' ? (t.failing.has(x.key) ? 1 : 0) : riskOf(h, x.key, x.kind, x.touched, policy as RiskLevel));
    const order =
      policy === 'alphabetical'
        ? [...ps].sort((a, b) => a.key.localeCompare(b.key))
        : policy === 'longest first'
          ? [...ps].sort((a, b) => b.ms - a.ms)
          : policy === 'shortest first'
            ? [...ps].sort((a, b) => a.ms - b.ms)
            : [...ps].sort((a, b) => p(b) / t1(b) - p(a) / t1(a) || b.ms - a.ms);
    let at = 0;
    for (const x of order) {
      at += x.ms;
      if (t.failing.has(x.key)) return total ? at / total : 1;
    }
    return 1;
  }
  const failingTruths = truths.filter((t) => t.failing.size);
  // ordering matters only where something passes beside the failure
  const contested = failingTruths.filter((t) => t.selected > t.failing.size);
  // the e2e tests alone (a runner of their own beside the unit tests): where an e2e test fails and another passes
  const E2E = 'shop-e2e';
  const inE2e = (k: string) => k.startsWith(`${E2E}\0`);
  const contestedE2e = failingTruths.filter((t) => [...t.failing].some(inE2e) && picksOf(t.sel).some((p) => inE2e(p.key) && !t.failing.has(p.key)));
  const mean = (xs: number[]) => xs.reduce((a, x) => a + x, 0) / Math.max(1, xs.length);
  const loo = new Map(failingTruths.map((t) => [t.m.id, learn(truths.filter((o) => o !== t))]));
  const offline = POLICIES.map((policy) => ({
    policy,
    loo: mean(contested.map((t) => firstFailureShare(t, loo.get(t.m.id)!, policy))),
    perMutant: Object.fromEntries(contested.map((t) => [t.m.id, firstFailureShare(t, loo.get(t.m.id)!, policy)])),
    looE2e: mean(contestedE2e.map((t) => firstFailureShare(t, loo.get(t.m.id)!, policy, E2E))),
    perMutantE2e: Object.fromEntries(contestedE2e.map((t) => [t.m.id, firstFailureShare(t, loo.get(t.m.id)!, policy, E2E)])),
  }));
  // stream: each mutant once in a random order, learning from the ones before it
  let seed = 11;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed / 2 ** 31);
  const PERMS = Number(flags.perms);
  const stream = new Map<Policy, number[]>(POLICIES.map((p) => [p, []]));
  const streamE2e = new Map<Policy, number[]>(POLICIES.map((p) => [p, []]));
  for (let n = 0; n < PERMS; n++) {
    const order = [...truths];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (let i = 0; i < order.length; i++) {
      const t = order[i];
      if (!contested.includes(t) && !contestedE2e.includes(t)) continue;
      const h = learn(order.slice(0, i));
      for (const p of POLICIES) {
        if (contested.includes(t)) stream.get(p)!.push(firstFailureShare(t, h, p));
        if (contestedE2e.includes(t)) streamE2e.get(p)!.push(firstFailureShare(t, h, p, E2E));
      }
    }
  }
  for (const o of offline) console.error(`${o.policy.padEnd(14)} leave-one-out ${o.loo.toFixed(3)}  stream ${mean(stream.get(o.policy)!).toFixed(3)}  e2e alone: ${o.looE2e.toFixed(3)} ${mean(streamE2e.get(o.policy)!).toFixed(3)}`);

  // ---- real runs ----------------------------------------------------------------------------------

  const runs: Record<string, unknown>[] = [];
  if (!flags['no-runs'])
    for (const t of failingTruths.filter((x) => !flags['only-contested'] || contested.includes(x) || contestedE2e.includes(x))) {
      writeFileSync(mapFile, JSON.stringify({ ...loadMap(join(state, 'coverage-map.baseline.json')), history: loo.get(t.m.id) }));
      for (let r = 0; r < REPS; r++)
        for (const order of r % 2 ? ['fail-first', 'makespan'] : ['makespan', 'fail-first']) {
          const run = withMutant(t.m, () => cli(['--strategy', 'optimized', '--affected', '--no-record', '--order', order, ...(flags.cores ? ['--cores', flags.cores] : [])]));
          const res = json<Result>(join(run.runDir, 'result.json'));
          const plan = json<{ estMakespanMs: number; estVerdictMs?: number; batches: { id: string; units: Unit[] }[] }>(join(run.runDir, 'plan.json'));
          const row = {
            mutant: t.m.id,
            order,
            rep: r,
            wallMs: res?.wallMs ?? NaN,
            firstFailureMs: res?.firstFailureMs ?? null,
            failed: [...failures(run.runDir)].map((k) => k.replaceAll('\0', ' > ')),
            estMakespanMs: plan?.estMakespanMs ?? NaN,
            estVerdictMs: plan?.estVerdictMs ?? null,
            batches: plan?.batches.map((b) => `${b.id}: ${b.units.map((u) => `${u.path}${u.risk !== undefined ? ` (${u.risk.toFixed(2)})` : ''}`).join(' ')}`) ?? [],
          };
          runs.push(row);
          console.error(`${t.m.id} ${order}: first failure ${row.firstFailureMs === null ? '-' : (row.firstFailureMs / 1000).toFixed(2)}s, end ${(row.wallMs / 1000).toFixed(2)}s [${row.batches.join(' | ')}]`);
        }
    }

  // ---- write --------------------------------------------------------------------------------------

  const date = `${new Date().toISOString().slice(0, 10)}${flags.cores ? `-cores${flags.cores}` : ''}`;
  const label = (k: string) => k.replaceAll('\0', ' > ');
  const out = {
    mutants: truths.map((t) => ({ mutant: t.m.id, selected: t.selected, failing: [...t.failing].map(label) })),
    contested: contested.map((t) => t.m.id),
    contestedE2e: contestedE2e.map((t) => t.m.id),
    offline: offline.map((o) => ({ ...o, stream: mean(stream.get(o.policy)!), streamE2e: mean(streamE2e.get(o.policy)!) })),
    runs,
    // per mutant, its selected tests (reason, lines, time) and those it fails: for other models of the history, offline
    picks: truths.map((t) => ({ mutant: t.m.id, picks: picksOf(t.sel).map((p) => ({ ...p, key: p.key.split('\0') })), failing: [...t.failing].map((k) => k.split('\0')) })),
  };
  writeFileSync(join(root, `results/fail-first-mutants-${date}.json`), JSON.stringify(out, null, 2));
  const med = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
  };
  type Run = { mutant: string; order: string; wallMs: number; firstFailureMs: number | null; estVerdictMs: number | null; batches: string[] };
  const rs = runs as Run[];
  const ran = failingTruths.filter((t) => rs.some((r) => r.mutant === t.m.id));
  const per = (id: string, order: string, f: (r: Run) => number) => med(rs.filter((r) => r.mutant === id && r.order === order).map(f));
  const s = (ms: number) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(2)}s` : '-');
  const md = [
    `# Fail-first against mutants of fixtures/shop (${date})`,
    '',
    `${MUTANTS.length} mutants (${MUTANTS.length - 21} of them more edits of the lines other mutants change, or of two more lines of the page), ${failingTruths.length} fail a test, ${contested.length} of those select a test that passes beside the failing ones (where the order can matter).`,
    '',
    '## Offline: the selected tests on one worker',
    '',
    'The time until the first failing test ends, as a share of all the selected tests\' recorded time, mean over the contested mutants. Leave-one-out: the history from every other mutant. Stream: each mutant once in a random order, the history from the ones before it (mean over ' + PERMS + ' orders).',
    '',
    `All the selected tests: ${contested.length} mutants. The e2e tests alone (their runner beside the unit tests'): ${contestedE2e.length} mutants where an e2e test fails and another selected e2e test passes.`,
    '',
    '| order | all, leave-one-out | all, stream | e2e alone, leave-one-out | e2e alone, stream |',
    '|---|---:|---:|---:|---:|',
    ...offline.map((o) => `| ${o.policy} | ${o.loo.toFixed(3)} | ${mean(stream.get(o.policy)!).toFixed(3)} | ${o.looE2e.toFixed(3)} | ${mean(streamE2e.get(o.policy)!).toFixed(3)} |`),
    '',
    'All the selected tests, leave-one-out:',
    '',
    '| mutant | selected | fails | ' + POLICIES.join(' | ') + ' |',
    '|---|---:|---:|' + POLICIES.map(() => '---:').join('|') + '|',
    ...contested.map((t) => `| ${t.m.id} | ${t.selected} | ${t.failing.size} | ${offline.map((o) => o.perMutant[t.m.id].toFixed(2)).join(' | ')} |`),
    '',
    'The e2e tests alone, leave-one-out:',
    '',
    '| mutant | e2e selected | e2e fails | ' + POLICIES.join(' | ') + ' |',
    '|---|---:|---:|' + POLICIES.map(() => '---:').join('|') + '|',
    ...contestedE2e.map((t) => `| ${t.m.id} | ${picksOf(t.sel).filter((p) => inE2e(p.key)).length} | ${[...t.failing].filter(inE2e).length} | ${offline.map((o) => o.perMutantE2e[t.m.id].toFixed(2)).join(' | ')} |`),
    '',
    ...(rs.length
      ? [
          `## Real runs: --affected, optimized, makespan vs fail-first${flags.cores ? `, planned for ${flags.cores} core(s)` : ''}`,
          '',
          `Median of ${REPS} runs each. First failure: when the run first knew a test failed. Expected verdict: the fail-first plan's E[V].`,
          '',
          '| mutant | first failure (makespan) | first failure (fail-first) | end (makespan) | end (fail-first) | expected verdict | fail-first batches |',
          '|---|---:|---:|---:|---:|---:|---|',
          ...failingTruths.filter((t) => rs.some((r) => r.mutant === t.m.id)).map((t) => {
            const ff = rs.find((r) => r.mutant === t.m.id && r.order === 'fail-first');
            return `| ${t.m.id} | ${s(per(t.m.id, 'makespan', (r) => r.firstFailureMs ?? NaN))} | ${s(per(t.m.id, 'fail-first', (r) => r.firstFailureMs ?? NaN))} | ${s(per(t.m.id, 'makespan', (r) => r.wallMs))} | ${s(per(t.m.id, 'fail-first', (r) => r.wallMs))} | ${s(ff?.estVerdictMs ?? NaN)} | ${ff?.batches.join('<br>') ?? ''} |`;
          }),
          '',
          `Sum over the mutants of the medians: first failure ${s(ran.reduce((a, t) => a + per(t.m.id, 'makespan', (r) => r.firstFailureMs ?? NaN), 0))} (makespan) vs ${s(ran.reduce((a, t) => a + per(t.m.id, 'fail-first', (r) => r.firstFailureMs ?? NaN), 0))} (fail-first); end ${s(ran.reduce((a, t) => a + per(t.m.id, 'makespan', (r) => r.wallMs), 0))} vs ${s(ran.reduce((a, t) => a + per(t.m.id, 'fail-first', (r) => r.wallMs), 0))}.`,
        ]
      : []),
    '',
    '## Mutants',
    '',
    '| mutant | selected | failing tests |',
    '|---|---:|---|',
    ...truths.map((t) => `| ${t.m.id} | ${t.selected} | ${[...t.failing].map(label).join('<br>') || '-'} |`),
  ].join('\n');
  writeFileSync(join(root, `results/fail-first-mutants-${date}.md`), md + '\n');
  console.log(md);
} finally {
  copyFileSync(join(state, 'coverage-map.baseline.json'), mapFile);
}
