#!/usr/bin/env node
// TAP 14 for go test, for the command adapter (proctor.flaky.json, proctor.realworld.json):
//
//   node src/go-tap.mjs --list [--pkg P]... [--go-flag F]...
//   node src/go-tap.mjs [--grep RE] [--coverage DIR] [--concurrency N] [--pkg P]... [--go-flag F]... [--test-flag F]... [FILE_test.go...]
//
// Run in a module's root. It runs what go test runs for the packages (--pkg, default ./...): the
// test files are those go list gives (build constraints and tags, GOOS and GOARCH suffixes; not
// testdata, nor directories that start with _ or ., nor another module's), and their tests are the
// Test and Fuzz functions (a fuzz test's seed corpus, as go test runs it without -fuzz) and the
// examples with an output comment, named as go test names them (TestX, not Testx). --list prints
// those files, one per line: a unit is a test file, and a FILE the packages do not build has no test.
// Of a unit's tests, those whose name the regex matches (proctor's {grep}).
//
// --go-flag goes to go list and go test -c (-tags=integration, -race), as GOFLAGS does; --test-flag
// to the test binary, as go test takes it (-short, -timeout=5m, -parallel=4). The binary runs as go
// test runs it: in its package's directory, with -test.paniconexit0 and -test.timeout=10m0s unless
// a --test-flag says another.
//
// The packages' test binaries are built by one go test -c (with -cover under --coverage), which
// builds them in parallel; go test -c runs go vet as go test does. Without --coverage each
// package's binary runs its tests in one process (-test.run '^(A|B)$' -test.v), its result lines
// read back per test; with --coverage each test runs alone (-test.run '^Name$') and writes its
// profile (-test.coverprofile) to DIR/NNNN/cover.out beside DIR/NNNN/test.json, the test it belongs
// to (src/coverage.ts, go). Up to N processes at a time (default 1). A test point per test as it
// ends: duration_ms, location, error (its first file.go:N: line, else the output); a skipped test's
// point says SKIP. A binary that exits with an error after its tests passed (TestMain's exit code, a
// panic after the test) fails them, as go test fails the package.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';

const { values: a, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    list: { type: 'boolean' },
    grep: { type: 'string' },
    coverage: { type: 'string' },
    concurrency: { type: 'string' },
    pkg: { type: 'string', multiple: true },
    'go-flag': { type: 'string', multiple: true },
    'test-flag': { type: 'string', multiple: true },
  },
});
const say = (lines) => process.stdout.write(`${lines.join('\n')}\n`);
const go = process.env.PROCTOR_GO ?? 'go';
const N = Math.max(1, Number(a.concurrency) || 1);
const goFlags = a['go-flag'] ?? [];
// go test's spelling (-short, -timeout=5m) to the binary's (-test.short, -test.timeout=5m)
const testFlags = (a['test-flag'] ?? []).map((f) => f.replace(/^--?(?!test\.)/, '-test.'));
const given = (n) => testFlags.some((f) => f === `-test.${n}` || f.startsWith(`-test.${n}=`));
const asGoTest = [...(given('paniconexit0') ? [] : ['-test.paniconexit0']), ...(given('timeout') ? [] : ['-test.timeout=10m0s']), ...testFlags];
/** a process's status and output (stdout and stderr in one) */
const run = (cmd, args, cwd) =>
  new Promise((done) => {
    const p = execFile(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 256 << 20 }, (err, stdout, stderr) => done({ status: err ? (typeof err.code === 'number' ? err.code : 1) : 0, text: `${stdout}${stderr}`, stdout }));
    p.stdin?.end();
  });
/** fs, as many at a time as N */
async function pool(jobs, f) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(N, jobs.length) }, async () => {
    while (next < jobs.length) await f(jobs[next++]);
  }));
}
const slash = (p) => p.split(sep).join('/');

// ---- the packages and their test files, as go test builds them ----------------------------------

