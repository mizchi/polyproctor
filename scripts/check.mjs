#!/usr/bin/env node
// npm run check: what "green" means for this repository, in one place. The steps run cheapest
// first (lint 0.1s, tsrs 0.2s, tsc 0.6s, then the tests through ppr, some 60s) and stop at the
// first that fails; the last line says which passed, which failed, and which did not run.
//
//   npm run check             lint, typecheck (tsrs), tsc, the tests (ppr, fail-first, --bail)
//   npm run check -- --full   and the same tests under node --test (ppr's own runner not in the way)
//   npm run check -- --keep-going   every step, whatever fails
//
// The exit code is the first failed step's (ppr's: 1 a test failed, 2 a usage error, 3 its own).

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const bin = (name) => join(root, 'node_modules', '.bin', name);
const { values: flags } = parseArgs({ options: { full: { type: 'boolean', default: false }, 'keep-going': { type: 'boolean', default: false } } });

const steps = [
  { name: 'lint', argv: [bin('oxlint'), '--deny-warnings', 'src', 'test', 'probes', 'scripts', 'bin', 'examples'] },
  { name: 'typecheck', argv: [bin('tsrs'), '-p', '.'] },
  { name: 'tsc', argv: [bin('tsc'), '--noEmit', '-p', '.'] },
  // the tests the change is likeliest to break first, and no more once one fails for good
  { name: 'test', argv: [process.execPath, join(root, 'bin', 'ppr.mjs'), 'run', '--config', 'proctor.self.json', '--keep-runs', '10', '--order', 'fail-first', '--bail'] },
  ...(flags.full ? [{ name: 'test:node', argv: [process.execPath, '--test', 'test/*.test.ts'] }] : []),
];
const left = flags.full ? [] : ['test:node (--full)'];

const passed = [];
const failed = [];
const notRun = [];
let code = 0;
for (const s of steps) {
  if (failed.length && !flags['keep-going']) {
    notRun.push(s.name);
    continue;
  }
  const t0 = Date.now();
  console.error(`\n== ${s.name}: ${s.argv.map((a) => a.replace(`${root}/`, '')).join(' ')}`);
  const r = spawnSync(s.argv[0], s.argv.slice(1), { cwd: root, stdio: 'inherit' });
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  if (r.status === 0) passed.push(`${s.name} ${secs}s`);
  else {
    failed.push(`${s.name} (exit ${r.status ?? r.signal})`);
    code ||= r.status ?? 1;
  }
}

console.log(`\ncheck: ${failed.length ? 'FAILED' : 'passed'}; passed: ${passed.join(', ') || 'none'}; failed: ${failed.join(', ') || 'none'}; not run: ${[...notRun, ...left].join(', ') || 'none'}`);
process.exit(code);
