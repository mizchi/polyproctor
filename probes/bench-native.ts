// proctor against the runners themselves: the same tests (fixtures/bench, node fixtures/bench/gen.mjs)
// run by node --test and vitest directly, and by proctor (node src/cli.ts run --config proctor.bench.json).
// The variants of a scenario take turns, REPS rounds after WARMUP, and each run's wall time is
// from spawn to exit of the whole command.
//
//   node probes/bench-native.ts [--reps N] [--warmup N] [--only scenario,...] [--variants a,b] [--out FILE]
//
// Writes results/bench-native-<date>.{json,md} unless --out names another base.

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: flags } = parseArgs({
  options: { reps: { type: 'string', default: '10' }, warmup: { type: 'string', default: '2' }, only: { type: 'string' }, variants: { type: 'string' }, out: { type: 'string' } },
});
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const bench = join(root, 'fixtures/bench');
const vitest = join(root, 'node_modules/.bin/vitest');
const K = 3;

interface Variant {
  label: string;
  cwd: string;
  argv: string[];
  env?: Record<string, string>;
}
/** the test files, as proctor passes them */
const nodeFiles = () => Array.from({ length: 40 }, (_, i) => `tests/f${String(i + 1).padStart(2, '0')}.test.mjs`);
// proctor as TypeScript (node strips the types at every start) and from bin/proctor.mjs (dist/, built with oxc-transform)
const proctorTs = (suite: string, ...args: string[]): string[] => [process.execPath, join(root, 'src/cli.ts'), 'run', '--config', join(root, 'proctor.bench.json'), '--only', suite, '--quiet', ...args];
const proctor = (suite: string, ...args: string[]): string[] => [process.execPath, join(root, 'bin/proctor.mjs'), 'run', '--config', join(root, 'proctor.bench.json'), '--only', suite, '--quiet', ...args];
const PAR = ['--strategy', 'parallel', '--no-learn', '--no-record'];

const SCENARIOS: Record<string, Variant[]> = Object.fromEntries(
  ['tiny', 'work'].flatMap((set) => [
    [
      `node-${set}`,
      [
        { label: 'node --test', cwd: join(bench, `node-${set}`), argv: [process.execPath, '--test', `--test-concurrency=${K}`, ...nodeFiles()] },
        { label: 'node --test, proctor reporter', cwd: join(bench, `node-${set}`), argv: [process.execPath, '--test', `--test-reporter=${join(root, 'src/node-test-reporter.mjs')}`, `--test-concurrency=${K}`, ...nodeFiles()] },
        { label: `node --test, ${K + 1} workers`, cwd: join(bench, `node-${set}`), argv: [process.execPath, '--test', `--test-concurrency=${K + 1}`, ...nodeFiles()] },
        { label: 'proctor parallel (src/cli.ts)', cwd: root, argv: proctorTs(`node-${set}`, ...PAR) },
        { label: 'proctor parallel', cwd: root, argv: proctor(`node-${set}`, ...PAR) },
        { label: 'proctor optimized', cwd: root, argv: proctor(`node-${set}`) },
      ],
    ],
    [
      `vitest-${set}`,
      [
        { label: 'vitest run', cwd: join(bench, `vitest-${set}`), argv: [vitest, 'run', `--maxWorkers=${K}`] },
        { label: 'vitest run, json report', cwd: join(bench, `vitest-${set}`), argv: [vitest, 'run', `--maxWorkers=${K}`, '--reporter=json', '--outputFile=/tmp/proctor-bench-vitest.json'] },
        { label: `vitest run, ${K + 1} workers`, cwd: join(bench, `vitest-${set}`), argv: [vitest, 'run', `--maxWorkers=${K + 1}`] },
        { label: 'proctor parallel (src/cli.ts)', cwd: root, argv: proctorTs(`vitest-${set}`, ...PAR) },
        { label: 'proctor parallel', cwd: root, argv: proctor(`vitest-${set}`, ...PAR) },
        { label: 'proctor optimized', cwd: root, argv: proctor(`vitest-${set}`) },
      ],
    ],
  ]),
);

