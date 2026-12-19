// --bail: the run stops at the first test that fails for good (src/executor.ts, ExecOptions.bail)

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempDir } from './tmp.ts';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const ppr = (dir: string, ...args: string[]) => spawnSync(process.execPath, [cli, 'run', '--config', join(dir, 'cfg.json'), ...args], { cwd: dir, encoding: 'utf8' });
const lastRun = (dir: string) => {
  const runs = join(dir, '.proctor', 'cfg', 'runs');
  return JSON.parse(readFileSync(join(runs, readdirSync(runs).sort().pop()!, 'result.json'), 'utf8'));
};

/** a TAP runner: each unit file holds {"ms", "fail", "once"}; its one test, after ms (once: fails the first time only) */
function tapProject(units: Record<string, { ms: number; fail?: boolean; once?: boolean }>) {
  const dir = tempDir('proctor-bail-');
  writeFileSync(
    join(dir, 'cfg.json'),
    JSON.stringify({ cores: 2, services: [], suites: [{ name: 's', adapter: 'command', cwd: '.', defaultWorkers: 1, maxWorkers: 1, command: { run: ['node', 't.mjs', '{units}'], discover: { glob: '*.t' }, format: 'tap' } }] }),
  );
  writeFileSync(
    join(dir, 't.mjs'),
    [
      "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
      "console.log('TAP version 13');",
      'let n = 0;',
      'let bad = false;',
      'for (const f of process.argv.slice(2)) {',
      "  const u = JSON.parse(readFileSync(f, 'utf8'));",
      '  await new Promise((r) => setTimeout(r, u.ms));',
      "  const fail = u.fail || (u.once && !existsSync(f + '.ran'));",
      "  if (u.once) writeFileSync(f + '.ran', '');",
      '  bad ||= fail;',
      "  console.log(`${fail ? 'not ok' : 'ok'} ${++n} - ${f}`);",
      '}',
      'console.log(`1..${n}`);',
      'process.exitCode = bad ? 1 : 0;',
      '',
    ].join('\n'),
  );
  for (const [name, u] of Object.entries(units)) writeFileSync(join(dir, name), JSON.stringify(u));
  return dir;
}

const runnersOf = (dir: string) =>
  readdirSync('/proc')
    .filter((f) => /^\d+$/.test(f))
    .filter((p) => {
      try {
        return readFileSync(`/proc/${p}/cmdline`, 'utf8').includes('t.mjs') && readFileSync(`/proc/${p}/environ`, 'utf8').includes(dir);
      } catch {
        return false;
      }
    });

