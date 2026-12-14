// How much of a suite a one-file change makes "new code" (src/sources.ts): with the suite's digest,
// every test of the suite; with each test's own (the files it touches, by the coverage map), only the
// tests that load the file, or all of them for a file no coverage names.
//
// For each suite with coverage and a coverage map: every file under its cwd is changed in turn (on
// paper: its blob hash, not the file; the files whole, --sources-by files), and the suite's tests
// (those of its recent runs) whose digest changes are counted. Nothing runs; the map and recent runs of the config must be there. Files outside
// the suite's coverage.inputs change no test's digest here, as in affected selection (14).
//
//   node probes/sources-replay.ts [--config proctor.generic.json --config proctor.flaky.json]
//     writes results/sources-replay-<date>.{json,md}
//
// --edits: real edits to each file whose blocks are read (JS/TS, Python, Rust, MoonBit, OCaml) instead
// (its text, on paper), by kind: a comment in its first block of code, a change in each block of code,
// a new function at its end, a new import at its top (none in MoonBit, whose imports are in moon.pkg);
// the share of the suite's tests that see new code, by file (--sources-by files) and by line (lines).
//     writes results/sources-replay-<date>-lines[-<tag>].{json,md} (--tag)

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { inputFiles, loadMap } from '../src/affected.ts';
import { blocksOf, isBlockFile, langOf } from '../src/blocks.ts';
import type { SuiteSpec } from '../src/model.ts';
import { fileBlobs } from '../src/resultdb.ts';
import { testSourcesOf } from '../src/sources.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { values: a } = parseArgs({ options: { config: { type: 'string', multiple: true, default: ['proctor.generic.json', 'proctor.flaky.json'] }, edits: { type: 'boolean', default: false }, tag: { type: 'string', default: '' } } });
const date = new Date().toISOString().slice(0, 10);

interface Row {
  config: string;
  suite: string;
  tests: number;
  withEntry: number;
  files: number;
  /** of those, files in the suite's coverage.inputs (the others change no test's digest) */
  inputs: number;
  /** per file changed: the share of the suite's tests that see new code */
  meanShare: number;
  medianShare: number;
  /** the same over the files in its inputs */
  meanShareInputs: number;
  /** files that change every test's digest (no coverage names them, or every test loads them) */
  everyTest: number;
  perFile: { file: string; tests: number }[];
}
/** --edits: per suite and kind of edit, the share of its tests that see new code, by file and by line */
interface EditRow {
  config: string;
  suite: string;
  tests: number;
  kind: string;
  /** in a file some test's coverage names (covered), or another (its test files, shared files: whole) */
  where: 'covered' | 'other';
  /** edits of this kind (files, or blocks for a change in a block) */
  edits: number;
  files: number;
  lines: number;
  /** edits by line that leave every test's digest */
  linesNone: number;
}
type Edit = { kind: string; file: string; block?: string; text: string };
/** per language: a comment, a statement inside a block (at an indent) or after one on its line, a function nothing calls, an import */
const EDITS: Record<string, { comment: string; inside: (indent: string) => string; after: string; fn: string; import?: string; importAfter?: RegExp }> = {
  js: { comment: '// a note on the code', inside: (i) => `${i}void 0;`, after: ' void 0;', fn: 'export function noneCallsIt() {\n  return 1;\n}', import: "import './more.mjs';" },
  python: { comment: '# a note on the code', inside: (i) => `${i}pass`, after: '; None', fn: 'def none_calls_it():\n    return 1', import: 'import os' },
  rust: { comment: '// a note on the code', inside: (i) => `${i}let _ = 0;`, after: ' ;', fn: 'pub fn none_calls_it() -> u32 {\n    1\n}', import: 'use std::fmt;' },
  moonbit: { comment: '// a note on the code', inside: (i) => `${i}let _ = 0`, after: ' ;', fn: 'pub fn none_calls_it() -> Int {\n  1\n}' },
  ocaml: { comment: '(* a note on the code *)', inside: (i) => `${i}ignore 0;`, after: ' ;;', fn: 'let none_calls_it () = 1', import: 'open Printf' },
  go: { comment: '// a note on the code', inside: (i) => `${i}_ = 0`, after: ' ;', fn: 'func noneCallsIt() int {\n\treturn 1\n}', import: 'import _ "embed"', importAfter: /^package .*$/m },
};
/** the edits of one file (see the top of this file) */
function editsOf(file: string, src: string): Edit[] {
  const L = EDITS[langOf(file)!.name];
  const ls = src.split('\n');
  const code = blocksOf(src, file).filter((b) => b.code);
  const out: Edit[] = [];
  const at = (line: number, add: string) => [...ls.slice(0, line), add, ...ls.slice(line)].join('\n');
  const indent = (line: number) => /^\s*/.exec(ls[line - 1])![0] || '  ';
  if (code.length) {
    const b = code[0];
    // inside a block of several lines (before its last line, at its indent), else above it
    out.push({ kind: 'comment', file, text: b.to > b.from ? at(b.to - 1, `${indent(b.to > b.from + 1 ? b.to - 1 : b.to)}${L.comment}`) : at(b.from - 1, L.comment) });
    for (const c of code) {
      // a statement in it (before its last line), or more on its line when it has one
      const t = c.to > c.from ? at(c.to - 1, L.inside(indent(c.to > c.from + 1 ? c.to - 1 : c.to))) : ls.map((l, i) => (i === c.from - 1 ? `${l}${L.after}` : l)).join('\n');
      out.push({ kind: 'code', file, block: c.id, text: t });
    }
  }
  out.push({ kind: 'function', file, text: `${src}\n${L.fn}\n` });
  // an import at the top (Go: after the package clause)
  if (L.import) out.push({ kind: 'import', file, text: L.importAfter?.test(src) ? src.replace(L.importAfter, (m) => `${m}\n\n${L.import}`) : `${L.import}\n${src}` });
  return out;
}

