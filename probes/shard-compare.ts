// Shards split three ways, run for real: an equal count of units per suite (Playwright's --shard),
// LPT on learned work, and that refined on the shards' lower bounds (proctor's default). Each shard runs
// alone on this machine, one after the other, as if on its own machine; the sharded run takes as
// long as its slowest shard. First --learn full runs that learn (the splits need learned times: on
// the priors alone every unit of a suite costs the same); then no learning and no recording, so
// every rep splits the same way.
//
// A shard's wall is the whole ppr process (its start, the plan, the run). The plans are of the run
// alone, so each shard also records the run's own clock (result.json's wallMs) and the estimate the
// shard's run planned; the error of the plan is the run's clock against it (§72).
//
//   node probes/shard-compare.ts [--config proctor.generic.json] [--n 2,3,4] [--reps 3] [--learn 3] [--state DIR] [--label L]
//     writes results/shard-compare-<date>[-L].{json,md}; --state: the state to learn in and plan from
//     (default: the config's own under .proctor)

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: a } = parseArgs({
  options: { config: { type: 'string', default: 'proctor.generic.json' }, n: { type: 'string', default: '2,3,4' }, reps: { type: 'string', default: '3' }, learn: { type: 'string', default: '3' }, state: { type: 'string' }, label: { type: 'string' } },
});
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const config = join(root, a.config!);
const NS = a.n!.split(',').map(Number);
const REPS = Number(a.reps);
const BY = ['count', 'work', 'bound'] as const;
const date = new Date().toISOString().slice(0, 10);
const proctor = (args: string[]) => spawnSync(process.execPath, [join(root, 'bin/ppr.mjs'), ...args, '--config', config, ...(a.state ? ['--state', a.state] : [])], { cwd: root, encoding: 'utf8', timeout: 600_000 });

for (let k = 1; k <= Number(a.learn); k++) {
  const t0 = performance.now();
  const p = proctor(['run', '--no-record', '--quiet']);
  console.error(`learn ${k}: ${((performance.now() - t0) / 1000).toFixed(2)}s exit ${p.status}`);
}

// the plans: per n and split, each shard's planned makespan (from `ppr shards`)
const planned: Record<string, number[]> = {};
for (const n of NS) {
  const out = proctor(['shards', String(n)]).stdout;
  for (const line of out.split('\n')) {
    const m = /^\| (\d+)\/\d+ \| (.*) \|$/.exec(line);
    if (!m) continue;
    const cells = m[2].split(' | ');
    BY.forEach((by, j) => ((planned[`${n}/${by}`] ??= [])[Number(m[1]) - 1] = Number.parseFloat(cells[j * 4 + 3]) * 1000));
  }
}

const rows: { n: number; by: string; rep: number; shard: number; wallMs: number; runMs?: number; estMs?: number; code: number | null; digest?: string }[] = [];
// the run's own clock, from the result the run wrote next to the trace it names
const runOf = (stdout: string): { runMs?: number; estMs?: number } => {
  const trace = /^trace: (.*)$/m.exec(stdout)?.[1];
  const res = trace && join(dirname(trace), 'result.json');
  const plan = trace && join(dirname(trace), 'plan.json');
  return {
    ...(res && existsSync(res) ? { runMs: Math.round(JSON.parse(readFileSync(res, 'utf8')).wallMs) } : {}),
    ...(plan && existsSync(plan) ? { estMs: Math.round(JSON.parse(readFileSync(plan, 'utf8')).estMakespanMs) } : {}),
  };
};
for (let rep = 1; rep <= REPS; rep++)
  for (const n of NS)
    for (const by of BY)
      for (let i = 1; i <= n; i++) {
        const t0 = performance.now();
        const p = proctor(['run', '--shard', `${i}/${n}`, '--shard-by', by, '--no-learn', '--no-record', '--quiet']);
        const wallMs = Math.round(performance.now() - t0);
        const digest = /of split ([0-9a-f]+)/.exec(p.stderr)?.[1];
        const run = runOf(p.stdout);
        rows.push({ n, by, rep, shard: i, wallMs, ...run, code: p.status, ...(digest ? { digest } : {}) });
        console.error(`rep ${rep} n=${n} ${by.padEnd(5)} shard ${i}/${n} ${(wallMs / 1000).toFixed(2)}s (run ${((run.runMs ?? NaN) / 1000).toFixed(2)}s, est ${((run.estMs ?? NaN) / 1000).toFixed(2)}s) exit ${p.status} ${digest ?? ''}`);
      }

const median = (xs: number[]) => {
  const s = [...xs].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const summary = NS.flatMap((n) =>
  BY.map((by) => {
    const rs = rows.filter((r) => r.n === n && r.by === by);
    const makespans = Array.from({ length: REPS }, (_, k) => Math.max(...rs.filter((r) => r.rep === k + 1).map((r) => r.wallMs)));
    const perShard = Array.from({ length: n }, (_, i) => median(rs.filter((r) => r.shard === i + 1).map((r) => r.wallMs)));
    const runs = Array.from({ length: REPS }, (_, k) => Math.max(...rs.filter((r) => r.rep === k + 1).map((r) => r.runMs ?? NaN)));
    const perShardRun = Array.from({ length: n }, (_, i) => median(rs.filter((r) => r.shard === i + 1).map((r) => r.runMs ?? NaN)));
    const perShardEst = Array.from({ length: n }, (_, i) => median(rs.filter((r) => r.shard === i + 1).map((r) => r.estMs ?? NaN)));
    const p = planned[`${n}/${by}`] ?? [];
    return {
      n, by, makespanMs: median(makespans), makespans, perShardMs: perShard, runMs: median(runs), perShardRunMs: perShardRun, perShardEstMs: perShardEst,
      plannedMaxMs: Math.max(...p), plannedMs: p, digests: [...new Set(rs.map((r) => r.digest))],
    };
  }),
);
const json = join(root, `results/shard-compare-${date}${a.label ? `-${a.label}` : ''}.json`);
writeFileSync(json, JSON.stringify({ date, config: basename(config), reps: REPS, summary, rows }, null, 2) + '\n');
const s = (ms: number) => `${(ms / 1000).toFixed(2)}s`;
const md = [
  `# shard-compare ${date} (${basename(config)}, ${REPS} reps)`,
  '',
  'The sharded run takes as long as its slowest shard (median over reps). Each shard alone on this machine.',
  'Wall: the whole ppr process. Run: the run\'s own clock (what the plans estimate). Error: the slowest planned shard over the slowest run, less 1.',
  '',
  '| n | split | sharded wall | sharded run | planned slowest | error | per shard run (median) | per shard estimate | digest |',
  '|---:|---|---:|---:|---:|---:|---|---|---|',
  ...summary.map((x) => `| ${x.n} | ${x.by} | ${s(x.makespanMs)} | ${s(x.runMs)} | ${s(x.plannedMaxMs)} | ${(((x.plannedMaxMs / x.runMs) - 1) * 100).toFixed(0)}% | ${x.perShardRunMs.map(s).join(', ')} | ${x.perShardEstMs.map(s).join(', ')} | ${x.digests.join(', ')} |`),
];
writeFileSync(json.replace(/\.json$/, '.md'), md.join('\n') + '\n');
console.log(md.join('\n'));
