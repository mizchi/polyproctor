// Test selection by coverage (src/affected.ts) and fail-first (src/risk.ts) beyond JS: on
// fixtures/flaky (pytest, cargo test, moon test, the OCaml harness, go test, Playwright, node:test,
// each with coverage per test; node's through src/node-each.mjs), does the selection miss a test a change breaks,
// and does fail-first find the failure sooner?
//
// 1. a full run of proctor.flaky.json records the coverage map (a database of its own, nothing learned);
// 2. per mutant (a small edit of a fixture's code: a const, a function's body, a comment; or of a
//    test file: a test's body), the selection the map makes, with the rules for blocks no coverage
//    measures (consts, types) and for a test file by its blocks, and before them, and the tests it breaks: those that fail every attempt in each of --reps runs of the
//    mutant's suite (a flaky test fails a run with its retries now and then, but not every time);
// 3. offline, per mutant whose selection runs a passing test beside the failing one: the selected
//    tests of its suite on one worker in each policy's order, with the history learned from the
//    other mutants (leave-one-out), and the time until the first failing test ends, as a share of
//    the selected tests' time (recorded test times), as probes/fail-first-mutants.ts.
//
//   node probes/affected-langs.ts [--reps 2] [--suites flaky-py,...]   writes results/affected-langs-<date>.{json,md}

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { unitOfCase } from '../src/adapters.ts';
import type { CoverageMap, SuiteChoice } from '../src/affected.ts';
import { loadMap, observationsOf, selectAffected } from '../src/affected.ts';
import type { Config, Unit } from '../src/model.ts';
import type { RiskHistory, RiskLevel } from '../src/risk.ts';
import { emptyHistory, observe, riskOf, testKey } from '../src/risk.ts';

const { values: flags } = parseArgs({ options: { reps: { type: 'string', default: '2' }, suites: { type: 'string' } } });
const REPS = Number(flags.reps);
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const configPath = join(root, 'proctor.flaky.json');
const config = JSON.parse(readFileSync(configPath, 'utf8')) as Config;
const state = join(root, '.proctor/proctor.flaky');
const mapFile = join(state, 'coverage-map.json');
const tmp = mkdtempSync(join(tmpdir(), 'proctor-affected-langs-'));
const db = join(tmp, 'results.db');

