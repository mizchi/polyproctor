// pts on the bookshop (fixtures/realworld: Rust, Go, TypeScript, Python, Playwright), against its CI
// as a team would write it without an orchestrator (fixtures/realworld/scripts/ci.mjs): every
// component's own test command one after another, or all at once. The variants take turns, REPS
// rounds after WARMUP rounds (which warm the build caches and teach pts the times); each run's wall
// time is from spawn to exit of the whole command.
//
//   native-seq     ci.mjs                    cargo test; go test; node --test; pytest; stack + playwright
//   native-par     ci.mjs --parallel         all five at once
//   pts-par        pts, strategy parallel, without coverage (pts.realworld.json less its coverage)
//   pts-opt        pts, strategy optimized (learned), without coverage
//   pts-opt-cov    pts, optimized, with coverage per test (what --affected needs), recording the map
//
//   node probes/realworld-bench.ts [--reps 5] [--warmup 1] [--variants a,b] [--tag x]
//
// Writes results/realworld-bench-<date>[-tag].{json,md}.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: flags } = parseArgs({ options: { reps: { type: 'string', default: '5' }, warmup: { type: 'string', default: '1' }, variants: { type: 'string' }, tag: { type: 'string' } } });
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const date = new Date().toISOString().slice(0, 10);

/** the config less its coverage: no coverage spec, no coverage argument or environment */
export function withoutCoverage(config: { suites: { coverage?: unknown; command?: { run: string[]; env?: Record<string, string> } }[] }) {
  return {
    ...config,
    suites: config.suites.map((x) => ({
      ...Object.fromEntries(Object.entries(x).filter(([k]) => k !== 'coverage')),
      ...(x.command
        ? {
            command: {
              ...x.command,
              run: x.command.run.filter((a) => !a.startsWith('--coverage=')),
              ...(x.command.env ? { env: Object.fromEntries(Object.entries(x.command.env).filter(([k]) => !k.startsWith('PTS_COVERAGE'))) } : {}),
            },
          }
        : {}),
    })),
  };
}

const config = join(root, 'pts.realworld.json');
const nocov = join(root, '.pts', 'pts.realworld-nocov.json');
mkdirSync(join(root, '.pts'), { recursive: true });
writeFileSync(nocov, JSON.stringify(withoutCoverage(JSON.parse(readFileSync(config, 'utf8'))), null, 2));

const ci = join(root, 'fixtures/realworld/scripts/ci.mjs');
const pts = (cfg: string, ...args: string[]) => [process.execPath, join(root, 'bin/pts.mjs'), 'run', '--config', cfg, '--quiet', ...args];
const VARIANTS: Record<string, string[]> = {
  'native-seq': [process.execPath, ci],
  'native-par': [process.execPath, ci, '--parallel'],
  'pts-par': pts(nocov, '--strategy', 'parallel', '--no-learn', '--no-record', '--no-quarantine'),
  'pts-opt': pts(nocov, '--strategy', 'optimized', '--no-record', '--no-quarantine'),
  'pts-opt-cov': pts(config, '--strategy', 'optimized', '--no-quarantine'),
};
const names = flags.variants ? flags.variants.split(',') : Object.keys(VARIANTS);
for (const n of names) if (!VARIANTS[n]) throw new Error(`no variant ${n} (${Object.keys(VARIANTS).join(', ')})`);

interface Run {
  variant: string;
  round: number;
  warmup: boolean;
  ms: number;
  code: number | null;
  steps?: Record<string, { ok: boolean; ms: number }>;
  tail?: string;
}
const runs: Run[] = [];
const WARMUP = Number(flags.warmup);
const REPS = Number(flags.reps);
for (let round = 0; round < WARMUP + REPS; round++) {
  for (const variant of names) {
    const [cmd, ...args] = VARIANTS[variant];
    const t0 = performance.now();
    const p = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', timeout: 900_000, maxBuffer: 64 << 20 });
    const ms = performance.now() - t0;
    const last = p.stdout.trim().split('\n').at(-1) ?? '';
    const steps = variant.startsWith('native') && last.startsWith('{') ? (JSON.parse(last) as { steps: Run['steps'] }).steps : undefined;
    const r: Run = { variant, round, warmup: round < WARMUP, ms, code: p.status, ...(steps ? { steps } : {}), ...(p.status !== 0 ? { tail: `${p.stdout}\n${p.stderr}`.split('\n').slice(-25).join('\n') } : {}) };
    runs.push(r);
    console.error(`round ${round}${r.warmup ? ' (warmup)' : ''} ${variant}: ${(ms / 1000).toFixed(1)}s exit ${p.status}`);
  }
}

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return { median: s[Math.floor((s.length - 1) / 2)] ?? 0, min: s[0] ?? 0, max: s.at(-1) ?? 0, n: s.length };
};
const measured = runs.filter((r) => !r.warmup);
const summary = Object.fromEntries(names.map((v) => [v, { ...stats(measured.filter((r) => r.variant === v).map((r) => r.ms)), failed: measured.filter((r) => r.variant === v && r.code !== 0).length }]));
const stepNames = ['pricing', 'shipping', 'api', 'analytics', 'e2e'];
const stepStats = Object.fromEntries(
  names.filter((v) => v.startsWith('native')).map((v) => [v, Object.fromEntries(stepNames.map((s) => [s, stats(measured.filter((r) => r.variant === v && r.steps?.[s]).map((r) => r.steps![s].ms)).median]))]),
);
const base = `results/realworld-bench-${date}${flags.tag ? `-${flags.tag}` : ''}`;
writeFileSync(join(root, `${base}.json`), `${JSON.stringify({ date, reps: REPS, warmup: WARMUP, summary, stepStats, runs }, null, 2)}\n`);
const s = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const md = [
  `# pts on the bookshop (${date})`,
  '',
  `fixtures/realworld (Rust, Go, TypeScript, Python, Playwright), ${REPS} rounds after ${WARMUP} warmup, the variants in turn; wall time of the whole command.`,
  '',
  '| variant | median | min | max | failed runs |',
  '|---|---:|---:|---:|---:|',
  ...names.map((v) => `| ${v} | ${s(summary[v].median)} | ${s(summary[v].min)} | ${s(summary[v].max)} | ${summary[v].failed} |`),
  '',
  '| native step (median) | ' + stepNames.join(' | ') + ' |',
  '|---|' + stepNames.map(() => '---:').join('|') + '|',
  ...Object.entries(stepStats).map(([v, st]) => `| ${v} | ${stepNames.map((n) => s(st[n])).join(' | ')} |`),
  '',
];
writeFileSync(join(root, `${base}.md`), md.join('\n'));
console.log(md.join('\n'));
