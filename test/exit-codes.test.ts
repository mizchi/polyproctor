// What ppr's exit code says (src/cli.ts, the head): 0 passed, 1 a test failed or none ran, 2 a usage
// or config error (one line `error: ...` and its fix, no stack), 3 ppr's own error (its stack). And
// a run that finds or reports no test does not pass (--pass-with-no-tests lets it).

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempDir } from './tmp.ts';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const ppr = (dir: string, ...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8' });

/** a suite of TAP files: each unit's runner prints what the unit file holds */
function project(glob = 'tests/*.t') {
  const dir = tempDir('proctor-exit-');
  writeFileSync(join(dir, 'cfg.json'), JSON.stringify({ cores: 1, services: [], suites: [{ name: 's', adapter: 'command', cwd: '.', defaultWorkers: 1, command: { run: ['node', 't.mjs', '{units}'], discover: { glob }, format: 'tap' } }] }));
  writeFileSync(join(dir, 't.mjs'), "import { readFileSync } from 'node:fs';\nconst out = process.argv.slice(2).map((f) => readFileSync(f, 'utf8')).join('');\nprocess.stdout.write(out);\nprocess.exitCode = /^not ok/m.test(out) ? 1 : 0;\n");
  mkdirSync(join(dir, 'tests'));
  return dir;
}

/** a usage error: exit 2, `error: ...` first, the fix after, and no stack */
function usage(r: ReturnType<typeof ppr>, what: RegExp) {
  assert.equal(r.status, 2, r.stderr);
  const lines = r.stderr.trim().split('\n');
  assert.match(lines[0], /^error: /);
  assert.match(lines[0], what);
  assert.ok(!/^\s+at /m.test(r.stderr), `no stack:\n${r.stderr}`);
}

test('exit 0 when the tests pass, 1 when one fails', () => {
  const dir = project();
  writeFileSync(join(dir, 'tests', 'a.t'), 'TAP version 13\nok 1 - a\n1..1\n');
  assert.equal(ppr(dir, 'run', '--config', 'cfg.json').status, 0);
  writeFileSync(join(dir, 'tests', 'a.t'), 'TAP version 13\nnot ok 1 - a\n1..1\n');
  assert.equal(ppr(dir, 'run', '--config', 'cfg.json').status, 1);
});

test('discovery command: changing the contents of its list picks up an existing failing test', () => {
  const dir = project();
  const cfg = join(dir, 'cfg.json');
  const config = JSON.parse(readFileSync(cfg, 'utf8'));
  config.suites[0].command.discover = ['node', 'list.mjs'];
  writeFileSync(cfg, JSON.stringify(config));
  writeFileSync(join(dir, 'list.mjs'), "import { readFileSync } from 'node:fs'; process.stdout.write(readFileSync('list.txt'));");
  writeFileSync(join(dir, 'tests/a.t'), 'ok 1 - a\n');
  writeFileSync(join(dir, 'tests/b.t'), 'not ok 2 - b\n');
  writeFileSync(join(dir, 'list.txt'), 'tests/a.t\n');
  const run = () => ppr(dir, 'run', '--config', 'cfg.json');
  const before = run();
  assert.equal(before.status, 0, before.stderr);
  writeFileSync(join(dir, 'list.txt'), 'tests/a.t\ntests/b.t\n');
  const after = run();
  assert.equal(after.status, 1, after.stdout + after.stderr);
  assert.match(after.stdout, /verdicts: 1 passed, 1 failed/);
});

test('--shard-plan: every shard rejects a stale assignment before executing anything', () => {
  const dir = project();
  for (const name of ['a', 'b']) writeFileSync(join(dir, 'tests', name + '.t'), 'ok 1 - ' + name + '\n');
  const save = () => {
    const r = ppr(dir, 'shards', '2', '--config', 'cfg.json', '--out', 'split.json');
    assert.equal(r.status, 0, r.stderr);
  };
  const run = (i: number) => ppr(dir, 'run', '--config', 'cfg.json', '--shard', i + '/2', '--shard-plan', 'split.json');
  save();
  writeFileSync(join(dir, 'tests/new.t'), 'not ok 1 - new\n');
  for (const i of [1, 2]) {
    const r = run(i);
    usage(r, /--shard-plan.*new\.t/);
    assert.match(r.stderr, /fix: .*shards 2/);
  }
  assert.equal(existsSync(join(dir, '.proctor/cfg/runs')), false);
  save();
  assert.deepEqual([run(1).status, run(2).status].sort(), [0, 1]);
});

test('--shard-plan: reject duplicate, unknown or corrupt assignments and malformed input', () => {
  const dir = project();
  for (const name of ['a', 'b']) writeFileSync(join(dir, 'tests', name + '.t'), 'ok 1 - ' + name + '\n');
  const path = join(dir, 'split.json');
  assert.equal(ppr(dir, 'shards', '2', '--config', 'cfg.json', '--out', path).status, 0);
  const plan = JSON.parse(readFileSync(path, 'utf8'));
  usage(ppr(dir, 'run', '--config', 'cfg.json', '--shard-plan', path), /--shard-plan requires --shard/);
  const [a, b] = plan.shards;
  const check = (text: string) => {
    writeFileSync(path, text);
    usage(ppr(dir, 'run', '--config', 'cfg.json', '--shard', '1/2', '--shard-plan', path), /--shard-plan/);
  };
  check(JSON.stringify({ ...plan, shards: [a, a] }));
  check(JSON.stringify({ ...plan, shards: [a, { s: [...b.s, { suite: 's', path: 'tests/old.t' }] }] }));
  check(JSON.stringify({ ...plan, shards: [b, a] }));
  check(JSON.stringify({ ...plan, shards: [a] }));
  check('{');
});

test('--shard-plan: a full assignment cannot add units outside the run selection', () => {
  const dir = project();
  const cfg = join(dir, 'cfg.json');
  const config = JSON.parse(readFileSync(cfg, 'utf8'));
  const other = structuredClone(config.suites[0]);
  other.name = 'other';
  other.command.discover.glob = 'others/*.t';
  config.suites.push(other);
  writeFileSync(cfg, JSON.stringify(config));
  mkdirSync(join(dir, 'others'));
  writeFileSync(join(dir, 'tests/a.t'), 'ok 1 - selected\n');
  writeFileSync(join(dir, 'others/b.t'), 'not ok 1 - excluded\n');
  assert.equal(ppr(dir, 'shards', '1', '--config', cfg, '--out', 'split.json').status, 0);
  for (const args of [['--shard-plan', 'split.json'], []]) {
    const r = ppr(dir, 'run', '--config', cfg, '--only', 's', '--affected', '--shard', '1/1', ...args);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /verdicts: 1 passed, 0 failed/);
  }
});

