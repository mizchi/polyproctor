import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { Adapter } from '../src/adapters.ts';
import { adapterFor } from '../src/adapters.ts';
import { execute } from '../src/executor.ts';
import { History } from '../src/history.ts';
import type { Config, Plan, SuiteSpec } from '../src/model.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const hasCargo = spawnSync('cargo', ['--version']).status === 0;
const hasPytest = spawnSync('python3', ['-c', 'import pytest']).status === 0;
const hasPlaywright = existsSync(join(root, 'node_modules', '.bin', 'playwright'));

function files(fs: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'proctor-gate-'));
  for (const [f, text] of Object.entries(fs)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  return dir;
}

/** a suite's units in batches of their own, all at once (or one after another), through the executor (with its gate) */
async function inBatches(dir: string, suite: SuiteSpec, batches: string[][], strategy: 'parallel' | 'sequential' = 'parallel') {
  const config: Config = { cores: batches.length, services: [], suites: [suite] };
  const plan = {
    strategy,
    cores: batches.length,
    admitCores: batches.length,
    batches: batches.map((us, i) => ({ id: `b${i}`, suite: suite.name, units: us.map((path) => ({ suite: suite.name, path })), workers: 1, estMs: 100 })),
    schedule: [],
    estMakespanMs: 0,
    lowerBound: {},
  } as unknown as Plan;
  const runDir = join(dir, 'run');
  const r = await execute({
    root: dir, runId: 'r', runDir, config, plan, history: new History(join(dir, 'history.json')), adapters: new Map<string, Adapter>([[suite.name, adapterFor(suite, root)]]),
    variant: (s) => s, learn: false, env: {}, log: () => {}, measureCpu: false,
  });
  const gate = join(runDir, 'gates', suite.name);
  const read = (f: string) => (existsSync(join(gate, f)) ? readFileSync(join(gate, f), 'utf8') : undefined);
  return {
    batches: r.batches.map((b) => ({ code: b.code, cases: (b.cases ?? []).map((c) => `${c.file} ${c.name.join('::')} ${c.status}${c.status === 'skipped' && c.message ? `: ${c.message}` : ''}`) })),
    runs: r.batches,
    gate: read('exit'),
    // the batches the gate looked at for the others (when they gate themselves)
    covers: read('gate.json') && JSON.parse(read('gate.json')!).covers,
    out: read('out.txt') ?? '',
  };
}