const rows: Row[] = [];
const editRows: EditRow[] = [];
for (const cfg of a.config!) {
  const config = JSON.parse(readFileSync(join(root, cfg), 'utf8')) as { suites: SuiteSpec[] };
  const state = join(root, '.proctor', basename(cfg, '.json'));
  const map = loadMap(join(state, 'coverage-map.json'));
  const unitsFile = join(state, 'units.json');
  const units = new Map<string, string[]>(existsSync(unitsFile) ? Object.entries(JSON.parse(readFileSync(unitsFile, 'utf8')) as Record<string, { path: string }[]>).map(([s, us]) => [s, us.map((u) => u.path)]) : []);
  // the tests: those of the last 100 runs (a run may have run only the affected ones), in the suite's
  // current units when it has them
  const runs = existsSync(join(state, 'runs')) ? readdirSync(join(state, 'runs')).sort().reverse().slice(0, 100) : [];
  const casesOf = (suite: string) => {
    const now = units.get(suite);
    const seen = new Map<string, { suite: string; file?: string; name: string[] }>();
    for (const r of runs) {
      const f = join(state, 'runs', r, 'cases.json');
      if (!existsSync(f)) continue;
      for (const c of JSON.parse(readFileSync(f, 'utf8')) as { suite: string; file?: string; name: string[] }[])
        if (c.suite === suite && (!now || now.some((u) => c.file?.endsWith(u)))) seen.set(`${c.file}\0${c.name.join('\0')}`, { suite, file: c.file, name: c.name });
    }
    return [...seen.values()];
  };
  const dirs = config.suites.map((s) => join(root, s.cwd));
  const real = fileBlobs(root, dirs);
  for (const s of config.suites.filter((x) => x.coverage && map.entries.some((e) => e.suite === x.name))) {
    const tests = casesOf(s.name);
    if (!tests.length) continue;
    const of = (changed?: string) =>
      testSourcesOf({ root, suites: config.suites, units, map, by: 'files', blob: (f) => (f === changed ? 'changed' : real(f)), suite: () => (changed ? 'suite, changed' : 'suite') });
    // every file under the suite's directory: each changes the suite's digest
    const files = inputFiles(root, { ...s, coverage: { ...s.coverage!, inputs: ['**'] } });
    if (a.edits) {
      const inputs = new Set(inputFiles(root, s));
      const read = (f: string) => (existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : undefined);
      const by = (by: 'files' | 'lines', e?: Edit) =>
        testSourcesOf({ root, suites: config.suites, units, map, by, blob: (f) => (f === e?.file ? 'changed' : real(f)), text: (f) => (f === e?.file ? e.text : read(f)), suite: () => 'suite' });
      const base = { files: by('files'), lines: by('lines') };
      const covered = new Set(map.entries.filter((e) => e.suite === s.name).flatMap((e) => Object.keys(e.files)));
      const count = { files: new Map<string, number[]>(), lines: new Map<string, number[]>() };
      for (const f of files.filter((x) => isBlockFile(x) && inputs.has(x)))
        for (const e of editsOf(f, read(f)!)) {
          const k = `${e.kind}\0${covered.has(f) ? 'covered' : 'other'}`;
          for (const m of ['files', 'lines'] as const) {
            const d = by(m, e);
            const n = tests.filter((t) => d(t) !== base[m](t)).length;
            count[m].set(k, [...(count[m].get(k) ?? []), n]);
          }
        }
      for (const where of ['covered', 'other'] as const)
        for (const kind of ['comment', 'code', 'function', 'import']) {
          const fs = count.files.get(`${kind}\0${where}`) ?? [];
          const ls = count.lines.get(`${kind}\0${where}`) ?? [];
          if (!fs.length) continue;
          const mean = (xs: number[]) => +(xs.reduce((x, y) => x + y, 0) / xs.length / tests.length).toFixed(3);
          editRows.push({ config: cfg, suite: s.name, tests: tests.length, kind, where, edits: fs.length, files: mean(fs), lines: mean(ls), linesNone: ls.filter((x) => x === 0).length });
        }
      continue;
    }
    const base = of();
    const perFile = files.map((f) => {
      const d = of(f);
      return { file: f, tests: tests.filter((t) => d(t) !== base(t)).length };
    });
    const shares = perFile.map((x) => x.tests / tests.length).sort((x, y) => x - y);
    const inputs = new Set(inputFiles(root, s));
    const inShares = perFile.filter((x) => inputs.has(x.file)).map((x) => x.tests / tests.length);
    rows.push({
      config: cfg,
      suite: s.name,
      tests: tests.length,
      withEntry: tests.filter((t) => base.files(t)).length,
      files: files.length,
      inputs: inShares.length,
      meanShare: +(shares.reduce((x, y) => x + y, 0) / shares.length).toFixed(3),
      medianShare: +shares[shares.length >> 1].toFixed(3),
      meanShareInputs: +(inShares.reduce((x, y) => x + y, 0) / Math.max(1, inShares.length)).toFixed(3),
      everyTest: perFile.filter((x) => x.tests === tests.length).length,
      perFile,
    });
  }
}

