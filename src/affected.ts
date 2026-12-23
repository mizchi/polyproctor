// Test selection by coverage (test impact analysis): run only the tests whose recorded coverage
// touches what changed since they last ran.
//
// The map (.proctor/<config>/coverage-map.json) keeps, for every test of a suite with coverage, what it
// ran (lines, and V8's characters of code) in which files, with a snapshot of each file as it was
// when the test ran. A later run diffs each test's snapshots against the files as they are now, so
// that each test is judged against the source it ran on, however many runs ago:
//
//   - a test runs again when a hunk of a file it ran touches its code: an old line it ran, or, when
//     the old and new hunks have as many lines, a changed character it ran (V8); a hunk that adds
//     code where there was none (an insertion, comment to code) touches the tests that ran the code
//     lines around it, unless all it adds is new functions under new names (src/blocks.ts:
//     freshFunctions): a helper touches what its first callers' edits touch
//   - a new statement at the top of a JS, TS or Python module (at column 0, not a function or a
//     class: it runs as the module loads) touches every test that loaded the file, where nothing
//     of the hunk it ran did (the code around it may be functions it did not call)
//   - an import or re-export changed (no code to V8, but what the module loads) touches every test
//     that loaded the file
//   - not JS/TS: a hunk on a block the test reaches that its coverage does not measure (a const, a
//     type: no coverage of Rust, MoonBit, OCaml or Go counts them as code) touches the test when its
//     sources digest takes the block (src/sources.ts: a block it reaches names it)
//   - its unit runs whole when the test file changed (but in its comments), or it has no record (new); but in a test file
//     whose blocks are read, with coverage per test, only the tests whose own blocks of it changed
//     (src/sources.ts: the digest of the file as the test reaches it), unless it declares a test
//     none of the records has (new, or renamed): a change to one test's body, a comment, a helper
//     nothing calls, runs nothing else
//   - it runs again when it failed last time, and when a file it ran or read was written while its run
//     went on (stale: what it ran on is not known; a build's outputs, files git ignores, aside)
//   - the suite runs whole when a file among its inputs changed that no test's coverage names (an
//     HTML page, a JSON fixture, a config): nothing says which tests read it; but not when only its
//     comments and blank lines changed, in a language whose comments are known (codeOnly); a file
//     a test read (its coverage's reads: src/node-each-hook.mjs, src/pytest_proctor.py) is no such input:
//     a change to it touches the tests that read it, whole
//
// A scope (--scope: the paths a writer took on) keeps, of what is selected, the tests whose records
// ran code in it or read a file of it, or whose test file is in it, and the tests no record says
// anything of (scopeChoice); the others are left out, by name.
//
// Comment-only edits run nothing, a comment after code on its line too (src/comments.ts: the
// comments of JS/TS, Python, Go, Rust, MoonBit and OCaml, exactly; a hunk whose code is the same
// without them touches no test). Coverage records what ran, so a change that would make a test
// run code it did not run before is caught only through the code it did run (the condition that
// decides): sound for the code-and-data a test reaches through covered lines, not for reflection,
// timing, or files read without being executed (the inputs rule covers the latter).

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, globSync, readFileSync, statSync } from 'node:fs';
import { basename, join, matchesGlob, relative } from 'node:path';
import { BLOCKS_VERSION, blocksOf, codeDigest, declaredNames, declaresTest, freshFunctions, innerFunctions, isBlockFile, langOf, newFunctions, otherTests, ranBlocks, testOnlyBlocks, titledBlocks, topIds, wordsOf } from './blocks.ts';
import type { Coverage, Span } from './coverage.ts';
import { codeByLine, lexes, lexOf, stringTails } from './comments.ts';
import { codeLines } from './coverage.ts';
import type { SuiteSpec } from './model.ts';
import type { RiskHistory, RiskKind, Touch } from './risk.ts';
import { carryLines, namedWeight, riskOf, testKey, touchKey } from './risk.ts';

export interface MapFile {
  hash: string;
  lines: number[];
  spans?: Span[];
  /**
   * A file whose blocks are read (src/blocks.ts): the ids of the blocks its coverage measured that the
   * test did not run, in this run nor in the earlier ones on the same test file (while each block is
   * in the file): what the test's sources digest leaves out of the file (src/sources.ts)
   */
  unrun?: string[];
  /** before unrun (JS/TS): the ids of the blocks the test ran; the blocks of code but these are unrun */
  blocks?: string[];
  /** the scheme of unrun's ids (src/blocks.ts, BLOCKS_VERSION); none: 1, before members were blocks */
  bv?: number;
  /** a file the test read, not code it ran (lines empty): a change to it but in its comments touches the test */
  read?: boolean;
  /**
   * V8: 1 when the test ran code of the file that loading it does not run (a function of it; a file
   * with no function: any of it), 0 when it only loaded it (src/coverage.ts, called). None: not known
   * (other formats, older maps): its lines say. --scope's reach (reachesScope). §87's maps named it
   * fn, and gave 0 to most tests that called one after the first test of their process (V8 leaves the
   * file's own range out of a take once the module has loaded): fn is not read, its lines say (§88).
   */
  calls?: 0 | 1;
}

/**
 * The blocks a map's file says the test did not run: unrun, or (older maps, JS/TS) the blocks of code
 * it did not run; undefined: not known. A map from before members were blocks (bv 1) named the
 * blocks at the top only: what is in one of those it did not run is unrun, what is in one it ran is
 * not (its coverage then may have run any of it).
 */
export function unrunOf(map: CoverageMap, file: string, mf: MapFile): Set<string> | undefined {
  // a file it read (its own test file, which the runner loads): whole, no coverage of its lines
  if (mf.read) return undefined;
  if (mf.unrun && (mf.bv ?? 1) === BLOCKS_VERSION) return new Set(mf.unrun);
  const was = map.snapshots[mf.hash];
  if (was === undefined) return mf.unrun ? new Set(mf.unrun) : undefined;
  const bs = blocksOf(was, file);
  const top = topIds(bs);
  let tops: Set<string>;
  if (mf.unrun) tops = new Set(mf.unrun);
  else if (/\.(?:[cm]?[jt]sx?)$/.test(file)) {
    const ran = new Set([...(mf.blocks ?? []), ...ranBlocks(was, file, mf.lines).map((id) => top.get(id)!)]);
    const code = new Set(bs.filter((b) => b.code).map((b) => top.get(b.id)!));
    tops = new Set([...code].filter((id) => !ran.has(id)));
  } else return undefined;
  return new Set(bs.filter((b) => tops.has(top.get(b.id)!)).map((b) => b.id));
}

/**
 * What a test can reach in its own files whose blocks are read (src/blocks.ts), by its map entry's
 * files (mf: its coverage of the file; name: the test's, in its test file; apart: the test is a
 * crate of its own, Rust's tests/), in the files as text gives them: per file, the blocks it does
 * not reach (skip), which are those its coverage measured and it did not run, the other tests', the
 * functions new since it ran, the blocks only its crate's unit tests compile (apart), and the consts
 * and types (with what is in them: a trait's items) no block of those it reaches names (over all of
 * its files: a const that names another one). The digest of src/sources.ts takes the rest.
 */
export function reachOf(map: CoverageMap, own: { f: string; mf?: MapFile; name?: string[]; apart?: boolean }[], text: (f: string) => string | undefined): Map<string, { now: string; skip: Set<string> }> {
  const read: { f: string; now: string; skip: Set<string>; named: { names: string[]; ids: string[]; texts: string[] }[] }[] = [];
  for (const { f, mf, name, apart } of own) {
    const now = isBlockFile(f) ? text(f) : undefined;
    if (now === undefined) continue;
    const skip = new Set<string>();
    const was = mf ? map.snapshots[mf.hash] : undefined;
    if (mf) for (const id of unrunOf(map, f, mf) ?? []) skip.add(id);
    if (was !== undefined) for (const id of newFunctions(was, now, f)) skip.add(id);
    if (name) for (const id of otherTests(now, f, name)) skip.add(id);
    if (apart) for (const id of testOnlyBlocks(now, f)) skip.add(id);
    // a const, a type: in when a block the test reaches names it (none the test ran: its coverage says so)
    const ran = new Set(mf && was !== undefined ? ranBlocks(was, f, mf.lines) : []);
    const named: { names: string[]; ids: string[]; texts: string[] }[] = [];
    const groupOf = new Map<string, (typeof named)[number]>();
    for (const b of blocksOf(now, f)) {
      if (skip.has(b.id) || ran.has(b.id)) continue;
      const up = b.parent === undefined ? undefined : groupOf.get(b.parent);
      const ns = up ? undefined : declaredNames(b, f);
      const g = up ?? (ns === undefined ? undefined : { names: ns, ids: [], texts: [] });
      if (!g) continue;
      if (!up) named.push(g);
      g.ids.push(b.id);
      g.texts.push(b.text);
      groupOf.set(b.id, g);
      skip.add(b.id);
    }
    read.push({ f, now, skip, named });
  }
  const words = new Set<string>();
  const take = (t: string) => {
    for (const w of wordsOf(t)) words.add(w);
  };
  for (const r of read) for (const b of blocksOf(r.now, r.f)) if (!r.skip.has(b.id)) take(b.text);
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of read)
      r.named = r.named.filter((g) => {
        if (!g.names.some((n) => words.has(n))) return true;
        for (const id of g.ids) r.skip.delete(id);
        for (const t of g.texts) take(t);
        grew = true;
        return false;
      });
  }
  return new Map(read.map((r) => [r.f, { now: r.now, skip: r.skip }]));
}

