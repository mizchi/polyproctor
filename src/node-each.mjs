#!/usr/bin/env node
// node --test, a process per test, for the command adapter with coverage per test (pts.flaky.json):
//
//   node src/node-each.mjs [--concurrency K] [--coverage DIR] [--grep RE] -- FILE...
//
// Run in the package's root. A unit is a test file. Its tests come from its source: the titles of
// its test calls (src/blocks.ts), each test a title path with no titled block under it, those whose
// path (joined by spaces) the regex matches (pts's {grep}). Each runs alone, in a process of its
// own and in that process alone (--test-name-pattern with its full path, test isolation none), K at
// a time; its subtests run with it. Then once more with all of those skipped (--test-skip-pattern),
// for the tests the source does not name (titles computed, as in a loop).
//
// What it prints is TAP 14 (src/node-test-reporter.mjs): each process's stream as it ends, the
// header and the plan once. With --coverage, each test's process writes its V8 coverage, and each
// file of it goes to DIR with `test: { file, name, ms }`, the test it belongs to (src/coverage.ts,
// readV8): coverage per test, at the cost of a process per test. The name is the case's, when the
// process reported one (a describe whose tests the source does not show, as one written on a line,
// is the test it holds); a test with subtests is one process (node runs a subtest only with its
// parent), its coverage under the test's path, which no case has. The last process's coverage is the
// file's (no `test`) unless one case ran in it, and is kept only when a test ran.

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { titledBlocks } from './blocks.ts';
import { parseAll } from './results.ts';

const dash = process.argv.indexOf('--');
const { values: a, positionals } = parseArgs({ args: process.argv.slice(2, dash < 0 ? undefined : dash), allowPositionals: true, options: { concurrency: { type: 'string', default: '1' }, coverage: { type: 'string' }, grep: { type: 'string' } } });
const files = [...positionals, ...(dash < 0 ? [] : process.argv.slice(dash + 1))];
const K = Math.max(1, Number(a.concurrency) || 1);
const re = a.grep ? new RegExp(a.grep) : undefined;
const cov = a.coverage ? resolve(a.coverage) : undefined;
if (cov) mkdirSync(cov, { recursive: true });
const reporter = fileURLToPath(new URL('./node-test-reporter.mjs', import.meta.url));
// node 23 dropped the experimental prefix
const isolation = process.allowedNodeEnvironmentFlags.has('--test-isolation') ? '--test-isolation=none' : '--experimental-test-isolation=none';
const exact = (path) => `^${path.join(' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;

/** a file's tests by their titles from the top: the paths no other path goes on from */
function testsOf(file) {
  const paths = [...titledBlocks(readFileSync(file, 'utf8'), file).values()];
  const key = (p) => p.join('\0');
  const inner = new Set(paths.flatMap((p) => paths.filter((q) => q.length > p.length && key(q.slice(0, p.length)) === key(p)).map(() => key(p))));
  const seen = new Set();
  return paths.filter((p) => !inner.has(key(p)) && !seen.has(key(p)) && seen.add(key(p)) && (!re || re.test(p.join(' '))));
}

const jobs = [];
for (const file of files) {
  const tests = testsOf(file);
  for (const name of tests) jobs.push({ file, name, args: [`--test-name-pattern=${exact(name)}`] });
  // the rest: what the source does not name
  jobs.push({ file, rest: true, args: [...(re ? [`--test-name-pattern=${a.grep}`] : []), ...tests.map((t) => `--test-skip-pattern=${exact(t)}`)] });
}

let points = 0;
let failed = false;
process.stdout.write('TAP version 14\n');
// a process's stream, as one: no header, no plan, no counts; its top-level points numbered on
const emit = (out) => {
  const keep = out.split('\n').filter((l) => l && !l.startsWith('TAP version') && !/^1\.\.\d+$/.test(l) && !/^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) /.test(l));
  const text = keep.map((l) => l.replace(/^(not ok|ok) \d+ /, (_, ok) => `${ok} ${++points} `)).join('\n');
  if (text) process.stdout.write(`${text}\n`);
};

let n = 0;
async function run(job) {
  const dir = cov ? mkdtempSync(join(tmpdir(), 'pts-node-each-')) : undefined;
  const t0 = performance.now();
  // not a child of a node --test this runs under (which would take its reporter over)
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const p = spawn(process.execPath, ['--test', isolation, `--test-reporter=${reporter}`, ...job.args, job.file], { env: { ...env, ...(dir ? { NODE_V8_COVERAGE: dir } : {}) }, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  p.stdout.on('data', (d) => (out += d));
  const code = await new Promise((r) => p.on('close', r));
  const ms = performance.now() - t0;
  if (code !== 0) failed = true;
  if (dir) {
    // the name its coverage goes by: the one case the process reported (a describe whose tests the
    // source does not show, a test with one subtest), else the job's; the rest's, only with one case
    const cases = parseAll('tap', out, '');
    const name = cases.length === 1 ? cases[0].name : job.name;
    if (cases.length > 0) {
      const id = String(++n).padStart(4, '0');
      for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
        const j = JSON.parse(readFileSync(join(dir, f), 'utf8'));
        writeFileSync(join(cov, `${id}-${f}`), JSON.stringify(name ? { ...j, test: { file: job.file, name, ms } } : j));
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
  emit(out);
}

const queue = [...jobs];
await Promise.all(Array.from({ length: Math.min(K, queue.length) }, async () => {
  while (queue.length) await run(queue.shift());
}));
process.stdout.write(`1..${points}\n`);
process.exit(failed ? 1 : 0);
