import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { commandAdapter, inferredGate, playwrightGateEnv, treeKey, unitOfCase } from '../src/adapters.ts';
import { execute } from '../src/executor.ts';
import { History } from '../src/history.ts';
import type { Config, Plan, Unit } from '../src/model.ts';
import { plan as makePlan } from '../src/planner.ts';
import type { TestCase } from '../src/results.ts';
import { tempDir } from './tmp.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

test('command: templates for units, workers and the batch directory', () => {
  const a = commandAdapter({ run: ['r', '--k={workers}', '--out={out}/x.xml', '{units}', '--last'], format: 'junit', report: '{out}/x.xml', env: { A: '{workers}:{root}' } }, '/R');
  assert.deepEqual(a.invocation('/c', ['u1', 'u2'], 3, '/o'), { argv: ['r', '--k=3', '--out=/o/x.xml', 'u1', 'u2', '--last'], env: { A: '3:/R' } });
  // without {units} the units go last; a suite without discovery is the one unit '.', not an argument
  assert.deepEqual(commandAdapter({ run: ['r'], discover: { glob: '*' }, format: 'tap' }, '/R').invocation('/c', ['u'], 1, '/o').argv, ['r', 'u']);
  assert.deepEqual(commandAdapter({ run: ['r'], format: 'tap' }, '/R').invocation('/c', ['.'], 1, '/o').argv, ['r']);
  // tap and go-json on stdout stream; a report file is read at the end
  assert.ok(commandAdapter({ run: ['r'], format: 'tap' }, '/R').live);
  assert.equal(commandAdapter({ run: ['r'], format: 'junit' }, '/R').live, undefined);
  assert.equal(commandAdapter({ run: ['r'], format: 'tap', report: 'x.tap' }, '/R').live, undefined);
});

test('command: the inferred gate of any playwright test command, with proctor next to its reporters', () => {
  const pw = join(root, 'src', 'playwright-gate.mjs');
  // its own reporters (here junit, with spaced options): the gate lists, and the batches get proctor's next to theirs
  const run = ['npx', 'playwright', 'test', '--reporter', 'junit', '--workers', '{workers}', '-j2', '--retries=0', '--project=chromium', '{units}'];
  assert.deepEqual(inferredGate({ run, format: 'junit' }), ['npx', 'playwright', 'test', '--project=chromium', '{units}', `--reporter=${pw}`, '--list']);
  assert.deepEqual(playwrightGateEnv({ run, format: 'junit' }), { PW_TEST_REPORTER: pw });
  assert.equal(commandAdapter({ run, format: 'junit' }, '/R').invocation('/c', ['a.spec.ts'], 1, '/o').env?.PW_TEST_REPORTER, pw);
  // proctor's TAP reporter waits there itself: no second one
  const tap = ['{root}/node_modules/.bin/playwright', 'test', '--reporter={ppr}/src/playwright-tap-reporter.mjs', '--workers={workers}'];
  assert.deepEqual(inferredGate({ run: tap, format: 'tap' }), ['{root}/node_modules/.bin/playwright', 'test', `--reporter=${pw}`, '--list']);
  assert.equal(playwrightGateEnv({ run: tap, format: 'tap' }), undefined);
  // none: a gate turned off or given, a command that names its own PW_TEST_REPORTER, one that lists, another runner
  assert.equal(playwrightGateEnv({ run, format: 'junit', gate: false }), undefined);
  assert.equal(inferredGate({ run, format: 'junit', env: { PW_TEST_REPORTER: 'mine' } }), undefined);
  assert.equal(inferredGate({ run: [...run, '--list'], format: 'junit' }), undefined);
  assert.equal(inferredGate({ run: ['vitest', 'run', '--reporter=junit'], format: 'junit' }), undefined);
  assert.equal(commandAdapter({ run, format: 'junit', gate: ['x'] }, '/R').invocation('/c', ['a'], 1, '/o').env?.PW_TEST_REPORTER, undefined);
  // a gate given: the units where it says {units}, else after it, and no {grep} (it looks at all of them: until §95 no test said so)
  assert.deepEqual(commandAdapter({ run, format: 'junit', gate: ['x', '--list', '--grep={grep}'] }, '/R').gate!('/c', ['a', 'b'], '/d')!.argv, ['x', '--list', 'a', 'b']);
  assert.deepEqual(commandAdapter({ run, format: 'junit', gate: ['x', '{units}', '--list'] }, '/R').gate!('/c', ['a'], '/d')!.argv, ['x', 'a', '--list']);
});

