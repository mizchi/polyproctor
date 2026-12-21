/**
 * A run's checkpoint (docs/results.md §86): the units that passed in the runs of this code, so that a
 * run again of the same code runs only the rest (`ppr run --resume`; in CI, "Re-run failed jobs"):
 * what failed, what --bail stopped or never started, what ran in a batch that died without a test
 * saying why. It is in the state's checkpoint.json, which goes from attempt to attempt with the rest
 * of the state (the CI's cache, saved when the tests fail too).
 *
 * The same code: in a CI run, the run and its commit (PPR_RESUME_KEY for any CI; GitHub's run id, job
 * and commit, which a re-run keeps), else git's HEAD with the work tree's changes (the files git
 * status names, by their content) as the run started. The same suite: its config, by a digest. A unit
 * passed when it ran whole in a batch that was not stopped, whose failure (if it failed) its tests
 * account for, and its tests had verdicts and none failed for good (a flaky one passed on a retry,
 * an exonerated one does not fail the run either).
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { unitOfCase } from './adapters.ts';
import { IGNORED } from './affected.ts';
import type { BatchRun, RunResult } from './executor.ts';
import type { SuiteSpec, Unit } from './model.ts';
import { caseKey, type TestVerdict } from './verdict.ts';

export const CHECKPOINT_FILE = 'checkpoint.json';

/**
 * PPR_RESUME: off (0, false, no) runs everything again under --resume, the checkpoint aside (it is
 * still written); on (1, true, yes) or unset, --resume leaves out what passed. undefined: not a value
 * it takes.
 */
export function resumeSwitch(v: string | undefined): 'on' | 'off' | undefined {
  const x = (v ?? '').trim().toLowerCase();
  if (['', 'on', '1', 'true', 'yes'].includes(x)) return 'on';
  if (['off', '0', 'false', 'no'].includes(x)) return 'off';
  return undefined;
}

/** the code a run is of: a key, and what it names in words */
export interface CodeKey {
  key: string;
  of: string;
  /** the CI's attempt (GITHUB_RUN_ATTEMPT, PROCTOR_RUN_ATTEMPT: 1 the first) */
  attempt?: number;
  /** git's: the changed files, each with its status and content's digest (up to FILES_KEPT: what differs, when a key does) */
  files?: Record<string, string>;
}

export interface Checkpoint {
  v: 1;
  key: string;
  of: string;
  /** when it was written (epoch ms), by which attempt */
  at: number;
  attempt?: number;
  files?: Record<string, string>;
  /** each suite: its config's digest, and the paths of its units that passed */
  suites: Record<string, { digest: string; passed: string[] }>;
}

const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

/** a suite's config, by a digest: a unit that passed under another config is not carried */
export const suiteDigest = (s: SuiteSpec) => sha256(JSON.stringify(s)).slice(0, 16);

/** files larger than this go into the key by their size and time, not their content */
const HASH_MAX_BYTES = 64 << 20;
/** the changed files a key keeps by name */
const FILES_KEPT = 500;
const git = promisify(execFile);

/**
 * The code of a run (none: why there is no key, and no checkpoint). A CI run's from its variables;
 * else git's: HEAD, and each path `git status` names (changed, staged, untracked and not ignored)
 * with its content, but ppr's own (exclude: the state, the results database) and the untracked
 * outputs of tools and runs (IGNORED: coverage, test-results, target, ...). Asked for as the run
 * starts: what the tests then run.
 */