interface Mutant {
  id: string;
  suite: string;
  file: string;
  from: string;
  to: string;
}
const M = (id: string, suite: string, file: string, from: string, to: string): Mutant => ({ id, suite: `flaky-${suite}`, file: `fixtures/flaky/${suite}/${file}`, from, to });
const ALL: Mutant[] = [
  M('py: a price', 'py', 'shop.py', '"tea": 1200', '"tea": 1300'),
  M('py: lookup of an unknown sku', 'py', 'shop.py', 'return PRICES[sku]', 'return PRICES.get(sku, 0)'),
  M('py: the catalog reversed', 'py', 'shop.py', 'return sorted(PRICES)', 'return sorted(PRICES, reverse=True)'),
  M('py: a comment', 'py', 'shop.py', '# the catalog service times out 10% of the time', '# the catalog service times out (10%)'),
  M('rust: RESTOCK (a const)', 'rust', 'src/lib.rs', 'pub const RESTOCK: u32 = 10;', 'pub const RESTOCK: u32 = 11;'),
  M('rust: restock', 'rust', 'src/lib.rs', '    stock + RESTOCK\n', '    stock + RESTOCK - 1\n'),
  M('rust: a take loses b', 'rust', 'src/lib.rs', '        stock - a - b\n', '        stock - a\n'),
  M('rust: a comment', 'rust', 'src/lib.rs', '/// How many items a restock adds.', '/// How many items one restock adds.'),
  M('moonbit: RESTOCK (a const)', 'moonbit', 'src/stock.mbt', 'pub const RESTOCK : Int = 10', 'pub const RESTOCK : Int = 11'),
  M('moonbit: restock', 'moonbit', 'src/stock.mbt', '  stock + RESTOCK\n', '  stock + RESTOCK - 1\n'),
  M('moonbit: a take loses b', 'moonbit', 'src/stock.mbt', '    stock - a - b\n', '    stock - a\n'),
  M('ocaml: restock_by (a value)', 'ocaml', 'lib/stock.ml', 'let restock_by = 10', 'let restock_by = 11'),
  M('ocaml: restock', 'ocaml', 'lib/stock.ml', 'let restock stock = stock + restock_by', 'let restock stock = stock + restock_by - 1'),
  M('ocaml: a take loses b', 'ocaml', 'lib/stock.ml', 'else stock - a - b', 'else stock - a'),
  M('ocaml: a comment', 'ocaml', 'lib/stock.ml', '(* How many items a restock adds. *)', '(* How many items one restock adds. *)'),
  M('go: RestockBy (a const)', 'go', 'stock.go', 'const RestockBy = 10', 'const RestockBy = 11'),
  M('go: Restock', 'go', 'stock.go', 'return stock + RestockBy', 'return stock + RestockBy - 1'),
  M('go: a take loses b', 'go', 'stock.go', 'return stock - a - b', 'return stock - a'),
  M('go: a comment', 'go', 'stock.go', '// RestockBy is how many items a restock adds.', '// RestockBy is how many items one restock adds.'),
  M('web: the menu stays hidden', 'web', 'menu.mjs', 'menu.hidden = false;', 'menu.hidden = true;'),
  M('web: the button label', 'web', 'menu.mjs', "b.textContent = 'Menu';", "b.textContent = 'Open the menu';"),
  M('node: reserve takes one more', 'node', 'src/cart.mjs', 'return stock - qty;', 'return stock - qty - 1;'),
  M('node: total ignores qty', 'node', 'src/cart.mjs', 'a + i.price * i.qty', 'a + i.price'),
  // in test files: a test's own blocks (35), the rest of the file's tests stay out
  M('py test: a total', 'py', 'tests/test_shop.py', '("pot", 1)]) == 7200', '("pot", 1)]) == 7300'),
  M('py test: a method of a class', 'py', 'tests/test_shop.py', 'assert total([]) == 0', 'assert total([]) == 1'),
  M('py test: a comment', 'py', 'tests/test_shop.py', '    assert lookup("cup") == 2400\n', '    # a cup is 2400\n    assert lookup("cup") == 2400\n'),
  M('rust test: a unit test', 'rust', 'src/lib.rs', 'assert_eq!(restock(5), 15);', 'assert_eq!(restock(5), 16);'),
  M('rust test: an integration test', 'rust', 'tests/stock.rs', 'assert_eq!(concurrent_take(4, 0, 0), 4);', 'assert_eq!(concurrent_take(4, 0, 0), 5);'),
  M('moonbit test: takes nothing', 'moonbit', 'src/stock_test.mbt', 'assert_eq(@src.concurrent_take(4, 0, 0), 4)', 'assert_eq(@src.concurrent_take(4, 0, 0), 5)'),
  M('ocaml test: takes nothing', 'ocaml', 'test/test_stock.ml', 'concurrent_take 4 0 0 = 4', 'concurrent_take 4 0 0 = 5'),
  M('go test: takes nothing', 'go', 'stock_test.go', 'ConcurrentTake(4, 0, 0); got != 4', 'ConcurrentTake(4, 0, 0); got != 5'),
  M('web test: the title', 'web', 'e2e/title.spec.ts', "toHaveTitle('Flaky menu')", "toHaveTitle('Flaky menus')"),
];
const SUITES = flags.suites ? flags.suites.split(',') : [...new Set(ALL.map((m) => m.suite))];
const MUTANTS = ALL.filter((m) => SUITES.includes(m.suite));
const suites = config.suites.filter((s) => SUITES.includes(s.name));
for (const m of MUTANTS) if (readFileSync(join(root, m.file), 'utf8').split(m.from).length !== 2) throw new Error(`${m.id}: "${m.from}" is not in ${m.file} once`);

function cli(args: string[]): { runDir: string; out: string } {
  const r = spawnSync(process.execPath, [join(root, 'bin/proctor.mjs'), 'run', '--config', configPath, '--quiet', '--no-learn', '--db', db, ...args], { cwd: root, encoding: 'utf8', timeout: 600_000 });
  const out = `${r.stdout}\n${r.stderr}`;
  const m = /trace: (.+)\/trace\.json/.exec(out);
  return { runDir: m ? m[1] : '', out };
}
const json = <T>(p: string): T | undefined => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : undefined);
function withMutant<T>(m: Mutant, f: () => T): T {
  const path = join(root, m.file);
  const orig = readFileSync(path, 'utf8');
  try {
    writeFileSync(path, orig.replace(m.from, m.to));
    return f();
  } finally {
    writeFileSync(path, orig);
  }
}

