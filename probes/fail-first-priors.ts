// Do other prior weights at the risk model's levels (src/risk.ts) find the first failure sooner?
// Offline, on the picks two earlier probes saved: results/fail-first-mutants-<date>.json (fixtures/
// shop: node:test and Playwright) and results/affected-langs-<date>.json (fixtures/flaky: py, rust,
// MoonBit, OCaml, Go, web, node). Per mutant, its selected tests with their reason, the changed
// lines they ran and their times, and the tests it fails.
//
// Per setting of the weights A at the test, file and line levels (Infinity: the level left out, its
// prior stands), and per mutant whose selection runs a passing test beside a failing one: the
// selected tests on one worker by p/t (as the probes order them), and the time until the first
// failing test ends, as a share of all of them. The history: from every other mutant
// (leave-one-out), and from the mutants before it in a random order (stream, mean over 200
// orders). One more setting fits the weights to each history (empirical Bayes: at each level, the
// weight under which its keys' tallies are likeliest, given the level above).
//
//   node probes/fail-first-priors.ts [--shop FILE] [--langs FILE]   writes results/fail-first-priors-<date>.{json,md}

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Observation, RiskHistory, RiskKind, RiskWeights, Tally, Touch } from '../src/risk.ts';
import { A, emptyHistory, observe, PRIOR, riskOf } from '../src/risk.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { values: flags } = parseArgs({
  options: {
    shop: { type: 'string', default: join(root, 'results/fail-first-mutants-2026-12-11.json') },
    langs: { type: 'string', default: join(root, 'results/affected-langs-2026-12-11.json') },
  },
});

interface Pick {
  key: string;
  kind: RiskKind;
  touched: Touch[];
  ms: number;
}
interface Mutant {
  id: string;
  picks: Pick[];
  failing: Set<string>;
}
const load = (f: string): Mutant[] =>
  (JSON.parse(readFileSync(f, 'utf8')) as { picks: { mutant: string; picks: (Omit<Pick, 'key'> & { key: string[] })[]; failing: string[][] }[] }).picks.map((m) => ({
    id: m.mutant,
    picks: m.picks.map((p) => ({ ...p, key: p.key.join('\0') })),
    failing: new Set(m.failing.map((k) => k.join('\0'))),
  }));

const learn = (ms: Mutant[]): RiskHistory => {
  const h = emptyHistory();
  for (const m of ms) observe(h, m.picks.map((p): Observation => ({ test: p.key, kind: p.kind, touched: p.touched, failed: m.failing.has(p.key) })));
  return h;
};

// ---- empirical Bayes -----------------------------------------------------------------------------

const G = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
/** log Γ (Lanczos) */
function lgamma(z: number): number {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  const x = G.reduce((a, g, i) => a + g / (z + i), 0.99999999999980993);
  const t = z + 6.5;
  return 0.5 * Math.log(2 * Math.PI) + (z - 0.5) * Math.log(t) - t + Math.log(x);
}
const lbeta = (a: number, b: number) => lgamma(a) + lgamma(b) - lgamma(a + b);
/** a tally's log marginal likelihood under Beta(a p, a (1 - p)); Infinity: binomial at p */
function lml(t: Tally, p: number, a: number): number {
  const q = Math.min(Math.max(p, 1e-6), 1 - 1e-6);
  if (a === Infinity) return t.f * Math.log(q) + (t.n - t.f) * Math.log(1 - q);
  return lbeta(t.f + a * q, t.n - t.f + a * (1 - q)) - lbeta(a * q, a * (1 - q));
}
const WEIGHTS = [0.5, 1, 2, 5, 10, 20, 50, Infinity];
const likeliest = (score: (a: number) => number) => WEIGHTS.reduce((b, a) => (score(a) > score(b) ? a : b), WEIGHTS[0]);
const sm = (t: Tally | undefined, prior: number, a: number) => (a === Infinity ? prior : ((t?.f ?? 0) + a * prior) / ((t?.n ?? 0) + a));

/** the weights under which each level's tallies are likeliest, level by level (keys as src/risk.ts makes them) */
function fitWeights(h: RiskHistory): Required<RiskWeights> {
  const pk = sm(h.kinds.line, PRIOR.line, A);
  const test = likeliest((a) => Object.values(h.tests).reduce((s, t) => s + lml(t, pk, a), 0));
  const pt = (k: string) => sm(h.tests[k], pk, test);
  // files: `${file}\0\0${test}`; lines: `${file}\0${text}\0${test}`
  const files = Object.entries(h.files).map(([k, t]) => ({ file: k.slice(0, k.indexOf('\0\0')), test: k.slice(k.indexOf('\0\0') + 2), t }));
  const file = likeliest((a) => files.reduce((s, x) => s + lml(x.t, pt(x.test), a), 0));
  const lines = Object.entries(h.lines).map(([k, t]) => {
    const i = k.indexOf('\0');
    const j = k.indexOf('\0', i + 1);
    return { file: k.slice(0, i), test: k.slice(j + 1), t };
  });
  const line = likeliest((a) => lines.reduce((s, x) => s + lml(x.t, sm(h.files[`${x.file}\0\0${x.test}`], pt(x.test), file), a), 0));
  return { test, file, line };
}

