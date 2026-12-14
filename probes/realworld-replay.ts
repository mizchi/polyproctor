// The bookshop's history replayed (fixtures/realworld): a CI that runs `proctor run --affected` on each
// commit, against one that runs every test.
//
// The base: a full run with coverage records the map, as CI on the main branch would. Then per commit
// of probes/realworld-history.ts, its edits on top of those before it:
//   affected  proctor run --affected (fail-first), with coverage, recording the map for the next commit
//   full      every test, without coverage (a CI that does not select needs none), recording nothing
//             (its own state: .proctor/proctor.realworld-full): the truth, the tests that fail every attempt
// and per commit: the tests each ran, its wall time (spawn to exit, services and builds in it), the
// time to its first failure, what affected misses: a test full fails that affected left out (a miss
// of the selection), or ran and saw pass (a flaky failure in full, or one in affected's order).
//
//   node probes/realworld-replay.ts [--commits 3-8] [--tag x] [--args '--red-cost off'] [--no-full]
//
// --args: more arguments for affected's runs (an ablation: --red-cost off, the suites' retries always)
// --no-full: affected's runs only (a quick look at its times; nothing to compare its failures with)
//
// Writes results/realworld-replay-<date>[-tag].{json,md}. The fixture's files are as they were at
// the end: the edits undone, the files the history added removed.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Commit, Edit } from './realworld-history.ts';
import { HISTORY } from './realworld-history.ts';
import { derivedConfig } from './realworld-config.ts';

const { values: flags } = parseArgs({ options: { commits: { type: 'string' }, tag: { type: 'string' }, args: { type: 'string' }, 'no-full': { type: 'boolean', default: false } } });
const more = flags.args ? flags.args.split(/\s+/).filter(Boolean) : [];
const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const fix = join(root, 'fixtures/realworld');
const date = new Date().toISOString().slice(0, 10);
const [lo, hi] = flags.commits ? flags.commits.split('-').map(Number) : [1, HISTORY.length];
const commits = HISTORY.slice(lo - 1, (hi ?? lo));

// a CI's state of its own, fresh: the map, the learned times, the results database
const affectedCfg = derivedConfig(root, 'proctor.realworld-replay');
const fullCfg = derivedConfig(root, 'proctor.realworld-full', { nocov: true });
for (const d of ['proctor.realworld-replay', 'proctor.realworld-full']) rmSync(join(root, '.proctor', d), { recursive: true, force: true });
const tmp = mkdtempSync(join(tmpdir(), 'proctor-realworld-replay-'));
const dbA = join(tmp, 'affected.db');
const dbF = join(tmp, 'full.db');

// the edits, checked first on the texts as they would be (one that does not apply stops it before any run)
function edited(text: string | undefined, e: Edit): string | undefined {
  if (e.remove) return undefined;
  if (e.write !== undefined) return e.write;
  if (text === undefined) throw new Error(`${e.file}: no such file`);
  const n = text.split(e.from!).length - 1;
  if (n !== 1) throw new Error(`${e.file}: "${e.from}" occurs ${n} times`);
  return text.replace(e.from!, () => e.to!);
}
{
  const texts = new Map<string, string | undefined>();
  const read = (f: string) => (texts.has(f) ? texts.get(f) : existsSync(join(fix, f)) ? readFileSync(join(fix, f), 'utf8') : undefined);
  for (const c of HISTORY)
    for (const e of c.edits) {
      try {
        texts.set(e.file, edited(read(e.file), e));
      } catch (err) {
        throw new Error(`commit ${c.id}: ${(err as Error).message}`);
      }
    }
}
const originals = new Map<string, string | undefined>();
function apply(e: Edit) {
  const p = join(fix, e.file);
  if (!originals.has(e.file)) originals.set(e.file, existsSync(p) ? readFileSync(p, 'utf8') : undefined);
  const next = edited(existsSync(p) ? readFileSync(p, 'utf8') : undefined, e);
  if (next === undefined) {
    if (existsSync(p)) unlinkSync(p);
  } else {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, next);
  }
}
function restore() {
  for (const [f, text] of originals) {
    const p = join(fix, f);
    if (text === undefined) {
      if (existsSync(p)) unlinkSync(p);
    } else writeFileSync(p, text);
  }
}

