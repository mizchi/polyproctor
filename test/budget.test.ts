// --budget: the units most likely to fail for their time that fit in a time from ppr's start, run
// fail-first, stopped when the time is up (src/budget.ts, src/cli.ts budgetChoice, ExecOptions.deadline)

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BIAS_RUNS, type BudgetCandidate, type BudgetSuite, bestPart, budgetPick, estimateBias, parseDuration, partMs, quickEndMs } from '../src/budget.ts';
import { History } from '../src/history.ts';
import type { KpiRecord } from '../src/kpi.ts';
import { tempDir } from './tmp.ts';

test('parseDuration: a bare number is seconds; ms, s, m, h, and their sums', () => {
  assert.equal(parseDuration('60'), 60_000);
  assert.equal(parseDuration('1.5'), 1500);
  assert.equal(parseDuration('60s'), 60_000);
  assert.equal(parseDuration(' 20s '), 20_000);
  assert.equal(parseDuration('1m30s'), 90_000);
  assert.equal(parseDuration('1.5m'), 90_000);
  assert.equal(parseDuration('500ms'), 500);
  assert.equal(parseDuration('1m5ms'), 60_005);
  assert.equal(parseDuration('1h'), 3_600_000);
  for (const bad of ['', 'abc', '1x', '-1', '1m 30s', 's', '1.s']) assert.equal(parseDuration(bad), undefined, bad);
});

const cand = (path: string, ms: number, p: number, suite = 's'): BudgetCandidate => ({ unit: { suite, path }, ms, p });
const one: BudgetSuite = { releaseMs: 0, overheadMs: 100, workers: 1 };

test('quickEndMs: each suite longest first on its workers after its start, and no less than all the work on the cores', () => {
  const suites = (name: string): BudgetSuite => (name === 's' ? { releaseMs: 0, overheadMs: 100, workers: 2 } : { releaseMs: 500, overheadMs: 200, workers: 1 });
  const keep = [cand('a', 1000, 0), cand('b', 1000, 0), cand('c', 1000, 0), cand('x', 300, 0, 't')];
  // s: 100 + two workers for three 1s units (2s); t: 500 + 200 + 0.3s
  assert.equal(quickEndMs(keep, suites, 4), 2100);
  // one core: the 3.3s of work after the earliest start (s's 0.1s)
  assert.equal(quickEndMs(keep, suites, 1), 3400);
  assert.equal(quickEndMs([], suites, 4), 0);
});

test('budgetPick: by -ln(1 - p) per ms; a unit that does not fit is passed over for a shorter one after it', () => {
  // per ms: a 0.69/1000, c 0.11/200, d 0.92/3000, b 0.11/1000
  const cs = [cand('a', 1000, 0.5), cand('b', 1000, 0.1), cand('c', 200, 0.1), cand('d', 3000, 0.6)];
  let p = budgetPick(cs, 1500, () => one, 4);
  assert.deepEqual(p.keep.map((c) => c.unit.path), ['a', 'c']);
  assert.deepEqual(p.left.map((c) => c.unit.path), ['d', 'b']);
  assert.equal(p.estMs, 1300);
  assert.ok(Math.abs(p.catchKept - (1 - 0.5 * 0.9)) < 1e-9);
  assert.ok(Math.abs(p.catchAll - (1 - 0.5 * 0.9 * 0.9 * 0.4)) < 1e-9);
  // d (3s) does not fit in 2.3s, b after it does
  p = budgetPick(cs, 2300, () => one, 4);
  assert.deepEqual(p.keep.map((c) => c.unit.path), ['a', 'c', 'b']);
  assert.deepEqual(p.left.map((c) => c.unit.path), ['d']);
  // all of them: the order of their worth
  assert.deepEqual(budgetPick(cs, 10_000, () => one, 4).keep.map((c) => c.unit.path), ['a', 'c', 'd', 'b']);
  // none fits
  p = budgetPick(cs, 50, () => one, 4);
  assert.deepEqual([p.keep.length, p.left.length, p.estMs, p.catchKept], [0, 4, 0, 0]);
});