test('--mutator-selection: only the named suite breaks ties, including with --affected', () => {
  const dir = project();
  const suites = ['a', 'b'].map((name) => ({
    name, cwd: '.', adapter: 'command', defaultWorkers: 1,
    command: { run: ['node', 'log.mjs', name, '{units}'], discover: { glob: 'tests/*.t' }, format: 'tap' },
  }));
  writeFileSync(join(dir, 'cfg.json'), JSON.stringify({ cores: 1, suites }));
  writeFileSync(join(dir, 'log.mjs'), `import { writeFileSync } from 'node:fs';
const [suite, ...files] = process.argv.slice(2);
writeFileSync(suite + '.json', JSON.stringify(files));
console.log('TAP version 13');
files.forEach((file, i) => console.log('ok ' + (i + 1) + ' - ' + file));
console.log('1..' + files.length);`);
  const files = ['tests/a.t', 'tests/b.t', 'tests/c.t'];
  for (const file of files) writeFileSync(join(dir, file), '');
  writeFileSync(join(dir, 'hints.json'), JSON.stringify({
    files, killers: [{ test: 'tests/b.t#exact', file: 'tests/b.t', kills: 2 }, { file: 'missing.t', kills: 1 }],
    covering: [{ file: 'tests/c.t', covers: 8 }], changedTests: [],
  }));
  const run = (...args: string[]) => {
    const r = ppr(dir, 'run', '--config', 'cfg.json', '--strategy', 'sequential', '--no-learn', '--no-record', ...args);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    return suites.map((s) => JSON.parse(readFileSync(join(dir, s.name + '.json'), 'utf8')));
  };
  const hints = ['--mutator-selection', 'b=hints.json'];
  const metrics = () => JSON.parse(readFileSync(join(dir, '.proctor', 'cfg', 'kpi.jsonl'), 'utf8').trim().split('\n').at(-1)!).mutation;
  assert.deepEqual(run('--affected'), [files, files]);
  assert.equal(metrics(), undefined);
  assert.deepEqual(run('--affected', ...hints), [files, [files[1], files[0], files[2]]]);
  assert.deepEqual(metrics(), { matchedUnits: 1, mixedTies: 1 });
  assert.deepEqual(run('--order', 'makespan', ...hints), [files, files]);
  assert.equal(metrics(), undefined);
  // v1 reads the file-level detections. No runner ids or human-readable reasons are needed.
  const detection = { source: 'lib/a.ts', scopeId: 'double', file: 'tests/c.t', kills: 2, fullMatrixKills: 0 };
  writeFileSync(join(dir, 'hints.json'), JSON.stringify({ schemaVersion: 1, basis: 'snapshot', detections: [detection] }));
  assert.deepEqual(run('--affected', ...hints), [files, [files[2], files[0], files[1]]]);
  assert.deepEqual(metrics(), { matchedUnits: 1, mixedTies: 1 });
  const plan = ppr(dir, 'plan', '--config', 'cfg.json', '--order', 'fail-first', '--strategy', 'sequential', ...hints);
  assert.equal(plan.status, 0, plan.stderr);
  assert.match(plan.stdout, /mutation detections: 1 matched unit, 1 mixed tie$/m);
  const one = ppr(dir, 'plan', '--config', 'cfg.json', '--order', 'fail-first', '--only', 'a', '--json', ...hints);
  assert.equal(one.status, 0, one.stderr);
  assert.deepEqual(JSON.parse(one.stdout).mutation, { matchedUnits: 0, mixedTies: 0 });
  usage(ppr(dir, 'plan', '--config', 'cfg.json', '--affected', '--only', 'oops', ...hints), /no suite oops/);
  writeFileSync(join(dir, 'hints.json'), JSON.stringify({ schemaVersion: 1, basis: 'static', detections: [] }));
  assert.deepEqual(run('--affected', ...hints), [files, files]);
  assert.deepEqual(metrics(), { matchedUnits: 0, mixedTies: 0 });
});

