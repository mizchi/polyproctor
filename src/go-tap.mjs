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
// to (src/coverage.ts, go), and the files it opened that are files (go's test log, -test.testlogfile,
// as go test's cache reads it: its open lines, from the directory its chdir lines leave it in) to
// DIR/NNNN/reads.txt, a real path a line (not what it opens otherwise than through package os, nor
// a file that changed while it ran: go's log does not tell a read from a write, and that is one the
// test, or another running then, wrote). Up to N processes at a time (default 1). A test point per test as it
// ends: duration_ms, location, error (its first file.go:N: line, else the output); a skipped test's
// point says SKIP.
//
// The results are go test's (go test -json's): a test without a result line is skipped, as one that
// did not run, or did not finish (its binary ended in it, or in another test, first); and a package
// that fails without a failed test (TestMain's exit code, os.Exit in a test, a binary that does not
// build) is a failed point of its own, named after the package's import path, in the file of the test
// it ended in, else of TestMain, else its first. --grep that matches that name runs the file's tests.
// With --coverage a test that ends its binary, or a binary that fails after its test passed, makes the
// package run whole once more, without coverage, for go test's results; the tests that did not run
// there keep no profile.

import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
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

/**
 * the files a test opened that are files (its test log's open lines, from dir, its package's, and
 * where its chdir lines go), real, into covDir/reads.txt. go's log does not tell a read from a write,
 * so a file that changed at or after since (when the test's process started, by the file system's
 * clock: see writtenSince) is what a test wrote, not what it read: an output, not an input
 */
/**
 * now by the clock the file system stamps files with: the kernel's coarse clock, which lags
 * Date.now() by up to a clock tick (4-10ms). Against Date.now(), a file a test wrote in its first
 * milliseconds could look older than the test (§72: under the full test suite's load).
 */
function writtenSince(covDir) {
  const stamp = join(covDir, 'since');
  writeFileSync(stamp, '');
  return statSync(stamp).mtimeMs;
}
function keepReads(covDir, dir, since) {
  const log = join(covDir, 'testlog.txt');
  let text;
  try {
    text = readFileSync(log, 'utf8');
  } catch {
    return;
  }
  rmSync(log, { force: true });
  let at = dir;
  const out = new Set();
  for (const l of text.split('\n')) {
    const sp = l.indexOf(' ');
    if (sp < 0) continue;
    const what = l.slice(0, sp);
    const p = l.slice(sp + 1);
    if (what === 'chdir') at = resolve(at, p);
    else if (what === 'open')
      try {
        const f = realpathSync(resolve(at, p));
        const st = statSync(f);
        if (st.isFile() && !(st.mtimeMs >= since)) out.add(f);
      } catch {}
  }
  if (out.size) writeFileSync(join(covDir, 'reads.txt'), `${[...out].join('\n')}\n`);
}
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
/**
 * run, and when each line of its stdout came (ms since the epoch, at[i] for line i): a test's
 * `=== RUN` line is when it started, as go test -json stamps it (test2json reads the same lines)
 */