interface Verdict {
  suite: string;
  file?: string;
  name: string[];
  verdict: string;
  attempts?: string[];
}
interface Run {
  ms: number;
  code: number | null;
  runMs?: number;
  firstFailureMs?: number;
  tests: number;
  suites: string[];
  failed: string[];
  flaky: string[];
  selection?: string;
  tail?: string;
}
const key = (v: Verdict) => [v.suite, v.file ?? '', ...v.name].join(' > ');
/** every test a run ran (kept out of the results) */
const lastKeys = new WeakMap<Run, Set<string>>();
function proctor(cfg: string, db: string, args: string[]): Run {
  const t0 = performance.now();
  const p = spawnSync(process.execPath, [join(root, 'bin/proctor.mjs'), 'run', '--config', cfg, '--quiet', '--no-quarantine', '--db', db, ...args], { cwd: root, encoding: 'utf8', timeout: 1_500_000, maxBuffer: 64 << 20 });
  const ms = performance.now() - t0;
  const out = `${p.stdout}\n${p.stderr}`;
  const runDir = /trace: (.+)\/trace\.json/.exec(out)?.[1];
  const selection = /affected: [^\n]*/.exec(out)?.[0];
  if (!runDir) {
    const r: Run = { ms, code: p.status, tests: 0, suites: [], failed: [], flaky: [], ...(selection ? { selection } : {}), ...(p.status !== 0 ? { tail: out.split('\n').slice(-30).join('\n') } : {}) };
    lastKeys.set(r, new Set());
    return r;
  }
  const result = JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8')) as { wallMs: number; firstFailureMs?: number };
  const vs = JSON.parse(readFileSync(join(runDir, 'verdicts.json'), 'utf8')) as Verdict[];
  const r: Run = {
    ms,
    code: p.status,
    runMs: result.wallMs,
    ...(result.firstFailureMs !== undefined ? { firstFailureMs: result.firstFailureMs } : {}),
    tests: vs.length,
    suites: [...new Set(vs.map((v) => v.suite))].sort(),
    failed: vs.filter((v) => v.verdict === 'failed').map(key),
    flaky: vs.filter((v) => v.verdict === 'flaky').map(key),
    ...(selection ? { selection } : {}),
    ...(p.status !== 0 && vs.every((v) => v.verdict !== 'failed') ? { tail: out.split('\n').slice(-30).join('\n') } : {}),
  };
  lastKeys.set(r, new Set(vs.map(key)));
  return r;
}
function why(): string {
  const p = spawnSync(process.execPath, [join(root, 'bin/proctor.mjs'), 'affected', '--config', affectedCfg], { cwd: root, encoding: 'utf8', timeout: 120_000, maxBuffer: 64 << 20 });
  return `${p.stdout}`.split('\n').filter((l) => /whole|changed|:/.test(l)).slice(0, 40).join('\n');
}

interface Row {
  id: string;
  kind: Commit['kind'];
  message: string;
  files: string[];
  expect?: string;
  why: string;
  affected: Run;
  full: Run;
  /** full's failures affected did not run */
  leftOut: string[];
  /** full's failures affected ran and saw pass */
  passedInAffected: string[];
  /** affected's failures full saw pass */
  onlyInAffected: string[];
}
const rows: Row[] = [];
let base: { affected: Run; full: Run } | undefined;
const s = (ms: number | undefined) => (ms === undefined ? '–' : `${(ms / 1000).toFixed(1)}s`);
try {
  // the base: CI on the main branch records the map; full learns its times on it too
  const fullRun = (): Run => (flags['no-full'] ? { ms: 0, code: 0, tests: 0, suites: [], failed: [], flaky: [] } : proctor(fullCfg, dbF, ['--no-record']));
  base = { affected: proctor(affectedCfg, dbA, []), full: fullRun() };
  console.error(`base: affected's recording run ${s(base.affected.ms)} (${base.affected.tests} tests, failed ${base.affected.failed.length}), full ${s(base.full.ms)} (${base.full.tests} tests, failed ${base.full.failed.length})`);
  for (const c of HISTORY.slice(0, lo - 1)) for (const e of c.edits) apply(e);
  for (const c of commits) {
    for (const e of c.edits) apply(e);
    const w = why();
    const affected = proctor(affectedCfg, dbA, ['--affected', ...more]);
    const full = fullRun();
    const aFailed = new Set(affected.failed);
    const aRan = lastKeys.get(affected)!;
    const leftOut = full.failed.filter((k) => !aFailed.has(k) && !aRan.has(k));
    const passedInAffected = full.failed.filter((k) => !aFailed.has(k) && aRan.has(k));
    const onlyInAffected = affected.failed.filter((k) => !full.failed.includes(k));
    const row: Row = { id: c.id, kind: c.kind, message: c.message, files: [...new Set(c.edits.map((e) => e.file))], ...(c.expect ? { expect: c.expect } : {}), why: w, affected, full, leftOut, passedInAffected, onlyInAffected };
    rows.push(row);
    console.error(
      `${c.id} (${c.kind}) ${c.message}: affected ${affected.tests} tests ${s(affected.ms)} first failure ${s(affected.firstFailureMs)} | full ${full.tests} tests ${s(full.ms)} first failure ${s(full.firstFailureMs)} | full fails ${full.failed.length}, affected left out ${leftOut.length}, ran and passed ${passedInAffected.length}, failed only in affected ${onlyInAffected.length}`,
    );
  }
} finally {
  restore();
}