// go list takes the build flags, not go test's own (-vet, -cover)
const listFlags = goFlags.filter((f) => !/^--?(vet|cover|covermode|coverpkg|coverprofile|c|o|json|exec)(=|$)/.test(f));
/** the binaries' directories, removed at the end */
const temps = [];
const listing = run(go, ['list', '-e', ...listFlags, '-json=Dir,ImportPath,TestGoFiles,XTestGoFiles', ...(a.pkg?.length ? a.pkg : ['./...'])], '.');
// the given files' packages build while go list runs (a package is a directory)
const fileArgs = positionals.map((f) => slash(f).replace(/^\.\//, ''));
const building = !a.list && fileArgs.length ? build([...new Set(fileArgs.map((f) => slash(dirname(f)).replace(/^\.$/, '')))]) : undefined;
const listed = await listing;
/** a package's directory from here ('' for this one), import path and test files from here */
const pkgs = [];
// go list -json prints one object after another, each from a { to a } at the line's start
for (const chunk of listed.stdout.split(/\n(?=\{)/)) {
  if (!chunk.trim()) continue;
  const p = JSON.parse(chunk);
  const dir = slash(relative(process.cwd(), p.Dir ?? ''));
  if (dir.startsWith('..')) continue;
  const files = [...(p.TestGoFiles ?? []), ...(p.XTestGoFiles ?? [])].map((f) => (dir ? `${dir}/${f}` : f)).sort();
  if (files.length) pkgs.push({ dir, path: p.ImportPath, files });
}
if (!pkgs.length && listed.status !== 0) {
  process.stderr.write(listed.text);
  process.exit(listed.status);
}

if (a.list) {
  say(pkgs.flatMap((p) => p.files).sort());
  process.exit(0);
}

const pkgOf = new Map(pkgs.flatMap((p) => p.files.map((f) => [f, p])));
const files = fileArgs.length ? fileArgs : [...pkgOf.keys()].sort();
const re = a.grep ? new RegExp(a.grep) : undefined;

/** go test's name rule: the prefix alone, or followed by a character that is not lower case */
const named = (name, prefix) => name.startsWith(prefix) && (name.length === prefix.length || !/\p{Ll}/u.test(name[prefix.length]));
/**
 * The tests a test file declares, as go test collects them: functions without a receiver named
 * Test… and Fuzz…, and Example… whose last comment is an output comment ("Output:", "Unordered
 * output:"); go test compiles the others and runs nothing of them.
 */
function testsOf(file) {
  const lines = readFileSync(file, 'utf8').split('\n');
  const out = [];
  lines.forEach((l, i) => {
    const m = /^func\s+((?:Test|Fuzz|Example)\w*)\s*[([]/.exec(l);
    if (!m) return;
    const name = m[1];
    if (name === 'TestMain') return;
    if (named(name, 'Example')) {
      // the body, to the } that closes it (gofmt puts it at the line's start), and its last comment
      let end = i;
      while (end + 1 < lines.length && !lines[end].startsWith('}')) end++;
      const body = lines.slice(i + 1, end);
      let last = -1;
      body.forEach((b, j) => {
        if (/^\s*\/\//.test(b)) last = j;
      });
      let first = last;
      while (first > 0 && /^\s*\/\//.test(body[first - 1])) first--;
      if (last < 0 || !/^\s*\/\/\s*(unordered\s+)?output:/i.test(body[first])) return;
    } else if (!named(name, 'Test') && !named(name, 'Fuzz')) return;
    out.push({ file, line: i + 1, name });
  });
  return out;
}

const tests = [];
for (const file of files) {
  const p = pkgOf.get(file);
  if (!p) {
    say([`# go test builds no ${file} (build constraints, testdata, another module)`]);
    continue;
  }
  for (const t of testsOf(file)) if (!re || re.test(t.name)) tests.push({ ...t, dir: p.dir });
}

// ---- the binaries -------------------------------------------------------------------------------

const dirs = [...new Set(tests.map((t) => t.dir))];
const built = await (building ?? build(dirs));
// a package go list names from another directory than its files' (none that we know of)
const unbuilt = dirs.filter((d) => !built.has(d));
if (unbuilt.length) for (const [d, b] of await build(unbuilt)) built.set(d, b);

/**
 * The test binaries of the packages in dirs, by directory: one go test -c for all when their names do
 * not collide (it names each <last element of the path>.test), else one per package; a package that
 * does not build, its error.
 */
async function build(dirs) {
  const bins = mkdtempSync(join(tmpdir(), 'proctor-go-'));
  temps.push(bins);
  const built = new Map();
  const cover = a.coverage ? ['-cover', '-covermode=count', '-coverpkg=./...'] : [];
  const nameOf = (dir) => basename(dir || process.cwd());
  if (dirs.length > 1 && new Set(dirs.map(nameOf)).size === dirs.length) {
    await run(go, ['test', '-c', ...goFlags, '-o', `${bins}/`, ...cover, ...dirs.map((d) => `./${d}`)], '.');
    // the packages that did not build are built again one by one below, for their own errors
    for (const d of dirs) if (existsSync(join(bins, `${nameOf(d)}.test`))) built.set(d, { bin: join(bins, `${nameOf(d)}.test`) });
  }
  // each its own name: two packages built at once must not write one file
  await pool(dirs.filter((d) => !built.has(d)), async (d) => {
    const out = join(bins, `${dirs.indexOf(d)}-${nameOf(d)}.test`);
    const r = await run(go, ['test', '-c', ...goFlags, '-o', out, ...cover, `./${d}`], '.');
    built.set(d, r.status === 0 && existsSync(out) ? { bin: out } : { error: r.text.trim() || `go test -c exited with ${r.status}` });
  });
  return built;
}

// ---- the tests ----------------------------------------------------------------------------------

say(['TAP version 14']);
let n = 0;
let failed = 0;
/** a test's point: ok, failed or skipped; the message, else one from the text */
function point(t, status, ms, text, said) {
  n++;
  if (status === 'failed') failed++;
  const yaml = [`duration_ms: ${ms.toFixed(3)}`, `location: ${JSON.stringify(`${t.file}:${t.line}:1`)}`];
  if (status === 'failed') {
    // the test's own file.go:N: line, else a panic, else a build error's file.go:N:M:, else the first line
    const lines = text.split('\n');
    const message = said ?? (lines.find((l) => /^\s+\S+\.go:\d+: /.test(l)) ?? lines.find((l) => l.startsWith('panic: ')) ?? lines.find((l) => /^\S+\.go:\d+:\d+: /.test(l)))?.trim() ?? (lines.find((l) => l.trim() && !l.startsWith('=== ') && !l.startsWith('# ')) || 'the test failed');
    yaml.push(`error: ${JSON.stringify(message)}`, 'stack: |-', ...text.split('\n').map((l) => `  ${l}`));
  }
  const why = status === 'skipped' ? (text.split('\n').find((l) => /^\s+\S+\.go:\d+: /.test(l))?.trim() ?? '') : '';
  say([`${status === 'failed' ? 'not ok' : 'ok'} ${n} - ${t.name}${status === 'skipped' ? ` # SKIP${why ? ` ${why}` : ''}` : ''}`, '  ---', ...yaml.map((y) => `  ${y}`), '  ...']);
}

/**
 * The results of one run of a binary over some of a package's tests: each test's status, time and
 * output, from its result line (--- PASS, FAIL, SKIP) and the lines while it ran.
 */
function results(mine, r) {
  const out = new Map(mine.map((t) => [t.name, []]));
  const result = new Map();
  let current;
  for (const l of r.text.split('\n')) {
    const m = /^(=== (?:RUN|CONT|PAUSE|NAME)|--- (PASS|FAIL|SKIP):)\s+([^\s/]+)\S*(?:\s+\((\d+(?:\.\d+)?)s\))?/.exec(l);
    if (m) {
      current = m[3];
      if (m[2] && !l.includes('/', l.indexOf(m[3]))) result.set(m[3], { status: m[2] === 'FAIL' ? 'failed' : m[2] === 'SKIP' ? 'skipped' : 'passed', ms: Number(m[4] ?? 0) * 1000 });
    }
    if (current && out.has(current)) out.get(current).push(l);
  }
  const tail = r.text.split('\n').slice(-40).join('\n');
  // every test passed or skipped, and the binary failed all the same: go test fails the package
  const after = r.status !== 0 && mine.every((t) => result.get(t.name) && result.get(t.name).status !== 'failed');
  return mine.map((t) => {
    const x = result.get(t.name);
    const text = out.get(t.name).join('\n');
    if (after) {
      const message = `the test binary exited with status ${r.status} after its tests passed`;
      return { t, status: 'failed', ms: x.ms, message, text: `${message}\n${tail}` };
    }
    if (x) return { t, ...x, text };
    // no result line: the binary stopped before it (a panic in another test, a timeout), or ran
    // nothing of it and passed (a TestMain that does not call m.Run), as go test passes the package
    if (r.status === 0) return { t, status: 'skipped', ms: 0, text: `the test did not run` };
    const message = `the test did not run: the test binary exited with status ${r.status}`;
    return { t, status: 'failed', ms: 0, ...(text ? {} : { message }), text: `${text || message}\n${tail}` };
  });
}

if (a.coverage) {
  // a test alone in its process, its profile apart
  const numbered = tests.map((t, i) => ({ ...t, covDir: join(a.coverage, String(i + 1).padStart(4, '0')) }));
  await pool(numbered, async (t) => {
    const b = built.get(t.dir);
    mkdirSync(t.covDir, { recursive: true });
    const t0 = performance.now();
    // the binary runs in its package's directory, as go test runs it
    const r = b.bin ? await run(b.bin, ['-test.run', `^${t.name}$`, '-test.count=1', '-test.v', ...asGoTest, `-test.coverprofile=${join(t.covDir, 'cover.out')}`], t.dir || '.') : { status: 1, text: b.error };
    const ms = performance.now() - t0;
    if (existsSync(join(t.covDir, 'cover.out'))) writeFileSync(join(t.covDir, 'test.json'), JSON.stringify({ file: t.file, name: [t.name] }));
    const [x] = b.bin ? results([t], r) : [{ status: 'failed', text: b.error }];
    point(t, x.status, ms, x.text, x.message);
  });
} else {
  // a package's tests in one process: each test's result line, its output the lines while it ran
  await pool(dirs, async (d) => {
    const mine = tests.filter((t) => t.dir === d);
    const b = built.get(d);
    if (!b.bin) {
      for (const t of mine) point(t, 'failed', 0, b.error);
      return;
    }
    const r = await run(b.bin, ['-test.run', `^(${mine.map((t) => t.name).join('|')})$`, '-test.count=1', '-test.v', ...asGoTest], d || '.');
    for (const x of results(mine, r)) point(x.t, x.status, x.ms, x.text, x.message);
  });
}
say([`1..${n}`]);
for (const d of temps) rmSync(d, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
