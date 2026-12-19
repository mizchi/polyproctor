// The run-wide gate with Playwright: a file that does not load, the output cleared once for all

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { SuiteSpec } from '../src/model.ts';
import { root, hasPlaywright, files, inBatches } from './gate-lib.ts';

test('gate: a file of another batch that does not load stops every batch, as one Playwright run does', { skip: !hasPlaywright && 'no playwright' }, async () => {
  const dir = files({
    'playwright.config.ts': "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: 'tests' });\n",
    'tests/a.spec.ts': "import { test } from '@playwright/test';\ntest('a1', () => {});\ntest.describe('g', () => {\n  test('a2', () => {});\n});\n",
    'tests/bad.spec.ts': "import { test } from '@playwright/test';\nthrow new Error('boom at load');\ntest('b1', () => {});\n",
  });
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
  const units = [['tests/a.spec.ts'], ['tests/bad.spec.ts']];
  const why = 'the test did not run: 1 error while loading the test files';
  // proctor's TAP reporter, in a command (its gate is the command's, listing)
  const command = {
    run: ['{root}/node_modules/.bin/playwright', 'test', '--reporter={ppr}/src/playwright-tap-reporter.mjs', '--retries=0', '--workers={workers}', '{units}'],
    discover: { glob: 'tests/*.spec.ts' },
    format: 'tap',
  };
  for (const strategy of ['parallel', 'sequential'] as const) {
    const tap = await inBatches(dir, { name: 'pw', adapter: 'command', cwd: '.', command } as SuiteSpec, units, strategy);
    assert.deepEqual(tap.batches.map((b) => [b.code, b.cases]), [
      [1, [`tests/a.spec.ts a1 skipped: ${why}`, `tests/a.spec.ts g::a2 skipped: ${why}`]],
      [1, ['tests/bad.spec.ts bad.spec.ts failed']],
    ], strategy);
    // (held, the second loads its own files: no gate)
    assert.deepEqual(tap.covers, []);
  }
  // a command with Playwright's own reporter (junit): proctor's gate goes next to it (PW_TEST_REPORTER)
  const junit = {
    run: ['{root}/node_modules/.bin/playwright', 'test', '--reporter=junit', '--retries=0', '--workers={workers}', '{units}'],
    env: { PLAYWRIGHT_JUNIT_OUTPUT_NAME: '{out}/junit.xml' },
    report: '{out}/junit.xml',
    discover: { glob: 'tests/*.spec.ts' },
    format: 'junit',
  };
  for (const strategy of ['parallel', 'sequential'] as const) {
    const j = await inBatches(dir, { name: 'pu', adapter: 'command', cwd: '.', command: junit } as SuiteSpec, units, strategy);
    assert.equal(j.batches[0].code, 1, j.out);
    assert.deepEqual(j.batches[0].cases, [`tests/a.spec.ts a1 skipped: ${why}`, `tests/a.spec.ts g::a2 skipped: ${why}`], strategy);
    assert.equal(j.batches[1].code, 1);
    assert.deepEqual(j.covers, []);
  }
  // the playwright adapter (its JSON report)
  const json = await inBatches(dir, { name: 'pj', adapter: 'playwright', cwd: '.' } as SuiteSpec, units, 'sequential');
  assert.equal(json.gate, '0', json.out);
  assert.deepEqual(json.batches.map((b) => [b.code, b.cases]), [[1, [`tests/a.spec.ts a1 skipped: ${why}`, `tests/a.spec.ts g::a2 skipped: ${why}`]], [1, []]]);
  // it loads: each batch runs its own
  writeFileSync(join(dir, 'tests/bad.spec.ts'), "import { test } from '@playwright/test';\ntest('b1', () => {});\n");
  const fine = await inBatches(dir, { name: 'pw', adapter: 'command', cwd: '.', command } as SuiteSpec, units, 'sequential');
  assert.equal(fine.gate, '0', fine.out);
  assert.deepEqual(fine.batches.map((b) => [b.code, b.cases]), [[0, ['tests/a.spec.ts a1 passed', 'tests/a.spec.ts g::a2 passed']], [0, ['tests/bad.spec.ts b1 passed']]]);
  const fineJ = await inBatches(dir, { name: 'pu', adapter: 'command', cwd: '.', command: junit } as SuiteSpec, units, 'sequential');
  assert.equal(fineJ.gate, '0', fineJ.out);
  assert.deepEqual(fineJ.batches.map((b) => [b.code, b.cases.length]), [[0, 2], [0, 1]]);
  // held: the second loads its files while the first runs, and runs them when its turn comes; a run
  // that sets up (a global setup) waits before its setup, its files loaded apart first
  const log = join(dir, 'pw.log');
  const note = (x: string) => `require('node:fs').appendFileSync(${JSON.stringify(log)}, ${x} + '\\n');`;
  writeFileSync(join(dir, 'tests/a.spec.ts'), `import { test } from '@playwright/test';\nif (!process.env.TEST_WORKER_INDEX) ${note("'load a'")}\ntest('a1', async () => { await new Promise((r) => setTimeout(r, 500)); ${note("'run a1'")} });\n`);
  writeFileSync(join(dir, 'tests/bad.spec.ts'), `import { test } from '@playwright/test';\nif (!process.env.TEST_WORKER_INDEX) ${note("'load b'")}\ntest('b1', () => { ${note("'run b1'")} });\n`);
  writeFileSync(join(dir, 'setup.ts'), `export default async () => { ${note("'setup'")} };\n`);
  for (const setup of [false, true]) {
    writeFileSync(join(dir, 'playwright.config.ts'), `import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: 'tests'${setup ? ", globalSetup: './setup.ts'" : ''} });\n`);
    writeFileSync(log, '');
    const h = await inBatches(dir, { name: 'pw', adapter: 'command', cwd: '.', command } as SuiteSpec, units, 'sequential');
    assert.deepEqual(h.covers, []);
    assert.deepEqual(h.batches.map((b) => [b.code, b.cases]), [[0, ['tests/a.spec.ts a1 passed']], [0, ['tests/bad.spec.ts b1 passed']]], h.out);
    const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    const [b0, b1] = h.runs;
    assert.ok(b1.startMs >= b0.endMs && b1.endMs - b1.startMs < b0.endMs - b0.startMs, `${JSON.stringify([b0.startMs, b0.endMs, b1.startMs, b1.endMs])}`);
    assert.ok((b1.waitedMs ?? 0) >= 400, `${b1.waitedMs}`);
    if (!setup) {
      // each file loaded once (and in the worker that runs it)
      assert.deepEqual([...lines].sort(), ['load a', 'load b', 'run a1', 'run b1'], lines.join(', '));
      continue;
    }
    // the second's setup after the first's tests, then its tests; its files loaded apart, then again
    const second = lines.lastIndexOf('setup');
    assert.deepEqual(lines.filter((l) => l === 'setup').length, 2, lines.join(', '));
    assert.ok(second > lines.indexOf('run a1') && lines.indexOf('run b1') > second, lines.join(', '));
    assert.deepEqual(lines.filter((l) => l === 'load b').length, 2, lines.join(', '));
  }
  // one that sets up, whose files do not load: the first stops, as one run
  writeFileSync(join(dir, 'tests/bad.spec.ts'), "import { test } from '@playwright/test';\nthrow new Error('boom at load');\ntest('b1', () => {});\n");
  writeFileSync(log, '');
  const bad = await inBatches(dir, { name: 'pw', adapter: 'command', cwd: '.', command } as SuiteSpec, units, 'sequential');
  assert.deepEqual(bad.batches.map((b) => [b.code, b.cases]), [[1, [`tests/a.spec.ts a1 skipped: ${why}`]], [1, ['tests/bad.spec.ts bad.spec.ts failed']]], bad.out);
  assert.ok(!readFileSync(log, 'utf8').includes('run a1'));
});