export async function codeKeyOf(root: string, opts: { env?: NodeJS.ProcessEnv; exclude?: string[] } = {}): Promise<CodeKey | { none: string }> {
  const env = opts.env ?? process.env;
  const n = Number(env.PROCTOR_RUN_ATTEMPT ?? env.GITHUB_RUN_ATTEMPT);
  const attempt = Number.isInteger(n) && n >= 1 ? { attempt: n } : {};
  if (env.PPR_RESUME_KEY) return { key: `env:${env.PPR_RESUME_KEY}`, of: `PPR_RESUME_KEY ${env.PPR_RESUME_KEY}`, ...attempt };
  if (env.GITHUB_RUN_ID && env.GITHUB_SHA)
    return { key: `github:${env.GITHUB_REPOSITORY ?? ''}:${env.GITHUB_RUN_ID}:${env.GITHUB_JOB ?? ''}:${env.GITHUB_SHA}`, of: `run ${env.GITHUB_RUN_ID} of ${env.GITHUB_SHA.slice(0, 7)}`, ...attempt };
  const run = (args: string[]) => git('git', ['--no-optional-locks', ...args], { cwd: root, env, maxBuffer: 1 << 28, encoding: 'buffer', timeout: 30_000 }).then((r) => r.stdout.toString('utf8'));
  let head: string, top: string, status: string;
  try {
    [head, top, status] = await Promise.all([run(['rev-parse', '--verify', '-q', 'HEAD']).catch(() => ''), run(['rev-parse', '--show-toplevel']), run(['status', '--porcelain=v1', '-z', '--untracked-files=all'])]);
  } catch {
    return { none: 'not a git work tree, and no CI run to name the code (PPR_RESUME_KEY, GITHUB_RUN_ID)' };
  }
  head = head.trim();
  top = top.trim();
  // XY PATH, and for a rename or a copy the path it came from next (the paths are from the top)
  const fields = status.split('\0');
  const entries: { xy: string; path: string; from?: string }[] = [];
  for (let i = 0; i < fields.length; i++) {
    if (fields[i].length < 4) continue;
    const e = { xy: fields[i].slice(0, 2), path: fields[i].slice(3) };
    entries.push(e.xy[0] === 'R' || e.xy[0] === 'C' ? { ...e, from: fields[++i] } : e);
  }
  const mine = (opts.exclude ?? []).map((x) => resolve(x));
  const kept = entries.filter((e) => {
    const f = resolve(top, e.path);
    return !mine.some((x) => f === x || f.startsWith(x.endsWith(sep) ? x : x + sep)) && !(e.xy === '??' && IGNORED.test(e.path));
  });
  const files: Record<string, string> = {};
  await Promise.all(
    kept.map(async (e) => {
      const f = join(top, e.path);
      let d: string;
      try {
        const s = await stat(f);
        d = !s.isFile() ? (s.isDirectory() ? 'dir' : 'other') : s.size > HASH_MAX_BYTES ? `${s.size}:${s.mtimeMs}` : sha256(await readFile(f)).slice(0, 16);
      } catch {
        d = 'gone';
      }
      files[e.path] = `${e.xy}${e.from !== undefined ? ` from ${e.from}` : ''} ${d}`;
    }),
  );
  const names = Object.keys(files).sort();
  return {
    key: `git:${sha256([head, ...names.map((p) => `${p}\0${files[p]}`)].join('\n'))}`,
    of: `${head ? head.slice(0, 7) : 'no commit'}${names.length ? ` with ${names.length} changed file${names.length === 1 ? '' : 's'}` : ''}`,
    ...attempt,
    ...(names.length && names.length <= FILES_KEPT ? { files: Object.fromEntries(names.map((p) => [p, files[p]])) } : {}),
  };
}

export function readCheckpoint(file: string): Checkpoint | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const c = JSON.parse(readFileSync(file, 'utf8')) as Checkpoint;
    return c?.v === 1 && typeof c.key === 'string' && c.suites && typeof c.suites === 'object' ? c : undefined;
  } catch {
    return undefined;
  }
}

export function writeCheckpoint(file: string, c: Checkpoint): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(c));
  renameSync(tmp, file);
}

const attemptsOf = (r: BatchRun): BatchRun[] => [r, ...(r.retries ?? [])];

/**
 * The units of a run that passed, by suite. A batch whose last attempt failed with no test saying
 * so (it died, it could not be read) passes none of its units; nor one with a failure no unit of it
 * can be named for. Units that ran some of their tests (an --affected pick) did not pass whole. Of a
 * batch the run stopped (--bail, --budget), a unit passed when it told as many tests as testsOf says
 * it has (the history's count, of when it last ran whole), all passed; without testsOf, none (§98).
 */
