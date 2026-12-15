#!/usr/bin/env node
// cargo test for the cargo adapter, run as cargo runs it:
//
//   node src/cargo-each.mjs [--threads K] [--each] [--coverage DIR] [--only NAME]... [--] UNIT...
//
// Run in a package's root or a workspace's. A unit is a target's source from here (src/lib.rs,
// src/bin/x.rs, tests/x.rs, crates/a/src/lib.rs); cargo metadata says its package and target. For
// each package of the units, cargo test --no-fail-fast runs their targets (-p, --lib, --bin, --test),
// and cargo test --doc a library's doc tests, as cargo test runs them. Each test binary runs through
// cargo's target runner (--config target.'cfg(all())'.runner, src/cargo-run.sh), so that it runs
// where cargo runs it (its package's directory) with what cargo gives it (CARGO_MANIFEST_DIR,
// CARGO_PKG_*, CARGO_BIN_EXE_*).
//
// Whole, the runner runs the binary with libtest's --test-threads=K and the selected tests (--only,
// libtest's --exact). With --each, it only records the binary, its arguments, directory and
// environment, and this script runs each test alone in a process of its own, there and with those, K
// at a time over all the binaries; with --coverage each test's process writes its LLVM profile to
// DIR/NNNN beside DIR/NNNN/test.json, the test it belongs to (src/coverage.ts, readLlvm): coverage per
// test, at the cost of a process per test. A binary without libtest (harness = false) runs as it is,
// and its exit status is a test named after its target.
//
// What it prints is cargo test's stream (src/results.ts, libtest), cargo's Running lines naming the
// unit (the target's source from here, where cargo names it from its package), and a library's doc
// tests under a Running line of the library.

import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const say = (s) => process.stdout.write(s);
/** a doc test's name (rustdoc's: its file, the item, its line) */
const DOC_TEST = /^\S+\.rs - .* \(line \d+\)$/;
const NO_TESTS = '\nrunning 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\n';
const RUN_SH = fileURLToPath(new URL('cargo-run.sh', import.meta.url));

if (process.argv[2] === '--runner') await runner(process.argv[3], process.argv.slice(4));
else await main();