test('budgetPick: equal worth per ms, the shorter first; a unit of p 0 is still taken when there is time; p 1 is not infinite', () => {
  const cs = [cand('long', 2000, 0.2), cand('short', 1000, 0.2), cand('zero', 100, 0), cand('sure', 5000, 1)];
  const p = budgetPick(cs, 20_000, () => one, 4);
  assert.deepEqual(p.keep.map((c) => c.unit.path), ['sure', 'short', 'long', 'zero']);
  assert.equal(p.catchKept, 1);
  // two workers: the longest first on them
  assert.equal(budgetPick(cs, 20_000, () => ({ ...one, workers: 2 }), 4).estMs, 100 + 5000);
});

test('bestPart: of a unit a change touches, the tests likeliest to fail, when they are likelier for their time than the unit whole; tests as likely go together (§99)', () => {
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  // all 7 tests touched: one ran a line no other test ran (0.3), six a line many did (0.02)
  const common = Array.from({ length: 6 }, (_, i) => ({ name: [`common ${i}`], ms: 1500, p: 0.02 }));
  const tests = [...common, { name: ['rare'], ms: 300, p: 0.3 }];
  const best = bestPart(tests, 7, 9600, 300, 9300, 0)!;
  assert.deepEqual(best.tests, [['rare']]);
  // the overhead whole, then its share of the rest (at least 5%)
  near(best.share, 0.05);
  near(best.ms, partMs(9600, 300, 0.05));
  near(best.ms, 300 + 9300 * 0.05);
  near(best.p, 0.3);
  near(best.restP, 1 - 0.98 ** 6);
  // the untouched tests' own rates go to the rest
  near(bestPart(tests, 9, 9600, 300, 9300, 0.1)!.restP, 1 - 0.98 ** 6 * 0.9);
  // tests of one reason, sharing its chance evenly: not told apart, however long each takes
  const even = [100, 200, 3000, 5000].map((ms, i) => ({ name: [`t${i}`], ms, p: 1 - 0.7 ** (1 / 4) }));
  assert.equal(bestPart(even, 4, 8600, 300, 8300, 0), undefined);
  // but as the touched ones of a unit with others: those apart
  assert.deepEqual(bestPart(even, 40, 30_300, 300, 30_000, 0.03)!.tests.length, 4);
  // two levels: the likelier two together, the long one among them too
  const two = [{ name: ['a'], ms: 200, p: 0.3 }, { name: ['b'], ms: 2000, p: 0.3 }, ...common];
  assert.deepEqual(bestPart(two, 8, 11_800, 300, 11_500, 0)!.tests, [['a'], ['b']]);
  // a unit of one test, or with no times, is not taken apart
  assert.equal(bestPart([{ name: ['only'], ms: 100, p: 0.3 }], 1, 400, 300, 100, 0), undefined);
  assert.equal(bestPart(tests, 7, 9600, 300, 0, 0), undefined);
});