test('command: discovery by glob or command, cases to units', async () => {
  const dir = tempDir('proctor-cmd-');
  for (const f of ['a.test.mjs', 'b.test.mjs', 'c.txt']) writeFileSync(join(dir, f), '');
  assert.deepEqual(await commandAdapter({ run: ['r'], discover: { glob: '*.test.mjs' }, format: 'tap' }, root).discover(dir), ['a.test.mjs', 'b.test.mjs']);
  assert.deepEqual(await commandAdapter({ run: ['r'], discover: ['node', '-e', "console.log('y\\nx\\n\\nx')"], format: 'tap' }, root).discover(dir), ['x', 'y']);
  assert.deepEqual(await commandAdapter({ run: ['r'], format: 'tap' }, root).discover(dir), ['.']);

  const units = ['e2e/cart.spec.ts', './pkg/a', 'tests/test_price.py'];
  assert.equal(unitOfCase('e2e/cart.spec.ts', units), 'e2e/cart.spec.ts');
  assert.equal(unitOfCase('cart.spec.ts', units), 'e2e/cart.spec.ts'); // Playwright's JUnit: relative to testDir
  assert.equal(unitOfCase('pkg/a', units), './pkg/a');
  assert.equal(unitOfCase('tests/test_price', units), 'tests/test_price.py'); // pytest's xunit2 module
  assert.equal(unitOfCase('other.ts', units), undefined);
  assert.equal(unitOfCase(undefined, ['.']), '.');

  const a = commandAdapter({ run: ['r'], discover: { glob: '*' }, format: 'tap' }, root);
  const cs: TestCase[] = [
    { suite: 's', file: 'cart.spec.ts', name: ['x'], status: 'passed', ms: 10 },
    { suite: 's', file: 'cart.spec.ts', name: ['y'], status: 'failed', ms: 5 },
    { suite: 's', file: 'pkg/a', name: ['z'], status: 'passed', ms: 7 },
    { suite: 's', file: 'nowhere', name: ['w'], status: 'passed', ms: 1 },
  ];
  assert.deepEqual(a.parse('/c', '/o', '', cs, units), [
    { path: 'e2e/cart.spec.ts', ms: 15, ok: false },
    { path: './pkg/a', ms: 7, ok: true },
  ]);
});