async function main() {
  const { values: a, positionals: units } = parseArgs({ allowPositionals: true, options: { threads: { type: 'string', default: '1' }, each: { type: 'boolean' }, coverage: { type: 'string' }, only: { type: 'string', multiple: true } } });
  const cwd = process.cwd();
  const threads = Math.max(1, Number(a.threads) || 1);
  const only = a.only?.length ? a.only : undefined;
  const meta = JSON.parse(spawnSync('cargo', ['metadata', '--no-deps', '--format-version', '1'], { cwd, encoding: 'utf8', maxBuffer: 64 << 20 }).stdout);
  /** a unit's package and target */
  const targets = new Map();
  for (const p of meta.packages) for (const t of p.targets) targets.set(relative(cwd, t.src_path), { pkg: p, t });
  const byPkg = new Map();
  for (const u of units) {
    const x = targets.get(u);
    if (!x) {
      say(`error: no target of a package here has ${u} as its source\n`);
      process.exit(101);
    }
    byPkg.set(x.pkg.id, [...(byPkg.get(x.pkg.id) ?? []), x]);
  }
  const work = mkdtempSync(join(tmpdir(), 'proctor-cargo-'));
  // the build's own profiles (a build script's, a proc macro's, a binary's --list) where no test's are
  // (readLlvm reads the directories with a test.json, and the top one only for the binaries' own)
  const env = { ...process.env, ...(a.each && a.coverage ? { LLVM_PROFILE_FILE: join(a.coverage, 'build', '%m-%p.profraw') } : {}), PROCTOR_CARGO_NODE: process.execPath };
  const runnerConfig = `target.'cfg(all())'.runner=${JSON.stringify(['sh', RUN_SH])}`;
  let failed = false;
  let k = 0;
  /** with --each: the binaries cargo would run, and the doc tests after them */
  const bins = [];
  const docs = [];
  for (const [, mine] of byPkg) {
    const pkg = mine[0].pkg;
    const flags = ['-p', `${pkg.name}@${pkg.version}`, ...mine.flatMap(({ t }) => (t.kind.includes('test') ? ['--test', t.name] : t.kind.includes('bin') ? ['--bin', t.name] : ['--lib']))];
    const docNames = only?.filter((n) => DOC_TEST.test(n));
    const testNames = only?.filter((n) => !DOC_TEST.test(n));
    const pkgDir = dirname(pkg.manifest_path);
    // a binary's target by its file's name (its crate's name, then - and the hash): a test's name when no libtest runs it
    const named = {};
    for (const t of pkg.targets) if (t.kind.some((x) => x === 'test' || x === 'bin' || x === 'lib')) (named[t.name.replaceAll('-', '_')] ??= []).push({ name: t.name, kind: t.kind });
    const lib = mine.find(({ t }) => t.kind.includes('lib') && t.doctest);
    const libSrc = lib && relative(cwd, lib.t.src_path);
    let unbuilt = false;
    if (!testNames || testNames.length) {
      const mapFile = join(work, `${k++}-${pkg.name}.json`);
      writeFileSync(mapFile, JSON.stringify({ named, cwd, ...(testNames ? { only: testNames } : {}) }));
      const runEnv = { ...env, PROCTOR_CARGO_EACH: mapFile, PROCTOR_CARGO_THREADS: String(threads), ...(testNames ? { PROCTOR_CARGO_ONLY: testNames.join('\n') } : {}) };
      if (a.each) {
        // cargo runs the runner, which only records what it would run
        const capture = join(work, `${k++}-capture`);
        mkdirSync(capture);
        const heads = [];
        const r = await cargo(['test', '--no-fail-fast', ...flags, '--config', runnerConfig], { ...runEnv, PROCTOR_CARGO_CAPTURE: capture }, cwd, pkgDir, libSrc, heads);
        if (r.code !== 0) failed = true;
        unbuilt = r.unbuilt;
        for (const h of heads) {
          const c = captured(join(capture, basename(h.exe)));
          if (c) bins.push({ ...h, ...c, named, only: testNames });
          else {
            failed = true;
            say(`${h.head}\nerror: the runner did not record the binary\n`);
          }
        }
      } else {
        const r = await cargo(['test', '--no-fail-fast', ...flags, '--config', runnerConfig], runEnv, cwd, pkgDir, libSrc);
        if (r.code !== 0) failed = true;
        unbuilt = r.unbuilt;
      }
    }
    // as cargo test: a target that does not build runs no doc tests. rustdoc matches a doc test's name
    // as it shows it only in part (not --exact): its file and line make it the only one that has it
    if (lib && !unbuilt && (!docNames || docNames.length)) docs.push({ args: ['test', '--no-fail-fast', '-p', `${pkg.name}@${pkg.version}`, '--doc', '--', `--test-threads=${threads}`, ...(docNames ?? [])], pkgDir, libSrc });
    if (!a.each) {
      for (const d of docs.splice(0)) if ((await cargo(d.args, env, cwd, d.pkgDir, d.libSrc)).code !== 0) failed = true;
    }
  }
  if (a.each && !(await each(bins, threads, a.coverage))) failed = true;
  for (const d of docs) if ((await cargo(d.args, env, cwd, d.pkgDir, d.libSrc)).code !== 0) failed = true;
  rmSync(work, { recursive: true, force: true });
  process.exit(failed ? 101 : 0);
}

/**
 * cargo with its stderr on stdout, in the order it writes them, a Running line naming its binary's
 * source from here (cargo names it from its package's directory), a Doc-tests line the library's
 * (lib); whether a target did not build. With heads, the Running lines go there with their binaries.
 */