test('--mutator-since: pay for a report once, only when a tied file can start earlier', () => {
  const dir = project();
  const cwd = join(dir, 'app');
  mkdirSync(join(cwd, 'node_modules/.bin'), { recursive: true });
  const files = ['a.t', 'b.t', 'c.t', 'd.t'];
  for (const file of files) writeFileSync(join(cwd, file), '');
  const suite = { name: 'js', cwd: 'app', adapter: 'command', command: {
    discover: { glob: '*.t' }, run: ['node', 'run.mjs', '{units}'], format: 'tap',
  } };
  writeFileSync(join(dir, 'cfg.json'), JSON.stringify({ cores: 4, suites: [suite] }));
  writeFileSync(join(cwd, 'run.mjs'), `import { appendFileSync } from 'node:fs';
const files = process.argv.slice(2);
appendFileSync('ran', JSON.stringify(files) + '\\n');
console.log('TAP version 13');
files.forEach((f,i) => console.log('ok ' + (i+1) + ' - ' + f));
console.log('1..' + files.length);`);
  writeFileSync(join(cwd, 'node_modules/.bin/mutator'), `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
appendFileSync('calls', JSON.stringify(process.argv.slice(2)) + '\\n');
console.log(JSON.stringify({schemaVersion:1, basis:'snapshot', detections:[{file:'d.t', kills:1}]}));`, { mode: 0o755 });
  const args = ['--config', 'cfg.json', '--affected', '--mutator-since', 'js=HEAD~2'];
  const plan = (...extra: string[]) => {
    const r = ppr(dir, 'plan', ...args, '--json', ...extra);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const calls = () => readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(plan('--order', 'makespan').mutation, undefined);
  for (const shape of ['js=1x4', 'js=4x1']) {
    assert.deepEqual(plan('--shapes', shape).mutation, { matchedUnits: 0, mixedTies: 0, selectionMs: 0, generatedSuites: [] });
  }
  const together = ppr(dir, 'plan', ...args, '--shapes', 'js=1x4');
  assert.match(together.stdout, /mutator select-tests: skipped/);
  assert.equal(existsSync(join(cwd, 'calls')), false);
  const split = plan('--shapes', 'js=2x1');
  assert.deepEqual(split.mutation.generatedSuites, ['js']);
  assert.equal(split.mutation.matchedUnits, 1);
  assert.equal(split.mutation.mixedTies, 1);
  assert.ok(split.mutation.selectionMs > 0);
  assert.deepEqual(calls(), [['select-tests', '--since', 'HEAD~2', '--format', 'json']]);
  const run = ppr(dir, 'run', ...args, '--shapes', 'js=1x1', '--no-record', '--no-learn');
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, 'ran'), 'utf8')), ['d.t', 'a.t', 'b.t', 'c.t']);
  assert.equal(calls().length, 2);
  const detail = ppr(dir, 'plan', ...args, '--shapes', 'js=1x1');
  assert.match(detail.stdout, /mutator select-tests: js in \d+ ms/);
  const kpi = JSON.parse(readFileSync(join(dir, '.proctor/cfg/kpi.jsonl'), 'utf8').trim());
  assert.deepEqual(kpi.mutation.generatedSuites, ['js']);
  assert.ok(kpi.mutation.selectionMs > 0 && kpi.mutation.selectionMs <= kpi.startupMs);
});

