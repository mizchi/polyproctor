// The results database: every attempt of every test of every run, in SQLite (node:sqlite), after the
// data model of Chromium's ResultDB (notes/flaky-tests.md):
//
//   invocations   a run of proctor (or one shard of it): when, what config, which shard, the sources;
//                 in CI the run's number in its sequence, its job, its lane and the runs before it
//                 its copy of the database did not have (src/flaky.ts, ciLaneOf)
//   tests         a test's identity: test_id (suite, file, names) and its variant (key-value pairs,
//                 hashed like ResultDB's variant_hash: sha256 of the sorted "k:v\n")
//   results       one row per attempt (result_id = attempt): status PASSED / FAILED / SKIPPED, the
//                 time, the failure reason (first line) and its cluster, and the sources digest of the
//                 code the attempt ran on
//   verdicts      per invocation and test, the attempts added up (src/verdict.ts), with a note when a
//                 quarantined test failed anyway (the watch took its failures for a break)
//   exonerations  a failure that does not fail the run, and why (QUARANTINED)
//   code_views    per invocation, the code its tests ran on (src/sources.ts, CodeView): each suite's
//                 input files and their blobs (code_trees, one per distinct tree), and the texts of
//                 the files read by their blocks (code_texts, by blob), so that a later run can say
//                 whether a past label's code is the same as its own under what coverage knows then
//   quarantine    tests off the critical path: since when, why, and when released (src/flaky.ts)
//   watches       the watch's stream over all runs (corrections spend and lond, src/flaky.ts): per slot,
//                 the test, the code, its level, D (the breaks alarmed before it), and how it ended (alarm, passed,
//                 or undecided: it goes on in the next run on that code); with an operating period, the
//                 period it opened in and its share of the period's alpha; the lane it took its slot
//                 in (runs at once), and the slot it moved from when a merge found another watch on
//                 it; debt rows pay back what runs at once spent twice
//
// "The same code" is the sources digest: a hash over the files the test touches (src/sources.ts: what
// its coverage names, its test file, and the suite's files no coverage names), or over its suite's
// files (its cwd, as git lists them: tracked and untracked, not ignored) when it has no coverage, so
// two results with the same digest ran on the same code (Google: a flaky result passes and fails
// "with the same code"). Results across languages land in the same tables: the test_id says which
// runner.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import type { DatabaseSync as Db } from 'node:sqlite';
import { isBlockFile } from './blocks.ts';
import { keyId, type LineKey, type Spectrum } from './causes.ts';
import type { TestCase } from './results.ts';
import type { CodeView } from './sources.ts';
import type { TestVerdict } from './verdict.ts';
import { mergeWatches, streamOf, type CiRunRecord, type TimeSpan, type Twice, type WatchRecord, type WatchStream } from './flaky.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS invocations (
  id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, wall_ms REAL, config TEXT, shard TEXT, host TEXT,
  git_commit TEXT, ok INTEGER, retries INTEGER, label TEXT, ci_run INTEGER, ci_job INTEGER, lane INTEGER, lanes INTEGER, unseen TEXT
);
CREATE TABLE IF NOT EXISTS tests (
  test_id TEXT NOT NULL, variant_hash TEXT NOT NULL, suite TEXT NOT NULL, file TEXT, name TEXT NOT NULL, variant TEXT NOT NULL,
  PRIMARY KEY (test_id, variant_hash)
);
CREATE TABLE IF NOT EXISTS results (
  invocation_id TEXT NOT NULL, test_id TEXT NOT NULL, variant_hash TEXT NOT NULL, attempt INTEGER NOT NULL,
  status TEXT NOT NULL, duration_ms REAL, failure_reason TEXT, failure_cluster TEXT, sources TEXT, batch TEXT,
  PRIMARY KEY (invocation_id, test_id, variant_hash, attempt)
);
CREATE TABLE IF NOT EXISTS verdicts (
  invocation_id TEXT NOT NULL, test_id TEXT NOT NULL, variant_hash TEXT NOT NULL, seq INTEGER NOT NULL,
  verdict TEXT NOT NULL, attempts INTEGER NOT NULL, sources TEXT, note TEXT,
  PRIMARY KEY (invocation_id, test_id, variant_hash)
);
CREATE TABLE IF NOT EXISTS exonerations (
  invocation_id TEXT NOT NULL, test_id TEXT NOT NULL, variant_hash TEXT NOT NULL, reason TEXT NOT NULL, explanation TEXT,
  PRIMARY KEY (invocation_id, test_id, variant_hash)
);
CREATE TABLE IF NOT EXISTS quarantine (
  test_id TEXT NOT NULL, variant_hash TEXT NOT NULL, since_seq INTEGER NOT NULL, since_at INTEGER NOT NULL,
  reason TEXT NOT NULL, released_seq INTEGER, released_at INTEGER,
  PRIMARY KEY (test_id, variant_hash, since_seq)
);
CREATE TABLE IF NOT EXISTS watches (
  slot INTEGER PRIMARY KEY, test_id TEXT NOT NULL, variant_hash TEXT NOT NULL, sources TEXT, kind TEXT NOT NULL,
  correction TEXT NOT NULL, alpha REAL NOT NULL, alarms INTEGER NOT NULL, skip INTEGER NOT NULL,
  opened_invocation TEXT NOT NULL, last_invocation TEXT NOT NULL, outcome TEXT NOT NULL, share REAL, period INTEGER,
  lane INTEGER, lanes INTEGER, moved_from INTEGER
);
CREATE TABLE IF NOT EXISTS code_views (invocation_id TEXT PRIMARY KEY, tree TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS code_trees (hash TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS code_texts (blob TEXT PRIMARY KEY, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS spectra (
  invocation_id TEXT NOT NULL, test_id TEXT NOT NULL, variant_hash TEXT NOT NULL, attempt INTEGER NOT NULL, ok INTEGER NOT NULL, keys TEXT NOT NULL, stack TEXT,
  PRIMARY KEY (invocation_id, test_id, variant_hash, attempt)
);
CREATE TABLE IF NOT EXISTS line_keys (key TEXT PRIMARY KEY, file TEXT NOT NULL, block TEXT NOT NULL, text TEXT NOT NULL, at INTEGER);
CREATE TABLE IF NOT EXISTS cluster_versions (
  invocation_id TEXT NOT NULL PRIMARY KEY, version INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS verdicts_by_test ON verdicts (test_id, variant_hash, seq);
CREATE INDEX IF NOT EXISTS results_by_test ON results (test_id, variant_hash);
`;

/** node:sqlite, without its ExperimentalWarning (Node 22) */
function openSqlite(path: string): Db {
  const emit = process.emitWarning;
  process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
    const text = typeof w === 'string' ? w : w.message;
    if (/SQLite/.test(text)) return;
    return (emit as (...a: unknown[]) => void).call(process, w, ...rest);
  }) as typeof process.emitWarning;
  try {
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    return new DatabaseSync(path);
  } finally {
    process.emitWarning = emit;
  }
}

export const testIdOf = (c: { suite: string; file?: string; name: string[] }) => `${c.suite}://${c.file ?? ''}#${c.name.join(' > ')}`;

/** ResultDB's variant_hash: sha256 of the sorted "k:v\n", first 16 hex digits */
export function variantHash(v: Record<string, string>): string {
  const text = Object.keys(v)
    .sort()
    .map((k) => `${k}:${v[k]}\n`)
    .join('');
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/**
 * the version of failureCluster's masks: each invocation's (cluster_versions; none: an older ppr's, which
 * writes no version) clusters from an older one are made again (ResultDb: on opening, after a merge)
 */
export const CLUSTER_VERSION = 2;

/**
 * A failure reason as LUCI Analysis clusters it: numbers, hex and long base64-like tokens become %,
 * then the first 16 bytes of its sha256. "Timeout 450ms exceeded" and "Timeout 5000ms exceeded" are
 * one cluster. Also what changes from run to run though the failure does not (CLUSTER_VERSION 1):
 * a UUID; a path in a temporary directory (/tmp, /var/tmp, /var/folders, a Windows Temp), whose
 * directories become %tmp% and whose name keeps its mask (Python's tmpXXXXXXXX and mkdtemp's suffix
 * too); a word of 8 or more letters and digits that looks random (they take turns 4 times or more,
 * or it has capitals and a small letter right after a digit: an id, a nonce); a date's weekday and
 * month. In 2, a _ parts such words as a - does (job_k3J9xQ2m), and a Kubernetes pod's name keeps its
 * own (web-7d9f8b6c4d-x2k9p, its ReplicaSet's hash and its own five, of the letters and digits
 * Kubernetes takes them from: no vowels, no 0, 1 or 3).
 */
export function failureCluster(reason: string): { pattern: string; id: string } {
  // inside, not at the top: flaky.ts calls this while this module is still loading
  const WEEKDAY = '(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)';
  const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
  /** the root of a temporary directory, not inside a longer path */
  const TEMP_ROOT = /(?<![\w./\\-])(?:(?:\/private)?\/var\/folders|\/var\/tmp|\/tmp|[A-Za-z]:\\(?:[^\\\s'"`]+\\)*?Temp)(?=[\\/\s'"`:)]|$)((?:[\\/][^\\/\s'"`:)]+)*)/g;
  const pattern = reason
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '%')
    .replace(TEMP_ROOT, (_, rest: string) => {
      const name = rest.split(/[\\/]/).filter(Boolean).pop();
      // Python's tmpXXXXXXXX, and mkdtemp's six letters and digits after a - or _
      return name ? `%tmp%/${name.replace(/^tmp[a-z0-9_]{8}/, 'tmp%').replace(/([-_])(?=[A-Za-z]*\d|[a-z]*[A-Z])[A-Za-z0-9]{6}$/, '$1%')}` : '%tmp%';
    })
    // a pod of a Deployment: its ReplicaSet's hash (a digit in it) and its own suffix
    .replace(/(?<=[a-z0-9]-)(?=[a-z]*\d)[bcdfghjklmnpqrstvwxz2456789]{6,10}-[bcdfghjklmnpqrstvwxz2456789]{5}(?![\w-])/g, '%-%')
    // a random id: letters and digits take turns 4 times or more (k3J9xQ2m), or a capital and a small
    // letter right after a digit (HNycM6hJlK); not Uint8Array, Float64Array, sha256sum, K8sCluster
    .replace(/(?<![A-Za-z0-9])[A-Za-z0-9]{8,}(?![A-Za-z0-9])/g, (w) => {
      const runs = (w.match(/\d+|[A-Za-z]+/g) ?? []).length;
      if (runs < 2) return w;
      return runs >= 4 || (/[A-Z]/.test(w) && /\d[a-z]/.test(w.replace(/^[A-Za-z]\d{1,2}(?=[a-z])/, ''))) ? '%' : w;
    })
    .replace(new RegExp(`\\b${WEEKDAY},?\\s+${MONTH}\\b|\\b${MONTH}\\b(?=\\s+\\d)`, 'g'), '%')
    .replace(/\b0x[0-9a-f]+\b/gi, '%')
    .replace(/(?<![A-Za-z0-9])[0-9a-f]{8,}(?![A-Za-z0-9])/gi, '%')
    .replace(/[A-Za-z0-9+/]{24,}={0,2}/g, '%')
    .replace(/\d+(\.\d+)?/g, '%')
    .replace(/\s+/g, ' ')
    .trim();
  return { pattern, id: createHash('sha256').update(pattern).digest('hex').slice(0, 32) };
}

/** git's blob hash of a file's content (sha1 of "blob <length>\0<content>"): the same whether git tracks the file or not */
/**
 * A path's blob hash as git takes it: a file's bytes, a symbolic link's target (a link to a
 * directory: node_modules made a link to another checkout's); a directory git lists but does not look
 * into (a repository inside, untracked: `sub/`) by the name 'directory'; 'deleted' when it is gone
 */
export function pathBlob(abs: string): string {
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    return 'deleted';
  }
  if (st.isSymbolicLink()) return blobHash(Buffer.from(readlinkSync(abs)));
  if (st.isDirectory()) return 'directory';
  return blobHash(readFileSync(abs));
}

export function blobHash(content: Buffer): string {
  return createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
}

/**
 * Every file under the directories as git lists them (tracked and untracked, ignored ones left out),
 * with its blob hash: one `git ls-files -s` for the tracked files, and the content of the ones that
 * differ from the index. Paths relative to git's top directory. Outside a git repository: undefined.
 */
function listBlobs(root: string, dirs: string[]): { top: string; blob: Map<string, string> } | undefined {
  let top: string;
  try {
    top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return undefined;
  }
  const z = (args: string[]) => execFileSync('git', args, { cwd: top, encoding: 'utf8', maxBuffer: 256 << 20 }).split('\0').filter(Boolean);
  const rels = dirs.map((d) => relative(top, d) || '.');
  const blob = new Map<string, string>();
  for (const l of z(['ls-files', '-s', '-z', '--', ...rels])) {
    const m = /^\d+ ([0-9a-f]+) \d\t(.*)$/s.exec(l);
    if (m) blob.set(m[2], m[1]);
  }
  for (const p of z(['ls-files', '-m', '-o', '--exclude-standard', '-z', '--', ...rels])) {
    const abs = join(top, p);
    blob.set(p, pathBlob(abs));
  }
  return { top, blob };
}

/**
 * The sources digest of each directory: a hash over its files and their blob hashes (listBlobs).
 * Outside a git repository: undefined.
 */
export function sourcesOf(root: string, dirs: string[]): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>();
  const l = listBlobs(root, dirs);
  dirs.forEach((d) => {
    if (!l) return out.set(d, undefined);
    const rel = relative(l.top, d) || '.';
    const prefix = rel === '.' ? '' : `${rel}/`;
    const lines = [...l.blob].filter(([p]) => p.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, h]) => `${p} ${h}`);
    out.set(d, createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16));
  });
  return out;
}

/**
 * The blob hash of a file, by path relative to root: from git's listing of the directories, else
 * (a file outside them, or no git) from its content; 'deleted' when it is gone.
 */
export function fileBlobs(root: string, dirs: string[]): (file: string) => string {
  const l = listBlobs(root, dirs);
  const known = new Map<string, string>();
  if (l) for (const [p, h] of l.blob) known.set(relative(root, join(l.top, p)), h);
  return (file) => {
    let h = known.get(file);
    if (h === undefined) {
      const abs = join(root, file);
      h = pathBlob(abs);
      known.set(file, h);
    }
    return h;
  };
}

export interface InvocationRecord {
  id: string;
  startedAt: number;
  wallMs: number;
  config: string;
  shard?: string;
  ok: boolean;
  retries: number;
  label?: string;
  gitCommit?: string;
  /** a CI run: its number, its job (from 1), its lane of lanes, and the runs before it its copy did not have (src/flaky.ts, CiLane) */
  ci?: { run: number; job?: number; lane?: number; lanes?: number; unseen: number[] | null };
}

/** the invocations' columns, in order */
const INVOCATION_COLUMNS = ['id', 'started_at', 'wall_ms', 'config', 'shard', 'host', 'git_commit', 'ok', 'retries', 'label', 'ci_run', 'ci_job', 'lane', 'lanes', 'unseen'];

export interface VerdictRow {
  invocation_id: string;
  seq: number;
  test_id: string;
  variant_hash: string;
  verdict: string;
  attempts: number;
  sources: string | null;
  /** a quarantined test that failed anyway: why (src/flaky.ts, the watch) */
  note?: string | null;
  started_at: number;
}

export class ResultDb {
  readonly db: Db;
  readonly path: string;
  constructor(path: string) {
    this.path = path;
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = openSqlite(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.db.exec(SCHEMA);
    // a database from before the note
    if (!this.columns('main', 'verdicts').includes('note')) this.db.exec('ALTER TABLE verdicts ADD COLUMN note TEXT');
    // and before the watch's periods
    const wc = this.columns('main', 'watches');
    if (!wc.includes('share')) this.db.exec('ALTER TABLE watches ADD COLUMN share REAL');
    if (!wc.includes('period')) this.db.exec('ALTER TABLE watches ADD COLUMN period INTEGER');
    for (const c of ['lane', 'lanes', 'moved_from']) if (!wc.includes(c)) this.db.exec(`ALTER TABLE watches ADD COLUMN ${c} INTEGER`);
    // and before lanes from the CI's run sequence
    const ic = this.columns('main', 'invocations');
    for (const c of ['ci_run', 'ci_job', 'lane', 'lanes']) if (!ic.includes(c)) this.db.exec(`ALTER TABLE invocations ADD COLUMN ${c} INTEGER`);
    if (!ic.includes('unseen')) this.db.exec('ALTER TABLE invocations ADD COLUMN unseen TEXT');
    // and before the pieces of lines
    if (!this.columns('main', 'line_keys').includes('at')) this.db.exec('ALTER TABLE line_keys ADD COLUMN at INTEGER');
    // and before the failures' stacks
    if (!this.columns('main', 'spectra').includes('stack')) this.db.exec('ALTER TABLE spectra ADD COLUMN stack TEXT');
    // clusters from older masks: made again, so that a reason known before is known still; an older
    // ppr writes rows of its masks, and no version: they are made again the next time
    this.reclusterStale();
    // (a ppr of §67 to §69 makes every cluster again where this is below its version: not where this one made them)
    if ((this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version < CLUSTER_VERSION) this.db.exec(`PRAGMA user_version = ${CLUSTER_VERSION}`);
  }

  /** the failed results' clusters of the invocations whose masks are older than these, or not known (an older ppr's): made again; how many changed */
  reclusterStale(): number {
    const stale = (
      this.db
        .prepare('SELECT i.id FROM invocations i LEFT JOIN cluster_versions c ON c.invocation_id = i.id WHERE c.version IS NULL OR c.version < ?')
        .all(CLUSTER_VERSION) as { id: string }[]
    ).map((r) => r.id);
    if (!stale.length) return 0;
    const inTx = this.db.isTransaction ?? false;
    if (!inTx) this.db.exec('BEGIN');
    const n = this.recluster(stale);
    const mark = this.db.prepare('INSERT OR REPLACE INTO cluster_versions (invocation_id, version) VALUES (?, ?)');
    for (const id of stale) mark.run(id, CLUSTER_VERSION);
    if (!inTx) this.db.exec('COMMIT');
    return n;
  }

  /** each failed result's cluster (of these invocations, or all) as failureCluster gives it now (from its reason): how many changed */
  recluster(invocations?: string[]): number {
    type Row = { invocation_id: string; test_id: string; variant_hash: string; attempt: number; failure_reason: string; failure_cluster: string | null };
    const q = 'SELECT invocation_id, test_id, variant_hash, attempt, failure_reason, failure_cluster FROM results WHERE failure_reason IS NOT NULL';
    const one = this.db.prepare(`${q} AND invocation_id = ?`);
    const rows = invocations ? invocations.flatMap((id) => one.all(id) as Row[]) : (this.db.prepare(q).all() as Row[]);
    const up = this.db.prepare('UPDATE results SET failure_cluster = ? WHERE invocation_id = ? AND test_id = ? AND variant_hash = ? AND attempt = ?');
    let n = 0;
    const inTx = this.db.isTransaction ?? false;
    if (!inTx) this.db.exec('BEGIN');
    for (const r of rows) {
      const id = failureCluster(r.failure_reason).id;
      if (id === r.failure_cluster) continue;
      up.run(id, r.invocation_id, r.test_id, r.variant_hash, r.attempt);
      n++;
    }
    if (!inTx) this.db.exec('COMMIT');
    return n;
  }

  private columns(schema: string, table: string): string[] {
    return (this.db.prepare(`PRAGMA ${schema}.table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  }

  close() {
    this.db.close();
  }

  /** the next verdict sequence number: invocations in the order they were recorded */
  private nextSeq(): number {
    const r = this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM verdicts').get() as { n: number };
    return r.n;
  }

  /**
   * One run: its invocation, every attempt of every test, the verdicts, and the exonerations.
   * variant: per suite, its key-value pairs; sources: per test, the digest of the code it ran on
   * (src/sources.ts: the files it touches, or its suite's).
   */
  record(
    inv: InvocationRecord,
    cases: (TestCase & { batch?: string })[],
    verdicts: TestVerdict[],
    opts: { variant: (suite: string) => Record<string, string>; sources: (c: { suite: string; file?: string; name: string[] }) => string | undefined },
  ): void {
    const db = this.db;
    db.exec('BEGIN');
    try {
      db.prepare(`INSERT OR REPLACE INTO invocations (${INVOCATION_COLUMNS.join(', ')}) VALUES (${INVOCATION_COLUMNS.map(() => '?').join(', ')})`).run(
        inv.id, inv.startedAt, inv.wallMs, inv.config, inv.shard ?? null, process.env.HOSTNAME ?? null, inv.gitCommit ?? null, inv.ok ? 1 : 0, inv.retries, inv.label ?? null,
        inv.ci?.run ?? null, inv.ci ? (inv.ci.job ?? 1) : null, inv.ci?.lane ?? null, inv.ci?.lanes ?? null, inv.ci?.unseen ? JSON.stringify(inv.ci.unseen) : null,
      );
      const vh = new Map<string, { hash: string; variant: Record<string, string> }>();
      const variantOf = (suite: string) => {
        if (!vh.has(suite)) {
          const v = opts.variant(suite);
          vh.set(suite, { hash: variantHash(v), variant: v });
        }
        return vh.get(suite)!;
      };
      const test = db.prepare('INSERT OR IGNORE INTO tests (test_id, variant_hash, suite, file, name, variant) VALUES (?, ?, ?, ?, ?, ?)');
      const result = db.prepare(
        'INSERT OR REPLACE INTO results (invocation_id, test_id, variant_hash, attempt, status, duration_ms, failure_reason, failure_cluster, sources, batch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const c of cases) {
        const v = variantOf(c.suite);
        const id = testIdOf(c);
        test.run(id, v.hash, c.suite, c.file ?? null, JSON.stringify(c.name), JSON.stringify(v.variant));
        const status = c.status === 'passed' ? 'PASSED' : c.status === 'failed' ? 'FAILED' : 'SKIPPED';
        const reason = c.status === 'failed' ? (c.message ?? 'failed').slice(0, 1024) : null;
        result.run(inv.id, id, v.hash, c.attempt ?? 0, status, c.ms ?? null, reason, reason ? failureCluster(reason).id : null, opts.sources(c) ?? null, c.batch ?? null);
      }
      db.prepare('INSERT OR REPLACE INTO cluster_versions (invocation_id, version) VALUES (?, ?)').run(inv.id, CLUSTER_VERSION);
      const seq = this.nextSeq();
      const verdict = db.prepare('INSERT OR REPLACE INTO verdicts (invocation_id, test_id, variant_hash, seq, verdict, attempts, sources, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      const exo = db.prepare('INSERT OR REPLACE INTO exonerations (invocation_id, test_id, variant_hash, reason, explanation) VALUES (?, ?, ?, ?, ?)');
      for (const v of verdicts) {
        const id = testIdOf(v);
        const h = variantOf(v.suite).hash;
        verdict.run(inv.id, id, h, seq, v.verdict.toUpperCase(), v.attempts.length, opts.sources(v) ?? null, v.note ?? null);
        if (v.exonerated) exo.run(inv.id, id, h, 'QUARANTINED', v.exonerated);
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  /**
   * The code an invocation's tests ran on (src/sources.ts, CodeView), and the texts of its files that
   * are read by their blocks (texts: those read; text: a file's text now, stored when its blob says
   * it is the one the run read).
   */
  recordView(invocationId: string, view: CodeView, texts: Map<string, string>, text: (file: string) => string | undefined): void {
    const db = this.db;
    const tree = JSON.stringify(view);
    const hash = createHash('sha256').update(tree).digest('hex').slice(0, 32);
    const has = db.prepare('SELECT 1 AS x FROM code_texts WHERE blob = ?');
    const put = db.prepare('INSERT OR IGNORE INTO code_texts (blob, text) VALUES (?, ?)');
    db.exec('BEGIN');
    try {
      db.prepare('INSERT OR IGNORE INTO code_trees (hash, json) VALUES (?, ?)').run(hash, tree);
      db.prepare('INSERT OR REPLACE INTO code_views (invocation_id, tree) VALUES (?, ?)').run(invocationId, hash);
      for (const [f, b] of Object.entries(view.blobs)) {
        if (b === 'deleted' || !isBlockFile(f) || has.get(b)) continue;
        const t = texts.get(b) ?? text(f);
        if (t !== undefined && blobHash(Buffer.from(t, 'utf8')) === b) put.run(b, t);
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  /**
   * The lines each attempt of a test ran (src/causes.ts), for its cause lines: the attempts of the
   * tests that are flaky, or were.
   */
  recordSpectra(invocationId: string, rows: { testId: string; variantHash: string; attempt: number; ok: boolean; keys: LineKey[]; stack?: string[] }[]): void {
    const db = this.db;
    const key = db.prepare('INSERT OR IGNORE INTO line_keys (key, file, block, text, at) VALUES (?, ?, ?, ?, ?)');
    const row = db.prepare('INSERT OR REPLACE INTO spectra (invocation_id, test_id, variant_hash, attempt, ok, keys, stack) VALUES (?, ?, ?, ?, ?, ?, ?)');
    db.exec('BEGIN');
    try {
      for (const r of rows) {
        const ids = r.keys.map((k) => {
          const id = keyId(k);
          key.run(id, k.file, k.block, k.text, k.at ?? null);
          return id;
        });
        row.run(invocationId, r.testId, r.variantHash, r.attempt, r.ok ? 1 : 0, JSON.stringify(ids), r.stack?.length ? JSON.stringify(r.stack) : null);
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  /** a test's attempts' spectra (recordSpectra), the latest n, with their lines' keys */
  spectraOf(testId: string, vh: string, n = 400): { spectra: Spectrum[]; keys: Map<string, LineKey> } {
    const rows = this.db
      .prepare(
        'SELECT s.ok, s.keys, s.stack, r.sources FROM spectra s LEFT JOIN results r ON r.invocation_id = s.invocation_id AND r.test_id = s.test_id AND r.variant_hash = s.variant_hash AND r.attempt = s.attempt WHERE s.test_id = ? AND s.variant_hash = ? ORDER BY s.rowid DESC LIMIT ?',
      )
      .all(testId, vh, n) as { ok: number; keys: string; stack: string | null; sources: string | null }[];
    const spectra = rows.map((r) => ({ ok: r.ok === 1, keys: JSON.parse(r.keys) as string[], stack: r.stack ? (JSON.parse(r.stack) as string[]) : null, code: r.sources }));
    const keys = new Map<string, LineKey>();
    const get = this.db.prepare('SELECT file, block, text, at FROM line_keys WHERE key = ?');
    for (const k of new Set(spectra.flatMap((s) => s.keys))) {
      const r = get.get(k) as (Omit<LineKey, 'at'> & { at: number | null }) | undefined;
      if (r) keys.set(k, { file: r.file, block: r.block, text: r.text, ...(r.at !== null ? { at: r.at } : {}) });
    }
    return { spectra, keys };
  }

  /** the tests with spectra: test_id and variant_hash */
  spectraTests(): { test_id: string; variant_hash: string }[] {
    return this.db.prepare('SELECT DISTINCT test_id, variant_hash FROM spectra').all() as never;
  }

  /** an invocation's code view (recordView), if it has one */
  viewOf(invocationId: string): CodeView | undefined {
    const r = this.db.prepare('SELECT t.json FROM code_views v JOIN code_trees t ON t.hash = v.tree WHERE v.invocation_id = ?').get(invocationId) as { json: string } | undefined;
    return r ? (JSON.parse(r.json) as CodeView) : undefined;
  }

  /** a file's text by its blob, as an invocation's view stored it */
  textOf(blob: string): string | undefined {
    return (this.db.prepare('SELECT text FROM code_texts WHERE blob = ?').get(blob) as { text: string } | undefined)?.text;
  }

  /** a test's past labels (sources) newest first, each with the latest invocation that has a code view, at most n */
  labelsOf(testId: string, n = 8): { sources: string; invocation_id: string }[] {
    return this.db
      .prepare(
        'SELECT v.sources, v.invocation_id, MAX(v.seq) AS seq FROM verdicts v JOIN code_views c ON c.invocation_id = v.invocation_id WHERE v.test_id = ? AND v.sources IS NOT NULL GROUP BY v.sources ORDER BY seq DESC LIMIT ?',
      )
      .all(testId, n) as never;
  }

  /** every verdict, oldest first, with its invocation's time */
  verdicts(): VerdictRow[] {
    return this.db
      .prepare('SELECT v.invocation_id, v.seq, v.test_id, v.variant_hash, v.verdict, v.attempts, v.sources, v.note, i.started_at FROM verdicts v JOIN invocations i ON i.id = v.invocation_id ORDER BY v.seq, v.test_id')
      .all() as unknown as VerdictRow[];
  }

  tests(): { test_id: string; variant_hash: string; suite: string; file: string | null; name: string }[] {
    return this.db.prepare('SELECT test_id, variant_hash, suite, file, name FROM tests ORDER BY test_id').all() as never;
  }

  /** failed attempts, for clustering */
  failures(): { invocation_id: string; test_id: string; variant_hash: string; attempt: number; failure_reason: string; failure_cluster: string }[] {
    return this.db.prepare("SELECT invocation_id, test_id, variant_hash, attempt, failure_reason, failure_cluster FROM results WHERE status = 'FAILED' ORDER BY invocation_id").all() as never;
  }

  /** tests in quarantine now */
  /** one test's attempts, oldest first, with the verdict order (seq) of their run */
  attemptsOf(testId: string, vh: string): { seq: number; attempt: number; status: string; failure_cluster: string | null; sources: string | null }[] {
    return this.db
      .prepare(
        'SELECT v.seq, r.attempt, r.status, r.failure_cluster, r.sources FROM results r JOIN verdicts v ON v.invocation_id = r.invocation_id AND v.test_id = r.test_id AND v.variant_hash = r.variant_hash WHERE r.test_id = ? AND r.variant_hash = ? ORDER BY v.seq, r.attempt',
      )
      .all(testId, vh) as never;
  }
  quarantined(): { test_id: string; variant_hash: string; since_seq: number; reason: string }[] {
    return this.db.prepare('SELECT test_id, variant_hash, since_seq, reason FROM quarantine WHERE released_seq IS NULL').all() as never;
  }

  quarantineLog(): { test_id: string; variant_hash: string; since_seq: number; reason: string; released_seq: number | null }[] {
    return this.db.prepare('SELECT test_id, variant_hash, since_seq, reason, released_seq FROM quarantine ORDER BY since_seq').all() as never;
  }

  quarantine(testId: string, vh: string, seq: number, reason: string) {
    this.db.prepare('INSERT OR IGNORE INTO quarantine (test_id, variant_hash, since_seq, since_at, reason) VALUES (?, ?, ?, ?, ?)').run(testId, vh, seq, Date.now(), reason);
  }

  release(testId: string, vh: string, seq: number) {
    this.db.prepare('UPDATE quarantine SET released_seq = ?, released_at = ? WHERE test_id = ? AND variant_hash = ? AND released_seq IS NULL').run(seq, Date.now(), testId, vh);
  }

  /**
   * The CI runs the database has (of a job: jobs of a run run at once and take lanes of their own),
   * by number, and what each one's copy did not have (src/flaky.ts, ciLaneOf).
   */
  ciRuns(job = 1): { history: CiRunRecord[]; has: Set<number>; empty: boolean } {
    const rows = this.db.prepare('SELECT ci_run, unseen FROM invocations WHERE ci_run IS NOT NULL AND COALESCE(ci_job, 1) = ?').all(job) as { ci_run: number; unseen: string | null }[];
    const empty = !(this.db.prepare('SELECT COUNT(*) AS n FROM invocations').get() as { n: number }).n;
    return { history: rows.map((r) => ({ run: r.ci_run, unseen: r.unseen ? (JSON.parse(r.unseen) as number[]) : null })), has: new Set(rows.map((r) => r.ci_run)), empty };
  }

  /** the CI runs, most recent first: number, job, lane of lanes, what their copy did not have */
  ciInvocations(limit = 30): { id: string; ci_run: number; ci_job: number | null; lane: number | null; lanes: number | null; unseen: string | null; started_at: number }[] {
    return this.db.prepare('SELECT id, ci_run, ci_job, lane, lanes, unseen, started_at FROM invocations WHERE ci_run IS NOT NULL ORDER BY ci_run DESC, started_at DESC LIMIT ?').all(limit) as never;
  }

  /** the runs recorded: a run in n shards counts once (each shard 1 / n) */
  runCount(): number {
    const r = this.db
      .prepare("SELECT COALESCE(SUM(CASE WHEN shard IS NULL OR instr(shard, '/') = 0 THEN 1.0 ELSE 1.0 / MAX(1, CAST(substr(shard, instr(shard, '/') + 1) AS INTEGER)) END), 0) AS n FROM invocations")
      .get() as { n: number };
    return Math.round(r.n * 1e6) / 1e6;
  }

  /**
   * The watches' stream for the next run (src/flaky.ts, streamOf): the lane's last slot, the alarms,
   * the lane's undecided watches on code their test has not passed on, those that raised an alarm
   * there; with a period of that many runs (or of time, span, by the run's time at), the one the next
   * run is in, that run in it (or the share of it gone by), what the lane spent of it and its alarms.
   */
  watchStream(opts: { period?: number; span?: TimeSpan; at?: number; lane?: { index: number; count: number }; shard?: { index: number; count: number } } = {}): WatchStream {
    return streamOf(this.watchRecords(), { runs: this.runCount(), ...opts });
  }

  /** the watches as rows (src/flaky.ts, WatchRecord) */
  watchRecords(schema = 'main'): WatchRecord[] {
    const c = this.columns(schema, 'watches');
    const col = (x: string) => (c.includes(x) ? x : `NULL AS ${x}`);
    return this.db
      .prepare(
        `SELECT slot, test_id AS testId, variant_hash AS variantHash, sources, kind, alpha, alarms, skip, outcome, ${col('share')}, ${col('period')}, ${col('lane')}, ${col('lanes')},
         opened_invocation AS openedInvocation, last_invocation AS lastInvocation, ${c.includes('moved_from') ? 'moved_from' : 'NULL'} AS movedFrom, correction FROM ${schema}.watches ORDER BY slot`,
      )
      .all() as never;
  }

  /** a run's watches (src/flaky.ts, RunWatch) and how each ended in it; one that went on keeps its slot, level and first invocation */
  recordWatches(
    invocationId: string,
    correction: string,
    ws: { slot: number; testId: string; variantHash: string; sources: string | null; kind: string; alpha: number; alarms: number; skip: number; share?: number; period?: number | null; lane?: number; lanes?: number; outcome: 'alarm' | 'passed' | 'undecided' }[],
  ) {
    const ins = this.db.prepare(
      `INSERT INTO watches (slot, test_id, variant_hash, sources, kind, correction, alpha, alarms, skip, opened_invocation, last_invocation, outcome, share, period, lane, lanes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (slot) DO UPDATE SET last_invocation = excluded.last_invocation, outcome = excluded.outcome`,
    );
    for (const w of ws)
      ins.run(
        w.slot,
        w.testId,
        w.variantHash,
        w.sources,
        w.kind,
        correction,
        w.alpha,
        w.alarms,
        w.skip,
        invocationId,
        invocationId,
        w.outcome,
        w.share !== undefined && Number.isFinite(w.share) ? w.share : null,
        w.period ?? null,
        w.lane ?? null,
        w.lanes ?? null,
      );
  }

  watches(): {
    slot: number;
    test_id: string;
    variant_hash: string;
    sources: string | null;
    kind: string;
    correction: string;
    alpha: number;
    alarms: number;
    outcome: string;
    opened_invocation: string;
    last_invocation: string;
    share: number | null;
    period: number | null;
    lane: number | null;
    lanes: number | null;
    moved_from: number | null;
  }[] {
    return this.db
      .prepare('SELECT slot, test_id, variant_hash, sources, kind, correction, alpha, alarms, outcome, opened_invocation, last_invocation, share, period, lane, lanes, moved_from FROM watches ORDER BY slot')
      .all() as never;
  }

  /**
   * The rows of other databases (the shards' own, or those of runs at once on copies of this one),
   * into this one; a sequence number moves past ours. The watches merge as src/flaky.ts, mergeWatches
   * says: what runs at once spent twice is in twice.
   */
  merge(paths: string[]): { verdicts: number; twice: (Twice & { path: string })[] } {
    let n = 0;
    const twice: (Twice & { path: string })[] = [];
    for (const p of paths) {
      const offset = (this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM verdicts').get() as { n: number }).n;
      this.db.exec(`ATTACH DATABASE '${p.replace(/'/g, "''")}' AS other`);
      try {
        this.db.exec('BEGIN');
        const ids = (schema: string) => new Set((this.db.prepare(`SELECT id FROM ${schema}.invocations`).all() as { id: string }[]).map((r) => r.id));
        const known = { existing: ids('main'), incoming: ids('other') };
        // the versions of the other's clusters, of the invocations this one has not (its rows stay)
        if ((this.db.prepare("SELECT COUNT(*) AS n FROM other.sqlite_master WHERE name = 'cluster_versions'").get() as { n: number }).n)
          this.db.exec('INSERT OR IGNORE INTO cluster_versions SELECT invocation_id, version FROM other.cluster_versions WHERE invocation_id NOT IN (SELECT id FROM main.invocations)');
        // by name: an older database has fewer columns
        const has = new Set(this.columns('other', 'invocations'));
        this.db.exec(`INSERT OR IGNORE INTO invocations (${INVOCATION_COLUMNS.join(', ')}) SELECT ${INVOCATION_COLUMNS.map((c) => (has.has(c) ? c : 'NULL')).join(', ')} FROM other.invocations`);
        this.db.exec('INSERT OR IGNORE INTO tests SELECT * FROM other.tests');
        this.db.exec('INSERT OR IGNORE INTO results SELECT * FROM other.results');
        // the other's clusters, from older masks than ours (each invocation's version; none from an older ppr)
        this.reclusterStale();
        const note = this.columns('other', 'verdicts').includes('note') ? 'note' : 'NULL';
        const r = this.db
          .prepare(`INSERT OR IGNORE INTO verdicts (invocation_id, test_id, variant_hash, seq, verdict, attempts, sources, note) SELECT invocation_id, test_id, variant_hash, seq + ?, verdict, attempts, sources, ${note} FROM other.verdicts`)
          .run(offset);
        this.db.exec('INSERT OR IGNORE INTO exonerations SELECT * FROM other.exonerations');
        // the code views (relabels) and the attempts' spectra (cause lines), where the other has them
        const tables = new Set((this.db.prepare("SELECT name FROM other.sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
        for (const t of ['code_views', 'code_trees', 'code_texts']) if (tables.has(t)) this.db.exec(`INSERT OR IGNORE INTO ${t} SELECT * FROM other.${t}`);
        if (tables.has('spectra'))
          this.db.exec(
            `INSERT OR IGNORE INTO spectra (invocation_id, test_id, variant_hash, attempt, ok, keys, stack) SELECT invocation_id, test_id, variant_hash, attempt, ok, keys, ${this.columns('other', 'spectra').includes('stack') ? 'stack' : 'NULL'} FROM other.spectra`,
          );
        if (tables.has('line_keys')) this.db.exec(`INSERT OR IGNORE INTO line_keys (key, file, block, text, at) SELECT key, file, block, text, ${this.columns('other', 'line_keys').includes('at') ? 'at' : 'NULL'} FROM other.line_keys`);
        // the shards take different slots, a watch that went on in one ends as it says; runs at once may not
        if ((this.db.prepare("SELECT COUNT(*) AS n FROM other.sqlite_master WHERE name = 'watches'").get() as { n: number }).n) {
          const correction = new Map(this.watchRecords('other').map((r) => [r.slot, (r as WatchRecord & { correction: string }).correction]));
          const m = mergeWatches(this.watchRecords(), this.watchRecords('other'), known);
          const up = this.db.prepare(
            `INSERT OR REPLACE INTO watches (slot, test_id, variant_hash, sources, kind, correction, alpha, alarms, skip, opened_invocation, last_invocation, outcome, share, period, lane, lanes, moved_from)
             VALUES (?, ?, ?, ?, ?, COALESCE((SELECT correction FROM watches WHERE slot = ?), ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          );
          for (const w of m.rows)
            up.run(
              w.slot,
              w.testId,
              w.variantHash,
              w.sources,
              w.kind,
              w.slot,
              correction.get(w.movedFrom ?? w.slot) ?? correction.get(w.slot) ?? 'lond',
              w.alpha,
              w.alarms,
              w.skip,
              w.openedInvocation,
              w.lastInvocation,
              w.outcome,
              w.share,
              w.period,
              w.lane,
              w.lanes,
              w.movedFrom,
            );
          twice.push(...m.twice.map((t) => ({ ...t, path: p })));
        }
        this.db.exec('COMMIT');
        n += Number(r.changes);
      } catch (e) {
        if (this.db.isTransaction) this.db.exec('ROLLBACK');
        throw e;
      } finally {
        this.db.exec('DETACH DATABASE other');
      }
    }
    return { verdicts: n, twice };
  }
}