function cargo(args, env, cwd, pkgDir, lib, heads) {
  return new Promise((done) => {
    const p = spawn('sh', ['-c', 'exec "$@" 2>&1', 'sh', 'cargo', ...args], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    let rest = '';
    let unbuilt = false;
    const line = (l) => {
      if (l.startsWith('error: could not compile ')) unbuilt = true;
      const r = /^(\s*Running )(unittests )?(\S+) \((.+)\)$/.exec(l);
      if (r) {
        const src = relative(cwd, resolve(pkgDir, r[3]));
        const head = `${r[1]}${r[2] ?? ''}${src} (${r[4]})`;
        if (!heads) return `${head}\n`;
        heads.push({ head, src, exe: resolve(cwd, r[4]) });
        return '';
      }
      if (lib && /^\s*Doc-tests \S+$/.test(l)) return `     Running ${lib} (doc tests)\n`;
      return `${l}\n`;
    };
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      const ls = (rest + d).split('\n');
      rest = ls.pop();
      say(ls.map(line).join(''));
    });
    p.on('close', (code) => {
      if (rest) say(line(rest));
      done({ code: code ?? 101, unbuilt });
    });
  });
}

/** what the runner recorded of a binary cargo would run: its arguments, directory and environment */
function captured(dir) {
  if (!readdirOr(dir).includes('env')) return undefined;
  const argv = readFileSync(join(dir, 'argv'), 'utf8').split('\0').slice(0, -1);
  const env = {};
  for (const kv of readFileSync(join(dir, 'env'), 'utf8').split('\0')) {
    const i = kv.indexOf('=');
    if (i > 0 && !kv.startsWith('PROCTOR_CARGO_')) env[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return { args: argv.slice(1), cwd: readFileSync(join(dir, 'cwd'), 'utf8').replace(/\n$/, ''), env };
}

/** a process's exit status, its output (stdout and stderr in the order they come) and its time */
function run(exe, argv, opts) {
  return new Promise((done) => {
    const t0 = performance.now();
    const chunks = [];
    const p = spawn(exe, argv, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout.on('data', (c) => chunks.push(c));
    p.stderr.on('data', (c) => chunks.push(c));
    p.on('error', (e) => chunks.push(Buffer.from(`${e.message}\n`)));
    p.on('close', (code, signal) => done({ code: code ?? (signal ? 101 : 1), text: Buffer.concat(chunks).toString('utf8'), secs: ((performance.now() - t0) / 1000).toFixed(3) }));
  });
}

/** libtest's or not (harness = false, which cargo says nowhere): whether it takes libtest's options, as a harness that is libtest's (libtest-mimic's) does too */
function isLibtest(exe) {
  return readFileSync(exe).includes('test-threads');
}

/** a binary's target, by the name of its file, for a binary without libtest */
function targetName(exe, named) {
  const rank = (t) => ['test', 'bin', 'lib'].findIndex((k) => t.kind.includes(k));
  return [...(named[basename(exe).replace(/-[0-9a-f]{16}$/, '')] ?? [])].sort((x, y) => rank(x) - rank(y))[0]?.name ?? basename(exe);
}

/** a program without libtest as a test named after its target: its exit status the test's */
function asTest(name, r) {
  const ok = r.code === 0;
  return (
    `${r.text}\nrunning 1 test\ntest ${name} ... ${ok ? 'ok' : 'FAILED'} <${r.secs}s>\n` +
    (ok ? '' : `\nfailures:\n\n---- ${name} stdout ----\nthe program exited with status ${r.code}\n${r.text.trim()}\n\nfailures:\n    ${name}\n`) +
    `\ntest result: ${ok ? 'ok' : 'FAILED'}. ${ok ? 1 : 0} passed; ${ok ? 0 : 1} failed; 0 ignored; 0 measured; 0 filtered out; finished in ${r.secs}s\n\n`
  );
}

/**
 * --each: each test of the binaries alone in its process, where and with what cargo would run its
 * binary, K at a time over all of them; a binary's Running line and its tests' output once its tests
 * are done. Whether every test passed.
 */
async function each(bins, threads, coverage) {
  let n = coverage ? readdirOr(coverage).filter((d) => /^\d{4}$/.test(d)).length : 0;
  let ok = true;
  const jobs = [];
  await Promise.all(
    bins.map(async (b) => {
      b.out = [];
      if (!isLibtest(b.exe)) {
        const name = targetName(b.exe, b.named);
        if (!b.only || b.only.includes(name)) jobs.push({ b, name, program: true });
        return;
      }
      const listed = await run(b.exe, ['--list', '--format', 'terse'], { cwd: b.cwd, env: b.env });
      if (listed.code !== 0) {
        ok = false;
        b.out.push(`${listed.text}\nerror: the test binary's --list exited with status ${listed.code}\n`);
        return;
      }
      for (const l of listed.text.split('\n')) if (l.endsWith(': test') && (!b.only || b.only.includes(l.slice(0, -': test'.length)))) jobs.push({ b, name: l.slice(0, -': test'.length) });
    }),
  );
  // the binaries in cargo's order, their tests in their list's
  jobs.sort((x, y) => bins.indexOf(x.b) - bins.indexOf(y.b));
  for (const b of bins) b.left = jobs.filter((j) => j.b === b).length;
  const show = (b) => say(`${b.head}\n${b.out.length ? b.out.join('') : NO_TESTS}`);
  for (const b of bins) if (!b.left) show(b);
  const one = async (j) => {
    const { b, name } = j;
    let env = b.env;
    if (coverage && !j.program) {
      const dir = join(coverage, String(++n).padStart(4, '0'));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'test.json'), JSON.stringify({ file: b.src, name: name.split('::') }));
      env = { ...env, LLVM_PROFILE_FILE: join(dir, '%m-%p.profraw') };
    }
    const r = await run(b.exe, j.program ? b.args : ['--exact', name, '--test-threads=1', ...b.args], { cwd: b.cwd, env });
    if (r.code !== 0) ok = false;
    j.text = j.program ? asTest(name, r) : timed(name, r);
    if (--b.left) return;
    for (const x of jobs) if (x.b === b) b.out.push(x.text);
    show(b);
  };
  const queue = [...jobs];
  await Promise.all(
    Array.from({ length: Math.min(threads, queue.length) }, async () => {
      while (queue.length) await one(queue.shift());
    }),
  );
  return ok;
}

function readdirOr(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** a test's output with its time, its process's (stable libtest gives none), as --report-time writes it */
function timed(name, r) {
  const text = r.text.replace(/^(test .+? \.\.\. (?:ok|FAILED))$/m, `$1 <${r.secs}s>`);
  if (text !== r.text || r.code === 0) return text;
  // no result line: the process ended in the test (process::exit, an abort), which fails it
  return `${r.text}\ntest ${name} ... FAILED <${r.secs}s>\n\nfailures:\n\n---- ${name} stdout ----\nthe test's process exited with status ${r.code}\n${r.text.trim()}\n\nfailures:\n    ${name}\n\ntest result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in ${r.secs}s\n\n`;
}

/** cargo's target runner (src/cargo-run.sh), whole, for a binary without libtest: the program as a test */
async function runner(exe, args) {
  const info = JSON.parse(readFileSync(process.env.PROCTOR_CARGO_EACH, 'utf8'));
  const path = isAbsolute(exe) ? exe : resolve(info.cwd, exe);
  const name = targetName(path, info.named);
  if (info.only && !info.only.includes(name)) {
    say(NO_TESTS);
    process.exit(0);
  }
  const r = await run(exe, args, {});
  say(asTest(name, r));
  process.exit(r.code);
}
