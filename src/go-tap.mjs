#!/usr/bin/env node
// TAP 14 for go test, for the command adapter (proctor.flaky.json, proctor.realworld.json):
//
//   node src/go-tap.mjs [--grep RE] [--coverage DIR] [--concurrency N] [FILE_test.go...]
//
// Run in a module's root. A unit is a test file: the Test functions it declares whose name the regex
// matches (proctor's {grep}). The packages' test binaries are built by one go test -c (with -cover
// under --coverage), which builds them in parallel. Without --coverage each package's binary runs
// its tests in one process (-test.run '^(A|B)$' -test.v), its result lines read back per test, as
// go test runs them; with --coverage each test runs alone (-test.run '^Name$') and writes its
// profile (-test.coverprofile) to DIR/NNNN/cover.out beside DIR/NNNN/test.json, the test it belongs
// to (src/coverage.ts, go). Up to N processes at a time (default 1). A test point per test as it
// ends: duration_ms, location, error (its first file.go:N: line, else the output).

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: a, positionals } = parseArgs({ allowPositionals: true, options: { grep: { type: 'string' }, coverage: { type: 'string' }, concurrency: { type: 'string' } } });
const say = (lines) => process.stdout.write(`${lines.join('\n')}\n`);
const go = process.env.PROCTOR_GO ?? 'go';
const N = Math.max(1, Number(a.concurrency) || 1);
/** a process's status and output (stdout and stderr in one) */
const run = (cmd, args, cwd) =>
  new Promise((done) => {
    const p = execFile(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 256 << 20 }, (err, stdout, stderr) => done({ status: err ? (typeof err.code === 'number' ? err.code : 1) : 0, text: `${stdout}${stderr}` }));
    p.stdin?.end();
  });
/** fs, as many at a time as N */
async function pool(jobs, f) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(N, jobs.length) }, async () => {
    while (next < jobs.length) await f(jobs[next++]);
  }));
}

const files = positionals.length ? positionals : (await run('sh', ['-c', 'git ls-files "*_test.go" 2>/dev/null || find . -name "*_test.go"'], '.')).text.split('\n').filter(Boolean);
const re = a.grep ? new RegExp(a.grep) : undefined;
const tests = [];
for (const file of files) {
  readFileSync(file, 'utf8').split('\n').forEach((l, i) => {
    const m = /^func\s+(Test\w*)\s*\(\s*\w+\s+\*testing\.T\s*\)/.exec(l);
    if (m && (!re || re.test(m[1]))) tests.push({ file: file.replace(/^\.\//, ''), line: i + 1, name: m[1], dir: dirname(file.replace(/^\.\//, '')) === '.' ? '' : dirname(file.replace(/^\.\//, '')) });
  });
}

// the packages' test binaries, by directory: one go test -c for all when their names do not collide
// (it names each <last element of the path>.test), else one per package
const bins = mkdtempSync(join(tmpdir(), 'proctor-go-'));
const dirs = [...new Set(tests.map((t) => t.dir))];
const built = new Map();
const cover = a.coverage ? ['-cover', '-covermode=count', '-coverpkg=./...'] : [];
const nameOf = (dir) => basename(dir || process.cwd());
if (dirs.length > 1 && new Set(dirs.map(nameOf)).size === dirs.length) {
  const r = await run(go, ['test', '-c', '-o', `${bins}/`, ...cover, ...dirs.map((d) => `./${d}`)], '.');
  for (const d of dirs) {
    const bin = join(bins, `${nameOf(d)}.test`);
    built.set(d, existsSync(bin) ? { bin } : { error: r.text.trim() || `go test -c exited with ${r.status}` });
  }
}
await pool(dirs.filter((d) => !built.has(d)), async (d) => {
  const out = join(bins, `${built.size}-${nameOf(d)}.test`);
  const r = await run(go, ['test', '-c', '-o', out, ...cover, `./${d}`], '.');
  built.set(d, r.status === 0 && existsSync(out) ? { bin: out } : { error: r.text.trim() || `go test -c exited with ${r.status}` });
});

say(['TAP version 14']);
let n = 0;
let failed = 0;
/** a test's point */
function point(t, ok, ms, text) {
  n++;
  if (!ok) failed++;
  const yaml = [`duration_ms: ${ms.toFixed(3)}`, `location: ${JSON.stringify(`${t.file}:${t.line}:1`)}`];
  if (!ok) {
    const message = text.split('\n').find((l) => /^\s+\S+\.go:\d+: /.test(l))?.trim() ?? (text.trim().split('\n').find((l) => l.trim() && !l.startsWith('=== ')) || 'the test failed');
    yaml.push(`error: ${JSON.stringify(message)}`, 'stack: |-', ...text.split('\n').map((l) => `  ${l}`));
  }
  say([`${ok ? 'ok' : 'not ok'} ${n} - ${t.name}`, '  ---', ...yaml.map((y) => `  ${y}`), '  ...']);
}

if (a.coverage) {
  // a test alone in its process, its profile apart
  const numbered = tests.map((t, i) => ({ ...t, covDir: join(a.coverage, String(i + 1).padStart(4, '0')) }));
  await pool(numbered, async (t) => {
    const b = built.get(t.dir);
    mkdirSync(t.covDir, { recursive: true });
    const t0 = performance.now();
    // the binary runs in its package's directory, as go test runs it
    const r = b.bin ? await run(b.bin, ['-test.run', `^${t.name}$`, '-test.count=1', '-test.v', `-test.coverprofile=${join(t.covDir, 'cover.out')}`], t.dir || '.') : { status: 1, text: b.error };
    const ms = performance.now() - t0;
    if (existsSync(join(t.covDir, 'cover.out'))) writeFileSync(join(t.covDir, 'test.json'), JSON.stringify({ file: t.file, name: [t.name] }));
    point(t, r.status === 0, ms, r.text);
  });
} else {
  // a package's tests in one process: each test's result line, its output the lines while it ran
  await pool(dirs, async (d) => {
    const mine = tests.filter((t) => t.dir === d);
    const b = built.get(d);
    if (!b.bin) {
      for (const t of mine) point(t, false, 0, b.error);
      return;
    }
    const r = await run(b.bin, ['-test.run', `^(${mine.map((t) => t.name).join('|')})$`, '-test.count=1', '-test.v'], d || '.');
    const out = new Map(mine.map((t) => [t.name, []]));
    const result = new Map();
    let current;
    for (const l of r.text.split('\n')) {
      const m = /^(=== (?:RUN|CONT|PAUSE|NAME)|--- (PASS|FAIL|SKIP):)\s+([^\s/]+)\S*(?:\s+\((\d+(?:\.\d+)?)s\))?/.exec(l);
      if (m) {
        current = m[3];
        if (m[2] && !l.includes('/', l.indexOf(m[3]))) result.set(m[3], { ok: m[2] !== 'FAIL', ms: Number(m[4] ?? 0) * 1000 });
      }
      if (current && out.has(current)) out.get(current).push(l);
    }
    for (const t of mine) {
      const x = result.get(t.name);
      // no result line: the binary stopped before it (a panic in another test, a timeout)
      if (x) point(t, x.ok, x.ms, out.get(t.name).join('\n'));
      else point(t, false, 0, `${out.get(t.name).join('\n')}\n${r.text.split('\n').slice(-40).join('\n')}`.trim() || `the test binary exited with ${r.status}`);
    }
  });
}
say([`1..${n}`]);
rmSync(bins, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