export function passedUnits(result: Pick<RunResult, 'batches'>, verdicts: TestVerdict[], testsOf?: (suite: string, path: string) => number | undefined): Map<string, Set<string>> {
  const verdictOf = new Map(verdicts.map((v) => [caseKey(v), v.verdict]));
  const out = new Map<string, Set<string>>();
  for (const b of result.batches) {
    const all = attemptsOf(b);
    const stopped = all.some((a) => a.stopped);
    if (stopped && !testsOf) continue;
    const last = all[all.length - 1];
    if (!stopped && (last.error || last.code !== 0) && !(last.cases ?? []).some((c) => c.status === 'failed')) continue;
    const paths = b.batch.units.map((u) => u.path);
    const told = new Set<string>();
    const names = new Map<string, Set<string>>();
    const bad = new Set<string>();
    let unnamed = false;
    for (const c of all.flatMap((a) => a.cases ?? [])) {
      const v = verdictOf.get(caseKey(c));
      const u = unitOfCase(c.file, paths);
      if (u === undefined) {
        unnamed ||= v === undefined || v === 'failed';
        continue;
      }
      told.add(u);
      if (!names.has(u)) names.set(u, new Set());
      names.get(u)!.add(c.name.join('\u0000'));
      if (v === undefined || v === 'failed') bad.add(u);
    }
    if (unnamed) continue;
    // (a unit the stop cut short told fewer: one not yet started told none)
    const whole = (path: string) => !stopped || names.get(path)!.size >= (testsOf!(b.batch.suite, path) || Infinity);
    for (const u of b.batch.units)
      if (!u.tests && told.has(u.path) && !bad.has(u.path) && whole(u.path)) {
        if (!out.has(b.batch.suite)) out.set(b.batch.suite, new Set());
        out.get(b.batch.suite)!.add(u.path);
      }
  }
  return out;
}

/**
 * What the checkpoint lets this run leave out: of its code (the key), the units of each suite with
 * the same config that passed and are still units. Nothing when it is of other code; why, in words.
 */
export function carriedOf(c: Checkpoint | undefined, key: CodeKey, suites: SuiteSpec[], units: Map<string, Unit[]>): { carried: Map<string, Set<string>>; why?: string } {
  const carried = new Map<string, Set<string>>();
  if (!c) return { carried, why: 'no checkpoint yet' };
  if (c.key !== key.key) {
    // git's: the files that differ, by name
    const a = c.files ?? {};
    const b = key.files ?? {};
    const differ = c.of.slice(0, 7) === key.of.slice(0, 7) ? [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((p) => a[p] !== b[p]).sort() : [];
    return { carried, why: `the checkpoint is of ${c.of}, this run of ${key.of}${differ.length ? ` (they differ in ${differ.slice(0, 3).join(', ')}${differ.length > 3 ? `, and ${differ.length - 3} more` : ''})` : ''}` };
  }
  for (const s of suites) {
    const e = c.suites[s.name];
    if (!e || e.digest !== suiteDigest(s)) continue;
    const now = new Set((units.get(s.name) ?? []).map((u) => u.path));
    const kept = new Set(e.passed.filter((p) => now.has(p)));
    if (kept.size) carried.set(s.name, kept);
  }
  return { carried };
}

/**
 * The checkpoint after a run: of the same code, what it had (for suites of the same config) without
 * the units this run ran, then what passed now; of other code, what passed now.
 */
export function nextCheckpoint(old: Checkpoint | undefined, key: CodeKey, suites: SuiteSpec[], ran: Map<string, Set<string>>, passed: Map<string, Set<string>>, at = Date.now()): Checkpoint {
  const same = old?.key === key.key;
  const out: Checkpoint['suites'] = {};
  for (const s of suites) {
    const digest = suiteDigest(s);
    const before = same && old!.suites[s.name]?.digest === digest ? old!.suites[s.name].passed : [];
    const keep = new Set(before.filter((p) => !ran.get(s.name)?.has(p)));
    for (const p of passed.get(s.name) ?? []) keep.add(p);
    if (keep.size) out[s.name] = { digest, passed: [...keep].sort() };
  }
  return { v: 1, key: key.key, of: key.of, at, ...(key.attempt !== undefined ? { attempt: key.attempt } : {}), ...(key.files ? { files: key.files } : {}), suites: out };
}