// 1. the map, from a full run
const backup = existsSync(mapFile) ? join(tmp, 'coverage-map.before.json') : undefined;
if (backup) copyFileSync(mapFile, backup);
const rows: Record<string, unknown>[] = [];
let map: CoverageMap;
let units: Map<string, string[]>;
const truths: { m: Mutant; sel: SuiteChoice[]; failing: Set<string> }[] = [];
try {
  const base = cli(['--only', SUITES.join(',')]);
  if (!base.runDir) throw new Error(`the recording run failed:\n${base.out}`);
  map = loadMap(mapFile);
  delete map.history;
  units = new Map(Object.entries(JSON.parse(readFileSync(join(state, 'units.json'), 'utf8')) as Record<string, Unit[]>).map(([s, us]) => [s, us.map((u) => u.path)]));
  const named = (suite: string, unit: string) => map.entries.some((e) => e.suite === suite && e.unit === unit && e.name.length > 0);
  /** the tests a run broke: failed every attempt, as map keys */
  const broken = (runDir: string) => {
    const out = new Set<string>();
    for (const v of json<{ suite: string; file?: string; name: string[]; verdict: string }[]>(join(runDir, 'verdicts.json')) ?? []) {
      if (v.verdict !== 'failed') continue;
      const unit = unitOfCase(v.file, units.get(v.suite) ?? []) ?? v.file ?? '?';
      out.add(testKey(v.suite, unit, named(v.suite, unit) ? v.name : []));
    }
    return out;
  };
  const picked = (sel: SuiteChoice[]) => new Set(sel.flatMap((c) => c.units.flatMap((u) => u.picks.map((p) => testKey(c.suite, u.unit, p.name)))));
  // 2. per mutant
  for (const m of MUTANTS) {
    const { sel, old, failing } = withMutant(m, () => {
      // only the mutant's suite: the others' picks are their tests that failed in the recording run
      const ours = (sel: SuiteChoice[]) => sel.filter((c) => c.suite === m.suite);
      const sel = ours(selectAffected(map, { root, suites, units }));
      const old = ours(selectAffected(map, { root, suites, units, unmeasured: false, unitBlocks: false }));
      let failing: Set<string> | undefined;
      for (let r = 0; r < REPS; r++) {
        const f = broken(cli(['--only', m.suite, '--no-record']).runDir);
        failing = failing ? new Set([...failing].filter((k) => f.has(k))) : f;
      }
      return { sel, old, failing: failing ?? new Set<string>() };
    });
    const [now, before] = [picked(sel), picked(old)];
    const missed = (p: Set<string>) => [...failing].filter((k) => !p.has(k));
    const ofSuite = map.entries.filter((e) => e.suite === m.suite).length;
    truths.push({ m, sel, failing });
    const show = (k: string) => k.split('\0').slice(1).join(' > ');
    const row = {
      mutant: m.id,
      suite: m.suite,
      tests: ofSuite,
      selected: now.size,
      selectedBefore: before.size,
      failing: [...failing].map(show),
      missed: missed(now).map(show),
      missedBefore: missed(before).map(show),
      reasons: sel.flatMap((c) => (c.whole ? [`${c.whole}`] : c.units.flatMap((u) => u.reasons.map((r) => `${u.unit}: ${r}`)))),
    };
    rows.push(row);
    console.error(`${m.id}: selected ${row.selected}/${ofSuite} (before the rules ${row.selectedBefore}), breaks ${failing.size}, missed ${row.missed.length} (before ${row.missedBefore.length})`);
  }
} finally {
  if (backup) copyFileSync(backup, mapFile);
}

