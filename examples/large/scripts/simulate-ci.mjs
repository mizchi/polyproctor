#!/usr/bin/env node
// The CI of ci/test.yml on this machine: each "machine" of a sharded run is a copy of the state in
// .ci/<run>/m<i>/, run one after another (each with all the cores, as a machine of its own would have).
//
//   node scripts/simulate-ci.mjs [--machines N] [--ppr PATH]
//
// Three CI runs, as the workflow would do them:
//   main #1   every test, sharded with no history yet (priors), then the states merged into .proctor/
//   main #2   every test again, split by what #1 learned
//   PR #3     a change to one package: only the tests it reaches (--affected), sharded the same way;
//             verdicts merged, the state left as it was (a pull request does not write main's state)
// It prints each machine's time: a sharded run takes as long as its slowest machine.

import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { machines: { type: 'string', default: '3' }, ppr: { type: 'string' } } });
const N = Number(values.machines);
const root = resolve(new URL('..', import.meta.url).pathname);
// npx ppr in a project that installed it; this repository's own CLI here
const ppr = values.ppr ?? resolve(root, '../../bin/ppr.mjs');
const base = join(root, '.proctor');
const ci = join(root, '.ci');

function sh(args, env = {}) {
  const r = spawnSync(process.execPath, [ppr, ...args], { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

if (!existsSync(join(root, 'packages'))) execFileSync(process.execPath, [join(root, 'gen.mjs')], { stdio: 'inherit' });
rmSync(base, { recursive: true, force: true });
rmSync(ci, { recursive: true, force: true });

const rows = [];
function ciRun(name, number, extra) {
  console.log(`\n== ${name}`);
  const dirs = [];
  for (let i = 1; i <= N; i++) {
    // the machine restores the state the run's plan job pinned (the runs not cached)
    const m = join(ci, `run${number}`, `m${i}`);
    mkdirSync(m, { recursive: true });
    if (existsSync(base)) cpSync(base, m, { recursive: true, filter: (src) => !src.includes(`${base}/runs`) });
    const r = sh(['run', '--state', m, '--shard', `${i}/${N}`, '--watch-lane', 'auto', '--watch-period', '90d', ...extra], { GITHUB_RUN_NUMBER: String(number) });
    const actual = r.out.match(/actual ([\d.]+)s \(estimated ([\d.]+)s\)/);
    const shard = r.out.match(/shard \d+\/\d+ of split (\w+): ([^\n]*)/);
    const line = `  machine ${i}/${N}: ${actual ? `${actual[1]}s (planned ${actual[2]}s)` : r.out.includes('nothing to run') ? 'nothing to run' : '?'}, exit ${r.code}${shard ? `, split ${shard[1]}: ${shard[2]}` : ''}`;
    console.log(line);
    rows.push({ run: name, machine: i, s: actual ? Number(actual[1]) : 0, planned: actual ? Number(actual[2]) : 0, split: shard?.[1], units: shard?.[2] });
    dirs.push(m);
  }
  // the merge job: one verdict over the machines' runs, and the exit code that gates the change
  const runs = dirs.flatMap((d) => (existsSync(join(d, 'runs')) ? readdirSync(join(d, 'runs')).map((x) => join(d, 'runs', x)) : []));
  if (runs.length) {
    const m = sh(['merge', ...runs, '--reporter', `junit=${join(ci, `run${number}`, 'junit.xml')}`]);
    console.log(`  ${m.out.trim().split('\n').pop()} (exit ${m.code})`);
  }
  return dirs;
}

const r1 = ciRun('main #1: every test, no history yet', 1, []);
console.log(`  ${sh(['state', 'merge', ...r1]).out.trim()}`);
console.log(`\n${sh(['shards', String(N)]).out.trim()}`);

const r2 = ciRun('main #2: every test, split by what #1 learned', 2, []);
console.log(`  ${sh(['state', 'merge', ...r2]).out.trim()}`);

// a pull request that changes how pricing computes its value
const file = join(root, 'packages/pricing/src/index.ts');
const before = readFileSync(file, 'utf8');
writeFileSync(file, before.replace(/x \* (\d+)\)/, (_, k) => `x * ${Number(k) + 1})`));
try {
  console.log(`\n${sh(['affected']).out.trim().split('\n').slice(-1)[0]}`);
  ciRun('PR #3: a change to packages/pricing, --affected', 3, ['--affected']);
} finally {
  writeFileSync(file, before);
}

console.log('\n| CI run | machine | time | planned |\n|---|---:|---:|---:|');
for (const r of rows) console.log(`| ${r.run.split(':')[0]} | ${r.machine}/${N} | ${r.s.toFixed(1)}s | ${r.planned.toFixed(1)}s |`);
for (const name of [...new Set(rows.map((r) => r.run))]) {
  const rs = rows.filter((r) => r.run === name);
  console.log(`${name.split(':')[0]}: slowest machine ${Math.max(...rs.map((r) => r.s)).toFixed(1)}s, total ${rs.reduce((a, r) => a + r.s, 0).toFixed(1)}s of machine time`);
}