// the totals: what each CI spent on the history, and what affected missed
const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
const breaking = rows.filter((r) => r.full.failed.length > 0);
const totals = {
  commits: rows.length,
  breaking: breaking.length,
  affected: { ms: sum(rows.map((r) => r.affected.ms)), tests: sum(rows.map((r) => r.affected.tests)) },
  full: { ms: sum(rows.map((r) => r.full.ms)), tests: sum(rows.map((r) => r.full.tests)) },
  failures: sum(rows.map((r) => r.full.failed.length)),
  leftOut: sum(rows.map((r) => r.leftOut.length)),
  passedInAffected: sum(rows.map((r) => r.passedInAffected.length)),
  onlyInAffected: sum(rows.map((r) => r.onlyInAffected.length)),
  /** on the commits that break something: spawn to the first failure, the process's start and services in it */
  firstFailure: {
    affected: breaking.map((r) => (r.affected.firstFailureMs === undefined ? undefined : r.affected.ms - (r.affected.runMs ?? 0) + r.affected.firstFailureMs)),
    full: breaking.map((r) => (r.full.firstFailureMs === undefined ? undefined : r.full.ms - (r.full.runMs ?? 0) + r.full.firstFailureMs)),
  },
};
const tag = flags.tag ? `-${flags.tag}` : '';
const out = join(root, `results/realworld-replay-${date}${tag}`);
writeFileSync(`${out}.json`, `${JSON.stringify({ date, commits: [lo, hi ?? lo], args: more, base, totals, rows }, null, 2)}\n`);
const median = (xs: (number | undefined)[]) => {
  const v = xs.filter((x): x is number => x !== undefined).sort((a, b) => a - b);
  return v.length ? v[Math.floor((v.length - 1) / 2)] : undefined;
};
const md = [
  `# The bookshop's history replayed (${date})`,
  '',
  `${rows.length} commits on fixtures/realworld; per commit \`proctor run --affected\` (with coverage, recording the map) and a full run (every test, without coverage); wall time from spawn to exit.`,
  '',
  `base: affected's recording run ${s(base?.affected.ms)} (${base?.affected.tests} tests), full ${s(base?.full.ms)}.`,
  '',
  '| | tests run | wall time | first failure (median, breaking commits) |',
  '|---|---:|---:|---:|',
  `| affected | ${totals.affected.tests} | ${s(totals.affected.ms)} | ${s(median(totals.firstFailure.affected))} |`,
  `| full | ${totals.full.tests} | ${s(totals.full.ms)} | ${s(median(totals.firstFailure.full))} |`,
  '',
  `failures full finds: ${totals.failures} on ${totals.breaking} commits; affected left out ${totals.leftOut}, ran and saw pass ${totals.passedInAffected}; failed only in affected ${totals.onlyInAffected}.`,
  '',
  '| commit | kind | change | affected: suites | tests | time | first failure | full: tests | time | first failure | fails | left out |',
  '|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ...rows.map((r) =>
    [
      r.id,
      r.kind,
      r.message,
      r.affected.suites.map((x) => x.replace(/^rw-/, '')).join(', ') || '–',
      r.affected.tests,
      s(r.affected.ms),
      s(r.affected.firstFailureMs),
      r.full.tests,
      s(r.full.ms),
      s(r.full.firstFailureMs),
      r.full.failed.length,
      r.leftOut.length + (r.passedInAffected.length ? ` (+${r.passedInAffected.length} passed)` : ''),
    ].join(' | '),
  ).map((l) => `| ${l} |`),
  '',
];
writeFileSync(`${out}.md`, md.join('\n'));
console.log(md.join('\n'));