const only = flags.only?.split(',');
const pick = flags.variants?.split(',');
const REPS = Number(flags.reps);
const WARMUP = Number(flags.warmup);

function runOnce(v: Variant): number {
  const t0 = performance.now();
  const r = spawnSync(v.argv[0], v.argv.slice(1), { cwd: v.cwd, env: { ...process.env, ...v.env }, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', timeout: 300_000 });
  const ms = performance.now() - t0;
  if (r.status !== 0) throw new Error(`${v.label} (${v.argv.join(' ')}) exited ${r.status}\n${r.stderr?.slice(-2000)}`);
  return ms;
}
const q = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * p;
  return s[Math.floor(i)] + (s[Math.ceil(i)] - s[Math.floor(i)]) * (i - Math.floor(i));
};

const results: { scenario: string; label: string; ms: number[]; median: number; p25: number; p75: number }[] = [];
for (const [name, variants0] of Object.entries(SCENARIOS)) {
  if (only && !only.includes(name)) continue;
  const variants = variants0.filter((v) => !pick || pick.some((p) => v.label === p));
  const ms = new Map(variants.map((v) => [v.label, [] as number[]]));
  for (let r = 0; r < WARMUP + REPS; r++)
    for (const v of r % 2 ? [...variants].reverse() : variants) {
      const t = runOnce(v);
      if (r >= WARMUP) ms.get(v.label)!.push(t);
    }
  for (const v of variants) {
    const xs = ms.get(v.label)!;
    results.push({ scenario: name, label: v.label, ms: xs, median: q(xs, 0.5), p25: q(xs, 0.25), p75: q(xs, 0.75) });
  }
  const base = results.find((x) => x.scenario === name)!;
  for (const x of results.filter((y) => y.scenario === name))
    console.error(`${name.padEnd(12)} ${x.label.padEnd(28)} ${x.median.toFixed(0).padStart(6)}ms [${x.p25.toFixed(0)}, ${x.p75.toFixed(0)}]  ${x === base ? '' : `${x.median - base.median >= 0 ? '+' : ''}${(x.median - base.median).toFixed(0)}ms (${((x.median / base.median - 1) * 100).toFixed(0)}%)`}`);
}

const date = new Date().toISOString().slice(0, 10);
const out = flags.out ?? join(root, `results/bench-native-${date}`);
writeFileSync(`${out}.json`, JSON.stringify({ reps: REPS, warmup: WARMUP, workers: K, results }, null, 2));
const md = [
  `# proctor against node --test and vitest run (${date})`,
  '',
  `fixtures/bench: 40 files of 10 tests (tiny: empty tests; work: each test spins 400k iterations). ${K} workers unless the label says otherwise; proctor optimized plans for the machine's 4 cores. proctor parallel runs the same command as the runner row (one batch of ${K} workers); (src/cli.ts) is proctor started as TypeScript, the others start from bin/proctor.mjs. Median of ${REPS} runs [p25, p75] after ${WARMUP} warm-up rounds, variants taking turns. Wall time of the whole command.`,
  '',
  '| scenario | variant | median | [p25, p75] | vs the runner |',
  '|---|---|---:|---|---:|',
  ...results.map((x) => {
    const base = results.find((y) => y.scenario === x.scenario)!;
    return `| ${x.scenario} | ${x.label} | ${x.median.toFixed(0)}ms | [${x.p25.toFixed(0)}, ${x.p75.toFixed(0)}] | ${x === base ? '-' : `${x.median - base.median >= 0 ? '+' : ''}${(x.median - base.median).toFixed(0)}ms (${((x.median / base.median - 1) * 100).toFixed(0)}%)`} |`;
  }),
].join('\n');
writeFileSync(`${out}.md`, md + '\n');
console.log(md);
