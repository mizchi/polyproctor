#!/usr/bin/env node
// TAP 14 for MoonBit's moon test, a test at a time, for the command adapter (proctor.flaky.json):
//
//   node src/moon-tap.mjs [--target native] [--grep RE] [--coverage DIR] [FILE...]
//
// Run in a module's root. The tests are moon test --outline's (in the files given, or all), those
// whose name the regex matches (proctor's {grep}); each runs alone (moon test FILE -i INDEX) with its
// failure from --test-failure-json. A test point per test as it ends: duration_ms, location, error.
// With --coverage, each test runs with --enable-coverage after moon coverage clean, and its report
// (moon coverage report -f coveralls) goes to DIR with the test it belongs to, `test: { file, name }`
// (src/coverage.ts, coveralls). One moon at a time: they share the module's _build.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: a, positionals } = parseArgs({ allowPositionals: true, options: { target: { type: 'string', default: 'native' }, grep: { type: 'string' }, coverage: { type: 'string' } } });
const moon = process.env.PROCTOR_MOON ?? (existsSync(join(homedir(), '.moon/bin/moon')) ? join(homedir(), '.moon/bin/moon') : 'moon');
const run = (args) => spawnSync(moon, args, { encoding: 'utf8', maxBuffer: 64 << 20 });
const say = (lines) => process.stdout.write(`${lines.join('\n')}\n`);

// the module's name: its packages are <name>/<dir>
const mod = ['moon.mod', 'moon.mod.json'].find((f) => existsSync(f));
const modName = mod ? (/"?name"?\s*[:=]\s*"([^"]+)"/.exec(readFileSync(mod, 'utf8'))?.[1] ?? '') : '';
const outline = run(['test', '--target', a.target, '--outline']);
if (outline.status !== 0) {
  process.stderr.write(outline.stderr);
  process.exit(outline.status ?? 1);
}
const tests = [];
for (const line of outline.stdout.split('\n')) {
  const m = /^\s*\d+\.\s+(\S+)\s+(\S+?):(\d+)\s+index=(\d+)\s+name=(".*")\s*$/.exec(line);
  if (!m) continue;
  const dir = m[1] === modName ? '' : m[1].startsWith(`${modName}/`) ? m[1].slice(modName.length + 1) : m[1];
  tests.push({ file: dir ? `${dir}/${m[2]}` : m[2], line: Number(m[3]), index: Number(m[4]), name: JSON.parse(m[5]) });
}
const re = a.grep ? new RegExp(a.grep) : undefined;
const files = new Set(positionals);
const chosen = tests.filter((t) => (!files.size || files.has(t.file)) && (!re || re.test(t.name)));

say(['TAP version 14']);
let n = 0;
let failed = 0;
for (const t of chosen) {
  if (a.coverage) run(['coverage', 'clean']);
  const t0 = performance.now();
  const r = run(['test', '--target', a.target, t.file, '-i', String(t.index), '--test-failure-json', ...(a.coverage ? ['--enable-coverage'] : [])]);
  const ms = performance.now() - t0;
  const failure = r.stdout
    .split('\n')
    .flatMap((l) => {
      try {
        const j = JSON.parse(l);
        return j && typeof j === 'object' && 'test_name' in j ? [j] : [];
      } catch {
        return [];
      }
    })
    .at(0);
  const ok = r.status === 0;
  if (a.coverage) {
    mkdirSync(a.coverage, { recursive: true });
    const f = join(a.coverage, `${String(n + 1).padStart(4, '0')}.json`);
    run(['coverage', 'report', '-f', 'coveralls', '-o', f]);
    if (existsSync(f)) writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), test: { file: t.file, name: [t.name] } }));
  }
  n++;
  if (!ok) failed++;
  const message = failure?.message ?? (`${r.stdout}\n${r.stderr}`.trim() || `moon test exited with ${r.status}`);
  const yaml = [`duration_ms: ${ms.toFixed(3)}`, `location: ${JSON.stringify(`${t.file}:${t.line}:1`)}`];
  if (!ok) yaml.push(`error: ${JSON.stringify(message.split('\n')[0])}`, 'stack: |-', ...message.split('\n').map((l) => `  ${l}`));
  say([`${ok ? 'ok' : 'not ok'} ${n} - ${t.name.replace(/\\/g, '\\\\').replace(/#/g, '\\#')}`, '  ---', ...yaml.map((y) => `  ${y}`), '  ...']);
}
say([`1..${n}`]);
process.exit(failed ? 1 : 0);
