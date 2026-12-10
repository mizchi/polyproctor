import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { commandAdapter, unitOfCase } from '../src/adapters.ts';
import { execute } from '../src/executor.ts';
import { History } from '../src/history.ts';
import type { Config, Unit } from '../src/model.ts';
import { plan as makePlan } from '../src/planner.ts';
import type { TestCase } from '../src/results.ts';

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

test('command: discovery by glob or command, cases to units', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pts-cmd-'));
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

test('command: the executor reads a stream as it comes and reports each case before the batch ends', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pts-run-'));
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