test('budgetPick: a unit\'s part (the tests likeliest to fail) apart from its rest; the rest only with its part, as one unit (§99)', () => {
  // long: 5s whole; its part, the tests the change reaches, 0.5s of likely failure; its rest 4.5s of little
  const part: BudgetCandidate = { unit: { suite: 's', path: 'long', tests: [['t']] }, ms: 500, p: 0.3 };
  const rest: BudgetCandidate = { unit: { suite: 's', path: 'long' }, ms: 4500, p: 0.01, restOf: part };
  const cs = [part, rest, cand('a', 1000, 0.1), cand('b', 1000, 0.1)];
  let p = budgetPick(cs, 3000, () => ({ ...one, workers: 2 }), 4);
  assert.deepEqual(p.keep, [part, cs[2], cs[3]]);
  assert.deepEqual(p.left, [rest]);
  // the rest with its part: one unit of 5s on a worker
  p = budgetPick(cs, 10_000, () => ({ ...one, workers: 2 }), 4);
  assert.ok(p.keep.includes(rest));
  assert.equal(p.estMs, 100 + 5000);
  assert.equal(quickEndMs([part, rest], () => ({ ...one, workers: 2 }), 4), 100 + 5000);
  // a rest worth more per ms than its part waits for it; a part left out leaves its rest out
  const big: BudgetCandidate = { unit: { suite: 's', path: 'big', tests: [['t']] }, ms: 4000, p: 0.2 };
  const tail: BudgetCandidate = { unit: { suite: 's', path: 'big' }, ms: 100, p: 0.2, restOf: big };
  assert.deepEqual(budgetPick([tail, big], 10_000, () => one, 4).keep, [big, tail]);
  p = budgetPick([tail, big, cand('c', 500, 0.1)], 1000, () => one, 4);
  assert.deepEqual(p.keep.map((c) => c.unit.path), ['c']);
  assert.deepEqual(new Set(p.left), new Set([big, tail]));
});

test('estimateBias: the median of actual over estimated, of the last runs that ended and passed; at least 1, at most 2', () => {
  const rec = (wallMs: number, estWallMs: number, o: Partial<KpiRecord> = {}) => ({ wallMs, estWallMs, failed: [], bailed: false, ...o }) as KpiRecord;
  assert.deepEqual(estimateBias([]), { ratio: 1, runs: 0 });
  assert.deepEqual(estimateBias([rec(12, 10), rec(13, 10)]), { ratio: 1, runs: 2 }, 'fewer than 3: none');
  assert.deepEqual(estimateBias([rec(12, 10), rec(14, 10), rec(20, 10)]), { ratio: 1.4, runs: 3 });
  // a run that failed, bailed, or was cut is no measure of it
  const noise = [rec(90, 10, { failed: ['s:a > t'] }), rec(90, 10, { bailed: true }), rec(90, 10, { budget: { ms: 1, left: 0, cut: true } }), rec(90, 0)];
  assert.deepEqual(estimateBias([rec(12, 10), ...noise, rec(14, 10), rec(20, 10)]), { ratio: 1.4, runs: 3 });
  // faster than estimated: 1; far slower: 2
  assert.equal(estimateBias([rec(5, 10), rec(6, 10), rec(7, 10)]).ratio, 1);
  assert.equal(estimateBias([rec(50, 10), rec(60, 10), rec(70, 10)]).ratio, 2);
  // the last BIAS_RUNS
  const old = Array.from({ length: 30 }, () => rec(30, 10));
  const recent = Array.from({ length: BIAS_RUNS }, () => rec(11, 10));
  assert.deepEqual(estimateBias([...old, ...recent]), { ratio: 1.1, runs: BIAS_RUNS });
});

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const ppr = (dir: string, ...args: string[]) => pprIn(dir, {}, ...args);
const pprIn = (dir: string, env: NodeJS.ProcessEnv, ...args: string[]) => spawnSync(process.execPath, [cli, 'run', '--config', join(dir, 'cfg.json'), ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });
const lastRunDir = (dir: string) => {
  const runs = join(dir, '.proctor', 'cfg', 'runs');
  return join(runs, readdirSync(runs).sort().pop()!);
};
const lastRun = (dir: string) => JSON.parse(readFileSync(join(lastRunDir(dir), 'result.json'), 'utf8'));
const planned = (dir: string): string[] => JSON.parse(readFileSync(join(lastRunDir(dir), 'plan.json'), 'utf8')).batches.flatMap((b: { units: { path: string }[] }) => b.units.map((u) => u.path));

