#!/usr/bin/env node
// TAP 14 for go test, a test at a time, for the command adapter (pts.flaky.json):
//
//   node src/go-tap.mjs [--grep RE] [--coverage DIR] [FILE_test.go...]
//
// Run in a module's root. A unit is a test file: its package's test binary is built once (go test
// -c, with -cover under --coverage), and each of the file's Test functions whose name the regex
// matches (pts's {grep}) runs alone in it (-test.run '^Name$'), with its first failure line as the
// error. A test point per test as it ends: duration_ms, location, error. With --coverage, each test
// writes its profile (-test.coverprofile) to DIR/NNNN/cover.out beside DIR/NNNN/test.json, the test
// it belongs to (src/coverage.ts, go).

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: a, positionals } = parseArgs({ allowPositionals: true, options: { grep: { type: 'string' }, coverage: { type: 'string' } } });
const say = (lines) => process.stdout.write(`${lines.join('\n')}\n`);
const go = process.env.PTS_GO ?? 'go';

const files = positionals.length ? positionals : spawnSync('sh', ['-c', 'git ls-files "*_test.go" 2>/dev/null || find . -name "*_test.go"'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
const re = a.grep ? new RegExp(a.grep) : undefined;
const tests = [];
for (const file of files) {
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((l, i) => {
    const m = /^func\s+(Test\w*)\s*\(\s*\w+\s+\*testing\.T\s*\)/.exec(l);
    if (m && (!re || re.test(m[1]))) tests.push({ file: file.replace(/^\.\//, ''), line: i + 1, name: m[1] });
  });
}

const bins = mkdtempSync(join(tmpdir(), 'pts-go-'));
const built = new Map();
// a package's test binary, by its directory
const binOf = (dir) => {
  if (!built.has(dir)) {
    const out = join(bins, `${built.size}.test`);
    const r = spawnSync(go, ['test', '-c', '-o', out, ...(a.coverage ? ['-cover', '-covermode=count', '-coverpkg=./...'] : []), `./${dir}`], { encoding: 'utf8' });
    built.set(dir, r.status === 0 ? { bin: out } : { error: `${r.stdout}${r.stderr}`.trim() || `go test -c exited with ${r.status}` });
  }
  return built.get(dir);
};

say(['TAP version 14']);
let n = 0;
let failed = 0;
for (const t of tests) {
  const dir = dirname(t.file) === '.' ? '' : dirname(t.file);
  const b = binOf(dir);
  n++;
  const covDir = a.coverage ? join(a.coverage, String(n).padStart(4, '0')) : undefined;
  if (covDir) mkdirSync(covDir, { recursive: true });
  const t0 = performance.now();
  // the binary runs in its package's directory, as go test runs it
  const r = b.bin ? spawnSync(b.bin, ['-test.run', `^${t.name}$`, '-test.count=1', '-test.v', ...(covDir ? [`-test.coverprofile=${join(covDir, 'cover.out')}`] : [])], { cwd: dir || '.', encoding: 'utf8' }) : undefined;
  const ms = performance.now() - t0;
  if (covDir && existsSync(join(covDir, 'cover.out'))) writeFileSync(join(covDir, 'test.json'), JSON.stringify({ file: t.file, name: [t.name] }));
  const ok = r?.status === 0;
  if (!ok) failed++;
  const text = r ? `${r.stdout}${r.stderr}` : b.error;
  // the line after --- FAIL: its message (file.go:12: ...)
  const ls = text.split('\n');
  const at = ls.findIndex((l) => l.startsWith(`--- FAIL: ${t.name}`));
  const message = (at >= 0 ? ls.slice(at + 1).find((l) => l.trim()) : undefined)?.trim() ?? (text.trim() || `the test binary exited with ${r?.status}`);
  const yaml = [`duration_ms: ${ms.toFixed(3)}`, `location: ${JSON.stringify(`${t.file}:${t.line}:1`)}`];
  if (!ok) yaml.push(`error: ${JSON.stringify(message)}`, 'stack: |-', ...text.split('\n').map((l) => `  ${l}`));
  say([`${ok ? 'ok' : 'not ok'} ${n} - ${t.name}`, '  ---', ...yaml.map((y) => `  ${y}`), '  ...']);
}
say([`1..${n}`]);
rmSync(bins, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
