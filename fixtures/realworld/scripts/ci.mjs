#!/usr/bin/env node
// The bookshop's CI as a team would write it without an orchestrator: each component's own test
// command, one after another (as `a && b && c`), or all at once with --parallel (as `make -j`). The
// end-to-end tests start the stack first (scripts/stack.mjs) and stop it after. Prints each step's
// time and the total; exits 1 when a step failed.
//
//   node scripts/ci.mjs [--parallel] [--only pricing,shipping,api,analytics,e2e] [--workers N]

import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: a } = parseArgs({ options: { parallel: { type: 'boolean', default: false }, only: { type: 'string' }, workers: { type: 'string', default: '2' } } });
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const playwright = join(root, '..', '..', 'node_modules', '.bin', 'playwright');

const STEPS = {
  pricing: { cwd: 'pricing', cmd: ['cargo', 'test', '--quiet'] },
  shipping: { cwd: 'shipping', cmd: ['go', 'test', '-count=1', './...'] },
  api: { cwd: 'api', cmd: [process.execPath, '--test', 'tests/**/*.test.ts'] },
  analytics: { cwd: 'analytics', cmd: ['python3', '-m', 'pytest', '-q', '-p', 'no:cacheprovider'], env: { PYTHONPATH: 'src' } },
  e2e: { cwd: '.', cmd: [playwright, 'test', `--workers=${a.workers}`], stack: true },
};

function run(name, cmd, cwd, env) {
  const t0 = performance.now();
  return new Promise((resolve) => {
    const p = spawn(cmd[0], cmd.slice(1), { cwd: join(root, cwd), env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => resolve({ name, code, ms: performance.now() - t0, out }));
  });
}

async function step(name) {
  const s = STEPS[name];
  if (!s.stack) return run(name, s.cmd, s.cwd, s.env);
  // the stack for the end-to-end tests: up, the tests, down
  const t0 = performance.now();
  const stack = spawn(process.execPath, [join(root, 'scripts', 'stack.mjs')], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  stack.stderr.on('data', (d) => (log += d));
  const url = await new Promise((resolve) => {
    let out = '';
    stack.stdout.on('data', (d) => {
      out += d;
      const m = /stack ready at (\S+)/.exec(out);
      if (m) resolve(m[1]);
    });
    stack.on('exit', () => resolve(undefined));
  });
  if (!url) return { name, code: 1, ms: performance.now() - t0, out: log };
  const r = await run(name, s.cmd, s.cwd, { PROCTOR_BASE_URL: url });
  stack.kill('SIGTERM');
  await new Promise((r) => stack.on('exit', r));
  return { ...r, ms: performance.now() - t0 };
}

const names = a.only ? a.only.split(',') : Object.keys(STEPS);
const t0 = performance.now();
const results = [];
if (a.parallel) results.push(...(await Promise.all(names.map(step))));
else for (const n of names) results.push(await step(n));
const total = performance.now() - t0;
for (const r of results) {
  console.log(`${r.code === 0 ? 'ok  ' : 'FAIL'} ${r.name.padEnd(10)} ${(r.ms / 1000).toFixed(2)}s`);
  if (r.code !== 0) console.log(r.out.split('\n').slice(-30).join('\n'));
}
console.log(`total ${(total / 1000).toFixed(2)}s (${a.parallel ? 'parallel' : 'sequential'})`);
console.log(JSON.stringify({ mode: a.parallel ? 'parallel' : 'sequential', totalMs: Math.round(total), steps: Object.fromEntries(results.map((r) => [r.name, { ok: r.code === 0, ms: Math.round(r.ms) }])) }));
process.exit(results.every((r) => r.code === 0) ? 0 : 1);