// Both node-each projects run four files on two workers. Keep a busy first launch out of
// the estimates, while still recording real per-test coverage and enforcing the real deadline.
function budgetHistory(dir: string) {
  const history = new History(join(dir, '.proctor', 'cfg', 'history.json'));
  history.observeOverhead('u', 130, 4, 2, 50); // 30 ms to launch, 50 ms per file (§112)
  return history;
}

test('--budget: the change\'s test first, as many others as fit; it says what it left out, and the tests end in the time', () => {
  const dir = tempDir('proctor-budget-');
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
          defaultWorkers: 2,
          maxWorkers: 2,
          command: { run: ['node', each, '--concurrency={workers}', '--coverage={out}/coverage', '--grep={grep}', '--', '{units}'], discover: { glob: 'test/*.test.mjs' }, format: 'tap' },
          coverage: { format: 'v8', path: 'coverage', include: ['src/**'], role: 'unit' },
        },
      ],
    }),
  );
  writeFileSync(join(dir, 'src', 'a.mjs'), 'export const add = (a, b) => a + b;\n');
  writeFileSync(join(dir, 'src', 'm.mjs'), 'export const mul = (a, b) => a * b;\n');
  const head = "import { test } from 'node:test';\nconst wait = (ms) => new Promise((r) => setTimeout(r, ms));\n";
  const history = budgetHistory(dir);
  const slowMs = 2500;
  for (const i of [1, 2, 3]) {
    const path = `test/s${i}.test.mjs`;
    history.observeUnit({ suite: 'u', path }, slowMs, false);
    writeFileSync(join(dir, path), `${head}import { add } from '../src/a.mjs';\ntest('slow ${i}', async () => { await wait(Number(process.env.WAIT)); if (add(1, 1) !== 2) throw new Error('add'); });\n`);
  }
  history.observeUnit({ suite: 'u', path: 'test/z.test.mjs' }, 200, false);
  writeFileSync(join(dir, 'test', 'z.test.mjs'), `${head}import { mul } from '../src/m.mjs';\ntest('mul', async () => { await wait(200); if (mul(2, 3) !== 6) throw new Error('mul'); });\n`);
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '.');
  git('add', '-A');
  git('commit', '-qm', 'init');
  history.save();
  const run = (wait: number, ...args: string[]) => pprIn(dir, { WAIT: String(wait) }, '--no-learn', ...args);
  assert.equal(run(0).status, 0, 'a first run records the coverage');
  writeFileSync(join(dir, 'src', 'm.mjs'), 'export const mul = (a, b) => a * b + 1;\n');
  // After the 1.2s startup allowance, z fits and no 2.5s test does.
  const t0 = performance.now();
  const r = run(slowMs, '--budget', '3.5s');
  const took = performance.now() - t0;
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const m = /^budget: 3\.5s from ppr's start \([\d.]+s gone\): (\d) of 4 units, estimated to take [\d.]+s; the chance one fails: \d+% of these, \d+% of all; left out (\d) \([\d.]+s of their time\): (.*)$/m.exec(r.stderr);
  assert.ok(m, r.stderr);
  const [kept, left] = [Number(m[1]), Number(m[2])];
  assert.ok(kept >= 1 && left >= 1 && kept + left === 4, m[0]);
  assert.doesNotMatch(m[3], /z\.test/, 'the change\'s test is not left out');
  assert.match(m[3], /^u:test\/s\d\.test\.mjs p=0\.\d\d [\d.]+s/);
  assert.deepEqual(planned(dir), ['test/z.test.mjs']);
  assert.equal(planned(dir).length, kept);
  const res = lastRun(dir);
  assert.ok(res.firstFailureMs < 1000, `the change's test ran first: ${res.firstFailureMs}ms`);
  const last = r.stdout.trim().split('\n').at(-1)!;
  assert.match(last, new RegExp(`^budget: 3\\.5s: ${kept} of 4 units planned, ${left} left out; (the tests ended|its time was up) at ([\\d.]+)s from ppr's start.*; the run is no verdict on what was left out or cut$`));
  // (and ppr, its records after the tests too, not much past it)
  assert.ok(took < 3500 + 2000, `${took}ms`);
  // --affected: of the units the change reaches
  const a = run(slowMs, '--affected', '--budget', '3.5s');
  assert.equal(a.status, 1, a.stdout + a.stderr);
  assert.match(a.stderr, /^budget: 3\.5s from ppr's start \([\d.]+s gone\): 1 of 1 units, estimated to take [\d.]+s; the chance one fails: \d+% of these, \d+% of all$/m);
  assert.match(a.stdout.trim().split('\n').at(-1)!, /^budget: 3\.5s: 1 of 1 units planned, 0 left out; the tests ended at [\d.]+s from ppr's start$/);
  // the change undone, the slow tests now 8s: node-each killed in a test when the time is up, no failure of it.
  // 6s: a slow test (estimated at 2.5s) fits beside the change's.
  writeFileSync(join(dir, 'src', 'm.mjs'), 'export const mul = (a, b) => a * b;\n');
  const c = run(8000, '--budget', '6s');
  assert.equal(c.status, 0, c.stdout + c.stderr);
  assert.ok(planned(dir).some((file) => file.startsWith('test/s')), c.stderr);
  assert.match(c.stdout, /^verdicts: [1-9]\d* passed, 0 failed/m);
  assert.match(c.stdout.trim().split('\n').at(-1)!, /^budget: 6\.0s: \d of 4 units planned, \d left out; its time was up at 6\.\ds from ppr's start: [1-9]\d* batches killed \(\d+ units, \d+ tests reported before\), \d+ never started \(\d+ units\); the run is no verdict on what was left out or cut$/);
  assert.doesNotMatch(c.stderr, /^!! /m);
  for (const b of lastRun(dir).batches) assert.ok(b.stopped || b.code === 0, JSON.stringify(b.batch.id));
});

test('--budget: of a long unit, the test the change reaches and that alone runs its changed line, not the unit whole (§99)', () => {
  const dir = tempDir('proctor-budget-part-');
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
          defaultWorkers: 2,
          maxWorkers: 2,
          command: { run: ['node', each, '--concurrency={workers}', '--coverage={out}/coverage', '--grep={grep}', '--', '{units}'], discover: { glob: 'test/*.test.mjs' }, format: 'tap' },
          coverage: { format: 'v8', path: 'coverage', include: ['src/**'], role: 'unit' },
        },
      ],
    }),
  );
  writeFileSync(join(dir, 'src', 'a.mjs'), 'export const add = (a, b) => a + b;\n');
  writeFileSync(join(dir, 'src', 'r.mjs'), 'export const rare = (x) => x + 1;\n');
  const head = "import { test } from 'node:test';\nconst wait = (ms) => new Promise((r) => setTimeout(r, ms));\n";
  // long: the one test of src/r.mjs, and three slow ones of nothing the change touches
  const history = budgetHistory(dir);
  const slowMs = 1500;
  const shortMs = 200;
  const slow = [1, 2, 3].map((i) => `test('slow ${i}', async () => { await wait(${slowMs}); });\n`);
  history.observeUnit({ suite: 'u', path: 'test/long.test.mjs' }, slow.length * slowMs, false);
  writeFileSync(
    join(dir, 'test', 'long.test.mjs'),
    `${head}import { rare } from '../src/r.mjs';\ntest('rare', () => { if (rare(1) !== 2) throw new Error('rare'); });\n${slow.join('')}`,
  );
  for (const i of [1, 2, 3]) {
    const path = `test/s${i}.test.mjs`;
    history.observeUnit({ suite: 'u', path }, shortMs, false);
    writeFileSync(join(dir, path), `${head}import { add } from '../src/a.mjs';\ntest('add ${i}', async () => { await wait(${shortMs}); if (add(1, 1) !== 2) throw new Error('add'); });\n`);
  }
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '.');
  git('add', '-A');
  git('commit', '-qm', 'init');
  history.save();
  assert.equal(ppr(dir, '--no-learn').status, 0, 'a first run records the coverage');
  // a line the three short tests run, and the line only rare runs (broken)
  writeFileSync(join(dir, 'src', 'a.mjs'), 'export const add = (a, b) => b + a;\n');
  writeFileSync(join(dir, 'src', 'r.mjs'), 'export const rare = (x) => x + 2;\n');
  const r = ppr(dir, '--budget', '3.5s');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /^budget: 3\.5s from ppr's start \([\d.]+s gone\): 4 of 4 units \(1 of them in part: the tests likeliest to fail\), estimated to take [\d.]+s; the chance one fails: \d+% of these, \d+% of all; left out 1 \([\d.]+s of their time\): u:test\/long\.test\.mjs \(the rest\) p=0\.\d\d [\d.]+s$/m);
  const plan = JSON.parse(readFileSync(join(lastRunDir(dir), 'plan.json'), 'utf8'));
  const units = plan.batches.flatMap((b: { units: { path: string; tests?: string[][] }[] }) => b.units);
  assert.deepEqual(units.find((u: { path: string }) => u.path === 'test/long.test.mjs').tests, [['rare']]);
  assert.equal(units.length, 4);
  // rare first (alone it ran the changed line: the likeliest), and the slow tests did not run
  const res = lastRun(dir);
  assert.ok(res.firstFailureMs < 1500, `${res.firstFailureMs}ms`);
  assert.match(r.stdout, /^verdicts: 3 passed, 1 failed/m);
  assert.match(r.stdout.trim().split('\n').at(-1)!, /^budget: 3\.5s: 4 of 4 units planned \(1 in part\), 0 left out; the tests ended at [\d.]+s from ppr's start; the run is no verdict on what was left out or cut$/);
});