// 3. offline: the order on one worker
const msOf = new Map(map!.entries.map((e) => [testKey(e.suite, e.unit, e.name), e.ms ?? 0]));
const picksOf = (sel: SuiteChoice[]) => sel.flatMap((c) => c.units.flatMap((u) => u.picks.map((p) => ({ key: testKey(c.suite, u.unit, p.name), kind: p.kind, touched: p.touched, ms: msOf.get(testKey(c.suite, u.unit, p.name)) ?? 0 }))));
type Policy = 'longest first' | 'shortest first' | RiskLevel | 'oracle';
const POLICIES: Policy[] = ['longest first', 'shortest first', 'kind', 'test', 'file', 'line', 'oracle'];
const learn = (others: typeof truths) => {
  const h = emptyHistory();
  for (const t of others)
    observe(
      h,
      observationsOf(
        t.sel,
        picksOf(t.sel).map((p) => {
          const [suite, unit, ...name] = p.key.split('\0');
          return { suite, unit, name, ok: !t.failing.has(p.key) };
        }),
      ),
    );
  return h;
};
function firstFailureShare(t: (typeof truths)[number], h: RiskHistory, policy: Policy): number {
  const ps = picksOf(t.sel);
  const total = ps.reduce((a, p) => a + p.ms, 0);
  // sub-ms tests (pytest's, Go's) keep their times: a clamp at 1ms would tie them, then the tie went longest first
  const t1 = (p: (typeof ps)[number]) => Math.max(1e-3, p.ms);
  const p = (x: (typeof ps)[number]) => (policy === 'oracle' ? (t.failing.has(x.key) ? 1 : 0) : riskOf(h, x.key, x.kind, x.touched, policy as RiskLevel));
  const order = policy === 'longest first' ? [...ps].sort((a, b) => b.ms - a.ms) : policy === 'shortest first' ? [...ps].sort((a, b) => a.ms - b.ms) : [...ps].sort((a, b) => p(b) / t1(b) - p(a) / t1(a) || a.ms - b.ms);
  let at = 0;
  for (const x of order) {
    at += x.ms;
    // no times (none recorded): no share
    if (t.failing.has(x.key)) return total ? at / total : NaN;
  }
  return NaN;
}
const contested = truths.filter((t) => t.failing.size && picksOf(t.sel).some((p) => !t.failing.has(p.key)));
const mean = (xs: number[]) => ((ys) => ys.reduce((a, x) => a + x, 0) / Math.max(1, ys.length))(xs.filter((x) => !Number.isNaN(x)));
const offline = POLICIES.map((policy) => {
  const per = Object.fromEntries(contested.map((t) => [t.m.id, firstFailureShare(t, learn(truths.filter((o) => o !== t)), policy)]));
  return { policy, loo: mean(Object.values(per)), perMutant: per };
});
rmSync(tmp, { recursive: true, force: true });

const date = new Date().toISOString().slice(0, 10);
const base = join(root, `results/affected-langs-${date}`);
const picks = truths.map((t) => ({ mutant: t.m.id, picks: picksOf(t.sel).map((p) => ({ ...p, key: p.key.split('\0') })), failing: [...t.failing].map((k) => k.split('\0')) }));
writeFileSync(`${base}.json`, JSON.stringify({ reps: REPS, rows, offline, picks }, null, 2));
const md = [
  `# Test selection and fail-first beyond JS, on fixtures/flaky (${date})`,
  '',
  `A full run of ${SUITES.join(', ')} recorded the map. Per mutant: the selection (with the rules for blocks no coverage measures and for a test file by its blocks, and before them), and the tests it breaks (failed every attempt in each of ${REPS} runs of its suite). Missed: a broken test the selection leaves out.`,
  '',
  '| mutant | selected | before the rules | breaks | missed | missed before |',
  '|---|---:|---:|---|---|---|',
  ...rows.map((r: any) => `| ${r.mutant} | ${r.selected}/${r.tests} | ${r.selectedBefore}/${r.tests} | ${r.failing.join('<br>') || '-'} | ${r.missed.join('<br>') || '-'} | ${r.missedBefore.join('<br>') || '-'} |`),
  '',
  `## Fail-first, offline (${contested.length} mutants whose selection runs a passing test beside a failing one)`,
  '',
  'The time until the first failing test ends, as a share of the selected tests\' time, on one worker, the history learned from the other mutants (leave-one-out). Lower is sooner.',
  '',
  `| policy | mean | ${contested.map((t) => t.m.id).join(' | ')} |`,
  `|---|---:|${contested.map(() => '---:').join('|')}|`,
  ...offline.map((o) => `| ${o.policy} | ${o.loo.toFixed(3)} | ${contested.map((t) => (Number.isNaN(o.perMutant[t.m.id]) ? "-" : o.perMutant[t.m.id].toFixed(2))).join(' | ')} |`),
  '',
  '## Why each was selected',
  '',
  ...rows.map((r: any) => `- ${r.mutant}: ${r.reasons.length ? r.reasons.join('; ') : 'nothing'}`),
].join('\n');
writeFileSync(`${base}.md`, `${md}\n`);
console.log(md);
