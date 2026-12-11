// The code a test ran on, as a digest: the results database's "sources" (src/resultdb.ts), which
// says whether two results ran on the same code (flaky evidence across runs, src/flaky.ts) and
// whether a quarantined test fails on code it has not passed on (the watch).
//
// Without coverage it is the suite's: a hash over every file of the suite's directory, so any change
// there is new code for every test of the suite. With coverage (the map of src/affected.ts: what each
// test, or each test file's process, ran when it last ran) it is the test's own: a hash over
//
//   - the files its coverage names (V8: every script of its process it loaded, run or not)
//   - its test file (the unit)
//   - the suite's input files (coverage.inputs, default every file under its cwd) that no test's
//     coverage names and that are not test files: an HTML page, a JSON fixture, a config. Nothing
//     says which tests read them, so every test does.
//
// A change to a file the test does not touch keeps its digest. A test the map has no entry for (new,
// or a suite without coverage) keeps the suite's digest.
//
// By line (by: 'lines', the default): a JS/TS file it touches counts by its blocks (src/blocks.ts),
// not whole: the blocks the test ran (the map's, over its runs on the same test file), those no
// coverage can say anything of (imports), and those new since its coverage ran but functions'
// declarations, without comments and blank lines. A comment, a
// re-indent, or a change to a function it does not call keeps its digest; a change to one it calls,
// or to an import, does not. Its test file counts by its blocks the same way, or whole (without
// comments) when its coverage does not name it, as do the suite's shared JS/TS files; in its test
// file, the blocks that declare the other tests by their titles are not its. Other files count whole
// (by: 'files': every file whole, as before).
//
// The files are those of the test's last run with coverage. A change that makes it load a new file
// changes a file it loads (the import), so it is new code at once; when its next run's coverage names
// the new file, its digest changes once more, without a change to the code.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { CoverageMap, MapEntry, MapFile } from './affected.ts';
import { inputFiles, unrunOf } from './affected.ts';
import { unitOfCase } from './adapters.ts';
import { blocksOf, codeDigest, declaredNames, isBlockFile, newFunctions, otherTests, ranBlocks, testOnlyBlocks, wordsOf } from './blocks.ts';
import type { SuiteSpec } from './model.ts';

export type SourcesOf = (c: { suite: string; file?: string; name: string[] }) => string | undefined;

const sha = (lines: string[]) => createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);

/** What a test's digest is made of: the files its coverage names and its test file, the suite's shared files; none without an entry. */
export interface TestFiles {
  own: string[];
  shared: string[];
}

/**
 * Per test, the digest of the files it touches (see the top of this file). blob: a file's hash, by
 * path relative to root (src/resultdb.ts, fileBlobs); suite: the suite's digest, for a test the map
 * has no entry for; units: each suite's test files, relative to its cwd; by: a JS/TS file by the
 * blocks the test ran ('lines', the default) or whole ('files'); text: a file's text as it is now
 * (default: read from root; undefined: gone).
 */