/** a TAP runner: each unit file holds {"ms", "fail"}; its one test, after ms */
function tapProject(units: Record<string, { ms: number; fail?: boolean }>) {
  const dir = tempDir('proctor-budget-tap-');
  writeFileSync(
    join(dir, 'cfg.json'),
    JSON.stringify({ cores: 2, services: [], suites: [{ name: 's', adapter: 'command', cwd: '.', defaultWorkers: 1, maxWorkers: 1, command: { run: ['node', 't.mjs', '{units}'], discover: { glob: '*.t' }, format: 'tap' } }] }),
  );
  writeFileSync(
    join(dir, 't.mjs'),
    [
      "import { appendFileSync, readFileSync } from 'node:fs';",
      "appendFileSync('runners.pid', process.pid + '\\n');",
      "console.log('TAP version 13');",
      'let n = 0;',
      'let bad = false;',
      'for (const f of process.argv.slice(2)) {',
      "  const u = JSON.parse(readFileSync(f, 'utf8'));",
      '  await new Promise((r) => setTimeout(r, u.ms));',
      '  bad ||= !!u.fail;',
      "  console.log(`${u.fail ? 'not ok' : 'ok'} ${++n} - ${f}`);",
      '}',
      'console.log(`1..${n}`);',
      'process.exitCode = bad ? 1 : 0;',
      '',
    ].join('\n'),
  );
  for (const [name, u] of Object.entries(units)) writeFileSync(join(dir, name), JSON.stringify(u));
  return dir;
}