// ---- the order on one worker ---------------------------------------------------------------------

type Setting = { name: string; w: RiskWeights | 'fit' | 'shortest' };
const SETTINGS: Setting[] = [
  { name: 'shortest first', w: 'shortest' },
  { name: 'A = 2 at every level (as now)', w: {} },
  { name: 'test and file A = 10', w: { test: 10, file: 10 } },
  { name: 'test and file A = 50', w: { test: 50, file: 50 } },
  { name: 'no test, no file level', w: { test: Infinity, file: Infinity } },
  { name: 'no test level', w: { test: Infinity } },
  { name: 'no file level', w: { file: Infinity } },
  { name: 'fitted to the history (empirical Bayes)', w: 'fit' },
];

function share(m: Mutant, p: (x: Pick) => number, suite?: string): number {
  const ps = m.picks.filter((x) => !suite || x.key.startsWith(`${suite}\0`));
  const total = ps.reduce((a, x) => a + x.ms, 0);
  const t1 = (x: Pick) => Math.max(1e-3, x.ms);
  let at = 0;
  for (const x of [...ps].sort((a, b) => p(b) / t1(b) - p(a) / t1(a) || a.ms - b.ms)) {
    at += x.ms;
    if (m.failing.has(x.key)) return total ? at / total : NaN;
  }
  return NaN;
}
const mean = (xs: number[]) => ((ys) => ys.reduce((a, x) => a + x, 0) / Math.max(1, ys.length))(xs.filter((x) => !Number.isNaN(x)));

function evaluate(ms: Mutant[], s: Setting, suite?: string) {
  const mine = (k: string) => !suite || k.startsWith(`${suite}\0`);
  const contested = ms.filter((m) => [...m.failing].some(mine) && m.picks.some((p) => mine(p.key) && !m.failing.has(p.key)));
  const order = (m: Mutant, h: RiskHistory) => {
    if (s.w === 'shortest') return share(m, () => 1, suite);
    const w = s.w === 'fit' ? fitWeights(h) : s.w;
    return share(m, (x) => riskOf(h, x.key, x.kind, x.touched, 'line', w), suite);
  };
  const loo = mean(contested.map((m) => order(m, learn(ms.filter((o) => o !== m)))));
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const stream: number[] = [];
  for (let r = 0; r < 200; r++) {
    const o = [...ms];
    for (let i = o.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [o[i], o[j]] = [o[j], o[i]];
    }
    o.forEach((m, i) => contested.includes(m) && stream.push(order(m, learn(o.slice(0, i)))));
  }
  return { mutants: contested.length, loo, stream: mean(stream) };
}

const shop = load(flags.shop!);
const langs = load(flags.langs!);
const rows = SETTINGS.map((s) => ({ setting: s.name, shop: evaluate(shop, s), shopE2e: evaluate(shop, s, 'shop-e2e'), langs: evaluate(langs, s) }));
const fitted = { shop: fitWeights(learn(shop)), langs: fitWeights(learn(langs)) };

const date = new Date().toISOString().slice(0, 10);
const base = join(root, `results/fail-first-priors-${date}`);
writeFileSync(`${base}.json`, JSON.stringify({ shop: flags.shop, langs: flags.langs, rows, fitted }, (_, v) => (v === Infinity ? 'Infinity' : v), 2));
const f = (x: number) => x.toFixed(3);
const md = [
  `# Prior weights of the risk model, offline (${date})`,
  '',
  `The time until the first failing test ends, as a share of the selected tests' time, on one worker by p/t; mean over the mutants whose selection runs a passing test beside a failing one (their number in brackets). Leave-one-out / stream (200 random orders). Data: ${flags.shop!.replace(`${root}/`, '')}, ${flags.langs!.replace(`${root}/`, '')}.`,
  '',
  `| setting | shop, all (${rows[0].shop.mutants}) | shop, e2e alone (${rows[0].shopE2e.mutants}) | languages (${rows[0].langs.mutants}) |`,
  '|---|---:|---:|---:|',
  ...rows.map((r) => `| ${r.setting} | ${f(r.shop.loo)} / ${f(r.shop.stream)} | ${f(r.shopE2e.loo)} / ${f(r.shopE2e.stream)} | ${f(r.langs.loo)} / ${f(r.langs.stream)} |`),
  '',
  `Weights fitted to the whole history: shop test ${fitted.shop.test}, file ${fitted.shop.file}, line ${fitted.shop.line}; languages test ${fitted.langs.test}, file ${fitted.langs.file}, line ${fitted.langs.line}.`,
];
writeFileSync(`${base}.md`, md.join('\n') + '\n');
console.log(md.join('\n'));