test('--bail: the first test that fails for good stops the run: the batches running are killed, no other starts', () => {
  const units: Record<string, { ms: number; fail?: boolean }> = { 'a.t': { ms: 300, fail: true } };
  for (let i = 1; i <= 7; i++) units[`u${i}.t`] = { ms: 1500 };
  const dir = tapProject(units);
  // four batches of two, two at a time: some 5.5s for all; the failure is known by 1.8s
  const r = ppr(dir, '--shapes', 's=4x1', '--admit', '1', '--bail');
  assert.equal(r.status, 1, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.match(lines.at(-1)!, /^bail: stopped at [\d.]+s by a test of s#\w+ that failed for good; not run to the end: \d+ batches killed \(\d+ units, \d+ tests reported before\), \d+ never started \(\d+ units\)$/);
  const res = lastRun(dir);
  assert.ok(res.bail, 'the result says the run bailed');
  // what started before the bail and ended after it was killed, at once
  for (const b of res.batches) {
    if (res.bail.stopped.includes(b.batch.id)) {
      assert.ok(b.stopped, `${b.batch.id} is marked stopped`);
      // (a unit takes 1.5s: one left to run to its end would end later)
      assert.ok(b.endMs - res.bail.atMs < 400, `${b.batch.id} ended at ${b.endMs}, the bail was at ${res.bail.atMs}`);
    } else assert.ok(b.endMs <= res.bail.atMs + 50, `${b.batch.id} ended before the bail`);
  }
  assert.ok(res.bail.stopped.length >= 1);
  assert.equal(res.batches.length + res.bail.notStarted.length, 4, 'every batch ran, was killed, or never started');
  assert.ok(res.bail.notStarted.length >= 1, 'the batches after it never started');
  assert.ok(res.wallMs < 2400, `stopped early: ${res.wallMs}ms of the 5.5s the run takes`);
  assert.deepEqual(runnersOf(dir), [], 'no runner of it is left');
  // the batches it killed: no "!!" error of their own, the last line says what did not run
  assert.doesNotMatch(r.stderr, /^!! /m);
});

test('--bail: a test that passes on its retry does not stop the run, nor does a run without a failure', () => {
  const dir = tapProject({ 'a.t': { ms: 100, once: true }, 'b.t': { ms: 100 }, 'c.t': { ms: 100 } });
  const r = ppr(dir, '--retries', '1', '--bail');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /^bail:/m);
  assert.match(r.stdout, /verdicts: 2 passed, 0 failed, 1 flaky/);
  assert.equal(lastRun(dir).bail, undefined);
});

test('--bail: a run that bails learns no times (those it cut short are not the batches\')', () => {
  const units: Record<string, { ms: number; fail?: boolean }> = { 'a.t': { ms: 200 }, 'b.t': { ms: 200 }, 'c.t': { ms: 200 }, 'd.t': { ms: 200 } };
  const dir = tapProject(units);
  assert.equal(ppr(dir, '--shapes', 's=2x1').status, 0);
  const learned = (h: { overhead: unknown; runRss?: unknown }) => JSON.stringify({ overhead: h.overhead, runRss: h.runRss });
  const history = () => JSON.parse(readFileSync(join(dir, '.proctor', 'cfg', 'history.json'), 'utf8'));
  const before = learned(history());
  writeFileSync(join(dir, 'a.t'), JSON.stringify({ ms: 50, fail: true }));
  writeFileSync(join(dir, 'c.t'), JSON.stringify({ ms: 900 }));
  const r = ppr(dir, '--shapes', 's=2x1', '--bail');
  assert.equal(r.status, 1);
  assert.ok(lastRun(dir).bail.stopped.length >= 1, 'a batch was cut short');
  assert.equal(learned(history()), before, 'nothing learned');
});

test('--bail: what a killed batch reported goes into fail-first\'s history, its coverage is not read', () => {
  const dir = tempDir('proctor-bail-ff-');
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'test'));
  const each = fileURLToPath(new URL('../src/node-each.mjs', import.meta.url));
  writeFileSync(
    join(dir, 'cfg.json'),
    JSON.stringify({
      cores: 2,
      services: [],
      suites: [
        {
          name: 'u',
          adapter: 'command',
          cwd: '.',
          defaultWorkers: 1,
          maxWorkers: 1,
          command: { run: ['node', each, '--concurrency={workers}', '--coverage={out}/coverage', '--grep={grep}', '--', '{units}'], discover: { glob: 'test/*.test.mjs' }, format: 'tap' },
          coverage: { format: 'v8', path: 'coverage', include: ['src/**'], role: 'unit' },
        },
      ],
    }),
  );
  writeFileSync(join(dir, 'src', 'a.mjs'), 'export const add = (a, b) => a + b;\n');
  writeFileSync(join(dir, 'src', 'm.mjs'), 'export const mul = (a, b) => a * b;\n');
  const head = "import { test } from 'node:test';\nconst wait = (ms) => new Promise((r) => setTimeout(r, ms));\n";
  for (const i of [1, 2, 3]) writeFileSync(join(dir, 'test', `s${i}.test.mjs`), `${head}import { add } from '../src/a.mjs';\ntest('slow ${i}', async () => { await wait(1200); if (add(1, 1) !== 2) throw new Error('add'); });\n`);
  writeFileSync(join(dir, 'test', 'z.test.mjs'), `${head}import { mul } from '../src/m.mjs';\ntest('mul', async () => { await wait(100); if (mul(2, 3) !== 6) throw new Error('mul'); });\n`);
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '.');
  git('add', '-A');
  git('commit', '-qm', 'init');
  assert.equal(ppr(dir).status, 0, 'a first run records the coverage');
  writeFileSync(join(dir, 'src', 'm.mjs'), 'export const mul = (a, b) => a * b + 1;\n');
  const r = ppr(dir, '--order', 'fail-first', '--bail');
  assert.equal(r.status, 1);
  const res = lastRun(dir);
  // the change's test ran first, failed as it streamed in, and stopped every batch, its own too
  assert.ok(res.bail.stopped.includes(res.bail.batch), 'the batch of the failure was killed too');
  assert.ok(res.wallMs < 1100, `stopped before the slow tests ended: ${res.wallMs}ms`);
  const map = JSON.parse(readFileSync(join(dir, '.proctor', 'cfg', 'coverage-map.json'), 'utf8'));
  assert.deepEqual(map.history.tests['u\u0000test/z.test.mjs\u0000mul'], { n: 1, f: 1 }, 'its failure, for the next fail-first plan');
  // the tests it killed are not seen as run (nor failed)
  for (const i of [1, 2, 3]) assert.equal(map.history.tests[`u\u0000test/s${i}.test.mjs\u0000slow ${i}`], undefined);
});

test('verdictMs: the first failure for good, as it streams in where nothing retries it, else when its batch\'s retries end (§85)', () => {
  // one batch, a then b on one worker: a fails at 0.3s, b ends at 1.8s
  const dir = tapProject({ 'a.t': { ms: 300, fail: true }, 'b.t': { ms: 1500 } });
  let r = ppr(dir, '--shapes', 's=1x1');
  assert.equal(r.status, 1, r.stderr);
  let res = lastRun(dir);
  assert.ok(res.verdictMs !== undefined && res.firstFailureMs !== undefined, JSON.stringify(res));
  assert.ok(res.verdictMs - res.firstFailureMs < 200, `no retry: the failure is final as it streams in (${res.firstFailureMs}, ${res.verdictMs})`);
  assert.ok(res.verdictMs < 1500);
  // one retry: a is known for good when its retry, after the batch's attempt (b's 1.5s too), fails again
  r = ppr(dir, '--shapes', 's=1x1', '--retries', '1');
  assert.equal(r.status, 1, r.stderr);
  res = lastRun(dir);
  const attempt = res.batches[0];
  assert.ok(res.verdictMs >= attempt.retries[0].endMs - 50 && res.verdictMs >= 2000, `after the retry: ${res.verdictMs}, ${JSON.stringify(attempt.retries.map((x: { endMs: number }) => x.endMs))}`);
  assert.ok(res.firstFailureMs < 1000);
  // a run with no failure has none
  writeFileSync(join(dir, 'a.t'), JSON.stringify({ ms: 300 }));
  r = ppr(dir, '--shapes', 's=1x1');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(lastRun(dir).verdictMs, undefined);
});