/** Rust: a test of tests/, benches/, examples/ is a crate of its own, which compiles no other's unit tests */
export const apartOf = (unit: string) => /(?:^|\/)(?:tests|benches|examples)\//.test(unit);

export interface MapEntry {
  suite: string;
  /** relative to the suite's cwd */
  unit: string;
  /** empty: the unit as a whole (one process per test file) */
  name: string[];
  ms?: number;
  ok: boolean;
  /** the test file's hash when it ran */
  unitHash?: string;
  /** source files relative to the project root */
  files: Record<string, MapFile>;
  at: string;
  /**
   * the files it ran or read (its test file too) that were written while the run went on: the text
   * recorded is the text at the end, not necessarily what it ran on, so it runs again (selectAffected)
   */
  stale?: string[];
  /**
   * it ran, but no coverage of its own came for it (a name its coverage did not have, a process killed
   * before it wrote): what it reaches is not known, so --affected and --scope keep it until a run
   * records its own (§95)
   */
  uncovered?: true;
}

export interface CoverageMap {
  version: 1;
  /** file contents by hash: what each test ran on */
  snapshots: Record<string, string>;
  entries: MapEntry[];
  /** per suite: each input file's hash when the suite last ran whole */
  inventory: Record<string, Record<string, string>>;
  /** what the tests did after the changes that touched them (src/risk.ts) */
  history?: RiskHistory;
}

export const emptyMap = (): CoverageMap => ({ version: 1, snapshots: {}, entries: [], inventory: {} });

export function loadMap(path: string): CoverageMap {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as CoverageMap) : emptyMap();
}

const hashOf = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 16);
/** the tools' and the runs' outputs, not sources (what the inputs leave out; the checkpoint's key, of the untracked files) */
export const IGNORED = /(^|\/)(node_modules|\.git|\.proctor|\.proctor-out|test-results|__pycache__|\.pytest_cache|\.e2e|coverage|target|_build|\.mooncakes)(\/|$)/;

/**
 * The files a suite may depend on beyond its coverage: its inputs globs (default all) from its cwd
 * (`..` reaches beside it), but those a `!glob` leaves out, relative to the root.
 */
export function inputFiles(root: string, s: SuiteSpec): string[] {
  const cwd = join(root, s.cwd);
  const globs = s.coverage?.inputs ?? ['**'];
  const out = globs.filter((g) => g.startsWith('!')).map((g) => g.slice(1));
  return [...new Set(globs.filter((g) => !g.startsWith('!')).flatMap((g) => globSync(g, { cwd })))]
    .filter((f) => !IGNORED.test(f) && !out.some((g) => matchesGlob(f, g)) && statSync(join(cwd, f)).isFile())
    .map((f) => relative(root, join(cwd, f)))
    .sort();
}

const read = (root: string, file: string) => (existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : undefined);

/**
 * How much later than a write the file system may stamp it, ms: the tick of the kernel's coarse
 * clock (Linux stamps files from it: 1 to 10 ms behind the time a process reads). A stamp of a whole
 * second is taken for a file system that keeps seconds only: it may be up to a second late.
 */
export const STAMP_SLACK_MS = 20;

/** whether the file was written (or its inode changed: a rename, a chmod) after since (ms since the epoch) */
export function writtenSince(root: string, file: string, since: number): boolean {
  let t: number;
  try {
    const st = statSync(join(root, file));
    t = Math.max(st.mtimeMs, st.ctimeMs);
  } catch {
    return false;
  }
  return t + (t % 1000 === 0 ? 1000 : STAMP_SLACK_MS) > since;
}

/** the files git ignores (a build's outputs), of these, relative to root; none outside a git repository */
export function gitIgnored(root: string, files: string[]): Set<string> {
  if (!files.length) return new Set();
  const r = spawnSync('git', ['-C', root, 'check-ignore', '-z', '--stdin'], { input: files.join('\0'), encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
  return r.status === 0 ? new Set(r.stdout.split('\0').filter(Boolean)) : new Set();
}

/**
 * Record what a run's tests ran. covs: the run's coverage (unit and name set, ok from its cases).
 * whole: units that ran with all their tests (their stale entries go); suites that ran whole (their
 * inventory moves to now). since: when the run started (ms since the epoch): a file written after it
 * is recorded as it is at the end, which its tests may not have run on, so their records are stale
 * (MapEntry.stale) and an input of the inventory is unknown (''), but for the files ignored says
 * are outputs (default gitIgnored: a build of the run writes them before its tests read them).
 */
export function recordRun(
  map: CoverageMap,
  covs: Coverage[],
  o: {
    root: string;
    suites: SuiteSpec[];
    wholeUnits: Set<string>;
    wholeSuites: Set<string>;
    at?: string;
    since?: number;
    ignored?: (files: string[]) => Set<string>;
    /** the tests that ran with no coverage of their own (MapEntry.uncovered) */
    uncovered?: { suite: string; unit: string; name: string[]; ok: boolean; ms?: number }[];
  },
): CoverageMap {
  const at = o.at ?? new Date().toISOString();
  const key = (e: { suite: string; unit?: string; name: string[] }) => `${e.suite}\0${e.unit}\0${e.name.join('\0')}`;
  const fresh = new Map<string, MapEntry>();
  const before = new Map(map.entries.map((e) => [key(e), e]));
  const hashes = new Map<string, string | undefined>();
  // the files snapshotted that were written while the run went on
  const late = new Set<string>();
  const snap = (file: string) => {
    if (!hashes.has(file)) {
      if (o.since !== undefined && writtenSince(o.root, file, o.since)) late.add(file);
      const text = read(o.root, file);
      const h = text === undefined ? undefined : hashOf(text);
      if (h && text !== undefined) map.snapshots[h] = text;
      hashes.set(file, h);
    }
    return hashes.get(file);
  };
  for (const c of covs) {
    const s = o.suites.find((x) => x.name === c.suite);
    if (!s || c.unit === undefined) continue;
    const files: Record<string, MapFile> = {};
    const unitHash = snap(relative(o.root, join(o.root, s.cwd, c.unit)));
    // the blocks it ran before stay run while its test file is the same (a branch it takes on some runs only)
    const was = before.get(key(c));
    const carry = was && was.unitHash === unitHash ? was : undefined;
    for (const f of new Set([...c.executable.keys(), ...c.lines.keys()])) {
      const hash = snap(f);
      if (!hash) continue;
      const sp = c.spans?.get(f);
      const lines = [...(c.lines.get(f) ?? [])].sort((a, b) => a - b);
      let unrun: string[] | undefined;
      if (isBlockFile(f)) {
        const text = map.snapshots[hash];
        const ran = new Set(ranBlocks(text, f, lines));
        unrun = ranBlocks(text, f, [...(c.executable.get(f) ?? []), ...lines]).filter((id) => !ran.has(id));
        // a block stays unrun only while it was unrun in each run before it (one it ran once is the test's);
        // a run recorded with other ids (bv) carries nothing
        const prev = carry?.files[f] && (carry.files[f].bv ?? 1) === BLOCKS_VERSION ? carry.files[f] : undefined;
        const prevText = prev ? map.snapshots[prev.hash] : undefined;
        const prevUnrun = prev && prevText !== undefined ? unrunOf(map, f, prev) : undefined;
        if (prevUnrun && prevText !== undefined) {
          const known = new Set(blocksOf(prevText, f).map((b) => b.id));
          unrun = unrun.filter((id) => !known.has(id) || prevUnrun.has(id));
        }
      }
      files[f] = { hash, lines, ...(sp ? { spans: sp, calls: c.called?.has(f) ? 1 : 0 } : {}), ...(unrun ? { unrun, bv: BLOCKS_VERSION } : {}) };
    }
    // the files it read that are not code it ran: whole, by their hash
    for (const f of c.reads ?? []) {
      if (files[f] || IGNORED.test(f)) continue;
      const hash = snap(f);
      if (hash) files[f] = { hash, lines: [], read: true };
    }
    fresh.set(key(c), { suite: c.suite, unit: c.unit, name: c.name, ...(c.ms !== undefined ? { ms: c.ms } : {}), ok: c.ok ?? true, ...(unitHash ? { unitHash } : {}), files, at });
  }
  for (const u of o.uncovered ?? []) {
    const s = o.suites.find((x) => x.name === u.suite);
    if (!s || fresh.has(key(u))) continue;
    const unitHash = snap(relative(o.root, join(o.root, s.cwd, u.unit)));
    fresh.set(key(u), { suite: u.suite, unit: u.unit, name: u.name, ...(u.ms !== undefined ? { ms: u.ms } : {}), ok: u.ok, ...(unitHash ? { unitHash } : {}), files: {}, at, uncovered: true });
  }
  const inventory = o.suites.filter((s) => o.wholeSuites.has(s.name) && s.coverage).map((s) => [s.name, Object.fromEntries(inputFiles(o.root, s).flatMap((f) => (snap(f) ? [[f, snap(f)!]] : [])))] as const);
  // written while the run went on, and not an output: what the tests ran on is not known
  const outputs = late.size ? (o.ignored ?? ((fs) => gitIgnored(o.root, fs)))([...late]) : new Set<string>();
  const written = new Set([...late].filter((f) => !outputs.has(f)));
  if (written.size) {
    for (const e of fresh.values()) {
      const s = o.suites.find((x) => x.name === e.suite);
      const unitFile = s ? relative(o.root, join(o.root, s.cwd, e.unit)) : undefined;
      const stale = [...new Set([...Object.keys(e.files), ...(unitFile ? [unitFile] : [])])].filter((f) => written.has(f)).sort();
      if (stale.length) e.stale = stale;
    }
    for (const [, inv] of inventory) for (const f of Object.keys(inv)) if (written.has(f)) inv[f] = '';
  }
  // the history of a changed line follows it to its text now (src/risk.ts)
  if (map.history) {
    const done = new Set<string>();
    for (const e of fresh.values())
      for (const [f, mf] of Object.entries(e.files))
        for (const old of map.entries) {
          const was = old.files[f]?.hash;
          if (!was || was === mf.hash || done.has(`${f}\0${was}`) || map.snapshots[was] === undefined) continue;
          done.add(`${f}\0${was}`);
          carryLines(map.history, f, linePairs(map.snapshots[was], map.snapshots[mf.hash] ?? ''));
        }
  }
  const unitKey = (e: { suite: string; unit: string }) => `${e.suite}:${e.unit}`;
  map.entries = [
    // an entry the run did not record stays, unless its unit ran whole (the test is gone)
    ...map.entries.filter((e) => !fresh.has(key(e)) && !o.wholeUnits.has(unitKey(e))),
    ...fresh.values(),
  ];
  for (const [name, inv] of inventory) map.inventory[name] = inv;
  // snapshots nothing refers to
  const used = new Set([...map.entries.flatMap((e) => [...Object.values(e.files).map((f) => f.hash), ...(e.unitHash ? [e.unitHash] : [])]), ...Object.values(map.inventory).flatMap((m) => Object.values(m))]);
  for (const h of Object.keys(map.snapshots)) if (!used.has(h)) delete map.snapshots[h];
  return map;
}

// ---- diff ------------------------------------------------------------------------------------

const bigrams = (s: string) => {
  const t = s.trim();
  return Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2));
};
/** Dice's coefficient on character bigrams: 1 the same, 0 nothing in common */
export function similarity(x: string, y: string): number {
  const [a, b] = [bigrams(x), bigrams(y)];
  if (!a.length || !b.length) return x.trim() === y.trim() ? 1 : 0;
  const count = new Map<string, number>();
  for (const g of a) count.set(g, (count.get(g) ?? 0) + 1);
  let common = 0;
  for (const g of b)
    if (count.get(g)) {
      common++;
      count.set(g, count.get(g)! - 1);
    }
  return (2 * common) / (a.length + b.length);
}
const SAME_LINE = 0.5;

