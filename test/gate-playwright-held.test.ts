// The run-wide gate with Playwright: the run's .last-run.json, held batches

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { SuiteSpec } from '../src/model.ts';
import { root, hasPlaywright, files, inBatches } from './gate-lib.ts';

test('gate: the .last-run.json of Playwright batches is the whole run\'s: --last-failed runs what failed in any batch, not a test a retry passed', { skip: !hasPlaywright && 'no playwright' }, async () => {
  const dir = files({});
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
  mkdirSync(join(dir, 'tests'));
  const once = join(dir, 'once');
  writeFileSync(join(dir, 'tests/a.spec.ts'), `import { test, expect } from '@playwright/test';\ntest('a1', () => { expect(1).toBe(2); });\n`);
  // fails its first attempt, passes the retry
  writeFileSync(join(dir, 'tests/b.spec.ts'), `import { test, expect } from '@playwright/test';\nimport { existsSync, writeFileSync } from 'node:fs';\ntest('b1', () => { const first = !existsSync(${JSON.stringify(once)}); writeFileSync(${JSON.stringify(once)}, ''); expect(first).toBe(false); });\n`);
  writeFileSync(join(dir, 'tests/c.spec.ts'), `import { test } from '@playwright/test';\ntest('c1', async () => { await new Promise((r) => setTimeout(r, 500)); });\n`);
  writeFileSync(join(dir, 'playwright.config.ts'), `import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: 'tests' });\n`);
  const command = {
    run: ['{root}/node_modules/.bin/playwright', 'test', '--reporter={ppr}/src/playwright-tap-reporter.mjs', '--retries=0', '--workers={workers}', '{units}'],
    discover: { glob: 'tests/*.spec.ts' },
    format: 'tap',
  };
  for (const strategy of ['parallel', 'sequential'] as const) {
    rmSync(join(dir, 'run'), { recursive: true, force: true });
    rmSync(once, { force: true });
    const h = await inBatches(dir, { name: 'pw', adapter: 'command', cwd: '.', command, retries: 1 } as SuiteSpec, [['tests/a.spec.ts'], ['tests/b.spec.ts'], ['tests/c.spec.ts']], strategy);
    assert.deepEqual(h.batches.map((b) => b.code), [1, 1, 0], `${strategy}: ${h.out}`);
    const last = JSON.parse(readFileSync(join(dir, 'test-results/.last-run.json'), 'utf8'));
    const gd = join(dir, 'run/gates/pw');
    assert.equal(last.status, 'failed', `${strategy}: ${JSON.stringify(last)} ${existsSync(gd) ? readdirSync(gd).join(' ') : 'no gate'} ${h.runs.map((r) => r.batch.id).join(' ')}`);
    assert.equal(last.failedTests.length, 1, `${strategy}: ${JSON.stringify(last)}`);
    const listed = spawnSync(join(root, 'node_modules/.bin/playwright'), ['test', '--last-failed', '--list', '--reporter=list'], { cwd: dir, encoding: 'utf8' });
    assert.match(listed.stdout, /a\.spec\.ts:2:\d+ › a1/, `${strategy}: ${listed.stdout}${listed.stderr}`);
    assert.match(listed.stdout, /Total: 1 test in 1 file/, `${strategy}: ${listed.stdout}`);
  }
});

test('gate: held Playwright batches, three: the files of those held loaded apart once for all where the run sets up; a held batch\'s globalTimeout does not count its wait, and it loads its files once', { skip: !hasPlaywright && 'no playwright' }, async () => {
  const dir = files({});
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
  const log = join(dir, 'pw.log');
  const note = (x: string) => `require('node:fs').appendFileSync(${JSON.stringify(log)}, ${x} + '\\n');`;
  mkdirSync(join(dir, 'tests'));
  writeFileSync(join(dir, 'tests/a.spec.ts'), `import { test } from '@playwright/test';\nif (!process.env.TEST_WORKER_INDEX) ${note("'load a'")}\ntest('a1', async () => { await new Promise((r) => setTimeout(r, 2500)); ${note("'run a1'")} });\n`);
  for (const x of ['b', 'c']) writeFileSync(join(dir, `tests/${x}.spec.ts`), `import { test } from '@playwright/test';\nif (!process.env.TEST_WORKER_INDEX) ${note(`'load ${x}'`)}\ntest('${x}1', () => { ${note(`'run ${x}1'`)} });\n`);
  writeFileSync(join(dir, 'setup.ts'), `export default async () => { ${note("'setup'")} };\n`);
  const command = {
    run: ['{root}/node_modules/.bin/playwright', 'test', '--reporter={ppr}/src/playwright-tap-reporter.mjs', '--retries=0', '--workers={workers}', '{units}'],
    discover: { glob: 'tests/*.spec.ts' },
    format: 'tap',
  };
  // (with a globalTimeout, a held batch has 2s for its run, and waits 2.5s at least for the first's)
  for (const [setup, timeout] of [[false, false], [true, true], [false, true]]) {
    const how = `setup ${setup}, globalTimeout ${timeout}`;
    writeFileSync(
      join(dir, 'playwright.config.ts'),
      `import { defineConfig } from '@playwright/test';\nif (process.argv.includes('--list')) ${note("'list'")}\nexport default defineConfig({ testDir: 'tests'${timeout ? ', globalTimeout: process.env.PROCTOR_HOLD ? 2000 : 0' : ''}${setup ? ", globalSetup: './setup.ts'" : ''} });\n`,
    );
    writeFileSync(log, '');
    const h = await inBatches(dir, { name: 'pw', adapter: 'command', cwd: '.', command } as SuiteSpec, [['tests/a.spec.ts'], ['tests/b.spec.ts'], ['tests/c.spec.ts']], 'sequential');
    assert.deepEqual(h.covers, []);
    assert.deepEqual(h.batches.map((b) => [b.code, b.cases]), [[0, ['tests/a.spec.ts a1 passed']], [0, ['tests/b.spec.ts b1 passed']], [0, ['tests/c.spec.ts c1 passed']]], `${how}: ${h.out}`);
    assert.ok(h.runs.slice(1).every((r) => (r.waitedMs ?? 0) >= 2000), how);
    const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    if (!setup) {
      // held once loaded (its globalTimeout's timer put off by the wait): each file loaded once
      assert.deepEqual([...lines].sort(), ['load a', 'load b', 'load c', 'run a1', 'run b1', 'run c1'], lines.join(', '));
      continue;
    }
    // held before the run sets up: one listing for both held batches, then each its own setup
    // and load at its turn
    assert.equal(lines.filter((l) => l === 'list').length, 1, `${how}: ${lines.join(', ')}`);
    assert.equal(lines.filter((l) => l === 'setup').length, 3, `${how}: ${lines.join(', ')}`);
    for (const x of ['b', 'c']) assert.equal(lines.filter((l) => l === `load ${x}`).length, 2, `${how}: ${lines.join(', ')}`);
    assert.ok(lines.indexOf('load c') < lines.indexOf('run a1'), `${how}: ${lines.join(', ')}`);
  }
});