const runnersOf = (dir: string) => {
  if (process.platform !== 'linux') {
    // There is no /proc on macOS. Ask the OS about the exact processes the fixture started.
    return readFileSync(join(dir, 'runners.pid'), 'utf8').trim().split('\n').filter((pid) => {
      try {
        process.kill(Number(pid), 0);
        return true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false;
        throw e;
      }
    });
  }
  return readdirSync('/proc')
    .filter((f) => /^\d+$/.test(f))
    .filter((p) => {
      try {
        return readFileSync(`/proc/${p}/cmdline`, 'utf8').includes('t.mjs') && readFileSync(`/proc/${p}/environ`, 'utf8').includes(dir);
      } catch {
        return false;
      }
    });
};

test('--budget: when its time is up the batches running are killed and no other starts; a cut is no failure, and teaches no times', () => {
  const names = ['a.t', 'b.t', 'c.t', 'd.t'];
  const dir = tapProject(Object.fromEntries(names.map((n) => [n, { ms: 200 }])));
  assert.equal(ppr(dir).status, 0);
  // time for all: no unit left out, the run is a verdict on them
  let r = ppr(dir, '--budget', '60s');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^budget: 60\.0s from ppr's start \([\d.]+s gone\): 4 of 4 units, estimated to take [\d.]+s; the chance one fails: \d+% of these, \d+% of all$/m);
  assert.match(r.stdout.trim().split('\n').at(-1)!, /^budget: 60\.0s: 4 of 4 units planned, 0 left out; the tests ended at [\d.]+s from ppr's start$/);
  const history = () => JSON.parse(readFileSync(join(dir, '.proctor', 'cfg', 'history.json'), 'utf8'));
  const learned = (h: { overhead: unknown; runRss?: unknown; units: unknown }) => JSON.stringify({ overhead: h.overhead, runRss: h.runRss, units: h.units });
  const before = learned(history());
  // the units now take 4s each: the estimates fit them in 4s, the run does not end in it
  for (const n of names) writeFileSync(join(dir, n), JSON.stringify({ ms: 4000 }));
  r = ppr(dir, '--budget', '4s');
  assert.equal(r.status, 0, 'what ran passed: ' + r.stdout + r.stderr);
  const last = r.stdout.trim().split('\n').at(-1)!;
  const m = /^budget: 4\.0s: (\d) of 4 units planned, (\d) left out; its time was up at ([\d.]+)s from ppr's start: (\d+) batches killed \(\d+ units, 0 tests reported before\), (\d+) never started \(\d+ units\); the run is no verdict on what was left out or cut$/.exec(last);
  assert.ok(m, last);
  assert.ok(Math.abs(Number(m[3]) - 4) <= 0.2, `cut at the budget from ppr's start: ${m[3]}s`);
  assert.ok(Number(m[4]) >= 1);
  const res = lastRun(dir);
  assert.equal(res.ok, true);
  assert.equal(res.bail, undefined, 'not a --bail');
  assert.deepEqual(res.budget.stopped.length, Number(m[4]));
  for (const b of res.batches) if (res.budget.stopped.includes(b.batch.id)) assert.ok(b.stopped && b.endMs - res.budget.atMs < 400, `${b.batch.id} killed at once`);
  assert.equal(res.batches.length + res.budget.notStarted.length, JSON.parse(readFileSync(join(lastRunDir(dir), 'plan.json'), 'utf8')).batches.length);
  assert.deepEqual(runnersOf(dir), [], 'no runner of it is left');
  assert.doesNotMatch(r.stderr, /^!! /m, 'a batch it killed is no error');
  assert.match(r.stdout, /^kpi: .*; cut at the budget [\d.]+s \(estimated [\d.]+s\), budget 4\.0s: \d units left out/m);
  assert.equal(learned(history()), before, 'nothing learned');
});

test('--budget: not a time, or a time no unit fits in: a usage error (exit 2)', () => {
  const dir = tapProject({ 'a.t': { ms: 100 } });
  let r = ppr(dir, '--budget', 'abc');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--budget must be a time, not abc/);
  r = ppr(dir, '--budget', '0');
  assert.equal(r.status, 2);
  r = ppr(dir, '--budget', '1ms');
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /--budget 1ms: no unit fits in the 0\.0s left \(ppr took [\d.]+s to get here; the quickest unit is estimated at [\d.]+s\)/);
});
