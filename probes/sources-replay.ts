// How much of a suite a one-file change makes "new code" (src/sources.ts): with the suite's digest,
// every test of the suite; with each test's own (the files it touches, by the coverage map), only the
// tests that load the file, or all of them for a file no coverage names.
//
// For each suite with coverage and a coverage map: every file under its cwd is changed in turn (on
// paper: its blob hash, not the file), and the suite's tests (those of its recent runs) whose digest
// changes are counted. Nothing runs; the map and recent runs of the config must be there. Files outside
// the suite's coverage.inputs change no test's digest here, as in affected selection (14).
//
//   node probes/sources-replay.ts [--config pts.generic.json --config pts.flaky.json]
//     writes results/sources-replay-<date>.{json,md}

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { inputFiles, loadMap } from '../src/affected.ts';
import type { SuiteSpec } from '../src/model.ts';
import { fileBlobs } from '../src/resultdb.ts';
import { testSourcesOf } from '../src/sources.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { values: a } = parseArgs({ options: { config: { type: 'string', multiple: true, default: ['pts.generic.json', 'pts.flaky.json'] } } });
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
const rows: Row[] = [];
for (const cfg of a.config!) {
  const config = JSON.parse(readFileSync(join(root, cfg), 'utf8')) as { suites: SuiteSpec[] };
  const state = join(root, '.pts', basename(cfg, '.json'));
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
      testSourcesOf({ root, suites: config.suites, units, map, blob: (f) => (f === changed ? 'changed' : real(f)), suite: () => (changed ? 'suite, changed' : 'suite') });
    const base = of();
    // every file under the suite's directory: each changes the suite's digest
    const files = inputFiles(root, { ...s, coverage: { ...s.coverage!, inputs: ['**'] } });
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
