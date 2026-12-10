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
// The files are those of the test's last run with coverage. A change that makes it load a new file
// changes a file it loads (the import), so it is new code at once; when its next run's coverage names
// the new file, its digest changes once more, without a change to the code.

import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import type { CoverageMap, MapEntry } from './affected.ts';
import { inputFiles } from './affected.ts';
import { unitOfCase } from './adapters.ts';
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
 * has no entry for; units: each suite's test files, relative to its cwd.
 */
export function testSourcesOf(o: {
  root: string;
  suites: SuiteSpec[];
  units: Map<string, string[]>;
  map: CoverageMap;
  blob: (file: string) => string;
  suite: (suite: string) => string | undefined;
}): SourcesOf & { files: (c: { suite: string; file?: string; name: string[] }) => TestFiles | undefined } {
  const bySuite = new Map<string, { spec: SuiteSpec; entries: MapEntry[]; shared: string[]; sharedDigest: string }>();
  for (const s of o.suites) {
    const entries = o.map.entries.filter((e) => e.suite === s.name);
    if (!s.coverage || !entries.length) continue;
    const rel = (f: string) => relative(o.root, join(o.root, s.cwd, f));
    const named = new Set([...entries.flatMap((e) => Object.keys(e.files)), ...entries.map((e) => rel(e.unit)), ...(o.units.get(s.name) ?? []).map(rel)]);
    const shared = inputFiles(o.root, s).filter((f) => !named.has(f));
    bySuite.set(s.name, { spec: s, entries, shared, sharedDigest: sha(shared.map((f) => `${f} ${o.blob(f)}`)) });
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
        const own = [...new Set([...Object.keys(e.files), relative(o.root, join(o.root, s.spec.cwd, e.unit))])].sort();
        m = { files: { own, shared: s.shared }, digest: sha([...own.map((f) => `${f} ${o.blob(f)}`), `shared ${s.sharedDigest}`]) };
      }
      memo.set(k, m);
    }
    return m;
  };
  return Object.assign((c: { suite: string; file?: string; name: string[] }) => look(c).digest, { files: (c: { suite: string; file?: string; name: string[] }) => look(c).files });
}