const runTimed = (cmd, args, cwd) =>
  new Promise((done) => {
    const out = [];
    const err = [];
    const at = [];
    const p = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout.on('data', (c) => {
      const now = Date.now();
      out.push(c);
      for (let i = c.indexOf(10); i >= 0; i = c.indexOf(10, i + 1)) at.push(now);
    });
    p.stderr.on('data', (c) => err.push(c));
    p.on('error', (e) => err.push(Buffer.from(`${e.message}\n`)));
    p.on('close', (code) => {
      const stdout = Buffer.concat(out).toString('utf8');
      // (as run gives it: 1 for a signal or a process that did not start)
      done({ status: typeof code === 'number' && code >= 0 ? code : 1, text: `${stdout}${Buffer.concat(err).toString('utf8')}`, stdout, at });
    });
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
    if (name === 'TestMain') {
      mains.set(file, i + 1);
      return;
    }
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

/** a file's TestMain, its line */
const mains = new Map();
/** the packages whose own point --grep selects: a point when they pass too */
const asked = new Set();
const tests = [];
for (const file of files) {
  const p = pkgOf.get(file);
  if (!p) {
    say([`# go test builds no ${file} (build constraints, testdata, another module)`]);
    continue;
  }
  // the package's own point selected (a retry of it): the file's tests
  const all = !re || re.test(p.path);
  if (re?.test(p.path)) asked.add(p.dir);
  for (const t of testsOf(file)) if (all || re.test(t.name)) tests.push({ ...t, dir: p.dir, pkg: p });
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
  const bins = mkdtempSync(join(process.env.PROCTOR_TMP ?? tmpdir(), 'proctor-go-'));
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
function point(t, status, ms, text, said, startedAt) {
  n++;
  if (status === 'failed') failed++;
  const yaml = [`duration_ms: ${ms.toFixed(3)}`, `location: ${JSON.stringify(`${t.file}:${t.line}:1`)}`];
  // when it started (ms since the epoch): its process's start where it ran alone, else when its
  // === RUN line came; proctor's TAP extension (src/results.ts)
  if (startedAt !== undefined) yaml.push(`started_at: ${startedAt}`);
  if (status === 'failed') {
    // the test's own file.go:N: line, else a panic, else a build error's file.go:N:M:, else the first line
    const lines = text.split('\n');
    const message = said ?? (lines.find((l) => /^\s+\S+\.go:\d+: /.test(l)) ?? lines.find((l) => l.startsWith('panic: ')) ?? lines.find((l) => /^\S+\.go:\d+:\d+: /.test(l)))?.trim() ?? (lines.find((l) => l.trim() && !l.startsWith('=== ') && !l.startsWith('# ')) || 'the test failed');
    yaml.push(`error: ${JSON.stringify(message)}`, 'stack: |-', ...text.split('\n').map((l) => `  ${l}`));
  }
  const why = status === 'skipped' ? (said ?? text.split('\n').find((l) => /^\s+\S+\.go:\d+: /.test(l))?.trim() ?? '') : '';
  say([`${status === 'failed' ? 'not ok' : 'ok'} ${n} - ${t.name.replace(/\\/g, '\\\\').replace(/#/g, '\\#')}${status === 'skipped' ? ` # SKIP${why ? ` ${why}` : ''}` : ''}`, '  ---', ...yaml.map((y) => `  ${y}`), '  ...']);
}

/**
 * The results of one run of a binary over some of a package's tests, as go test gives them: each
 * test's status, time and output, from its result line (--- PASS, FAIL, SKIP) and the lines while it
 * ran; a test without one is skipped (it did not run, or did not finish). The package's own failure
 * when no test's explains it (pkg), and whether the run ended as a test binary ends (clean: its last
 * PASS or FAIL, and a status that its tests explain).
 */
function results(mine, r) {
  const out = new Map(mine.map((t) => [t.name, []]));
  const result = new Map();
  const started = [];
  // when a test's first === RUN line came (runTimed), or for a parallel one the === CONT after its
  // === PAUSE: go's time for it starts there (a later CONT only says its output goes on)
  const startedAt = new Map();
  const paused = new Set();
  let current;
  let ended = false;
  const lines = r.text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const m = /^(=== (RUN|CONT|PAUSE|NAME)|--- (PASS|FAIL|SKIP):)\s+([^\s/]+)\S*(?:\s+\((\d+(?:\.\d+)?)s\))?/.exec(l);
    if (m) {
      current = m[4];
      const top = !l.includes('/', l.indexOf(m[4]));
      if (m[3] && top) result.set(m[4], { status: m[3] === 'FAIL' ? 'failed' : m[3] === 'SKIP' ? 'skipped' : 'passed', ms: Number(m[5] ?? 0) * 1000 });
      if ((m[2] === 'RUN' || m[2] === 'CONT') && top) started.push(m[4]);
      if (m[2] === 'RUN' && top && r.at?.[i] && !startedAt.has(m[4])) startedAt.set(m[4], r.at[i]);
      if (m[2] === 'PAUSE' && top) paused.add(m[4]);
      if (m[2] === 'CONT' && top && paused.delete(m[4]) && r.at?.[i]) startedAt.set(m[4], r.at[i]);
    }
    // testing.M.Run's last line: it returned
    if (l === 'PASS' || l === 'FAIL') ended = true;
    if (current && out.has(current)) out.get(current).push(l);
  }
  const tail = r.text.split('\n').slice(-40).join('\n');
  const anyFailed = mine.some((t) => result.get(t.name)?.status === 'failed');
  const unfinished = started.filter((n) => !result.has(n));
  const points = mine.map((t) => {
    const x = result.get(t.name);
    const text = out.get(t.name).join('\n');
    if (x) return { t, ...x, text, ...(startedAt.has(t.name) ? { startedAt: startedAt.get(t.name) } : {}) };
    const why = r.status === 0 ? '' : `: the test binary exited with status ${r.status}`;
    const said = `${unfinished.includes(t.name) ? 'the test did not finish' : 'the test did not run'}${why}`;
    return { t, status: 'skipped', ms: 0, message: said, text: text || said };
  });
  const clean = ended && (r.status === 0 || (r.status === 1 && anyFailed));
  if (r.status === 0 || anyFailed) return { points, clean };
  const culprit = unfinished.at(-1);
  const message = `the test binary exited with status ${r.status} ${culprit ? `during ${culprit}` : started.length ? 'after its tests ran' : 'before its tests ran'}`;
  return { points, clean, pkg: { message, text: `${message}\n${tail}`, culprit } };
}

/** a package's failure that no test's explains: a point named after it, in the file of the test it ended in, else TestMain's, else the first */
function pkgPoint(mine, f) {
  const at = mine.find((t) => t.name === f?.culprit) ?? mine.find((t) => mains.has(t.file)) ?? mine[0];
  const where = { file: at.file, line: f?.culprit ? at.line : (mains.get(at.file) ?? 1), name: at.pkg.path };
  if (f) point(where, 'failed', 0, f.text, f.message);
  else if (asked.has(at.dir)) point(where, 'passed', 0, '');
}

/** a package whose binary did not build: go test runs none of its tests, and fails the package with the error */
function unbuiltPackage(mine, error) {
  for (const t of mine) point(t, 'skipped', 0, '', 'the test did not run: the package did not build');
  pkgPoint(mine, { message: error.split('\n').find((l) => /^\S+\.go:\d+:\d+: /.test(l))?.trim() ?? error.split('\n')[0], text: error });
}

/** a package's tests in one process, as go test runs them */
async function whole(d, mine) {
  const r = await runTimed(built.get(d).bin, ['-test.run', `^(${mine.map((t) => t.name).join('|')})$`, '-test.count=1', '-test.v', ...asGoTest], d || '.');
  return results(mine, r);
}

const byDir = new Map(dirs.map((d) => [d, tests.filter((t) => t.dir === d)]));
if (a.coverage) {
  // a test alone in its process, its profile apart; a package's points once its tests are done
  const numbered = tests.map((t, i) => ({ ...t, covDir: join(a.coverage, String(i + 1).padStart(4, '0')) }));
  const left = new Map([...byDir].map(([d, mine]) => [d, mine.length]));
  const solo = new Map();
  const done = async (d) => {
    const mine = numbered.filter((t) => t.dir === d);
    const xs = mine.map((t) => solo.get(t));
    if (xs.every((x) => x.clean)) {
      for (const x of xs) point(x.t, x.status, x.wall, x.text, x.message, x.since);
      if (xs.every((x) => x.status !== 'failed')) pkgPoint(mine);
      return;
    }
    // a test ended its binary, or the binary failed after its test passed: what go test gives is the
    // package's run whole, and a test that did not run there has no profile
    const w = await whole(d, mine);
    for (const x of w.points) {
      if (x.status === 'skipped' && /^the test did not (run|finish)/.test(x.message ?? '')) rmSync(x.t.covDir, { recursive: true, force: true });
      point(x.t, x.status, x.ms, x.text, x.message, x.startedAt);
    }
    if (!w.points.some((x) => x.status === 'failed')) pkgPoint(mine, w.pkg);
  };
  for (const [d, mine] of byDir) if (!built.get(d).bin) unbuiltPackage(mine, built.get(d).error);
  await pool(numbered.filter((t) => built.get(t.dir).bin), async (t) => {
    mkdirSync(t.covDir, { recursive: true });
    const t0 = performance.now();
    const since = Date.now();
    const stamp = writtenSince(t.covDir);
    // the binary runs in its package's directory, as go test runs it
    const r = await run(built.get(t.dir).bin, ['-test.run', `^${t.name}$`, '-test.count=1', '-test.v', ...asGoTest, `-test.coverprofile=${join(t.covDir, 'cover.out')}`, `-test.testlogfile=${join(t.covDir, 'testlog.txt')}`], t.dir || '.');
    const wall = performance.now() - t0;
    if (existsSync(join(t.covDir, 'cover.out'))) writeFileSync(join(t.covDir, 'test.json'), JSON.stringify({ file: t.file, name: [t.name] }));
    keepReads(t.covDir, resolve(t.dir || '.'), stamp);
    rmSync(join(t.covDir, 'since'), { force: true });
    const { points, clean } = results([t], r);
    solo.set(t, { ...points[0], t, wall, clean, since });
    left.set(t.dir, left.get(t.dir) - 1);
    if (!left.get(t.dir)) await done(t.dir);
  });
} else {
  // a package's tests in one process: each test's result line, its output the lines while it ran
  await pool(dirs, async (d) => {
    const mine = byDir.get(d);
    if (!built.get(d).bin) return unbuiltPackage(mine, built.get(d).error);
    const w = await whole(d, mine);
    for (const x of w.points) point(x.t, x.status, x.ms, x.text, x.message, x.startedAt);
    if (!w.points.some((x) => x.status === 'failed')) pkgPoint(mine, w.pkg);
  });
}
say([`1..${n}`]);
for (const d of temps) rmSync(d, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