if (a.edits) {
  const out = join(root, `results/sources-replay-${date}-lines${a.tag ? `-${a.tag}` : ''}`);
  writeFileSync(`${out}.json`, JSON.stringify({ date, rows: editRows }, null, 2) + '\n');
  const md = [
    `# sources-replay --edits ${date}`,
    '',
    "Real edits to each file whose blocks are read (JS/TS, Python, Rust, MoonBit, OCaml) in a suite's inputs, on paper: the mean share of the suite's tests whose digest changes (new code for them), by file and by line. comment: a comment in its first block of code; code: a statement in one block (each block of code in turn); function: a new function nothing calls; import: a new import at its top. covered: a file some test's coverage names (read by the blocks each test ran); other: its test files and shared files, which no coverage names (read whole, without comments).",
    '',
    '| config | suite | tests | file | edit | edits | by file | by line | edits by line that change no test |',
    '|---|---|---:|---|---|---:|---:|---:|---:|',
    ...editRows.map((r) => `| ${r.config} | ${r.suite} | ${r.tests} | ${r.where} | ${r.kind} | ${r.edits} | ${r.files} | ${r.lines} | ${r.linesNone} |`),
  ];
  writeFileSync(`${out}.md`, md.join('\n') + '\n');
  console.log(md.join('\n'));
  process.exit(0);
}
const out = join(root, `results/sources-replay-${date}`);
writeFileSync(`${out}.json`, JSON.stringify({ date, rows }, null, 2) + '\n');
const md = [
  `# sources-replay ${date}`,
  '',
  "Each file under a suite's directory changed in turn: the share of the suite's tests whose digest changes (new code for them). With the suite's digest it is 1 for every file.",
  '',
  '| config | suite | tests | with coverage | files | in its inputs | mean share | median share | mean share, files in its inputs | files that change every test |',
  '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ...rows.map((r) => `| ${r.config} | ${r.suite} | ${r.tests} | ${r.withEntry} | ${r.files} | ${r.inputs} | ${r.meanShare} | ${r.medianShare} | ${r.meanShareInputs} | ${r.everyTest} |`),
  '',
  ...rows.flatMap((r) => [`## ${r.config} ${r.suite}`, '', '| file | tests whose digest changes |', '|---|---:|', ...r.perFile.map((x) => `| ${x.file.replace(/^fixtures\//, '')} | ${x.tests} / ${r.tests} |`), '']),
];
writeFileSync(`${out}.md`, md.join('\n') + '\n');
console.log(md.slice(0, 6 + rows.length).join('\n'));
