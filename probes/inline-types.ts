// The types within a line of code (src/comments.ts: cutOut, §49): on a config's coverage map (the
// bookshop's by default), per TS line a test ran that holds a type within its code, that type changed,
// alone; the tests the selection runs for it. Type stripping erases the type, so it runs nothing: every
// test the selection runs for it is one too many.
//
//   node probes/inline-types.ts [--config proctor.realworld.json] [--module src/affected.ts] [--per-file 12] [--tag x]
//
// The edit, by the first type in the line (src/comments.ts's spans): an annotation, a type argument or
// parameter, `as T` or `satisfies T` gets ` | undefined` before its end; a `!` (x!) goes; a modifier
// (private, readonly, abstract) goes. --module: the selection to use (an older src/affected.ts, to
// compare). The map is the config's (.proctor/<config>/coverage-map.json), recorded on the files as
// they are: files whose snapshot is not the file now are left out. A control per line: the line removed, a
// change to its code, which the selection runs tests for. Writes results/inline-types-<date>[-tag].json.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { CoverageMap, SuiteChoice } from '../src/affected.ts';
import { lexOf, TYPE_META, TYPE_PRE } from '../src/comments.ts';
import type { Config, Unit } from '../src/model.ts';

const { values: flags } = parseArgs({ options: { config: { type: 'string', default: 'proctor.realworld.json' }, module: { type: 'string', default: 'src/affected.ts' }, 'per-file': { type: 'string', default: '12' }, tag: { type: 'string' } } });
const repo = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const cfgPath = resolve(repo, flags.config!);
const config = JSON.parse(readFileSync(cfgPath, 'utf8')) as Config;
const root = config.root ? resolve(dirname(cfgPath), config.root) : dirname(cfgPath);
const state = basename(cfgPath) === 'proctor.config.json' ? join(root, '.proctor') : join(root, '.proctor', basename(cfgPath, '.json'));
const mod = (await import(pathToFileURL(resolve(repo, flags.module!)).href)) as typeof import('../src/affected.ts');
const map: CoverageMap = mod.loadMap(join(state, 'coverage-map.json'));
const unitsJson = JSON.parse(readFileSync(join(state, 'units.json'), 'utf8')) as Record<string, Unit[]>;
const units = new Map(Object.entries(unitsJson).map(([s, us]) => [s, us.map((u) => u.path)]));
const PER_FILE = Number(flags['per-file']);

const disk = new Map<string, string | undefined>();
const onDisk = (f: string) => {
  if (!disk.has(f)) disk.set(f, existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : undefined);
  return disk.get(f);
};
const tests = (sel: SuiteChoice[]) => sel.reduce((a, s) => a + s.units.reduce((b, u) => b + u.picks.length, 0), 0);
const select = (read: (f: string) => string | undefined) => mod.selectAffected(map, { root, suites: config.suites, units, read });

// the lines each TS file's tests ran, in files whose snapshot is the file now
const ran = new Map<string, Set<number>>();
let stale = 0;
for (const e of map.entries)
  for (const [f, mf] of Object.entries(e.files)) {
    if (!/\.[cm]?tsx?$/.test(f) || mf.read || !mf.lines.length) continue;
    if (map.snapshots[mf.hash] !== onDisk(f)) {
      stale++;
      continue;
    }
    const s = ran.get(f) ?? new Set<number>();
    for (const l of mf.lines) s.add(l);
    ran.set(f, s);
  }
const base = tests(select(onDisk));

/** the line's first type within its code, edited; undefined for a line with none (or only types) */
function edit(text: string, file: string, line: number): { kind: string; edited: string } | undefined {
  const lex = lexOf(file, text);
  if (!lex?.types) return undefined;
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  const [s, e] = [starts[line - 1], (starts[line] ?? text.length + 1) - 1];
  const code = text.slice(s, e).trim();
  for (const [a, b, f] of lex.types) {
    if (a < s || b > e || f & TYPE_META) continue;
    const t = text.slice(a, b).trim();
    // a whole line of type (an interface's field): not within code
    if (t === code) continue;
    let kind: string;
    let edited: string;
    if (f & TYPE_PRE && /^[a-z]+$/.test(t)) [kind, edited] = [t, text.slice(0, a) + text.slice(b).replace(/^[ \t]+/, '')];
    else if (t === '!') [kind, edited] = ['!', text.slice(0, a) + text.slice(b)];
    else if (/^\s*(as|satisfies)\s/.test(text.slice(a, b))) [kind, edited] = [/^\s*(\w+)/.exec(text.slice(a, b))![1], `${text.slice(0, b)} | undefined${text.slice(b)}`];
    else if (t.startsWith('<') && t.endsWith('>')) [kind, edited] = ['<T>', `${text.slice(0, b - 1)} | undefined${text.slice(b - 1)}`];
    else if (/^[?!]?\s*:/.test(t)) [kind, edited] = [': T', `${text.slice(0, b)} | undefined${text.slice(b)}`];
    else continue;
    // it parses, and the text changed
    if (!lexOf(file, edited) || edited === text) continue;
    return { kind, edited };
  }
  return undefined;
}

interface Row {
  file: string;
  line: number;
  kind: string;
  tests: number;
  /** the line removed */
  control: number;
}
const rows: Row[] = [];
for (const [f, ls] of [...ran].sort(([a], [b]) => a.localeCompare(b))) {
  const text = onDisk(f)!;
  const all = [...ls].sort((a, b) => a - b).flatMap((l) => {
    const x = edit(text, f, l);
    return x ? [{ l, ...x }] : [];
  });
  // spread over the file
  const pick = all.length <= PER_FILE ? all : Array.from({ length: PER_FILE }, (_, i) => all[Math.floor((i * all.length) / PER_FILE)]);
  const without = (l: number) => text.split('\n').filter((_, i) => i !== l - 1).join('\n');
  for (const p of pick) rows.push({ file: f, line: p.l, kind: p.kind, tests: tests(select((x) => (x === f ? p.edited : onDisk(x)))) - base, control: tests(select((x) => (x === f ? without(p.l) : onDisk(x)))) - base });
}
const byKind = new Map<string, { edits: number; selecting: number; tests: number; control: number }>();
for (const r of rows) {
  const b = byKind.get(r.kind) ?? { edits: 0, selecting: 0, tests: 0, control: 0 };
  b.edits++;
  if (r.tests > 0) b.selecting++;
  b.tests += r.tests;
  b.control += r.control;
  byKind.set(r.kind, b);
}
const date = new Date().toISOString().slice(0, 10);
const out = join(repo, `results/inline-types-${date}${flags.tag ? `-${flags.tag}` : ''}.json`);
const summary = Object.fromEntries([...byKind].sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(out, `${JSON.stringify({ date, config: flags.config, module: flags.module, perFile: PER_FILE, staleFiles: stale, baseTests: base, summary, rows }, null, 2)}\n`);
console.log(`base selection: ${base} tests; ${stale} recorded files left out (not as on disk)`);
console.log('kind        edits  selecting  tests  control');
for (const [k, b] of Object.entries(summary)) console.log(`${k.padEnd(11)} ${String(b.edits).padStart(5)} ${String(b.selecting).padStart(10)} ${String(b.tests).padStart(6)} ${String(b.control).padStart(8)}`);
console.log(`wrote ${out}`);