/**
 * The lines a diff replaces, each old line paired with the new line of its hunk most like it (at
 * least SAME_LINE alike; a comment or blank line is no line's new text): (old text, new text).
 */
export function linePairs(oldText: string, newText: string): [string, string][] {
  const [a, b] = [oldText.split('\n'), newText.split('\n')];
  const out: [string, string][] = [];
  for (const h of diffLines(oldText, newText)) {
    const free = new Set(Array.from({ length: h.d - h.c }, (_, i) => h.c + i).filter((j) => codeLike(b[j])));
    for (let i = h.a; i < h.b; i++) {
      if (!codeLike(a[i])) continue;
      let best = -1;
      let score = SAME_LINE;
      for (const j of free) {
        const sc = similarity(a[i], b[j]);
        if (sc >= score) [best, score] = [j, sc];
      }
      if (best < 0) continue;
      free.delete(best);
      out.push([a[i], b[best]]);
    }
  }
  return out;
}
const COMMENT = /^(#|\/\/|--|\*|\/\*)/;
const codeLike = (l: string) => !!l.trim() && !COMMENT.test(l.trim());

/** [oldStart, oldEnd) replaced by [newStart, newEnd), 0-based line indices */
export interface Hunk {
  a: number;
  b: number;
  c: number;
  d: number;
}

/** Myers' O(ND) line diff, as hunks. */
export function diffLines(oldText: string, newText: string): Hunk[] {
  const A = oldText.split('\n');
  const B = newText.split('\n');
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const a = A.slice(pre, A.length - suf);
  const b = B.slice(pre, B.length - suf);
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  const max = n + m;
  const off = max;
  let v = new Int32Array(2 * max + 2);
  const trace: Int32Array[] = [];
  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    trace.push(v.slice());
    const nv = v.slice();
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      nv[off + k] = x;
      if (x >= n && y >= m) {
        found = true;
        break;
      }
    }
    v = nv;
  }
  trace.push(v.slice());
  // walk back: the matched pairs, then the gaps between them are the hunks
  const pairs: [number, number][] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 2; d > 0; d--) {
    const vd = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && vd[off + k - 1] < vd[off + k + 1]) ? k + 1 : k - 1;
    const px = vd[off + prevK];
    const py = px - prevK;
    while (x > px && y > py && x > 0 && y > 0 && a[x - 1] === b[y - 1]) {
      x--;
      y--;
      pairs.push([x, y]);
    }
    x = px;
    y = py;
  }
  while (x > 0 && y > 0 && a[x - 1] === b[y - 1]) {
    x--;
    y--;
    pairs.push([x, y]);
  }
  pairs.reverse();
  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [n, m] as [number, number]]) {
    if (pi > i || pj > j) hunks.push({ a: pre + i, b: pre + pi, c: pre + j, d: pre + pj });
    i = pi + 1;
    j = pj + 1;
  }
  return hunks;
}

// ---- what a change touches ---------------------------------------------------------------------

/** whole-line comments by extension: line prefixes, and block delimiters (for a name src/comments.ts does not read, as A.PY; Perl's here-documents and POD are not here: every change counts) */
const COMMENTS: { ext: RegExp; line: string[]; block?: [string, string] }[] = [
  { ext: /\.([cm]?[jt]sx?|rs|go|java|kts?|scala|swift|c|h|cc|cpp|hpp|cs|mbt)$/, line: ['//'], block: ['/*', '*/'] },
  { ext: /\.(s?css|less)$/, line: [], block: ['/*', '*/'] },
  { ext: /\.(py|pyi|sh|bash|ya?ml|toml|rb|r)$/i, line: ['#'] },
  { ext: /\.mli?$/, line: [], block: ['(*', '*)'] },
  { ext: /\.sql$/, line: ['--'], block: ['/*', '*/'] },
];

/**
 * A file's text less its blank lines and whole-line comments, each line trimmed; undefined for a file
 * whose comments are not known (every change counts). A comment after code on its line stays: the
 * comparison errs toward a change (sameCode reads those by codeHunks, where src/comments.ts knows the
 * language).
 */
export function codeOnly(file: string, text: string): string | undefined {
  const c = COMMENTS.find((x) => x.ext.test(file));
  if (!c) return undefined;
  const out: string[] = [];
  let inBlock = false;
  for (const raw of text.split('\n')) {
    let t = raw.trim();
    if (inBlock) {
      const end = t.indexOf(c.block![1]);
      if (end < 0) continue;
      inBlock = false;
      t = t.slice(end + c.block![1].length).trim();
    }
    if (c.block && t.startsWith(c.block[0])) {
      const end = t.indexOf(c.block[1], c.block[0].length);
      if (end < 0) {
        inBlock = true;
        continue;
      }
      t = t.slice(end + c.block[1].length).trim();
    }
    if (!t || c.line.some((p) => t.startsWith(p))) continue;
    out.push(t);
  }
  return out.join('\n');
}

/**
 * the same code in both texts: only comments and blank lines differ (codeHunks where src/comments.ts
 * knows the comments, else codeOnly's whole lines: a line in a string, a YAML block scalar's, a
 * here-document's, that starts as a comment does is code), and with types, TS's types: what runs (a
 * module, an input a suite's server runs) runs without them; a file a test read is text to it (types
 * false)
 */
function sameCode(file: string, was: string | undefined, now: string | undefined, types = true): boolean {
  if (was === undefined || now === undefined) return false;
  if (lexes(file)) return !codeHunks(file, was, now, types).length;
  const a = codeOnly(file, was);
  return a !== undefined && a === codeOnly(file, now);
}

/** a type test (vitest --typecheck, tsd): its types are what it tests */
const TYPE_TEST = /\.(?:test|spec)-d\.[cm]?tsx?$/;

/**
 * The hunks of a diff that change code: not one whose lines hold the same code with their comments
 * out (src/comments.ts: a comment edited, added or removed, after code on its line too, or a blank
 * line), and with types (the default) TS's types out: what type stripping erases, which runs nothing
 * (a return type, an annotation, `as T`, `private`), but those decorators may emit (TYPE_META) and
 * a type test's. A line the diff keeps whose code changed (a comment opened in one hunk and closed in
 * another, around it) is a hunk of its own, the line for itself. A blank line in a string is the
 * string's (stringEdges): a hunk of those only begins at the line of the string before them, which a
 * test ran. All the diff's hunks where the comments are not known.
 */
