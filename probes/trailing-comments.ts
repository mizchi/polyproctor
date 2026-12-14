// A comment after code on its line (src/comments.ts, §45): on a config's coverage map (the bookshop's
// by default), per line a test ran, that line with a comment added at its end, alone; the tests the
// selection runs for it. A comment runs nothing, so every one it runs is one too many.
//
//   node probes/trailing-comments.ts [--config proctor.realworld.json] [--module src/affected.ts] [--per-file 12] [--tag x]
//
// --module: the selection to use (an older src/affected.ts, to compare). The map is the config's
// (.proctor/<config>/coverage-map.json), recorded on the files as they are: lines in files whose
// snapshot is not the file now are left out. Writes results/trailing-comments-<date>[-tag].json.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { CoverageMap, SuiteChoice } from '../src/affected.ts';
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

// the lines each file's tests ran, in files whose snapshot is the file now
const ran = new Map<string, Set<number>>();
let stale = 0;
for (const e of map.entries)
  for (const [f, mf] of Object.entries(e.files)) {
    if (mf.read || !mf.lines.length) continue;
    if (map.snapshots[mf.hash] !== onDisk(f)) {
      stale++;
      continue;
    }
    const s = ran.get(f) ?? new Set<number>();
    for (const l of mf.lines) s.add(l);
    ran.set(f, s);
  }
const base = tests(select(onDisk));
const marker = (f: string) => (/\.(py|sh|rb|ya?ml|toml)$/.test(f) ? '#' : /\.mli?$/.test(f) ? '(*' : '//');

interface Row {
  file: string;
  line: number;
  tests: number;
}
const rows: Row[] = [];
for (const [f, ls] of [...ran].sort(([a], [b]) => a.localeCompare(b))) {
  const text = onDisk(f)!;
  const lines = text.split('\n');
  const all = [...ls].filter((l) => lines[l - 1]?.trim()).sort((a, b) => a - b);
  // spread over the file
  const pick = all.length <= PER_FILE ? all : Array.from({ length: PER_FILE }, (_, i) => all[Math.floor((i * all.length) / PER_FILE)]);
  for (const l of pick) {
    const m = marker(f);
    const edited = lines.map((x, i) => (i === l - 1 ? `${x} ${m} a note${m === '(*' ? ' *)' : ''}` : x)).join('\n');
    rows.push({ file: f, line: l, tests: tests(select((x) => (x === f ? edited : onDisk(x)))) - base });
  }
}
const byLang = new Map<string, { edits: number; selecting: number; tests: number }>();
for (const r of rows) {
  const ext = r.file.slice(r.file.lastIndexOf('.'));
  const b = byLang.get(ext) ?? { edits: 0, selecting: 0, tests: 0 };
  b.edits++;
  if (r.tests > 0) b.selecting++;
  b.tests += r.tests;
  byLang.set(ext, b);
}
const date = new Date().toISOString().slice(0, 10);
const out = join(repo, `results/trailing-comments-${date}${flags.tag ? `-${flags.tag}` : ''}.json`);
const summary = Object.fromEntries([...byLang].sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(out, `${JSON.stringify({ date, config: flags.config, module: flags.module, perFile: PER_FILE, staleFiles: stale, baseTests: base, summary, rows }, null, 2)}\n`);
console.log(`base selection: ${base} tests; ${stale} recorded files left out (not as on disk)`);
console.log('ext    edits  selecting  tests');
for (const [ext, b] of Object.entries(summary)) console.log(`${ext.padEnd(6)} ${String(b.edits).padStart(5)} ${String(b.selecting).padStart(10)} ${String(b.tests).padStart(6)}`);
console.log(`wrote ${out}`);