test('discovery keys: a glob by its files, a tree by its paths, manifests and Go build constraints', () => {
  const dir = tempDir('proctor-key-');
  mkdirSync(join(dir, 'tests'));
  mkdirSync(join(dir, 'target'));
  writeFileSync(join(dir, 'tests/a_test.go'), 'x');
  writeFileSync(join(dir, 'Cargo.toml'), '[package]');
  const a = commandAdapter({ run: ['r'], discover: { glob: 'tests/*_test.go' }, format: 'tap' }, root);
  const glob0 = a.discoveryKey!(dir);
  const tree0 = treeKey(dir);
  // an edit inside a test file, or anything in a build directory: the same keys
  writeFileSync(join(dir, 'tests/a_test.go'), 'y');
  writeFileSync(join(dir, 'target/out.rlib'), '');
  assert.equal(a.discoveryKey!(dir), glob0);
  assert.equal(treeKey(dir), tree0);
  // a test file added: both change
  writeFileSync(join(dir, 'tests/b_test.go'), '');
  assert.notEqual(a.discoveryKey!(dir), glob0);
  const tree1 = treeKey(dir);
  assert.notEqual(tree1, tree0);
  // a manifest's text changes the tree's key (a [[test]] target)
  writeFileSync(join(dir, 'Cargo.toml'), '[package]\n[[test]]');
  const tree2 = treeKey(dir);
  assert.notEqual(tree2, tree1);
  // a Go test file's build constraints say whether go builds it: they change the key, its body does not
  writeFileSync(join(dir, 'tests/b_test.go'), '// a comment\n\npackage t\n\nfunc TestB() {}\n');
  const tree3 = treeKey(dir);
  writeFileSync(join(dir, 'tests/b_test.go'), '// a comment\n\npackage t\n\nfunc TestB() { _ = 1 }\n//go:build later\n');
  assert.equal(treeKey(dir), tree3);
  writeFileSync(join(dir, 'tests/b_test.go'), '//go:build integration\n\npackage t\n\nfunc TestB() {}\n');
  assert.notEqual(treeKey(dir), tree3);
  // a discovery command has no key of its own (the tree's)
  assert.equal(commandAdapter({ run: ['r'], discover: ['ls'], format: 'tap' }, root).discoveryKey, undefined);
});

test("command: a batch's overhead is its time less its units' as its runner takes them, in the batch's order (§97)", async () => {
  const dir = tempDir('proctor-order-');
  // a runner that says each unit took the milliseconds after its name's dash, at once
  writeFileSync(join(dir, 'says.mjs'), [
    "console.log('TAP version 14');",
    'const us = process.argv.slice(2);',
    "for (const [i, u] of us.entries()) console.log(`ok ${i + 1} - ${u}\\n  ---\\n  duration_ms: ${u.split('-')[1]}\\n  location: '${u}:1:1'\\n  ...`);",
    'console.log(`1..${us.length}`);',
  ].join('\n'));
  const config: Config = { cores: 2, services: [], suites: [{ name: 'say', adapter: 'command', cwd: '.', command: { run: ['node', join(dir, 'says.mjs'), '{units}'], discover: { glob: '*' }, format: 'tap' } }] };
  const run = async (paths: string[]) => {
    const plan = { strategy: 'parallel', cores: 2, admitCores: 2, batches: [{ id: 'b', suite: 'say', units: paths.map((path) => ({ suite: 'say', path })), workers: 2, estMs: 1 }], schedule: [], estMakespanMs: 0, lowerBound: {} } as unknown as Plan;
    const r = await execute({
      root: dir, runId: 'r', runDir: join(dir, `run-${paths[0]}`), config, plan, history: new History(join(dir, 'history.json')), adapters: new Map([['say', commandAdapter(config.suites[0].command!, root)]]),
      variant: (s) => s, learn: false, env: {}, log: () => {}, measureCpu: false,
    });
    const b = r.batches[0];
    assert.deepEqual(b.units.map((u) => [u.path, u.ms]).sort(), [['a-1000', 1000], ['b-1000', 1000], ['c-20000', 20000]]);
    return { wall: b.endMs - b.startMs, residual: b.residualMs };
  };
  // (the overhead counts from the process's spawn, a little before the batch's start: §103 saw 2.4ms
  // under load; far less than the 1s the two orders differ by)
  const slack = 200;
  // the long one last: two workers take a and b, then c: 21s of the units' time, not LPT's 20s
  const last = await run(['a-1000', 'b-1000', 'c-20000']);
  assert.ok(last.residual <= last.wall - 21000 + slack, `${last.residual} ${last.wall}`);
  // the long one first: LPT's
  const first = await run(['c-20000', 'a-1000', 'b-1000']);
  assert.ok(first.residual <= first.wall - 20000 + slack && first.residual > first.wall - 20900, `${first.residual} ${first.wall}`);
});