export function codeHunks(file: string, oldText: string, newText: string, types = true): Hunk[] {
  const hunks = diffLines(oldText, newText);
  if (!hunks.length) return hunks;
  const t = types && !TYPE_TEST.test(file);
  const oc = codeByLine(file, oldText, false, t);
  const nc = oc && codeByLine(file, newText, false, t);
  if (!oc || !nc) return hunks;
  const os = stringTails(lexOf(file, oldText)!, oldText, t);
  const ns = stringTails(lexOf(file, newText)!, newText, t);
  // (an array: one blank line of a string is no line)
  const code = (ls: string[], from: number, to: number, ss: Set<number>) => ls.slice(from, to).filter((l, k) => l.trim() || ss.has(from + k));
  const same = (x: string[], y: string[]) => x.length === y.length && x.every((l, k) => l === y[k]);
  const blank = (ls: string[], from: number, to: number) => ls.slice(from, to).every((l) => !l.trim());
  const out: Hunk[] = [];
  let i = 0;
  let j = 0;
  for (const h of [...hunks, undefined]) {
    for (; i < (h ? h.a : oc.length); i++, j++) if (oc[i] !== nc[j]) out.push({ a: i, b: i + 1, c: j, d: j + 1 });
    if (!h) break;
    if (!same(code(oc, h.a, h.b, os), code(nc, h.c, h.d, ns))) {
      // blank lines of a string only: from the line of it they follow (the lines before a hunk are the same in both)
      let [a, c] = [h.a, h.c];
      if (blank(oc, h.a, h.b) && blank(nc, h.c, h.d))
        while (a > 0 && c > 0) {
          a--;
          c--;
          if (oc[a].trim()) break;
        }
      out.push(a === h.a ? h : { a, b: h.b, c, d: h.d });
    }
    i = h.b;
    j = h.d;
  }
  return out;
}

/**
 * 1-based lines that hold code: JS/TS by codeLines, other languages every line but blanks, comments
 * and closing brackets. A line in a string that starts like a comment is code (src/comments.ts tells).
 */
function codeSet(file: string, text: string): Set<number> {
  if (/\.[cm]?[jt]sx?$/.test(file)) return new Set(codeLines(text, file).keys());
  const code = codeByLine(file, text, true);
  const out = new Set<number>();
  text.split('\n').forEach((l, i) => {
    const t = (code ? code[i] : l).trim();
    if (!t || (!code && COMMENT.test(t)) || /^[})\]\s;,]*$/.test(t)) return;
    out.add(i + 1);
  });
  return out;
}

/**
 * JS/TS: the lines of import and re-export statements, and TS's const enums. V8 counts no code there,
 * but a change to one changes what the module loads (a missing module breaks it whole), or what runs
 * where the enum is used (tsc inlines its values), so it touches every test that loaded the file.
 */