test('gate: a package of another batch that does not build stops every batch, as one cargo test does', { skip: !hasCargo && 'no cargo' }, async () => {
  const pkg = (name: string) => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n`;
  const dir = files({
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n',
    'crates/a/Cargo.toml': pkg('alpha'),
    'crates/a/src/lib.rs': '#[test]\nfn fine() {}\n',
    'crates/b/Cargo.toml': pkg('beta'),
    'crates/b/src/lib.rs': '#[test]\nfn fine_too() {}\n',
  });
  const suite: SuiteSpec = { name: 'rs', adapter: 'cargo', cwd: '.' } as SuiteSpec;
  const units = [['crates/a/src/lib.rs'], ['crates/b/src/lib.rs']];
  // all build: each batch runs its binaries from the gate's capture
  const ok = await inBatches(dir, suite, units);
  assert.equal(ok.gate, '0', ok.out);
  assert.deepEqual(ok.batches.map((b) => [b.code, b.cases]), [[0, ['crates/a/src/lib.rs fine passed']], [0, ['crates/b/src/lib.rs fine_too passed']]]);
  // beta does not build: alpha's batch runs no test either
  writeFileSync(join(dir, 'crates/b/src/lib.rs'), '#[test]\nfn broken() { undefined() }\n');
  const no = await inBatches(dir, suite, units);
  assert.equal(no.gate, '101');
  assert.match(no.out, /could not compile `beta`/);
  assert.deepEqual(no.batches.map((b) => [b.code, b.cases]), [[101, []], [101, []]]);
});

test('gate: a file of another batch that does not collect stops every batch, as one pytest does', { skip: !hasPytest && 'no pytest' }, async () => {
  const dir = files({
    'test_ok.py': 'def test_a():\n    pass\n\ndef test_b():\n    pass\n',
    'test_bad.py': 'import nope\n\ndef test_x():\n    pass\n',
  });
  const units = [['test_ok.py'], ['test_bad.py']];
  // the pytest adapter (JUnit): no test runs; the batches all start: they are the gate
  const junit = await inBatches(dir, { name: 'py', adapter: 'pytest', cwd: '.' } as SuiteSpec, units);
  assert.deepEqual(junit.covers, []);
  assert.deepEqual(junit.batches.map((b) => b.code), [2, 2]);
  assert.deepEqual(junit.batches[0].cases, []);
  // one after the other: the second starts with the first, held, and collects its own files (no gate)
  const seq = await inBatches(dir, { name: 'py', adapter: 'pytest', cwd: '.' } as SuiteSpec, units, 'sequential');
  assert.deepEqual(seq.covers, []);
  assert.equal(seq.gate, '0', seq.out);
  assert.deepEqual(seq.batches.map((b) => b.code), [2, 2]);
  // with src/pytest_proctor.py (TAP), its tests did not run; the gate is the command's, collecting
  const command = {
    run: ['python3', '-m', 'pytest', '-p', 'no:cacheprovider', '-p', 'no:terminal', '-p', 'pytest_proctor', '{units}'],
    discover: { glob: 'test_*.py' },
    format: 'tap',
    env: { PYTHONPATH: '{ppr}/src' },
  };
  const stopped = [
    [2, ['test_ok.py test_a skipped: the test did not run: 1 error during collection', 'test_ok.py test_b skipped: the test did not run: 1 error during collection']],
    [2, ['test_bad.py test_bad.py failed']],
  ];
  for (const strategy of ['parallel', 'sequential'] as const) {
    const tap = await inBatches(dir, { name: 'tap', adapter: 'command', cwd: '.', command } as SuiteSpec, units, strategy);
    assert.deepEqual(tap.batches.map((b) => [b.code, b.cases]), stopped, strategy);
    assert.deepEqual(tap.covers, []);
  }
  // two that do not collect, in two batches (and the gate's): pytest's count of them all
  writeFileSync(join(dir, 'test_bad2.py'), 'import nope2\n');
  const two = await inBatches(dir, { name: 'tap', adapter: 'command', cwd: '.', command } as SuiteSpec, [['test_ok.py'], ['test_bad.py'], ['test_bad2.py']], 'sequential');
  assert.deepEqual(two.batches[0].cases, ['test_ok.py test_a skipped: the test did not run: 2 errors during collection', 'test_ok.py test_b skipped: the test did not run: 2 errors during collection']);
  // collected: each batch runs its own, each file collected once (the held one's too); a held batch
  // runs when its turn comes, its time from then
  const imports = join(dir, 'imports.log');
  const once = (name: string) => `open(${JSON.stringify(imports)}, "a").write("${name}\\n")\n`;
  writeFileSync(join(dir, 'test_ok.py'), `${once('ok')}import time\n\ndef test_a():\n    time.sleep(0.5)\n\ndef test_b():\n    pass\n`);
  writeFileSync(join(dir, 'test_bad.py'), `${once('bad')}def test_x():\n    pass\n`);
  writeFileSync(join(dir, 'test_bad2.py'), '');
  for (const strategy of ['parallel', 'sequential'] as const) {
    writeFileSync(imports, '');
    const fine = await inBatches(dir, { name: 'tap', adapter: 'command', cwd: '.', command } as SuiteSpec, units, strategy);
    assert.equal(fine.gate, '0');
    assert.deepEqual(fine.batches.map((b) => [b.code, b.cases]), [[0, ['test_ok.py test_a passed', 'test_ok.py test_b passed']], [0, ['test_bad.py test_x passed']]]);
    assert.deepEqual(readFileSync(imports, 'utf8').split('\n').filter(Boolean).sort(), ['bad', 'ok'], strategy);
    if (strategy === 'sequential') {
      const [b0, b1] = fine.runs;
      assert.ok(b1.startMs >= b0.endMs, `${b1.startMs} ${b0.endMs}`);
      assert.ok(b1.endMs - b1.startMs < 400, `${b1.endMs - b1.startMs}`);
    }
  }
});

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
    // (Playwright is not held: its global setup and web server come before its tests load)
    assert.deepEqual(tap.covers, strategy === 'parallel' ? [] : ['b1']);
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
    assert.deepEqual(j.covers, strategy === 'parallel' ? [] : ['b1']);
  }
  // the playwright adapter (its JSON report)
  const json = await inBatches(dir, { name: 'pj', adapter: 'playwright', cwd: '.' } as SuiteSpec, units, 'sequential');
  assert.equal(json.gate, '1', json.out);
  assert.deepEqual(json.batches.map((b) => [b.code, b.cases]), [[1, [`tests/a.spec.ts a1 skipped: ${why}`, `tests/a.spec.ts g::a2 skipped: ${why}`]], [1, []]]);
  // it loads: each batch runs its own
  writeFileSync(join(dir, 'tests/bad.spec.ts'), "import { test } from '@playwright/test';\ntest('b1', () => {});\n");
  const fine = await inBatches(dir, { name: 'pw', adapter: 'command', cwd: '.', command } as SuiteSpec, units, 'sequential');
  assert.equal(fine.gate, '0', fine.out);
  assert.deepEqual(fine.batches.map((b) => [b.code, b.cases]), [[0, ['tests/a.spec.ts a1 passed', 'tests/a.spec.ts g::a2 passed']], [0, ['tests/bad.spec.ts b1 passed']]]);
  const fineJ = await inBatches(dir, { name: 'pu', adapter: 'command', cwd: '.', command: junit } as SuiteSpec, units, 'sequential');
  assert.equal(fineJ.gate, '0', fineJ.out);
  assert.deepEqual(fineJ.batches.map((b) => [b.code, b.cases.length]), [[0, 2], [0, 1]]);
});
