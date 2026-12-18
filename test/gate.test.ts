import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { Adapter } from '../src/adapters.ts';
import { adapterFor } from '../src/adapters.ts';
import { execute } from '../src/executor.ts';
import { History } from '../src/history.ts';
import type { Config, Plan, SuiteSpec } from '../src/model.ts';
import { tempDir } from './tmp.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const hasCargo = spawnSync('cargo', ['--version']).status === 0;
const hasPytest = spawnSync('python3', ['-c', 'import pytest']).status === 0;
const hasPlaywright = existsSync(join(root, 'node_modules', '.bin', 'playwright'));

function files(fs: Record<string, string>): string {
  const dir = tempDir('proctor-gate-');
  for (const [f, text] of Object.entries(fs)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  return dir;
}

/** a suite's units in batches of their own, all at once (or one after another), through the executor (with its gate) */
async function inBatches(dir: string, suite: SuiteSpec, batches: string[][], strategy: 'parallel' | 'sequential' = 'parallel', more: Partial<Parameters<typeof execute>[0]> = {}) {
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
    variant: (s) => s, learn: false, env: {}, log: () => {}, measureCpu: false, ...more,
  } as Parameters<typeof execute>[0]);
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
      // its overhead from its start, its own collection in it as in the first's, less its wait for its turn
      assert.ok((b1.waitedMs ?? 0) >= 400, `${b1.waitedMs}`);
      assert.ok(b1.residualMs >= 0 && b1.residualMs < b1.endMs - b0.startMs - 400, `${b1.residualMs}`);
      if (process.platform === 'linux') assert.ok((b1.heldRssMb ?? 0) > 1, `${b1.heldRssMb}`);
    }
  }
  // no memory to hold them: the gate collects for the batches that have not started
  writeFileSync(imports, '');
  const capped = await inBatches(dir, { name: 'tap', adapter: 'command', cwd: '.', command } as SuiteSpec, units, 'sequential', { heldMemoryMb: 0 });
  assert.deepEqual(capped.covers, ['b1']);
  assert.equal(capped.gate, '0');
  assert.deepEqual(capped.batches.map((b) => [b.code, b.cases]), [[0, ['test_ok.py test_a passed', 'test_ok.py test_b passed']], [0, ['test_bad.py test_x passed']]]);
  assert.equal(capped.runs[1].heldRssMb, undefined);
});

test("a batch's process, and the gate's, get a temporary directory of their own (PROCTOR_TMP), removed when it ends, killed or not", async () => {
  const dir = files({
    // each process says its directory and leaves a file there; one is killed (SIGKILL: nothing of its own runs).
    // The batches wait for the gate's answer, as runners do (else the gate is stopped once they are done)
    't.mjs': [
      "import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';",
      "import { join } from 'node:path';",
      'const units = process.argv.slice(2);',
      "mkdirSync(join(process.env.PROCTOR_TMP, 'work'));",
      "writeFileSync(join(process.env.PROCTOR_TMP, 'work', 'left'), 'x');",
      "appendFileSync('tmps.txt', `${units[0] === '--gate' ? 'gate' : 'batch'} ${process.env.PROCTOR_TMP}\\n`);",
      "if (units[0] === '--gate') process.exit(0);",
      "while (process.env.PROCTOR_GATE && !existsSync(join(process.env.PROCTOR_GATE, 'exit'))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);",
      "console.log(['TAP version 13', ...units.map((u, i) => `ok ${i + 1} - ${u}`), `1..${units.length}`].join('\\n'));",
      "if (units.includes('killed.t')) process.kill(process.pid, 'SIGKILL');",
      '',
    ].join('\n'),
    'a.t': '',
    'killed.t': '',
  });
  const command = { run: ['node', 't.mjs', '{units}'], gate: ['node', 't.mjs', '--gate'], discover: { glob: '*.t' }, format: 'tap' };
  const r = await inBatches(dir, { name: 'tmp', adapter: 'command', cwd: '.', command } as SuiteSpec, [['a.t'], ['killed.t']]);
  assert.equal(r.gate, '0', r.out);
  // the killed one: no exit code (close gives null), 1
  assert.deepEqual(r.runs.map((b) => b.code).sort(), [0, 1], r.out);
  const lines = readFileSync(join(dir, 'tmps.txt'), 'utf8').split('\n').filter(Boolean).map((l) => l.split(' '));
  assert.equal(lines.filter(([who]) => who === 'gate').length, 1, lines.join(' '));
  assert.ok(lines.filter(([who]) => who === 'batch').length >= 2, lines.join(' '));
  const tmps = lines.map(([, t]) => t);
  assert.equal(new Set(tmps).size, tmps.length);
  for (const t of tmps) {
    assert.ok(t.startsWith(join(tmpdir(), 'ppr-tmp-')), t);
    assert.equal(existsSync(t), false, t);
  }
});