function moduleLines(file: string, text: string): Set<number> {
  const out = new Set<number>();
  if (!/\.[cm]?[jt]sx?$/.test(file)) return out;
  const ces = lexOf(file, text)?.constEnums;
  if (ces?.length) {
    const starts = lineStarts(text);
    for (const [a, b] of ces) {
      let l = 0;
      while (l + 1 < starts.length && starts[l + 1] <= a) l++;
      for (; l < starts.length && starts[l] < b; l++) out.add(l + 1);
    }
  }
  const ls = text.split('\n');
  for (let i = 0; i < ls.length; i++) {
    if (!/^\s*(import\s*[\w{*'"]|export\s*[*{])/.test(ls[i])) continue;
    // to the line that ends the statement: a specifier, a semicolon or the closing brace
    let j = i;
    while (j < ls.length - 1 && j - i < 100 && !/(['"]\s*;?|;|\})\s*$/.test(ls[j])) j++;
    for (let l = i; l <= j; l++) out.add(l + 1);
    i = j;
  }
  return out;
}

const lineStarts = (text: string) => {
  const out = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) out.push(i + 1);
  return out;
};

/** what touches reads of a change to a file, whoever ran it: its code hunks, and the code and import lines on each side */
interface TextDiff {
  hunks: Hunk[];
  sides?: { oldCode: Set<number>; newCode: Set<number>; oldMod: Set<number>; newMod: Set<number>; oldLines: string[]; newLines: string[]; starts: number[] };
  fresh?: [number, number][];
}
const diffMemo = new Map<string, Map<string, Map<string, TextDiff>>>();
let diffMemoSize = 0;

/**
 * The change from one text of a file to another, once per file and pair of texts: a selection asks
 * touches for every test that ran the file, and lexing both texts each time was most of ppr's start
 * on its own state (§85). The newest 256 are kept.
 */
function textDiff(file: string, oldText: string, newText: string): TextDiff {
  const known = diffMemo.get(file)?.get(oldText)?.get(newText);
  if (known) return known;
  if (diffMemoSize >= 256) {
    diffMemo.clear();
    diffMemoSize = 0;
  }
  const hunks = codeHunks(file, oldText, newText);
  const d: TextDiff = hunks.length
    ? {
        hunks,
        sides: {
          oldCode: codeSet(file, oldText),
          newCode: codeSet(file, newText),
          oldMod: moduleLines(file, oldText),
          newMod: moduleLines(file, newText),
          oldLines: oldText.split('\n'),
          newLines: newText.split('\n'),
          starts: lineStarts(oldText),
        },
      }
    : { hunks };
  const byOld = diffMemo.get(file) ?? new Map<string, Map<string, TextDiff>>();
  const byNew = byOld.get(oldText) ?? new Map<string, TextDiff>();
  byNew.set(newText, d);
  byOld.set(oldText, byNew);
  diffMemo.set(file, byOld);
  diffMemoSize++;
  return d;
}

/** The old lines of a recorded file where a change lands on what a test that ran `f` ran there, if any. */
export function touches(file: string, f: MapFile, oldText: string, newText: string): number[] | undefined {
  const d = textDiff(file, oldText, newText);
  const { hunks } = d;
  if (!d.sides) return undefined;
  const run = new Set(f.lines);
  const { oldCode, newCode, oldMod, newMod, oldLines, newLines, starts } = d.sides;
  const ranChar = (s: number, e: number) => (f.spans ?? []).some(([x, y]) => x < e && s < y);
  const inFresh = (l: number) => (d.fresh ??= isBlockFile(file) ? freshFunctions(oldText, newText, file) : []).some(([a, b]) => a <= l && l <= b);
  // a statement at the top of a module that runs as it loads: at column 0, not a closing bracket, not
  // a function's or a class's declaration, not a new function
  const loads = /\.([cm]?[jt]sx?|py)$/.test(file);
  const declares = /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\b|class\b|def\b|@)/;
  const runsOnLoad = (l: number) => loads && newCode.has(l) && /^[^\s})\]]/.test(newLines[l - 1]) && !declares.test(newLines[l - 1]) && !inFresh(l);
  const hit: number[] = [];
  for (const h of hunks) {
    const olds = Array.from({ length: h.b - h.a }, (_, i) => h.a + i + 1);
    const codeBefore = olds.filter((l) => oldCode.has(l));
    const news = Array.from({ length: h.d - h.c }, (_, i) => h.c + i + 1);
    const addsCode = news.some((l) => newCode.has(l));
    // an import or re-export: what the module loads, for every test that loaded it
    const mods = olds.filter((l) => oldMod.has(l));
    let touched: number[] = mods.length ? mods : news.some((l) => newMod.has(l)) ? [Math.max(1, h.a)] : [];
    if (!touched.length && codeBefore.length) {
      if (f.spans && h.b - h.a === h.d - h.c) {
        // line for line: the changed characters of each old line
        for (let i = 0; i < h.b - h.a; i++) {
          const o = oldLines[h.a + i];
          const nw = newLines[h.c + i];
          let p = 0;
          while (p < o.length && p < nw.length && o[p] === nw[p]) p++;
          let s = 0;
          while (s < o.length - p && s < nw.length - p && o[o.length - 1 - s] === nw[nw.length - 1 - s]) s++;
          const base = starts[h.a + i];
          // an insertion within the line: the characters on either side; the same text whose code changed (codeHunks): all of it
          const [cs, ce] = o === nw ? [base, base + o.length] : o.length - s > p ? [base + p, base + o.length - s] : [base + Math.max(0, p - 1), base + p + 1];
          if (oldCode.has(h.a + i + 1) && ranChar(cs, ce)) touched.push(h.a + i + 1);
        }
      } else touched = codeBefore.filter((l) => run.has(l));
    }
    // code where there was none, all of it new functions (a helper, before its first call): their uses
    if (!touched.length && !codeBefore.length && addsCode && !news.every((l) => !newCode.has(l) || inFresh(l))) {
      // code where there was none: the code lines around it
      let up = h.a;
      while (up > 0 && !oldCode.has(up)) up--;
      let down = h.b + 1;
      while (down <= oldLines.length && !oldCode.has(down)) down++;
      touched = [up, down].filter((l) => run.has(l));
    }
    // a new statement at the top of the module (not one in place of an old line, line for line): it
    // runs as the module loads, for every test that loaded the file
    if (!touched.length && news.some((l, i) => runsOnLoad(l) && !(h.b - h.a === h.d - h.c && oldCode.has(olds[i]!)))) touched = [Math.max(1, h.a)];
    hit.push(...touched);
  }
  return hit.length ? [...new Set(hit)].sort((a, b) => a - b) : undefined;
}

// ---- selection ---------------------------------------------------------------------------------

/** one test a change touches: why, where, and how likely it is to fail (src/risk.ts) */
export interface Pick {
  name: string[];
  kind: RiskKind;
  why: string;
  touched: Touch[];
  risk: number;
  /** of the changed lines it ran, the fewest tests that ran one (§99: they share its chance) */
  ranBy?: number;
  /** the files of those lines that the test names (namesFile, §100: it takes more of their chance) */
  names?: string[];
}

export interface UnitChoice {
  unit: string;
  /** the tests to run in it; undefined: all of it */
  tests?: string[][];
  reasons: string[];
  /** the recorded tests it runs, with why */
  picks: Pick[];
  /** run whole for a reason of the unit's own (its test file, an input): that reason */
  kind?: RiskKind;
  /** the chance that it fails: of any of its picks (those picked for the same reason fail together), or, run whole for a reason no record covers, its kind's */
  risk: number;
  /** what the chosen part cost when it last ran, and the whole unit, ms (from the map) */
  ms?: number;
  wholeMs?: number;
}

export interface SuiteChoice {
  suite: string;
  /** why the suite runs whole, if it does */
  whole?: string;
  units: UnitChoice[];
  /** tests (map entries) left out */
  skipped: { unit: string; name: string[]; ms?: number }[];
}

/**
 * A unit's chance from its picks: picks for the same reason (the same changed lines, the same files
 * read) fail together, as one: the likeliest of them; reasons apart, independently. As independent,
 * the 7 tests of a file that all read a changed file outranked the one test whose line changed (§84).
 * But the tests that ran a changed line share its chance (ranBy, §99): those of them here take their
 * shares together, as much of it as they are of the tests that ran it (all of them: the line's).
 */
function unitRisk(picks: Pick[]): number {
  const byWhy = new Map<string, number>();
  for (const p of picks) {
    const was = byWhy.get(p.why) ?? 0;
    byWhy.set(p.why, p.ranBy !== undefined ? 1 - (1 - was) * (1 - p.risk) : Math.max(was, p.risk));
  }
  return 1 - [...byWhy.values()].reduce((a, p) => a * (1 - p), 1);
}

/** a file's stem: its name before the first dot, without a test's affix (test_foo, foo_test, foo-spec, FooTest: foo), lower case */
export const stemOf = (path: string) =>
  basename(path)
    .split('.')[0]
    .replace(/^tests?_|[_-](?:tests?|spec)$|(?<=[a-z0-9])(?:Tests?|Spec)$/, '')
    .toLowerCase();

const KEYWORDS = new Set(['import', 'export', 'default', 'const', 'function', 'class', 'async', 'static', 'public', 'private', 'protected', 'interface', 'type', 'enum', 'struct', 'impl', 'trait', 'func', 'module', 'package', 'describe', 'test']);

/** the names a file declares at its top (its blocks' ids: const JS_FN, function innerFunctions, def parse), of 4 letters or more */
export function topNames(text: string, file: string): Set<string> {
  const out = new Set<string>();
  for (const b of blocksOf(text, file)) {
    if (b.parent !== undefined) continue;
    const w = /([A-Za-z_$][\w$]*)\s*(?:#\d+)?$/.exec(b.id)?.[1];
    if (w && w.length >= 4 && !KEYWORDS.has(w)) out.add(w);
  }
  return out;
}

/**
 * Whether a test names a file (§100): the file is its own, has its stem (foo.test.ts, test_foo.py,
 * foo_test.go, FooTest.java of foo), or a word of its title is the file's stem or a name the file
 * declares at its top (top: topNames). A line at the top of a module runs in every test that loads
 * it; of those, the ones that fail are those about it.
 */
export function namesFile(unitFile: string, name: string[], file: string, top: Set<string>): boolean {
  if (unitFile === file) return true;
  const stem = stemOf(file);
  if (stem && stemOf(unitFile) === stem) return true;
  for (const w of wordsOf(name.join(' '))) if (top.has(w) || (stem.length >= 3 && w.toLowerCase() === stem)) return true;
  return false;
}

const MAX_SHOWN = 4;
const lineList = (file: string, ls: number[]) => `${file}:${ls.slice(0, MAX_SHOWN).join(',')}${ls.length > MAX_SHOWN ? `,… (${ls.length})` : ''}`;

/**
 * The tests of each suite that a change since they last ran touches. units: the suites' units as
 * they are now (discovery). read: a file's text now (default: from disk). unmeasured: false leaves
 * out the rule for blocks no coverage measures (as before it, for comparison).
 */
export function selectAffected(
  map: CoverageMap,
  o: { root: string; suites: SuiteSpec[]; units: Map<string, string[]>; read?: (file: string) => string | undefined; unmeasured?: boolean; unitBlocks?: boolean; ignored?: (files: string[]) => Set<string> },
): SuiteChoice[] {
  const current = new Map<string, string | undefined>();
  const now = (file: string) => {
    if (!current.has(file)) current.set(file, o.read ? o.read(file) : read(o.root, file));
    return current.get(file);
  };
  const nowHash = (file: string) => {
    const t = now(file);
    return t === undefined ? undefined : hashOf(t);
  };
  const h = map.history;
  const diffs = new Map<string, number[] | undefined>();
  // what each entry's test reaches, in its files as it ran on them (their snapshots)
  const reaches = new Map<MapEntry, Map<string, { now: string; skip: Set<string> }>>();
  const reachAsRan = (e: MapEntry, cwd: string) => {
    let r = reaches.get(e);
    if (!r) {
      const unitFile = relative(o.root, join(o.root, cwd, e.unit));
      const files = [...new Set([...Object.keys(e.files), unitFile])];
      const apart = apartOf(e.unit);
      r = reachOf(map, files.map((f) => ({ f, mf: e.files[f], ...(f === unitFile ? { name: e.name } : { apart }) })), (f) => {
        const hash = f === unitFile && !e.files[f] ? e.unitHash : e.files[f]?.hash;
        return hash ? map.snapshots[hash] : undefined;
      });
      reaches.set(e, r);
    }
    return r;
  };
  /**
   * Not JS/TS: the old lines a change lands on in a block the test reaches that its coverage does not
   * measure (it ran none of its lines, nor did it say it did not run it): a const, a type, a static,
   * which no coverage of these languages counts as code, but the test's digest takes when a block it
   * reaches names them (src/sources.ts)
   */
  const unmeasured = (e: MapEntry, cwd: string, f: string, mf: MapFile, oldText: string, newText: string): number[] | undefined => {
    if (o.unmeasured === false || /\.[cm]?[jt]sx?$/.test(f) || !isBlockFile(f)) return undefined;
    const r = reachAsRan(e, cwd).get(f);
    if (!r) return undefined;
    const ran = new Set(ranBlocks(oldText, f, mf.lines));
    const reached = (l: number) => ranBlocks(oldText, f, [l]).filter((id) => !r.skip.has(id) && !ran.has(id));
    const hit = new Set<number>();
    for (const hk of textDiff(f, oldText, newText).hunks) {
      for (let l = hk.a + 1; l <= hk.b; l++) if (reached(l).length) hit.add(l);
      // an insertion inside such a block (a field, an item of a group)
      if (hk.a === hk.b && hk.a > 0) {
        const [up, down] = [reached(hk.a), reached(hk.a + 1)];
        if (up.some((id) => down.includes(id))) hit.add(hk.a);
      }
    }
    return hit.size ? [...hit].sort((x, y) => x - y) : undefined;
  };
  /**
   * A changed test file whose blocks are read, its records per test: each record's old lines of it
   * that a change lands on in a block the test reaches, [] when its digest of the file changed with
   * none (a block removed), undefined when it did not change; undefined for all: the unit runs whole
   * (a test none of the records has, a record of the unit as a whole, no snapshot of it)
   */
  const unitByBlocks = (es: MapEntry[], cwd: string, unitFile: string): Map<MapEntry, number[] | undefined> | undefined => {
    const text = now(unitFile);
    if (o.unitBlocks === false || text === undefined || !isBlockFile(unitFile)) return undefined;
    if (es.some((e) => !e.name.length || !e.unitHash || map.snapshots[e.unitHash] === undefined)) return undefined;
    // a test, a describe, a mod none of the snapshots declares (new, or renamed): it has no record
    const titles = (src: string) => [...titledBlocks(src, unitFile).values()].map((p) => p.join('\0'));
    const had = new Set(es.flatMap((e) => titles(map.snapshots[e.unitHash!])));
    if (titles(text).some((t) => !had.has(t))) return undefined;
    // each record's own test, by its names in the file (not a title made at run time, a case of a table)
    if (es.some((e) => !declaresTest(map.snapshots[e.unitHash!], unitFile, e.name) || !declaresTest(text, unitFile, e.name))) return undefined;
    const out = new Map<MapEntry, number[] | undefined>();
    for (const e of es) {
      const was = map.snapshots[e.unitHash!];
      if (was === text) {
        out.set(e, undefined);
        continue;
      }
      const files = [...new Set([...Object.keys(e.files), unitFile])];
      const apart = apartOf(e.unit);
      const own = files.map((f) => ({ f, mf: e.files[f], ...(f === unitFile ? { name: e.name } : { apart }) }));
      const asRan = (f: string) => (f === unitFile ? was : e.files[f] ? map.snapshots[e.files[f].hash] : now(f));
      const before = reachOf(map, own, asRan).get(unitFile);
      const after = reachOf(map, own, (f) => (f === unitFile ? text : asRan(f))).get(unitFile);
      if (!before || !after || codeDigest(was, unitFile, before.skip) === codeDigest(text, unitFile, after.skip)) {
        out.set(e, undefined);
        continue;
      }
      const reached = (l: number) => ranBlocks(was, unitFile, [l]).some((id) => !before.skip.has(id));
      const hit = new Set<number>();
      for (const hk of textDiff(unitFile, was, text).hunks) {
        for (let l = hk.a + 1; l <= hk.b; l++) if (reached(l)) hit.add(l);
        if (hk.a === hk.b && hk.a > 0 && reached(hk.a) && reached(hk.a + 1)) hit.add(hk.a);
      }
      out.set(e, [...hit].sort((x, y) => x - y));
    }
    return out;
  };
  const out = o.suites.map((s): SuiteChoice => {
    const units = o.units.get(s.name) ?? [];
    const entries = map.entries.filter((e) => e.suite === s.name);
    const wholeUnit = (u: string, kind: RiskKind, why: string): UnitChoice => {
      const es = entries.filter((e) => e.unit === u);
      const picks = es.map((e): Pick => ({ name: e.name, kind, why, touched: [], risk: riskOf(h, testKey(s.name, u, e.name), kind) }));
      // a unit no record covers: its own rate when nothing touched it, at least its kind's
      const risk = picks.length ? Math.max(...picks.map((p) => p.risk)) : Math.max(riskOf(h, testKey(s.name, u, []), 'idle'), kind === 'idle' ? 0 : riskOf(h, '', kind));
      const wholeMs = es.reduce((a, e) => a + (e.ms ?? 0), 0);
      return { unit: u, reasons: [why], picks, kind, risk, ...(es.length ? { ms: wholeMs, wholeMs } : {}) };
    };
    const all = (whole: string, kind: RiskKind): SuiteChoice => ({ suite: s.name, whole, units: units.map((u) => wholeUnit(u, kind, whole)), skipped: [] });
    if (!s.coverage) return all('no coverage', 'idle');
    const inv = map.inventory[s.name];
    if (!entries.length || !inv) return all('not recorded yet', 'unit');
    // inputs no coverage names, changed, added or removed
    const unitFiles = new Set(units.map((u) => relative(o.root, join(o.root, s.cwd, u))));
    const covered = new Set(entries.flatMap((e) => Object.keys(e.files)));
    const files = new Set([...Object.keys(inv), ...inputFiles(o.root, s)]);
    // the records' test files (one path each, not one per file and record: 0.25s of ppr's start on its own state, §85)
    const recordedUnits = new Set(entries.map((e) => e.unit));
    const recordedFiles = new Set([...recordedUnits].map((u) => relative(o.root, join(o.root, s.cwd, u))));
    const changed = [...files].filter(
      (f) => !unitFiles.has(f) && !covered.has(f) && !recordedFiles.has(f) && inv[f] !== nowHash(f) && !sameCode(f, inv[f] ? map.snapshots[inv[f]] : undefined, now(f)),
    );
    // what git ignores is an output (of a build, of a test: the Cargo.lock cargo writes in a fixture), not
    // an input that changed: a checkout that imported another's state has none of them, or its own (§90).
    // One that inputs names as it is, not by a glob, is still an input
    const named = new Set((s.coverage.inputs ?? []).filter((g) => !g.startsWith('!') && !/[*?[\]{}]/.test(g)).map((g) => relative(o.root, join(o.root, s.cwd, g))));
    const asked = changed.filter((f) => !named.has(f));
    const outputs = asked.length ? (o.ignored ?? ((fs) => gitIgnored(o.root, fs)))(asked) : new Set<string>();
    const other = changed.filter((f) => !outputs.has(f));
    if (other.length) return all(`changed: ${other.join(', ')} (no test's coverage names it)`, 'input');
    // so are the files the tests read that git ignores (dist/, which bin/ppr.mjs reads to see it is
    // stale, of a checkout that has not built it yet): the code they come from is what the test ran (§90)
    const readsNow = [...new Set(entries.flatMap((e) => Object.entries(e.files).flatMap(([f, mf]) => (mf.read && !named.has(f) && nowHash(f) !== mf.hash ? [f] : []))))];
    const readOutputs = readsNow.length ? (o.ignored ?? ((fs) => gitIgnored(o.root, fs)))(readsNow) : new Set<string>();

    const choices: UnitChoice[] = [];
    const skipped: SuiteChoice['skipped'] = [];
    for (const u of units) {
      const es = entries.filter((e) => e.unit === u);
      const unitFile = relative(o.root, join(o.root, s.cwd, u));
      if (!es.length) {
        choices.push(wholeUnit(u, 'unit', 'new test file'));
        continue;
      }
      // the test file changed: by its blocks, each test's own, else the unit whole; but not in its comments only, as each record ran on it
      const unitChanged = es.some((e) => e.unitHash !== nowHash(unitFile) && !sameCode(unitFile, e.unitHash ? map.snapshots[e.unitHash] : undefined, now(unitFile)));
      const byBlocks = unitChanged ? (unitByBlocks(es, s.cwd, unitFile) ?? null) : undefined;
      if (byBlocks === null) {
        choices.push(wholeUnit(u, 'unit', 'test file changed'));
        continue;
      }
      const picked: { e: MapEntry; p: Pick }[] = [];
      for (const e of es) {
        const key = testKey(e.suite, e.unit, e.name);
        if (!e.ok) {
          picked.push({ e, p: { name: e.name, kind: 'again', why: 'failed last time', touched: [], risk: riskOf(h, key, 'again') } });
          continue;
        }
        // what it reaches is not known: no coverage of its own came when it ran (§95)
        if (e.uncovered) {
          picked.push({ e, p: { name: e.name, kind: 'input', why: 'no coverage of its own when it last ran', touched: [], risk: riskOf(h, key, 'input') } });
          continue;
        }
        // what it ran on is not known: a file of it was written while it ran
        if (e.stale?.length) {
          picked.push({ e, p: { name: e.name, kind: 'input', why: `written while it ran: ${e.stale.slice(0, MAX_SHOWN).join(', ')}${e.stale.length > MAX_SHOWN ? `, … (${e.stale.length})` : ''}`, touched: [], risk: riskOf(h, key, 'input') } });
          continue;
        }
        const touched: Touch[] = [];
        const why: string[] = [];
        const own = byBlocks?.get(e);
        if (own) {
          why.push(own.length ? `test file changed: ${lineList(unitFile, own)}` : 'test file changed: its blocks');
          const oldLines = (map.snapshots[e.unitHash!] ?? '').split('\n');
          for (const l of own) touched.push({ file: unitFile, text: oldLines[l - 1] ?? '' });
        }
        let reads = 0;
        for (const [f, mf] of Object.entries(e.files)) {
          // the test file itself, when it changed: by its blocks, above
          if (byBlocks && f === unitFile) continue;
          if (nowHash(f) === mf.hash || (mf.read && readOutputs.has(f))) continue;
          const text = now(f);
          if (text === undefined) {
            why.push(`${f} removed`);
            continue;
          }
          const k = `${f}\0${mf.hash}\0${e.suite}\0${e.unit}\0${e.name.join('\0')}`;
          const old = map.snapshots[mf.hash] ?? '';
          // a file it read: whole, with its types (its own test file, which the runner loads: what runs)
          if (mf.read) {
            if (!sameCode(f, old, text, f === unitFile)) {
              why.push(`${f} (read)`);
              reads++;
            }
            continue;
          }
          if (!diffs.has(k)) diffs.set(k, touches(f, mf, old, text) ?? unmeasured(e, s.cwd, f, mf, old, text));
          const hit = diffs.get(k);
          if (!hit) continue;
          why.push(lineList(f, hit));
          const oldLines = old.split('\n');
          for (const l of hit) touched.push({ file: f, text: oldLines[l - 1] ?? '' });
        }
        // its own blocks of the test file only: as a changed test file (unit); files it read only: as an input; else by the lines
        const kind: RiskKind = own && why.length === 1 ? 'unit' : reads && reads === why.length ? 'input' : 'line';
        if (why.length) picked.push({ e, p: { name: e.name, kind, why: why.join(' '), touched, risk: riskOf(h, key, kind, touched) } });
      }
      const chosen = new Set(picked.map((p) => p.e));
      for (const e of es) if (!chosen.has(e)) skipped.push({ unit: u, name: e.name, ...(e.ms !== undefined ? { ms: e.ms } : {}) });
      if (!picked.length) continue;
      const whole = picked.length === es.length || picked.some((p) => p.e.name.length === 0);
      choices.push({
        unit: u,
        ...(whole ? {} : { tests: picked.map((p) => p.e.name) }),
        reasons: picked.map((p) => (p.e.name.length ? `${p.e.name.join(' > ')}: ${p.p.why}` : p.p.why)),
        picks: picked.map((p) => p.p),
        risk: unitRisk(picked.map((p) => p.p)),
        ms: picked.reduce((a, p) => a + (p.e.ms ?? 0), 0),
        wholeMs: es.reduce((a, e) => a + (e.ms ?? 0), 0),
      });
    }
    return { suite: s.name, units: choices, skipped };
  });
  // a changed line's chance is shared by the tests that ran it (src/risk.ts, §99): how many did, of
  // every suite (a line that every test goes through makes none of them likely), each by its weight:
  // W for a test that names the line's file, 1 for the others (§100)
  const W = namedWeight(h);
  const tops = new Map<string, Set<string>>();
  const topOf = (f: string) => {
    let t = tops.get(f);
    if (!t) {
      const text = now(f);
      t = text === undefined || !isBlockFile(f) ? new Set<string>() : topNames(text, f);
      tops.set(f, t);
    }
    return t;
  };
  const cwdOf = new Map(o.suites.map((s) => [s.name, s.cwd ?? '.']));
  const ranBy = new Map<string, number>();
  const shares = new Map<string, number>();
  const weight = (p: Pick, file: string) => (p.names?.includes(file) ? W : 1);
  for (const c of out)
    for (const u of c.units) {
      const unitFile = relative(o.root, join(o.root, cwdOf.get(c.suite) ?? '.', u.unit));
      for (const p of u.picks) {
        if (p.kind !== 'line' || !p.touched.length) continue;
        const names = [...new Set(p.touched.map((t) => t.file))].filter((f) => namesFile(unitFile, p.name, f, topOf(f)));
        if (names.length) p.names = names;
        for (const k of new Map(p.touched.map((t) => [touchKey(t), t.file]))) {
          ranBy.set(k[0], (ranBy.get(k[0]) ?? 0) + 1);
          shares.set(k[0], (shares.get(k[0]) ?? 0) + weight(p, k[1]));
        }
      }
    }
  for (const c of out)
    for (const u of c.units) {
      const lined = u.picks.filter((p) => p.kind === 'line' && p.touched.length);
      if (!lined.length) continue;
      for (const p of lined) {
        p.risk = riskOf(h, testKey(c.suite, u.unit, p.name), 'line', p.touched, 'line', {}, (t) => (shares.get(touchKey(t)) ?? 1) / weight(p, t.file));
        p.ranBy = Math.min(...p.touched.map((t) => ranBy.get(touchKey(t)) ?? 1));
      }
      u.risk = unitRisk(u.picks);
    }
  return out;
}

/**
 * What a run's tests did, for the history (src/risk.ts): each test that ran (its unit, name, and
 * whether it passed), with why the selection made before the run (sel, against the map before it
 * was recorded) would have run it, or idle when nothing touched it.
 */
export function observationsOf(sel: SuiteChoice[], ran: { suite: string; unit: string; name: string[]; ok: boolean }[]) {
  const picks = new Map<string, Pick>();
  const units = new Map<string, UnitChoice>();
  for (const c of sel)
    for (const u of c.units) {
      units.set(`${c.suite}\0${u.unit}`, u);
      for (const p of u.picks) picks.set(testKey(c.suite, u.unit, p.name), p);
    }
  return ran.map((r) => {
    const test = testKey(r.suite, r.unit, r.name);
    const p = picks.get(test);
    // a test with no record yet: the reason its unit ran whole (a new test file), else nothing
    const kind: RiskKind = p?.kind ?? units.get(`${r.suite}\0${r.unit}`)?.kind ?? 'idle';
    return { test, kind, touched: p?.touched ?? [], failed: !r.ok, ...(p?.names?.length ? { names: true } : {}) };
  });
}

/** A regex that matches these test names (each path joined by spaces), for a runner's grep. */
export const grepOf = (tests: string[][]) => tests.map((t) => t.join(' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The parents a grep names as well, as ^title$ (grepOf's alternatives after them): node:test runs a
 * subtest only when its parent runs, and --test-name-pattern runs no test whose name and whose
 * ancestors' do not match (a test()'s body, where its subtests are declared, does not run). Of each
 * name, its first ancestor the file calls test or it (t.test, test.only) with as a literal title;
 * describe and suite are not (their members run on their own). Its subtests then run too (more
 * than chosen: the safe side). A runner that nests no tests (vitest, Playwright) has none.
 */
export function testParents(text: string, names: string[][]): string[] {
  const out = new Set<string>();
  for (const name of names)
    for (const title of name.slice(0, -1)) {
      const t = escapeRe(title);
      if (new RegExp(`(?:^|[^\\w$.]|[\\w$]\\.)(?:test|it)(?:\\.(?:only|skip|todo))?\\s*\\(\\s*(?:'${t}'|"${t}"|\`${t}\`)`).test(text)) {
        out.add(`^${t}$`);
        break;
      }
    }
  return [...out];
}

export function selectionText(cs: SuiteChoice[]): string {
  const out: string[] = [];
  for (const c of cs) {
    const ran = c.units.length;
    out.push(`${c.suite}: ${c.whole ? `all ${ran} units (${c.whole})` : `${ran} units, ${c.skipped.length} tests left out`}`);
    if (c.whole) continue;
    for (const u of c.units) out.push(`  ${u.unit}${u.tests ? ` [${u.tests.map((t) => t.join(' > ')).join('; ')}]` : ''} p=${u.risk.toFixed(2)}: ${u.reasons.join('; ')}`);
  }
  return out.join('\n');
}

// ---- scope -------------------------------------------------------------------------------------

/**
 * Whether a file (relative to the root) is in a scope: its paths relative to the root, as a writer
 * declares what it works on (agentic-dev-example's outbox: a directory ends with /, and holds what is
 * under it; '' is the whole project), or globs (with * ? [); any other path is a file.
 */
export function inScope(scope: string[], file: string): boolean {
  return scope.some((p) => (p === '' || p.endsWith('/') ? file.startsWith(p) : /[*?[]/.test(p) ? matchesGlob(file, p) : file === p));
}

/** A part of a file in a scope: FILE:NAME (a function, a method, a class, a module; Foo::bar, Foo.bar, Foo > bar; a function inside one: bar.inner) or FILE:N, FILE:N-M (its lines as it is now). */
export interface ScopePart {
  file: string;
  sel: string;
}

/** a scope's path as a part of a file (a file with an extension, then : and what of it), else undefined (a file, a directory, a glob) */
export function scopePart(p: string): ScopePart | undefined {
  if (p.endsWith('/') || /[*?[]/.test(p)) return undefined;
  const m = /^(.+?\.[^/:]+):(.+)$/.exec(p);
  return m ? { file: m[1], sel: m[2] } : undefined;
}

/**
 * Whether a block's id names what parts say: the last part is a name of its own (a word of its
 * first line, as its id has it: "fn url_ok", "export function curlOk", "func T.Name"), and the
 * others, in order, are names before it, of its containers or of its own line ("impl Foo > fn bar"
 * for Foo::bar, "func T.Name" for T.Name).
 */
function blockNamed(id: string, parts: string[]): boolean {
  const segs = id.split(' > ').map((x) => x.replace(/#\d+$/, '').match(/[A-Za-z_$][\w$']*/g) ?? []);
  const own = segs[segs.length - 1];
  const above = segs.slice(0, -1).flat();
  return own.some((w, i) => {
    if (w !== parts[parts.length - 1]) return false;
    let j = 0;
    for (const x of [...above, ...own.slice(0, i)]) if (j < parts.length - 1 && x === parts[j]) j++;
    return j === parts.length - 1;
  });
}

/** the blocks and the functions inside them (§89) a name (sel: bar, Foo::bar, Foo.bar, bar.inner) names in a source; undefined for none */
function namedIn(src: string, file: string, sel: string) {
  const parts = sel.split(/::|\.|\s*>\s*/).filter(Boolean);
  if (!parts.length || !isBlockFile(file)) return undefined;
  const bs = blocksOf(src, file).filter((b) => blockNamed(b.id, parts));
  // a function inside one: from the first of its lines that runs when it is called
  const fs = innerFunctions(src, file).filter((f) => blockNamed(f.id, parts));
  return bs.length || fs.length ? { bs, fs } : undefined;
}

/**
 * What a part (sel: what follows FILE:) names, by id (`outer > inner`): the blocks and the functions
 * inside them it takes; none for lines (N, N-M) and for a name of nothing. A name without its outer
 * takes each it names (§93: the scope says which, when they are more than one).
 */
export function partNames(src: string, file: string, sel: string): string[] {
  if (/^\d+(?:-\d+)?$/.test(sel)) return [];
  const named = namedIn(src, file, sel);
  return named ? [...named.bs.map((b) => b.id), ...named.fs.map((f) => f.id)] : [];
}

/**
 * The lines (from 1) of a source that a part names (sel: what follows FILE:): N or N-M, those
 * lines; else a name, the lines of each block it names (src/blocks.ts) but what runs when the file
 * loads, not when it is called: its decorators, and in Python its def (a container's members are
 * its lines too). Undefined when it names nothing of the source.
 */
export function partLines(src: string, file: string, sel: string): Set<number> | undefined {
  const text = src.split('\n');
  const span = /^(\d+)(?:-(\d+))?$/.exec(sel);
  if (span) {
    const [a, b] = [Number(span[1]), Math.min(Number(span[2] ?? span[1]), text.length)];
    if (a < 1 || a > b) return undefined;
    return new Set(Array.from({ length: b - a + 1 }, (_, i) => a + i));
  }
  const named = namedIn(src, file, sel);
  if (!named) return undefined;
  const { bs, fs } = named;
  const py = langOf(file)?.indent;
  const out = new Set<number>();
  for (const b of bs) {
    let h = b.from;
    while (h < b.to && /^(@|#!?\[)/.test(text[h - 1].trim())) h++;
    if (py && h < b.to) h++;
    for (let l = h; l <= b.to; l++) out.add(l);
  }
  for (const f of fs) for (let l = f.body; l <= f.to; l++) out.add(l);
  return out;
}

/** lines (from 1) of now, as the lines of was they come from: of a line a change replaced, the lines it replaced (none, for a line it added) */
export function linesBefore(was: string, now: string, ls: Iterable<number>): Set<number> {
  if (was === now) return new Set(ls);
  const hs = diffLines(was, now);
  const out = new Set<number>();
  let k = 0;
  let off = 0;
  for (const l of [...ls].sort((x, y) => x - y)) {
    const j = l - 1;
    while (k < hs.length && hs[k].d <= j) {
      off += hs[k].d - hs[k].c - (hs[k].b - hs[k].a);
      k++;
    }
    if (k < hs.length && hs[k].c <= j) for (let i = hs[k].a; i < hs[k].b; i++) out.add(i + 1);
    else out.add(j - off + 1);
  }
  return out;
}

/**
 * Whether a record's test reaches the scope: it ran code of a file in it, read one, or its test file
 * is in it. Of a V8 file, code that loading it does not run (calls: a function of it): a test that only
 * imports the module, as most of a project's tests import its core, does not reach it. Of other
 * formats (and older maps), any line of it.
 */
export function reachesScope(e: MapEntry, unitFile: string, scope: string[], partsAt?: PartsAt): boolean {
  // what it reaches no record says (§95)
  if (e.uncovered || inScope(scope, unitFile)) return true;
  return Object.entries(e.files).some(([f, mf]) => {
    if ((mf.read || (mf.calls !== undefined ? mf.calls === 1 : mf.lines.length > 0 || (mf.spans?.length ?? 0) > 0)) && inScope(scope, f)) return true;
    const ls = partsAt?.(f, mf.hash);
    return !!ls && (mf.read || mf.lines.some((l) => ls.has(l)));
  });
}

/** of a file, the lines the scope's parts name in it as a record ran it (its snapshot's hash): undefined when no part names the file */
export type PartsAt = (file: string, hash: string | undefined) => Set<number> | undefined;

/**
 * The scope's parts of files (FILE:NAME, FILE:N-M), resolved: each names lines of the file as it is
 * now (partLines), which a record's snapshot of the file has where the diff from it to now puts them
 * (linesBefore; without a snapshot, the same lines). What a part names nothing of now names nothing.
 */
export function partsOf(map: CoverageMap, root: string, scope: string[]): PartsAt | undefined {
  const parts = scope.flatMap((p) => scopePart(p) ?? []);
  if (!parts.length) return undefined;
  const now = new Map<string, Set<number> | undefined>();
  const memo = new Map<string, Set<number> | undefined>();
  const textOf = (f: string) => {
    try {
      return readFileSync(join(root, f), 'utf8');
    } catch {
      return undefined;
    }
  };
  return (f, hash) => {
    const ps = parts.filter((p) => p.file === f);
    if (!ps.length) return undefined;
    const key = `${f}\0${hash ?? ''}`;
    if (memo.has(key)) return memo.get(key);
    const text = textOf(f);
    if (!now.has(f)) {
      const ls = new Set<number>();
      for (const p of ps) for (const l of (text === undefined ? undefined : partLines(text, f, p.sel)) ?? []) ls.add(l);
      now.set(f, ls.size ? ls : undefined);
    }
    const ls = now.get(f);
    const was = hash === undefined ? undefined : map.snapshots[hash];
    const out = !ls || text === undefined ? undefined : was === undefined ? ls : linesBefore(was, text, ls);
    memo.set(key, out);
    return out;
  };
}

export interface ScopeResult {
  sel: SuiteChoice[];
  /** the selected tests the scope left out (each also in its suite's skipped) */
  left: { suite: string; unit: string; name: string[]; ms?: number }[];
  /** the files of the scope's parts that no record ran or read, and no unit is (outside the coverage's include): no test reaches them (§91) */
  unseen?: string[];
}

/**
 * What of a selection a scope keeps: of each unit, the tests whose records reach the scope
 * (reachesScope), and those a change in the scope selected (a pick that touched a file of it: a
 * change to the top level of a module touches every test that loads it); of a part of a file
 * (FILE:NAME, FILE:N-M: partsOf), the tests whose records ran a line of it, as the file was when they
 * ran (§88); a unit whole when its test file is in the scope, when no record says what it
 * reaches (a new test file, a suite without coverage, nothing recorded yet), or when it runs whole
 * for a change of its test file that the records do not cover (it may hold tests no record has).
 * After a rebase, a test only the others' changes touch is left to them (and to the CI); one that
 * reaches the scope and their changes stays: where the two meet.
 */
export function scopeChoice(map: CoverageMap, sel: SuiteChoice[], o: { root: string; suites: SuiteSpec[]; scope: string[] }): ScopeResult {
  const left: ScopeResult['left'] = [];
  const k = (n: string[]) => n.join('\0');
  // files, directories, globs; parts of files (FILE:NAME, FILE:N-M), by their lines
  const scope = o.scope.filter((p) => !scopePart(p));
  const partsAt = partsOf(map, o.root, o.scope);
  const partFiles = new Set(o.scope.flatMap((p) => scopePart(p)?.file ?? []));
  const unitFiles = new Set<string>();
  const out = sel.map((c): SuiteChoice => {
    const s = o.suites.find((x) => x.name === c.suite);
    if (!s) return c;
    const units: UnitChoice[] = [];
    const skipped = [...c.skipped];
    let narrowed = false;
    for (const u of c.units) {
      const unitFile = relative(o.root, join(o.root, s.cwd, u.unit));
      unitFiles.add(unitFile);
      const es = map.entries.filter((e) => e.suite === c.suite && e.unit === u.unit);
      // a part of the unit's own test file (a helper of its tests) that its records do not measure (the
      // file is outside the coverage's include): which of its tests use it, no record says (§91)
      const ownPart = partFiles.has(unitFile) && !es.some((e) => e.files[unitFile]);
      if (inScope(scope, unitFile) || ownPart || !es.length || u.kind === 'unit') {
        units.push(u);
        continue;
      }
      const names = u.tests ?? es.map((e) => e.name);
      // (of a part, its records alone: a change in it touches only tests that ran its lines, and one
      // around it, at the top of the module, is not in it)
      const reach = new Set([...es.filter((e) => reachesScope(e, unitFile, scope, partsAt)).map((e) => k(e.name)), ...u.picks.filter((p) => p.touched.some((t) => inScope(scope, t.file))).map((p) => k(p.name))]);
      const mine = names.filter((n) => reach.has(k(n)));
      for (const n of names) {
        if (reach.has(k(n))) continue;
        const ms = es.find((e) => k(e.name) === k(n))?.ms;
        const t = { unit: u.unit, name: n, ...(ms !== undefined ? { ms } : {}) };
        skipped.push(t);
        left.push({ suite: c.suite, ...t });
      }
      if (mine.length === names.length) {
        units.push(u);
        continue;
      }
      narrowed = true;
      if (!mine.length) continue;
      const picks = u.picks.filter((p) => reach.has(k(p.name)));
      const ran = new Set(mine.map(k));
      units.push({
        ...u,
        tests: mine,
        picks,
        reasons: picks.length ? picks.map((p) => (p.name.length ? `${p.name.join(' > ')}: ${p.why}` : p.why)) : u.reasons,
        risk: picks.length ? 1 - picks.reduce((a, p) => a * (1 - p.risk), 1) : u.risk,
        ms: es.filter((e) => ran.has(k(e.name))).reduce((a, e) => a + (e.ms ?? 0), 0),
      });
    }
    return { ...c, ...(c.whole ? { whole: narrowed ? `${c.whole}; what reaches the scope` : c.whole } : {}), units, skipped };
  });
  const unseen = [...partFiles].filter((f) => !unitFiles.has(f) && !map.entries.some((e) => e.files[f])).sort();
  return { sel: out, left, ...(unseen.length ? { unseen } : {}) };
}

/** the scope's line: what it is, how many units it kept, and the tests it left out (the first of them) */
export function scopeText(r: ScopeResult, scope: string[]): string {
  const ms = r.left.reduce((a, t) => a + (t.ms ?? 0), 0);
  const units = r.sel.reduce((a, c) => a + c.units.length, 0);
  const shown = r.left.slice(0, MAX_SHOWN).map((t) => `${t.unit}${t.name.length ? ` [${t.name.join(' > ')}]` : ''}`);
  const unseen = r.unseen?.length ? `; no record ran or read ${r.unseen.join(', ')} (outside the coverage's include?), so no test reaches its part: give the test files that use it` : '';
  return `scope ${scope.map((p) => p || './').join(', ')}: ${units} units kept; ${r.left.length} selected tests left out that reach none of it (${(ms / 1000).toFixed(1)}s of their time when they last ran)${shown.length ? `: ${shown.join('; ')}${r.left.length > shown.length ? '; …' : ''}` : ''}${unseen}`;
}