export function testSourcesOf(o: {
  root: string;
  suites: SuiteSpec[];
  units: Map<string, string[]>;
  map: CoverageMap;
  blob: (file: string) => string;
  suite: (suite: string) => string | undefined;
  by?: 'lines' | 'files';
  text?: (file: string) => string | undefined;
  /** a suite's input files (default inputFiles: those under its cwd now) */
  inputs?: (s: SuiteSpec) => string[];
}): SourcesOf & { files: (c: { suite: string; file?: string; name: string[] }) => TestFiles | undefined } {
  const byLines = (o.by ?? 'lines') === 'lines';
  const texts = new Map<string, string | undefined>();
  const textOf =
    o.text ??
    ((f: string) => {
      if (!texts.has(f)) texts.set(f, existsSync(join(o.root, f)) ? readFileSync(join(o.root, f), 'utf8') : undefined);
      return texts.get(f);
    });
  // a file the suite shares: by its blocks, all of them (without comments), else its hash
  const fileDigest = (f: string) => {
    const now = byLines && isBlockFile(f) ? textOf(f) : undefined;
    return now === undefined ? o.blob(f) : `lines ${codeDigest(now, f)}`;
  };
  // what a test can reach in its own files (mf: its coverage of the file; name: the test's, in its
  // test file; apart: the test is a crate of its own, Rust's tests/): by their blocks, without those
  // its coverage measured and it did not run, the other tests', the functions new since it ran, the
  // blocks only its crate's unit tests compile (apart), and the consts and types (with what is in
  // them: a trait's items) no block of those it reaches names (over all of its files: a const that
  // names another one); else a file's hash
  const ownDigests = (own: { f: string; mf?: MapFile; name?: string[]; apart?: boolean }[]) => {
    const out = new Map<string, string>();
    const read: { f: string; now: string; skip: Set<string>; named: { names: string[]; ids: string[]; texts: string[] }[] }[] = [];
    for (const { f, mf, name, apart } of own) {
      const now = byLines && isBlockFile(f) ? textOf(f) : undefined;
      if (now === undefined) {
        out.set(f, o.blob(f));
        continue;
      }
      const skip = new Set<string>();
      const was = mf ? o.map.snapshots[mf.hash] : undefined;
      if (mf) for (const id of unrunOf(o.map, f, mf) ?? []) skip.add(id);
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
    const take = (text: string) => {
      for (const w of wordsOf(text)) words.add(w);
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
    for (const r of read) out.set(r.f, `lines ${codeDigest(r.now, r.f, r.skip)}`);
    return out;
  };
  const bySuite = new Map<string, { spec: SuiteSpec; entries: MapEntry[]; shared: string[]; sharedDigest: string }>();
  for (const s of o.suites) {
    const entries = o.map.entries.filter((e) => e.suite === s.name);
    if (!s.coverage || !entries.length) continue;
    const rel = (f: string) => relative(o.root, join(o.root, s.cwd, f));
    const named = new Set([...entries.flatMap((e) => Object.keys(e.files)), ...entries.map((e) => rel(e.unit)), ...(o.units.get(s.name) ?? []).map(rel)]);
    const shared = (o.inputs ? o.inputs(s) : inputFiles(o.root, s)).filter((f) => !named.has(f));
    bySuite.set(s.name, { spec: s, entries, shared, sharedDigest: sha(shared.map((f) => `${f} ${fileDigest(f)}`)) });
  }
  const memo = new Map<string, { files?: TestFiles; digest: string | undefined }>();
  const look = (c: { suite: string; file?: string; name: string[] }) => {
    const k = `${c.suite}\0${c.file ?? ''}\0${c.name.join('\0')}`;
    let m = memo.get(k);
    if (!m) {
      const s = bySuite.get(c.suite);
      const unit = s ? unitOfCase(c.file, [...new Set([...(o.units.get(c.suite) ?? []), ...s.entries.map((e) => e.unit)])]) : undefined;
      // the test's own entry, else its test file's (coverage per process)
      const e = s && unit !== undefined ? (s.entries.find((x) => x.unit === unit && x.name.length && x.name.join('\0') === c.name.join('\0')) ?? s.entries.find((x) => x.unit === unit && !x.name.length)) : undefined;
      if (!s || !e) m = { digest: o.suite(c.suite) };
      else {
        const unitFile = relative(o.root, join(o.root, s.spec.cwd, e.unit));
        const own = [...new Set([...Object.keys(e.files), unitFile])].sort();
        // Rust: a test of tests/, benches/, examples/ is a crate of its own, which compiles no other's unit tests
        const apart = /(?:^|\/)(?:tests|benches|examples)\//.test(e.unit);
        const ds = ownDigests(own.map((f) => ({ f, mf: e.files[f], ...(f === unitFile ? { name: c.name } : { apart }) })));
        m = { files: { own, shared: s.shared }, digest: sha([...own.map((f) => `${f} ${ds.get(f)}`), `shared ${s.sharedDigest}`]) };
      }
      memo.set(k, m);
    }
    return m;
  };
  return Object.assign((c: { suite: string; file?: string; name: string[] }) => look(c).digest, { files: (c: { suite: string; file?: string; name: string[] }) => look(c).files });
}

// ---- the same code under what coverage knows now ----------------------------------------------
//
// A digest depends on the code and on what the map knows of the test (the blocks it ran, the files
// it loads): when a run's coverage teaches the map more (a block it runs on some runs only, a file it
// now loads, its first entry at all), its digest changes with no change to the code, and its results
// before no longer count as "the same code". So a run keeps, per invocation, the code its tests ran
// on (a CodeView: each suite's input files and their blobs, the texts of those read by their blocks,
// src/resultdb.ts), and a test's label is that of its latest past label whose code gives the same
// digest as the code now, both under what the map knows now: a label is a name for the code a test
// reaches, which what coverage learns renames no more.

/** the code a run's tests ran on, as testSourcesOf read it: each suite's digest and input files, each file's blob */
export interface CodeView {
  suites: Record<string, string | null>;
  inputs: Record<string, string[]>;
  blobs: Record<string, string>;
}

type SourcesOptions = Parameters<typeof testSourcesOf>[0];

/** testSourcesOf, and the CodeView it read (each input file's blob, and the texts it read, by blob) */
export function capturedSourcesOf(o: SourcesOptions): { sources: ReturnType<typeof testSourcesOf>; view: () => { view: CodeView; texts: Map<string, string> } } {
  const view: CodeView = { suites: {}, inputs: {}, blobs: {} };
  const texts = new Map<string, string>();
  const read = o.text ?? ((f: string) => (existsSync(join(o.root, f)) ? readFileSync(join(o.root, f), 'utf8') : undefined));
  const blob = (f: string) => (view.blobs[f] = o.blob(f));
  const inputs = (s: SuiteSpec) => {
    const fs = (view.inputs[s.name] = o.inputs ? o.inputs(s) : inputFiles(o.root, s));
    for (const f of fs) blob(f);
    return fs;
  };
  const sources = testSourcesOf({
    ...o,
    blob,
    inputs,
    suite: (s) => {
      const d = o.suite(s);
      view.suites[s] = d ?? null;
      return d;
    },
    text: (f) => {
      const t = read(f);
      if (t !== undefined) texts.set(blob(f), t);
      return t;
    },
  });
  // every suite's digest and inputs, for a test that has no entry now and has one in a later map
  for (const s of o.suites) {
    if (!(s.name in view.suites)) view.suites[s.name] = o.suite(s.name) ?? null;
    if (s.coverage && !(s.name in view.inputs)) inputs(s);
  }
  return { sources, view: () => ({ view, texts }) };
}

/** testSourcesOf over a run's code (a CodeView, with the texts of its blobs) under what the map knows now */
export function viewSourcesOf(v: CodeView, text: (blob: string) => string | undefined, o: Omit<SourcesOptions, 'blob' | 'suite' | 'text' | 'inputs'>): SourcesOf {
  return testSourcesOf({
    ...o,
    blob: (f) => v.blobs[f] ?? 'deleted',
    suite: (s) => v.suites[s] ?? undefined,
    text: (f) => (v.blobs[f] === undefined ? undefined : text(v.blobs[f])),
    inputs: (s) => v.inputs[s.name] ?? [],
  });
}

/**
 * The label of each test (see above): fresh's digest, or the latest of its past labels (past:
 * newest first, each with its code's digest under what the map knows now) whose code gives it.
 */
export function relabeled(fresh: SourcesOf, o: { idOf: (c: { suite: string; file?: string; name: string[] }) => string; past: (testId: string) => { sources: string; again: () => SourcesOf | undefined }[] }): SourcesOf {
  const memo = new Map<string, string | undefined>();
  return (c) => {
    const k = `${c.suite}\0${c.file ?? ''}\0${c.name.join('\0')}`;
    if (!memo.has(k)) {
      const d = fresh(c);
      let out = d;
      if (d !== undefined)
        for (const p of o.past(o.idOf(c)))
          if (p.sources === d || p.again()?.(c) === d) {
            out = p.sources;
            break;
          }
      memo.set(k, out);
    }
    return memo.get(k);
  };
}