test('gate: held batches leave room for what the running ones are to take, and let go of theirs when the memory runs short', { skip: !hasPytest && 'no pytest' }, async () => {
  const imports = join(tempDir('ppr-held-mem-'), 'imports.log');
  const once = (name: string) => `open(${JSON.stringify(imports)}, "a").write("${name}\\n")\n`;
  const dir = files({
    'test_a.py': `${once('a')}import time\n\ndef test_a():\n    time.sleep(1.5)\n`,
    'test_b.py': `${once('b')}def test_b():\n    pass\n`,
    'test_c.py': `${once('c')}def test_c():\n    pass\n`,
  });
  const command = {
    run: ['python3', '-m', 'pytest', '-p', 'no:cacheprovider', '-p', 'no:terminal', '-p', 'pytest_proctor', '{units}'],
    discover: { glob: 'test_*.py' },
    format: 'tap',
    env: { PYTHONPATH: '{ppr}/src' },
  };
  const suite = { name: 'tap', adapter: 'command', cwd: '.', command } as SuiteSpec;
  const units = [['test_a.py'], ['test_b.py'], ['test_c.py']];
  const passed = [[0, ['test_a.py test_a passed']], [0, ['test_b.py test_b passed']], [0, ['test_c.py test_c passed']]];
  // 2000 MB available, 200 MB a held one, the running one to take 256 MB (no run has said): half of the rest holds both
  const history = (runMb?: number) => {
    const h = new History(join(dir, `history-${runMb}.json`));
    h.observeHeldRss('tap', 200);
    if (runMb) h.observeRunRss('tap', runMb);
    return h;
  };
  const both = await inBatches(dir, suite, units, 'sequential', { history: history(), memAvailableMb: () => 2000 });
  assert.deepEqual(both.covers, []);
  // 1000 MB: the running one's 256 MB leave room for one
  assert.deepEqual((await inBatches(dir, suite, units, 'sequential', { history: history(), memAvailableMb: () => 1000 })).covers, ['b2']);
  assert.deepEqual(both.batches.map((b) => [b.code, b.cases]), passed);
  // the first, running, took 600 MB before: what it is yet to take leaves room for one
  const logs: string[] = [];
  const one = await inBatches(dir, suite, units, 'sequential', { history: history(600), memAvailableMb: () => 1000, log: (l) => logs.push(l) });
  assert.deepEqual(one.covers, ['b2'], logs.join('\n'));
  assert.ok(logs.some((l) => /^hold  tap: the running batches to grow by \d+ MB$/.test(l)), logs.join('\n'));
  assert.deepEqual(one.batches.map((b) => [b.code, b.cases]), passed);
  // both held, then the memory runs short while the first runs: the last to run, once it has
  // collected, lets go of its memory, and collects again at its turn; the other stays held. The
  // memory runs short once the last has collected: before, the one that has would let go (b1)
  writeFileSync(imports, '');
  logs.length = 0;
  let low = false;
  const collected = join(dir, 'run', 'gates', 'tap', 'collected-b2.json');
  const released = await inBatches(dir, suite, units, 'sequential', {
    history: history(),
    memAvailableMb: () => (low && existsSync(collected) ? 0 : 2000),
    heldReserveMb: 100,
    log: (l) => {
      logs.push(l);
      if (l.startsWith('hold  b2')) low = true;
      if (l.startsWith('release')) low = false;
    },
  });
  assert.deepEqual(released.covers, []);
  assert.deepEqual(released.batches.map((b) => [b.code, b.cases]), passed, logs.join('\n'));
  assert.deepEqual(logs.filter((l) => l.startsWith('release')).map((l) => l.split(':')[0]), ['release b2'], logs.join('\n'));
  assert.ok(released.runs[1].heldRssMb !== undefined || process.platform !== 'linux');
  assert.equal(released.runs[2].heldRssMb, undefined);
  assert.deepEqual(readFileSync(imports, 'utf8').split('\n').filter(Boolean).sort(), ['a', 'b', 'c', 'c']);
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