test('--mutator-cache: reuse only the same ref, tree, configuration and snapshot', () => {
  const dir = project();
  const write = (file: string, text: string) => writeFileSync(join(dir, file), text);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir });
  for (const d of ['node_modules/.bin', '.mutator/scopes']) mkdirSync(join(dir, d), { recursive: true });
  write('.gitignore', '.mutator/\n.proctor/\nnode_modules/\nrunner.json\n');
  write('tests/a.t', 'a');
  write('tests/b.t', 'b');
  write('mutator.config.json', '{}');
  const snapshot = '.mutator/scopes/sample.json';
  write(snapshot, JSON.stringify({ envFiles: ['runner.json'] }));
  const bin = join(dir, 'node_modules/.bin/mutator');
  writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync('.mutator/calls', 'x');
const file = fs.readFileSync('tests/a.t', 'utf8') === 'a' ? 'tests/b.t' : 'tests/a.t';
console.log(JSON.stringify({schemaVersion:1,basis:'snapshot',detections:[{file,kills:1}]}));`, { mode: 0o755 });
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base');
  const plan = (ref = 'HEAD') => {
    const r = ppr(dir, 'plan', '--config', 'cfg.json', '--affected', '--mutator-since', 's=' + ref, '--mutator-cache', '--json');
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const first = plan();
  assert.deepEqual(first.mutation.generatedSuites, ['s']);
  const hit = plan();
  assert.deepEqual(hit.mutation.generatedSuites, []);
  assert.deepEqual(hit.mutation.cachedSuites, ['s']);
  assert.deepEqual(hit.batches, first.batches);
  assert.equal(hit.batches[0].units[0].path, 'tests/b.t');
  write('tests/a.t', 'A');
  assert.equal(plan().batches[0].units[0].path, 'tests/a.t');
  for (const [file, content] of [['untracked.ts', 'a'], ['untracked.ts', 'b'], ['runner.json', '{}'], [snapshot, '{}'], ['mutator.config.json', '{"runner":"vitest"}']]) {
    write(file, content);
    assert.deepEqual(plan().mutation.generatedSuites, ['s']);
  }
  assert.deepEqual(plan('HEAD~0').mutation.generatedSuites, ['s']);
  assert.equal(readFileSync(join(dir, '.mutator/calls'), 'utf8'), 'xxxxxxxx');
  git('add', 'untracked.ts');
  assert.deepEqual(plan('HEAD~0').mutation.generatedSuites, ['s']);
  assert.deepEqual(plan('HEAD~0').mutation.cachedSuites, ['s']);
  write('mutator.config.js', 'export default {}');
  assert.deepEqual(plan().mutation.generatedSuites, ['s']);
  assert.deepEqual(plan().mutation.generatedSuites, ['s']);
});

test('--mutator-since: reject ambiguous input and fail before running tests if selection fails', () => {
  const dir = project();
  for (const file of ['a.t', 'b.t']) writeFileSync(join(dir, 'tests', file), '');
  const run = (...args: string[]) => ppr(dir, 'run', '--config', 'cfg.json', '--order', 'fail-first', '--strategy', 'sequential', '--mutator-since', ...args);
  usage(run('s='), /SUITE=REF/);
  usage(run('bad=HEAD'), /no suite bad/);
  usage(run('s=HEAD', '--mutator-since', 's=HEAD^'), /duplicate suite s/);
  writeFileSync(join(dir, 'empty.json'), JSON.stringify({ killers: [] }));
  usage(run('s=HEAD', '--mutator-selection', 's=empty.json'), /duplicate suite s/);
  usage(run('s=--other'), /expected a Git ref/);
  mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
  writeFileSync(join(dir, 'node_modules/.bin/mutator'), '#!/usr/bin/env node\nconsole.error("snapshot incompatible"); process.exit(1);', { mode: 0o755 });
  usage(run('s=HEAD'), /--mutator-since.*snapshot incompatible/);
  writeFileSync(join(dir, 'node_modules/.bin/mutator'), '#!/usr/bin/env node\nconsole.log("invalid")');
  usage(run('s=HEAD'), /--mutator-since.*not valid JSON/);
  assert.equal(existsSync(join(dir, '.proctor/cfg/runs')), false);
});

test('--mutator-selection: bad input is a usage error before running the tests', () => {
  const dir = project();
  const plan = (arg: string) => ppr(dir, 'plan', '--config', 'cfg.json', '--order', 'fail-first', '--mutator-selection', arg);
  usage(plan('other=unknown.json'), /no suite other/);
  usage(plan('s=unknown.json'), /unknown\.json/);
  writeFileSync(join(dir, 'bad.json'), JSON.stringify({ killers: [{ file: 1, kills: 2 }] }));
  usage(plan('s=bad.json'), /killers/);
  const bad = (data: object, what: RegExp) => {
    writeFileSync(join(dir, 'bad.json'), JSON.stringify({ killers: [], ...data }));
    usage(plan('s=bad.json'), what);
  };
  bad({ schemaVersion: 2 }, /schemaVersion/);
  bad({ schemaVersion: 1, basis: 'snapshot' }, /detections/);
  bad({ schemaVersion: 1, basis: 'snapshot', detections: [{ file: 'a.t', kills: 0 }] }, /detections/);
  bad({ schemaVersion: 1, basis: 'static', detections: [{ file: 'a.t', kills: 1 }] }, /static/);
});

test('exit 2, one line and its fix: an unknown flag, a bad value, an unknown command, a config not there or not JSON', () => {
  const dir = project();
  writeFileSync(join(dir, 'tests', 'a.t'), 'TAP version 13\nok 1 - a\n1..1\n');
  const unknown = ppr(dir, 'run', '--config', 'cfg.json', '--no-such-flag');
  usage(unknown, /--no-such-flag/);
  assert.match(unknown.stderr, /^ {2}fix: /m);
  usage(ppr(dir, 'run', '--config', 'cfg.json', '--order', 'sideways'), /--order must be one of makespan, fail-first/);
  usage(ppr(dir, 'frobnicate', '--config', 'cfg.json'), /unknown command frobnicate/);
  const missing = ppr(dir, 'run', '--config', 'nope.json');
  usage(missing, /no config at nope\.json/);
  assert.match(missing.stderr, /^ {2}fix: /m);
  writeFileSync(join(dir, 'bad.json'), '{\n  "suites": [,]\n}\n');
  usage(ppr(dir, 'run', '--config', 'bad.json'), /bad\.json is not JSON/);
  writeFileSync(join(dir, 'empty.json'), '{}\n');
  usage(ppr(dir, 'run', '--config', 'empty.json'), /has no "suites" list/);
});

test('exit 2 for a suite its adapter cannot run: no name, a name twice, an unknown adapter, a command with no run or format (§91)', () => {
  const dir = project();
  writeFileSync(join(dir, 'tests', 'a.t'), 'TAP version 13\nok 1 - a\n1..1\n');
  const good = { name: 's', adapter: 'command', cwd: '.', command: { run: ['node', 't.mjs', '{units}'], discover: { glob: 'tests/*.t' }, format: 'tap' } };
  const config = (f: string, ...suites: unknown[]) => {
    writeFileSync(join(dir, f), JSON.stringify({ cores: 1, services: [], suites }));
    return ppr(dir, 'run', '--config', f);
  };
  usage(config('a.json', { ...good, name: undefined }), /a\.json: suites\[0\] has no "name"/);
  usage(config('b.json', good, { ...good }), /b\.json: suites\[1\] \(s\): another suite is named s too/);
  usage(config('c.json', { ...good, adapter: 'jest' }), /suites\[0\] \(s\): "adapter" must be one of vitest, playwright, e2e, pytest, go, cargo, command, not "jest"/);
  const noRun = config('d.json', { ...good, command: { format: 'tap' } });
  usage(noRun, /adapter 'command' needs "command": \{ "run"/);
  assert.match(noRun.stderr, /^ {2}fix: /m);
  usage(config('e.json', { ...good, command: { ...good.command, format: 'xml' } }), /"command\.format" must be one of tap, junit, .*not "xml"/);
  assert.equal(config('f.json', good).status, 0);
});

test('exit 2 for a suite whose cwd or runner is not there, before it runs (§94)', () => {
  const dir = project();
  writeFileSync(join(dir, 'tests', 'a.t'), 'TAP version 13\nok 1 - a\n1..1\n');
  const good = { name: 's', adapter: 'command', cwd: '.', command: { run: ['node', 't.mjs', '{units}'], discover: { glob: 'tests/*.t' }, format: 'tap' } };
  const config = (f: string, suite: unknown, cmd = 'run') => {
    writeFileSync(join(dir, f), JSON.stringify({ cores: 1, services: [], suites: [suite] }));
    return ppr(dir, cmd, '--config', f);
  };
  // (exit 3 by ppr's own TypeError before; a cwd not there ended ppr by spawn /bin/sh ENOENT, exit 1)
  usage(config('a.json', { ...good, cwd: undefined }), /a\.json: suites\[0\] \(s\) has no "cwd"/);
  const nope = config('b.json', { ...good, cwd: 'nope' });
  usage(nope, /b\.json: suites\[0\] \(s\): "cwd" "nope" is not a directory \(.*\/nope\)/);
  assert.match(nope.stderr, /^ {2}fix: give the directory its runner runs in, relative to the config's directory/m);
  usage(config('b.json', { ...good, cwd: 'nope' }, 'discover'), /"cwd" "nope" is not a directory/);
  writeFileSync(join(dir, 'a-file'), '');
  usage(config('c.json', { ...good, cwd: 'a-file' }), /"cwd" "a-file" is not a directory/);
  // a runner on no PATH, a path to none, a file it cannot run (all three ran as no test, exit 1)
  const run = (...argv: string[]) => ({ ...good, command: { ...good.command, run: [...argv, '{units}'] } });
  const noProgram = config('d.json', run('no-such-runner-x'));
  usage(noProgram, /d\.json: suite s: "command\.run" cannot start: no-such-runner-x is in no directory of PATH, nor in a node_modules\/\.bin from .* up/);
  assert.match(noProgram.stderr, /^ {2}fix: install the runner, or give its path/m);
  usage(config('e.json', run('./bin/nope')), /"command\.run" cannot start: .*\/bin\/nope is not there/);
  writeFileSync(join(dir, 'plain.sh'), '#!/bin/sh\nexec node t.mjs "$@"\n');
  usage(config('f.json', run('./plain.sh')), /"command\.run" cannot start: .*\/plain\.sh is not a file it can run/);
  // the plan needs no runner (a CI's planning job may have none); {root} is filled in, as the batch does
  assert.equal(config('d.json', run('no-such-runner-x'), 'plan').status, 0);
  writeFileSync(join(dir, 'run.sh'), '#!/bin/sh\nexec node t.mjs "$@"\n', { mode: 0o755 });
  const r = config('g.json', run('{root}/run.sh'));
  assert.equal(r.status, 0, r.stderr);
});

test('exit 3 for ppr\'s own error: its stack, and that it is not a test failure', () => {
  const dir = project();
  writeFileSync(join(dir, 'tests', 'a.t'), 'TAP version 13\nok 1 - a\n1..1\n');
  assert.equal(ppr(dir, 'run', '--config', 'cfg.json').status, 0);
  // its own state, broken: not the person's error, nor a test's
  writeFileSync(join(dir, '.proctor', 'cfg', 'history.json'), '{');
  const r = ppr(dir, 'run', '--config', 'cfg.json');
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stderr, /^\s+at /m);
  assert.match(r.stderr, /internal error \(exit 3\), not a test failure/);
});

test('a suite that finds no tests fails the run (exit 2: its discovery is wrong), unless --pass-with-no-tests', () => {
  const dir = project('nothing/*.t');
  const r = ppr(dir, 'run', '--config', 'cfg.json');
  usage(r, /suite s found no tests/);
  assert.match(r.stderr, /fix: fix the suite's discovery in cfg\.json, or pass --pass-with-no-tests/);
  const ok = ppr(dir, 'run', '--config', 'cfg.json', '--pass-with-no-tests');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stderr, /no tests: suite s found none \(--pass-with-no-tests\)/);
});

test('the KPI identifies a silent suite even when a different suite reports a failure', () => {
  const dir = project();
  const cfg = join(dir, 'cfg.json');
  const { suites: [suite] } = JSON.parse(readFileSync(cfg, 'utf8'));
  writeFileSync(cfg, JSON.stringify({ cores: 1, suites: [suite, { ...suite, name: 'empty', command: { ...suite.command, run: ['node', '-e', "console.log('TAP version 13\\n1..0')", '{units}'] } }] }));
  writeFileSync(join(dir, 'tests', 'a.t'), 'TAP version 13\nnot ok 1 - a\n1..1\n');
  const r = ppr(dir, 'run', '--config', 'cfg.json');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^no tests: suite empty ran 1 units/m);
  const kpi = JSON.parse(readFileSync(join(dir, '.proctor', 'cfg', 'kpi.jsonl'), 'utf8'));
  assert.equal(kpi.failed.length, 1);
  assert.deepEqual(kpi.silentSuites, ['empty']);
});

test('a suite whose units ran whole and reported no test fails the run (exit 1), unless --pass-with-no-tests', () => {
  const dir = project();
  // a runner that found no test in its file: TAP's empty plan
  writeFileSync(join(dir, 'tests', 'a.t'), 'TAP version 13\n1..0\n');
  const r = ppr(dir, 'run', '--config', 'cfg.json');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^no tests: suite s ran 1 units and they reported no test \(--pass-with-no-tests allows it\)$/m);
  assert.equal(ppr(dir, 'run', '--config', 'cfg.json', '--pass-with-no-tests').status, 0);
  // a skipped test is a test the runner found
  writeFileSync(join(dir, 'tests', 'a.t'), 'TAP version 13\nok 1 - a # SKIP not here\n1..1\n');
  assert.equal(ppr(dir, 'run', '--config', 'cfg.json').status, 0);
});
