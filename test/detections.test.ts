import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Plan, SuiteSpec } from '../src/model.ts';
import { tempDir } from './tmp.ts';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

function fixture(adapter: SuiteSpec['adapter']) {
  const dir = tempDir('ppr-detections-');
  for (const name of ['app', 'reports']) mkdirSync(join(dir, name));
  const write = (path: string, data: string | object) => writeFileSync(join(dir, path), typeof data === 'string' ? data : JSON.stringify(data));
  const command = { run: ['node', 'run.mjs', '{units}'], discover: { glob: '*.t' }, format: 'tap' };
  write('proctor.config.json', { cores: 1, suites: [{ name: 's', cwd: 'app', adapter, ...(adapter === 'command' && { command }) }] });
  const invoke = (...args: string[]) => spawnSync(process.execPath, [cli, 'plan', '--json', '--order', 'fail-first', '--shapes', 's=1x1', '--detections', 's=reports/input.json', ...args], { cwd: dir, encoding: 'utf8' });
  const plan = (input: object) => {
    write('reports/input.json', input);
    const r = invoke();
    assert.equal(r.status, 0, r.stderr);
    const p: Plan = JSON.parse(r.stdout);
    return { hits: p.mutation?.matchedUnits, units: p.batches.flatMap((b) => b.units.map((u) => u.path)) };
  };
  const invalid = (input: object, message: RegExp, ...args: string[]) => {
    write('reports/input.json', input);
    const r = invoke(...args);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, message);
  };
  return { dir, write, plan, invalid };
}

test('unit detections only order existing units and require positive counts and one source per suite', () => {
  const { write, plan, invalid } = fixture('command');
  for (const f of ['a.t', 'b.t']) write('app/' + f, '');
  const base = { schemaVersion: 1, kind: 'units', detections: [{ unit: './b.t', kills: 1 }, { unit: 'missing', kills: 3 }] };
  assert.deepEqual(plan(base), { hits: 1, units: ['b.t', 'a.t'] });
  invalid({ ...base, schemaVersion: 2 }, /schemaVersion/);
  invalid({ ...base, detections: [{ unit: 'a.t', kills: 0 }] }, /positive/);
  invalid(base, /duplicate suite/, '--mutator-since', 's=HEAD');
});

test('Go evidence needs a passing baseline, then a named failed test in this module', () => {
  const { dir, write, plan, invalid } = fixture('go');
  write('app/go.mod', 'module example.org/m\n\ngo 1.24\n');
  for (const name of ['a', 'b']) {
    mkdirSync(join(dir, 'app', name));
    write('app/' + name + '/add_test.go', 'package ' + name + '\nimport "testing"\nfunc TestAdd(t *testing.T) {}\n');
  }
  const stream = (action: string) => ['example.org/m/b', 'example.org/other'].flatMap((pkg) =>
    [{ Package: pkg, Action: action, Test: 'TestAdd' }, { Package: pkg, Action: action }]).map((e) => JSON.stringify(e)).join('\n');
  const report = { schemaVersion: 1, kind: 'go-test', baseline: 'base.jsonl', mutants: ['edit.jsonl'] };
  write('reports/base.jsonl', stream('pass'));
  write('reports/edit.jsonl', stream('fail'));
  assert.deepEqual(plan(report), { hits: 1, units: ['./b', './a'] });
  write('reports/edit.jsonl', { Action: 'fail', Package: 'example.org/m/b', FailedBuild: 'example.org/m/b' });
  assert.deepEqual(plan(report), { hits: 0, units: ['./a', './b'] });
  write('reports/edit.jsonl', stream('fail').replaceAll('TestAdd', 'TestNew'));
  assert.equal(plan(report).hits, 0);
  write('reports/base.jsonl', stream('fail'));
  invalid(report, /baseline/);
  invalid({ ...report, baseline: '../app/go.mod' }, /outside/);
});

test('cargo-mutants: identify the failing target via cargo metadata, never the mutated source', () => {
  const { dir, write, plan, invalid } = fixture('cargo');
  for (const name of ['app/src', 'app/tests', 'reports/log']) mkdirSync(join(dir, name));
  write('app/Cargo.toml', '[package]\nname="demo"\nversion="0.1.0"\nedition="2021"\n[[test]]\nname="billing"\npath="tests/price.rs"\n');
  write('app/src/lib.rs', '');
  write('app/tests/price.rs', '');
  const base = { scenario: 'Baseline', summary: 'Success' };
  const caught = { scenario: { Mutant: { file: 'src/lib.rs' } }, summary: 'CaughtMutant', log_path: 'log/test.log' };
  const report = { outcomes: [base, caught, { ...caught, summary: 'Timeout', log_path: 'missing.log' }] };
  const log = 'test price ... FAILED\ntest result: FAILED. 0 passed; 1 failed; finished in 0.02s\n';
  write('reports/log/test.log', log + 'error: test failed, to rerun pass `-p demo --test billing`\n');
  assert.deepEqual(plan(report), { hits: 1, units: ['tests/price.rs', 'src/lib.rs'] });
  write('reports/log/test.log', log);
  assert.deepEqual(plan(report), { hits: 0, units: ['src/lib.rs', 'tests/price.rs'] });
  invalid({ outcomes: [caught] }, /baseline/);
  invalid({ outcomes: [base, { ...caught, log_path: '../app/Cargo.toml' }] }, /outside/);
});