test('gate: Playwright batches clear their output once for all, as one run does: none takes what another put there', { skip: !hasPlaywright && 'no playwright' }, async () => {
  const dir = files({});
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
  mkdirSync(join(dir, 'tests'));
  // each test leaves a file in its output (as a trace or a screenshot), after a while (so that the
  // batches that start after it, sequentially or together, have cleared theirs by then)
  for (const x of ['a', 'b', 'c']) writeFileSync(join(dir, `tests/${x}.spec.ts`), `import { test } from '@playwright/test';\nimport { writeFileSync } from 'node:fs';\ntest('${x}1', async () => { await new Promise((r) => setTimeout(r, 300)); writeFileSync(test.info().outputPath('${x}.txt'), '${x}'); });\n`);
  writeFileSync(join(dir, 'playwright.config.ts'), `import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: 'tests' });\n`);
  const command = {
    run: ['{root}/node_modules/.bin/playwright', 'test', '--reporter={ppr}/src/playwright-tap-reporter.mjs', '--retries=0', '--workers={workers}', '{units}'],
    discover: { glob: 'tests/*.spec.ts' },
    format: 'tap',
  };
  // (and Playwright's .last-run.json, the last batch's)
  const left = (d: string): string[] => (existsSync(d) ? readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith('.')).map((e) => e.name).sort() : []);
  // one after another, none held (each starts once the one before has put its file there), held
  // (they start with the first), together
  for (const [strategy, heldMemoryMb] of [['sequential', 0], ['sequential', undefined], ['parallel', undefined]] as const) {
    rmSync(join(dir, 'run'), { recursive: true, force: true });
    // what an earlier run left: cleared
    mkdirSync(join(dir, 'test-results'), { recursive: true });
    writeFileSync(join(dir, 'test-results/old.txt'), 'old');
    const h = await inBatches(dir, { name: 'pw', adapter: 'command', cwd: '.', command } as SuiteSpec, [['tests/a.spec.ts'], ['tests/b.spec.ts'], ['tests/c.spec.ts']], strategy, { heldMemoryMb });
    const how = `${strategy}, held memory ${heldMemoryMb}`;
    assert.deepEqual(h.batches.map((b) => b.code), [0, 0, 0], `${how}: ${h.out}`);
    assert.deepEqual(left(join(dir, 'test-results')), ['a.txt', 'b.txt', 'c.txt'], how);
  }
});