test('command: the executor reads a stream as it comes and reports each case before the batch ends', async () => {
  const dir = tempDir('proctor-run-');
  const config: Config = {
    cores: 2,
    services: [],
    suites: [{ name: 'fake', adapter: 'command', cwd: '.', defaultWorkers: 1, command: { run: ['node', join(root, 'test/data/fake-tap.mjs'), '{units}'], discover: { glob: '*' }, format: 'tap' } }],
  };
  const units: Unit[] = ['one', 'two', 'FAIL-three'].map((path) => ({ suite: 'fake', path }));
  const history = new History(join(dir, 'history.json'));
  const adapter = commandAdapter(config.suites[0].command!, root);
  const ctx = { config, units: new Map([['fake', units]]), est: history.estimates(config, (s) => s, () => 50), demand: 'workers' as const };
  const plan = makePlan(ctx, 'parallel');
  const seen: { c: TestCase; t: number }[] = [];
  const r = await execute({
    root: dir, runId: 'r', runDir: join(dir, 'run'), config, plan, history, adapters: new Map([['fake', adapter]]),
    variant: (s) => s, learn: false, env: {}, log: () => {}, measureCpu: false,
    onCase: (c) => seen.push({ c, t: Date.now() }),
  });
  const b = r.batches[0];
  assert.equal(seen.length, 6);
  assert.deepEqual(seen.map((x) => [x.c.file, x.c.name.join(' > '), x.c.status]).slice(0, 2), [['one', 'one > one works', 'passed'], ['one', 'one > one edge', 'passed']]);
  assert.deepEqual(b.cases!.map((c) => c.status), ['passed', 'passed', 'passed', 'passed', 'passed', 'failed']);
  // the first unit's cases came while the runner still slept between units
  assert.ok(r.epochMs! + b.endMs - seen[0].t > 400, `${r.epochMs! + b.endMs - seen[0].t}ms before the end`);
  assert.deepEqual(b.units.map((u) => [u.path, u.ok]), [['one', true], ['two', true], ['FAIL-three', false]]);
  assert.equal(b.code, 1);
});

test('command: a plain node --test command runs a subtest of a test() by naming its parent too (--test-name-pattern runs no parent that does not match)', async () => {
  const dir = tempDir('proctor-parents-run-');
  writeFileSync(
    join(dir, 'a.test.mjs'),
    [
      "import { test, describe, it } from 'node:test';",
      "test('two subs', async (t) => {",
      "  await t.test('s1', () => {});",
      "  await t.test('s2', () => {});",
      '});',
      "describe('group', () => {",
      "  it('inner a', () => {});",
      "  it('inner b', () => {});",
      '});',
      "test('other', () => {});",
    ].join('\n'),
  );
  // (env -u: not as a child of the node --test this runs under)
  const run = ['env', '-u', 'NODE_TEST_CONTEXT', process.execPath, '--test', '--test-reporter=tap', '--test-name-pattern={grep}', '{units}'];
  const config: Config = { cores: 2, services: [], suites: [{ name: 'n', adapter: 'command', cwd: '.', defaultWorkers: 1, command: { run, discover: { glob: '*.test.mjs' }, format: 'tap' } }] };
  const units: Unit[] = [{ suite: 'n', path: 'a.test.mjs', tests: [['two subs', 's1'], ['group', 'inner a']] }];
  const history = new History(join(dir, 'history.json'));
  const ctx = { config, units: new Map([['n', units]]), est: history.estimates(config, (s) => s, () => 50), demand: 'workers' as const };
  const r = await execute({
    root: dir, runId: 'r', runDir: join(dir, 'run'), config, plan: makePlan(ctx, 'parallel'), history, adapters: new Map([['n', commandAdapter(config.suites[0].command!, root)]]),
    variant: (s) => s, learn: false, env: {}, log: () => {}, measureCpu: false,
  });
  // the parent and its subtests (s2 too: more than chosen), the describe's member alone
  assert.deepEqual(r.batches[0].cases!.filter((c) => c.status === 'passed').map((c) => c.name.join(' > ')).sort(), ['group > inner a', 'two subs > s1', 'two subs > s2']);
});
