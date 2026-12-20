#!/usr/bin/env node
// cargo test for the cargo adapter, run as cargo runs it:
//
//   node src/cargo-each.mjs [--threads K] [--each] [--coverage DIR] [--only [UNIT:]NAME | --only UNIT:]... [--] UNIT...
//
// Run in a package's root, a workspace's or a member's. A unit is a target's source from here
// (src/lib.rs, src/bin/x.rs, tests/x.rs, crates/a/src/lib.rs); cargo metadata (src/cargo-meta.mjs,
// kept while what it read stays) says its package and target, and cargo's Running line which binary
// is whose. Every cargo test of ours builds the packages cargo test builds from here (and the
// units'), -p each: cargo unifies the features of the packages it builds, so one package alone may
// build otherwise. One cargo test --no-fail-fast builds the units' targets (--tests, or --lib, --bin,
// --test, --example, --bench) with a target runner of ours (src/cargo-run.sh, or this script with
// --capture where there is no sh), which runs nothing: it records each binary cargo would run, its
// arguments, its directory (its package's) and its environment (CARGO_MANIFEST_DIR, CARGO_PKG_*,
// CARGO_BIN_EXE_*). Once all is built, the binaries run in cargo's order, there and with those,
// through the project's own runner if it has one (.cargo/config.toml's target.<triple>.runner or
// target.'cfg(..)'.runner, CARGO_TARGET_<TRIPLE>_RUNNER), then cargo test --doc runs the libraries'
// doc tests. As cargo test, nothing runs when a package does not build. When nothing needs the
// binaries apart (the units whole, no capture to share), one cargo test builds them all before it
// runs one: then our runner runs each binary as cargo hands it over, with nothing to record (unless
// it fails): all that cargo test tests from here without target flags, its doc tests too; else the
// units' target flags, when they take no other target of those packages.
//
// The batches of a run share one capture (PROCTOR_GATE, a directory the executor gives them): the
// first check of all the run's units, which PROCTOR_GATE_WRITE makes this script write there
// (src/executor.ts). A package of the run that does not build then stops every batch, as one cargo
// test of them all would.
//
// Whole, a binary runs with libtest's --test-threads=K and the selected tests (--only, libtest's
// --exact; UNIT:NAME is a test of that unit). With --each, each test runs alone in a process of its
// own, K at a time over all the binaries; with --coverage each test's process writes its LLVM profile
// to DIR/NNNN beside DIR/NNNN/test.json, the test it belongs to (src/coverage.ts, readLlvm):
// coverage per test, at the cost of a process per test. A test that ends its process
// (process::exit, an abort) makes its binary run whole once more, for what cargo test gives, and the
// tests without a result there keep no profile.
//
// What it prints is cargo test's stream (src/results.ts, libtest), cargo's Running lines naming the
// unit (the target's source from here, where cargo names it from its package), and a library's doc
// tests under a Running line of the library. A binary without libtest (harness = false) is a test
// named after its target, its exit status the test's; so is a binary of libtest that ends before its
// tests do (the test binary's failure, which no test's explains), and that name in --only runs the
// binary whole (and says when it passes). Its tests without a result are skipped: the one it ended in
// did not finish (found alone, one at a time, when libtest ran several at once), the others did not
// run.
//
// With --coverage, the doc tests are built instrumented and each binary rustdoc runs goes through our
// runner, which keeps it (rustdoc does not) under DIR/objects; with --each each doc test has a
// profile of its own, its binary known by itself (rustdoc's wrapper of its code is named after its
// file and line, else the lines of its main), K at a time.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, copyFileSync, existsSync, globSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { constants, homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { cacheDir, cargoMetadata, kindOf, sameFeatures, selectedPackages, testedTargets } from './cargo-meta.mjs';

const say = (s) => process.stdout.write(s);
/** a doc test's name (rustdoc's: its file, the item, its line) */
const DOC_TEST = /^.+?\.rs - .* \(line \d+\)$/;
const NO_TESTS = '\nrunning 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\n';
const notBuilt = (names) => `error: ${names.length ? names.join(', ') : 'a package'} did not build, so no test runs (as cargo test)\n`;
const RUN_SH = fileURLToPath(new URL('cargo-run.sh', import.meta.url));
const RUSTDOC_SH = fileURLToPath(new URL('cargo-rustdoc.sh', import.meta.url));
const EXIT_C = fileURLToPath(new URL('cargo-exit.c', import.meta.url));
const SELF = fileURLToPath(import.meta.url);
/** sh runs our runner and keeps cargo's stdout and stderr in order; without it (Windows), node does */
const SH = (process.env.PROCTOR_CARGO_RUNNER ?? (process.platform === 'win32' ? 'node' : 'sh')) === 'sh';
/** a binary's Running line, as cargo writes it (after what the binary before it wrote, when that did not end its line) */
const RUNNING = /^(.*?)( {4,}Running )(unittests )?(.+?) \((.+)\)$/;
/** our runner's line, when a binary it ran failed: its exit status, the binary's file */
const MARK = '\x1eproctor-cargo-ended ';
/** a libtest result line: its name, then what libtest and rustdoc say of the test */
const RESULT = /^test (.+?)(?: - (?:should panic|compile fail|compile|no_run))* \.\.\. (?:ok|FAILED|ignored)/gm;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** what is known of the binaries of a directory (.proctor-harness.json there): whether each is libtest's, by its size and time */
const harness = new Map();

// run as a script (a batch, or our runner with --capture); imported, it gives fast and rewrite
let script = false;
try {
  script = !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(SELF);
} catch {}
if (script && process.argv[2] === '--capture') capture(process.argv.slice(3));
else if (script) await main();

async function main() {
  const { values: a, positionals: units } = parseArgs({ allowPositionals: true, options: { threads: { type: 'string', default: '1' }, each: { type: 'boolean' }, coverage: { type: 'string' }, only: { type: 'string', multiple: true } } });
  const cwd = process.cwd();
  const threads = Math.max(1, Number(a.threads) || 1);
  const onlyOf = selection(a.only);
  let meta;
  try {
    meta = cargoMetadata(cwd);
  } catch (e) {
    say(`error: ${e.message}\n`);
    process.exit(101);
  }
  const sel = choose(meta, cwd, units);
  if (sel.error) {
    say(`error: ${sel.error}\n`);
    process.exit(101);
  }
  const { targets, mine, pkgs, everything } = sel;
  const work = mkdtempSync(join(process.env.PROCTOR_TMP ?? tmpdir(), 'proctor-cargo-'));
  const done = (code) => {
    rmSync(work, { recursive: true, force: true });
    process.exit(code);
  };
  const each = !!a.each;
  // the build's own profiles (a build script's, a proc macro's, a binary's --list) where no test's are
  // (readLlvm reads the directories with a test.json, and the top one only for the binaries' own)
  const env = { ...process.env, ...(each && a.coverage ? { LLVM_PROFILE_FILE: join(a.coverage, 'build', '%m-%p.profraw') } : {}) };
  delete env.PROCTOR_GATE;
  delete env.PROCTOR_GATE_WRITE;
  const ours = runners(cwd, work);
  if (ours.error) {
    say(`error: ${ours.error}\n`);
    done(101);
  }
  // every binary is libtest's where no manifest says harness = false (else each binary says, isLibtest)
  const libtest = allLibtest(pkgs);
  const ctx = { cwd, env, ours, work, targets, threads, meta, pkgs, libtest, pFlags: pkgs.flatMap((p) => ['-p', `${p.name}@${p.version}`]), ...namers(meta, pkgs, cwd), ...preloads(cwd, env, threads, a.coverage) };
  // the run's capture, for its batches (src/executor.ts): all their units, built
  const gateOut = process.env.PROCTOR_GATE_WRITE;
  if (gateOut) {
    const cap = await captureAll(ctx, mine, say);
    const tmp = join(gateOut, `capture.json.${process.pid}`);
    writeFileSync(tmp, JSON.stringify({ ...cap, units, env: clean(env) }));
    renameSync(tmp, join(gateOut, 'capture.json'));
    done(cap.built ? 0 : 101);
  }
  // what a unit runs: all its tests, or the names --only gives it
  const testsOf = (u) => onlyOf(u)?.filter((n) => !DOC_TEST.test(n));
  const runs = (u) => testsOf(u)?.length !== 0;
  const docs = [];
  for (const { pkg, t } of mine) {
    if (kindOf(t) !== 'lib' || !t.doctest) continue;
    const libSrc = relative(cwd, t.src_path);
    // (rustdoc takes a name only in parts: namedOnly)
    const names = onlyOf(libSrc)?.filter((n) => DOC_TEST.test(n));
    if (!names || names.length) docs.push({ pkg: `${pkg.name}@${pkg.version}`, crate: crateOf(t), names, libSrc });
  }
  let failed = false;
  // all that cargo test tests from here: one cargo test, its doc tests too; else the units' targets,
  // when those flags take no other target of the packages
  const all = everything;
  const flags = all ? [] : targetFlags(mine);
  if (!process.env.PROCTOR_GATE && !each && !a.only && (all || sameTargets(flagged(pkgs, flags), mine))) {
    if (all) docs.length = 0;
    const r = await direct(ctx, all, flags, a.coverage);
    if (!r.built) {
      say(notBuilt(r.notBuilt));
      done(101);
    }
    if (!r.ok) failed = true;
  } else {
    let cap = process.env.PROCTOR_GATE ? await fromGate(process.env.PROCTOR_GATE, units, env) : undefined;
    if (cap) say(cap.text);
    else cap = await captureAll(ctx, mine.filter(({ t }) => runs(relative(cwd, t.src_path))), say);
    // as cargo test: a package that does not build, and none of the tests run
    if (!cap.built) {
      say(notBuilt(cap.notBuilt));
      done(101);
    }
    if (cap.lost) failed = true;
    const bins = cap.bins.filter((b) => units.includes(b.src) && runs(b.src)).map((b) => ({ ...b, only: testsOf(b.src) }));
    if (!(await (each ? eachTest(bins, threads, a.coverage, work, ctx.reads) : whole(bins, ctx)))) failed = true;
  }
  if (!(await docTests(ctx, docs, each, a.coverage))) failed = true;
  done(failed ? 101 : 0);
}

/**
 * The units' packages and targets, and the packages every cargo of ours builds: those cargo test
 * builds from here (and the units'), -p each (cargo unifies the features of the packages it builds,
 * so that one of them alone may build otherwise); only the units' when they build the same alone
 * (then target flags take none of the others'). everything: the units are all that cargo test tests.
 */
function choose(meta, cwd, units, env = process.env) {
  const targets = new Map();
  for (const p of meta.packages) for (const t of p.targets) if (kindOf(t)) targets.set(relative(cwd, t.src_path), { pkg: p, t });
  const mine = [];
  for (const u of units) {
    const x = targets.get(u);
    if (!x) return { error: `no target of a package here has ${u} as its source` };
    mine.push(x);
  }
  const native = [...new Map([...selectedPackages(meta, cwd), ...mine.map((x) => x.pkg)].map((p) => [p.id, p])).values()];
  const theirs = [...new Map(mine.map((x) => [x.pkg.id, x.pkg])).values()];
  const everything = sameTargets(native.flatMap(testedTargets), mine);
  const pkgs = !everything && theirs.length < native.length && sameFeatures(cwd, meta, native, theirs, env) ? theirs : native;
  return { targets, mine, pkgs, everything };
}

/** every binary is libtest's where no manifest says harness = false (else each binary says, isLibtest) */
function allLibtest(pkgs) {
  return pkgs.every((p) => !/^\s*harness\s*=\s*false/m.test(readFileSync(p.manifest_path, 'utf8')));
}

// ---- fast: cargo test with nothing of ours in between ---------------------------------------------

/**
 * The batch as cargo test with nothing of ours in it, where nothing needs this script (no --each,
 * no gate, coverage whole if any, sh): sh runs cargo test --no-fail-fast -p .. [flags] [-- K
 * threads], its stderr with its stdout. K: --test-threads=K where every binary is libtest's, else
 * RUST_TEST_THREADS (a binary without libtest takes no --test-threads). The units are all that cargo
 * test tests from here (no flags, the doc tests too), else their target flags; then a library's doc
 * tests (--doc goes with no other target) are a cargo test of their own after it, when the first
 * built (as cargo test, nothing runs when a package does not build), with our rustdoc skipping the
 * other libraries' (src/cargo-rustdoc.sh). tests: one unit's selected tests (libtest's --exact);
 * a library's doc tests among them run alone (our rustdoc runs the names it lists, the others
 * skipped), and the binary's own name runs the binary whole. src/cargo-exit.c, where it can be,
 * comes to the binaries through cargo's environment; it acts in the test binaries alone (under the
 * target directory, in a deps directory), writes each one's arguments, directory and environment
 * into out and which test ended one early, ends at once a binary the flags take that is not the
 * batch's (by its crate's name, and by its source's root, from the binary's dep-info, where a unit
 * shares the name), and with coverage keeps rustdoc's binaries (out/doc). Without it,
 * src/cargo-run.sh does as much as cargo's runner (target.<triple>.runner, before the project's
 * own: runners), and a binary that ended early runs again from its record (its tests one at a time,
 * no cargo) for the test it ended in; where no runner of ours can go first, undefined. names: the unit of a Running line (its source from the
 * package, its binary), of a Doc-tests line (the crate; none for a library whose doc tests are not
 * the batch's), and whether a binary is libtest's, as this script names them, for a parser of the
 * stream as it comes; each line's time is kept. post then gives the stream this script would have
 * written. coverage: the profiles' directory (LLVM_PROFILE_FILE, the adapter's), targetDir: the build's
 * (CARGO_TARGET_DIR). Undefined where it cannot be.
 */
export function fast(cwd, units, threads, out, { tests, coverage, env: base = process.env } = {}) {
  if (!SH || !units.length) return undefined;
  let meta;
  try {
    meta = cargoMetadata(cwd, base);
  } catch {
    return undefined;
  }
  const sel = choose(meta, cwd, units, base);
  if (sel.error) return undefined;
  const libtest = allLibtest(sel.pkgs);
  // selected tests (one unit's): its binary's by libtest's --exact, the binary whole where its own
  // name is one (its failure's retry: then it says when it passes), its library's doc tests by name
  // (our rustdoc skips the others, PROCTOR_RUSTDOC_ONLY)
  const selected = !!tests?.length;
  let only;
  let docNames = [];
  let unitRuns = true;
  let wholeOk;
  if (selected) {
    if (units.length !== 1 || tests.some((t) => t.file !== units[0])) return undefined;
    const [{ t }] = sel.mine;
    const names = tests.map((x) => x.name.join('::'));
    const isLib = kindOf(t) === 'lib';
    docNames = isLib && t.doctest ? names.filter((n) => DOC_TEST.test(n)) : [];
    const own = names.filter((n) => !isLib || !DOC_TEST.test(n));
    unitRuns = own.length > 0;
    if (own.includes(t.name)) wholeOk = units[0];
    else only = own;
  }
  const all = sel.everything && !selected;
  const flags = all ? [] : targetFlags(sel.mine);
  const pre = exitPreload(cwd, base);
  const extra = all || !unitRuns ? [] : flagged(sel.pkgs, flags).filter((t) => !sel.mine.some((x) => x.t === t));
  const docs = all ? [] : selected ? (docNames.length ? sel.mine : []) : sel.mine.filter(({ t }) => kindOf(t) === 'lib' && t.doctest);
  const libDocs = docs.filter(({ t }) => kindOf(t) === 'lib' && t.doctest);
  const { srcOf, docSrc } = namers(meta, sel.pkgs, cwd);
  try {
    mkdirSync(out, { recursive: true });
  } catch {
    return undefined;
  }
  // without src/cargo-exit.c, our runner does its part (src/cargo-run.sh, PROCTOR_CARGO_FAST): it
  // records each binary, ends those not the batch's, keeps rustdoc's with coverage
  const ours = pre ? undefined : runners(cwd, out, base);
  if (ours?.error) return undefined;
  const pFlags = sel.pkgs.flatMap((p) => ['-p', `${p.name}@${p.version}`]);
  const runFlags = ours?.flags ?? [];
  const threadsArgs = libtest ? [`--test-threads=${threads}`] : [];
  const tail = [...threadsArgs, ...(only?.length ? ['--exact', ...only] : [])];
  const first = ['cargo', 'test', '--no-fail-fast', ...pFlags, ...flags, ...runFlags, ...(tail.length ? ['--', ...tail] : [])];
  const env = libtest ? {} : { RUST_TEST_THREADS: String(threads) };
  // a library's doc tests, after: the others' skipped by our rustdoc, the selected ones alone
  const want = new Set(libDocs.map(({ t }) => crateOf(t)));
  const skipDocs = libDocs.length ? sel.pkgs.flatMap((p) => p.targets.filter((t) => kindOf(t) === 'lib' && t.doctest && !want.has(crateOf(t))).map(crateOf)) : [];
  const q = (xs) => xs.map((x) => `'${x.replaceAll("'", `'\\''`)}'`).join(' ');
  const second = ['cargo', 'test', '--no-fail-fast', ...pFlags, '--doc', ...runFlags, ...(threadsArgs.length ? ['--', ...threadsArgs] : [])];
  let argv = ['sh', '-c', 'exec "$@" 2>&1', 'sh', ...(unitRuns ? first : second)];
  if (libDocs.length && unitRuns) {
    const log = join(out, 'first.log');
    const st = join(out, 'first.code');
    // (the doc tests when the first built: a binary ran)
    argv = ['sh', '-c', `{ ${q(first)}; echo $? > ${q([st])}; } 2>&1 | tee ${q([log])}; c=$(cat ${q([st])}); grep -Eq '^ {4,}Running ' ${q([log])} || exit $c; ${q(second)} 2>&1; d=$?; [ "$c" = 0 ] && exit $d; exit $c`];
  }
  if (libDocs.length && (skipDocs.length || docNames.length)) {
    const rustdoc = join(out, 'rustdoc.sh');
    copyFileSync(RUSTDOC_SH, rustdoc);
    chmodSync(rustdoc, 0o755);
    const set = configValue(cwd, ['build', 'rustdoc'], base);
    Object.assign(env, {
      RUSTDOC: rustdoc,
      PROCTOR_RUSTDOC: base.RUSTDOC ?? (set ? (/[\\/]/.test(set.value) ? resolve(set.base, set.value) : set.value) : 'rustdoc'),
      ...(skipDocs.length ? { PROCTOR_RUSTDOC_SKIP: skipDocs.join('\n') } : {}),
      ...(docNames.length ? { PROCTOR_RUSTDOC_ONLY: docNames.join('\n'), PROCTOR_RUSTDOC_ONLY_IN: [...want].join('\n') } : {}),
    });
  }
  const docDir = coverage && (all || libDocs.length) ? join(out, 'doc') : undefined;
  if (docDir) {
    mkdirSync(docDir, { recursive: true });
    env.RUSTDOCFLAGS = `${base.RUSTDOCFLAGS ?? ''} -C instrument-coverage`.trim();
  }
  // the binaries' environment, as the batch gives it (a binary found again: rewrite)
  const binEnv = { ...base, ...env };
  // a binary the flags take that is not the batch's, by its crate's name; by its root where a unit's crate has that name too
  const shares = (t) => sel.mine.some((x) => crateOf(x.t) === crateOf(t));
  const skip = [...new Set(extra.map((t) => (shares(t) ? `${crateOf(t)}\t${realpathSync(t.src_path)}` : crateOf(t))))];
  if (ours) {
    Object.assign(env, ours.env, ours.restore, {
      PROCTOR_CARGO_FAST: out,
      PROCTOR_CARGO_NODE: process.execPath,
      ...(skip.length ? { PROCTOR_CARGO_FAST_SKIP: skip.join('\n'), PROCTOR_CARGO_FAST_WS: meta.workspace_root } : {}),
      ...(docDir ? { PROCTOR_CARGO_DOC: docDir, PROCTOR_CARGO_DOC_TOP: '1' } : {}),
    });
  } else {
    const was = base.LD_PRELOAD;
    Object.assign(env, {
      LD_PRELOAD: was ? `${pre} ${was}` : pre,
      PROCTOR_CARGO_EXIT_DIR: out,
      // where the test binaries are: the build directory (cargo's build-dir, the target directory unless set)
      PROCTOR_CARGO_EXIT_UNDER: base.CARGO_BUILD_BUILD_DIR ? resolve(cwd, base.CARGO_BUILD_BUILD_DIR) : meta.build_directory && meta.build_directory !== meta.target_directory ? meta.build_directory : base.CARGO_TARGET_DIR ? resolve(cwd, base.CARGO_TARGET_DIR) : meta.target_directory,
      ...(was !== undefined ? { PROCTOR_CARGO_EXIT_LD: was } : {}),
      ...(skip.length ? { PROCTOR_CARGO_EXIT_SKIP: skip.join('\n'), PROCTOR_CARGO_EXIT_WS: meta.workspace_root } : {}),
      ...(docDir ? { PROCTOR_CARGO_EXIT_DOC: docDir } : {}),
      // the files the binaries read, beside their profiles
      ...(coverage ? { PROCTOR_CARGO_READS: coverage } : {}),
    });
    if (coverage) mkdirSync(coverage, { recursive: true });
  }
  // when each line came, for the times of what this script makes of a binary (its Running line to the next)
  const times = new Map();
  const skipped = new Set(skipDocs);
  const names = {
    unit: (src, exe) => {
      times.set(exe, performance.now());
      return srcOf(src, resolve(cwd, exe));
    },
    doc: (crate) => {
      times.set(`doc:${crate}`, performance.now());
      return skipped.has(crate) ? undefined : docSrc(crate);
    },
    ...(libtest ? {} : { plain: (exe) => !isLibtest(resolve(cwd, exe)) }),
  };
  const post = (stdout, code) => rewrite(cwd, out, stdout, code, units, threads, { times, endAt: performance.now(), skipDocs, coverage, docDir, env: binEnv, wholeOk });
  return { argv, env, names, post };
}

/**
 * What this script would have written of a fast batch: cargo's Running lines naming the units (none
 * for a binary the flags took that is not the batch's), a library's doc tests under a Running line
 * of the library (none for the others'), cargo's own words on a binary that failed out, a binary
 * without libtest as a test named after its target, and for a binary that ended before its tests
 * did, its tests without a result skipped and its own failure (ending: from what src/cargo-exit.c
 * recorded of it, in out; without that, from what cargo hands our runner when it runs the binary
 * again, recording). A binary's time: from its Running line to the next line of cargo's (times, as
 * they came; endAt, the end). The stream as it is for any other batch.
 */
export async function rewrite(cwd, out, stdout, code, units, threads, { times, endAt, skipDocs = [], coverage, docDir, env = process.env, wholeOk } = {}) {
  const meta = cargoMetadata(cwd, env);
  const sel = choose(meta, cwd, units, env);
  if (sel.error) return stdout;
  let work;
  let ours;
  const ctx = {
    cwd,
    env,
    targets: sel.targets,
    threads,
    pkgs: sel.pkgs,
    pFlags: sel.pkgs.flatMap((p) => ['-p', `${p.name}@${p.version}`]),
    libtest: allLibtest(sel.pkgs),
    mine: new Set(sel.mine.map(({ t }) => relative(cwd, t.src_path))),
    skipDocs,
    wholeOk,
    ...namers(meta, sel.pkgs, cwd),
    at: (key) => times?.get(key) ?? performance.now(),
    endAt,
    get work() {
      return (work ??= mkdtempSync(join(process.env.PROCTOR_TMP ?? tmpdir(), 'proctor-cargo-')));
    },
    get ours() {
      return (ours ??= runners(cwd, this.work, env));
    },
    // what cargo hands its runner for a unit's binary (not recorded: cargo test again, recording)
    async recapture(src) {
      const x = sel.targets.get(src);
      if (!x || this.ours.error) return undefined;
      const cap = await captureAll(this, [x], () => {});
      return cap.bins.find((b) => b.src === src);
    },
  };
  const w = rewriter(ctx, out, `--test-threads=${threads}`);
  let text = '';
  try {
    for (const l of stdout.split('\n').slice(0, stdout.endsWith('\n') ? -1 : undefined)) text += await w.line(l);
    text += await w.end();
    if (!w.seen() && code !== 0) text += notBuilt(unbuilt(w.before()));
    if (docDir && coverage) keepDocObjects(docDir, coverage, 'all');
  } finally {
    if (work) rmSync(work, { recursive: true, force: true });
  }
  return text;
}

/**
 * --only: a test of the unit before it (UNIT:NAME, the unit's .rs then a colon), of every unit
 * (NAME), or the unit whole (UNIT:, a batch of whole units and some tests of others: src/executor.ts)
 */
function selection(only) {
  if (!only?.length) return () => undefined;
  const any = [];
  const by = new Map();
  const whole = new Set();
  for (const o of only) {
    const m = /^(.+?\.rs):(?!:)(.*)$/.exec(o);
    if (m && !m[2]) whole.add(m[1]);
    else if (m) by.set(m[1], [...(by.get(m[1]) ?? []), m[2]]);
    else any.push(o);
  }
  return (u) => (whole.has(u) ? undefined : [...any, ...(by.get(u) ?? [])]);
}

/** a target's crate name, as its binary and rustdoc's Doc-tests line have it */
function crateOf(t) {
  return t.name.replace(/-/g, '_');
}

/** whether the targets are the units' ({ t }), no more, no fewer */
function sameTargets(ts, mine) {
  return ts.length === mine.length && ts.every((t) => mine.some((x) => x.t === t));
}

/** cargo test's flags for the units' targets (--lib, --bin, --test, --example, --bench), each once */
function targetFlags(mine) {
  const out = new Set();
  for (const { t } of mine) {
    const k = kindOf(t);
    out.add(k === 'lib' ? '--lib' : `--${k}\0${t.name}`);
  }
  return [...out].flatMap((f) => f.split('\0'));
}

/** the targets of the packages that cargo test's target flags take: each package's that a flag names */
function flagged(pkgs, flags) {
  const want = new Set();
  for (let i = 0; i < flags.length; i++) want.add(flags[i] === '--lib' ? 'lib' : `${flags[i].slice(2)}\0${flags[++i]}`);
  return pkgs.flatMap((p) => p.targets.filter((t) => kindOf(t) && (want.has(kindOf(t) === 'lib' ? 'lib' : `${kindOf(t)}\0${t.name}`))));
}

/**
 * The names of what cargo runs, from here: a binary by its Running line (its target's source, from
 * its package's directory, and its file: the crate's name, then the build's hash) among the
 * packages, two of them alike (tests/it.rs of two packages) by rustc's dep-info beside it (its first
 * source, the crate's root, from the workspace's directory); a library's doc tests by its crate's name.
 */
function namers(meta, pkgs, cwd) {
  const slash = (p) => p.replaceAll('\\', '/');
  const srcOf = (rel, exe) => {
    const crate = basename(exe).replace(/\.exe$/, '').replace(/-[0-9a-f]{16}$/, '');
    const its = pkgs.flatMap((p) => p.targets.filter((t) => kindOf(t) && crateOf(t) === crate && slash(relative(dirname(p.manifest_path), t.src_path)) === slash(rel)));
    let t = its[0];
    if (its.length > 1) {
      try {
        const head = readFileSync(`${exe.replace(/\.exe$/, '')}.d`, 'utf8').split('\n')[0];
        const first = /^.*?(?<!\\): (?<src>(?:\\ |\S)+)/.exec(head)?.groups?.src?.replaceAll('\\ ', ' ');
        if (first) t = its.find((x) => resolve(x.src_path) === resolve(meta.workspace_root, first)) ?? t;
      } catch {}
    }
    return t ? relative(cwd, t.src_path) : relative(cwd, resolve(dirname(pkgs[0].manifest_path), rel));
  };
  const docSrc = (crate) => {
    const t = pkgs.flatMap((p) => p.targets).find((x) => kindOf(x) === 'lib' && crateOf(x) === crate);
    return t && relative(cwd, t.src_path);
  };
  return { srcOf, docSrc };
}

/** the packages that did not build, by cargo's words */
function unbuilt(text) {
  return [...new Set([...text.matchAll(/^error: could not compile `([^`]+)`/gm)].map((m) => m[1]))];
}

/**
 * The cargo test of the units' targets (all of them: --tests), with our runner, which only records
 * each binary: whether they built, the binaries in cargo's order (the Running line's source, the
 * target's name, where and with what cargo would run it), and cargo's output (sink).
 */
async function captureAll(ctx, mine, sink) {
  const { env, ours, work, targets, pkgs, pFlags } = ctx;
  if (!mine.length) return { built: true, bins: [], text: '' };
  const dir = join(work, 'capture');
  mkdirSync(dir);
  const heads = [];
  let text = '';
  const flags = sameTargets(pkgs.flatMap(testedTargets), mine) ? ['--tests'] : targetFlags(mine);
  const r = await cargo(['test', '--no-fail-fast', ...pFlags, ...flags, ...ours.flags], { ...env, ...ours.env, ...ours.restore, PROCTOR_CARGO_CAPTURE: dir, PROCTOR_CARGO_NODE: process.execPath }, ctx, {
    heads,
    sink: (s) => {
      text += s;
      sink(s);
    },
  });
  const bins = [];
  let lost = false;
  for (const h of heads) {
    const c = captured(join(dir, basename(h.exe)), env, ours.env);
    if (c) bins.push({ ...h, ...c, name: targets.get(h.src)?.t.name ?? basename(h.exe), runner: ours.chain(h.exe) });
    else {
      lost = true;
      const s = `${h.head}\nerror: the runner did not record the binary\n`;
      text += s;
      sink(s);
    }
  }
  // (a binary that ran: all of them built)
  const built = r.code === 0 || heads.length > 0;
  return { built, ...(built ? {} : { notBuilt: unbuilt(text) }), bins, text, ...(lost ? { lost } : {}) };
}

/**
 * The run's capture (PROCTOR_GATE), once it is there, each binary's environment ours with what cargo
 * added to the capture's. Undefined when the capture ended without one, or has not all of our units:
 * then this batch captures its own.
 */
async function fromGate(dir, units, env) {
  const file = join(dir, 'capture.json');
  while (!existsSync(file)) {
    if (existsSync(join(dir, 'exit'))) return undefined;
    await sleep(5);
  }
  const g = JSON.parse(readFileSync(file, 'utf8'));
  if (g.built && !units.every((u) => g.units.includes(u))) return undefined;
  return { ...g, bins: g.bins.map((b) => ({ ...b, env: rebase(b.env, g.env, env) })) };
}

/** an environment without what is ours to give a batch */
function clean(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !k.startsWith('PROCTOR_CARGO_') && !k.startsWith('PROCTOR_GATE')) out[k] = v;
  return out;
}

/** what cargo made of from (its additions, its removals), on to */
function rebase(got, from, to) {
  const out = { ...clean(to) };
  for (const [k, v] of Object.entries(got)) if (from[k] !== v) out[k] = v;
  for (const k of Object.keys(from)) if (!(k in got)) delete out[k];
  return out;
}

/**
 * The units run whole as cargo test runs them: one cargo test builds them all before it runs one,
 * and our runner runs each binary there and then (src/cargo-run.sh, PROCTOR_CARGO_EXEC), through the
 * project's runner, a binary of libtest with --test-threads=K. All that cargo test tests from here
 * (all): cargo test without target flags, its doc tests too (with coverage, built instrumented and
 * each binary rustdoc runs kept, PROCTOR_CARGO_DOC); else the units' target flags. When a binary
 * fails, the runner records it, says so (MARK, a line this takes out) and waits until this has read
 * what the binary did (its .go), so that nothing else runs meanwhile: a binary without libtest is a
 * test named after its target, one of libtest that ended before its tests did a failed test of its
 * own (ending). cargo's own words on a binary that failed go too (as when the binaries run from here).
 */
async function direct(ctx, all, flags, coverage) {
  const { env, ours, work, threads, pFlags, exit, reads, libtest } = ctx;
  // --test-threads=K for the binaries of libtest and rustdoc's (the runner takes it from the others)
  const threadsArg = `--test-threads=${threads}`;
  const args = ['test', '--no-fail-fast', ...pFlags, ...flags, ...ours.flags, ...(all ? ['--', threadsArg] : [])];
  const rec = join(work, 'direct');
  mkdirSync(rec);
  if (reads && coverage) mkdirSync(coverage, { recursive: true });
  const doc = all && coverage ? join(work, 'doc') : undefined;
  if (doc) mkdirSync(doc);
  const runEnv = {
    ...env,
    ...ours.env,
    ...ours.restore,
    PROCTOR_CARGO_EXEC: rec,
    ...(all ? { PROCTOR_CARGO_STRIP: threadsArg } : { PROCTOR_CARGO_THREADS: String(threads) }),
    PROCTOR_CARGO_NODE: process.execPath,
    ...(libtest ? { PROCTOR_CARGO_LIBTEST: '1' } : {}),
    ...(exit || reads ? { PROCTOR_CARGO_PRELOAD: exit ?? reads } : {}),
    // the files the binaries read, beside their profiles
    ...(reads && coverage ? { PROCTOR_CARGO_READS: coverage } : {}),
    ...(doc ? { PROCTOR_CARGO_DOC: doc, PROCTOR_CARGO_DOC_TOP: '1', RUSTDOCFLAGS: `${process.env.RUSTDOCFLAGS ?? ''} -C instrument-coverage`.trim() } : {}),
  };
  const w = rewriter(ctx, rec, threadsArg, ours.env);
  const r = await cargoStream(args, runEnv, w.line, say, ctx.cwd);
  say(await w.end());
  if (doc) keepDocObjects(doc, coverage, 'all');
  return { built: w.seen() || r.code === 0, ok: r.code === 0, notBuilt: unbuilt(w.before()) };
}

/**
 * cargo test's stream as this script gives it, a line at a time (line, then end): a binary's Running
 * line naming its unit, a library's doc tests under a Running line of the library, cargo's own words
 * on a binary that failed out, and a binary that ended before its tests did (our runner's line, or
 * cargo's exit status of it) as ending makes it, from what was recorded of it in rec (its arguments,
 * directory and environment: our runner's, src/cargo-exit.c's; less our runner's env, keys). seen:
 * whether a binary ran; before: what cargo wrote before (a build that failed).
 */
function rewriter(ctx, rec, threadsArg, keys = {}) {
  const { cwd, env, targets, srcOf, docSrc, libtest, mine, skipDocs = [] } = ctx;
  // when a line came (fast: as it came), and the end
  const when = ctx.at ?? (() => performance.now());
  let seg;
  let seen = false;
  let cargoSays = false;
  // a binary or doc tests that are not the batch's: nothing of theirs is written
  let away = false;
  let text = '';
  const close = async (t1 = performance.now()) => {
    if (!seg) return '';
    const s = seg;
    seg = undefined;
    const r = { code: s.code, text: s.text, secs: (Math.max(0, t1 - s.t0) / 1000).toFixed(3) };
    if (!libtest && !isLibtest(s.exe)) return asLibtest(s.name, s.code === 0, r.secs, `the program exited with status ${s.code}\n${s.text.trim()}`);
    // (run whole for its own name: a retry of its failure, which says when it passes, as whole does)
    if (s.code === 0 || ended(s.text)) return ctx.wholeOk === s.src ? `test ${s.name} ... ok\n` : '';
    let c = captured(join(rec, basename(s.exe)), env, keys);
    if (!c && ctx.recapture) c = await ctx.recapture(s.src);
    if (c) c.args = c.args.filter((x) => x !== threadsArg);
    const b = { exe: s.exe, name: s.name, runner: ctx.ours.chain(s.exe), ...(c ?? { args: [], cwd: dirname(targets.get(s.src)?.pkg.manifest_path ?? join(cwd, 'Cargo.toml')), env }) };
    return ending(b, r, ctx.threads, ctx.work, [], undefined, threadOf(join(rec, `${basename(s.exe)}.exit`)));
  };
  const line = async (l) => {
    const m = RUNNING.exec(l);
    if (m) {
      if (seg && m[1]) seg.text += m[1];
      const out = `${m[1] && !away ? `${m[1]}\n` : ''}${await close(when(m[5]))}`;
      seen = true;
      cargoSays = false;
      const exe = resolve(cwd, m[5]);
      const src = srcOf(m[4], exe);
      away = !!mine && !mine.has(src);
      if (away) return out;
      seg = { exe, src, name: targets.get(src)?.t.name ?? basename(m[5]), text: '', code: 0, t0: when(m[5]) };
      return `${out}${m[2]}${m[3] ?? ''}${src} (${m[5]})\n`;
    }
    const d = /^\s*Doc-tests (\S+)$/.exec(l);
    if (d) {
      seen = true;
      cargoSays = false;
      const out = await close(when(`doc:${d[1]}`));
      away = skipDocs.includes(d[1]);
      if (away) return out;
      const lib = docSrc(d[1]);
      return `${out}${lib ? `     Running ${lib} (doc tests)` : l}\n`;
    }
    if (away) return '';
    const k = l.indexOf(MARK);
    if (k >= 0) {
      const head = l.slice(0, k);
      const [, code, file] = /^(\d+) (.+)$/.exec(l.slice(k + MARK.length)) ?? [];
      if (seg && head) seg.text += `${head}\n`;
      if (seg && code !== undefined) seg.code = Number(code);
      try {
        return `${head ? `${head}\n` : ''}${await close()}`;
      } finally {
        if (file) writeFileSync(join(rec, `${file}.go`), '');
      }
    }
    // cargo's own words on a binary that failed (after what it wrote, on the same line when it ended mid-line)
    const at = l.search(/error: (?:doc)?test failed, to rerun pass `/);
    if (at >= 0 || /^error: \d+ targets? failed:$/.test(l)) {
      cargoSays = true;
      const head = at > 0 ? l.slice(0, at) : '';
      if (seg && head) seg.text += head;
      return head ? `${head}\n` : '';
    }
    if (cargoSays) {
      const st = /^\s*process didn't exit successfully: .*\((?:exit status: (\d+)|signal: (\d+)[^)]*)\)$/.exec(l);
      if (st && seg) seg.code = st[1] !== undefined ? Number(st[1]) : 128 + Number(st[2]);
      if (st || l === '' || l === 'Caused by:' || l.startsWith('note: test exited abnormally') || /^\s+`.*`$/.test(l)) return '';
      cargoSays = false;
    }
    if (seg) seg.text += `${l}\n`;
    else if (!seen) text += `${l}\n`;
    return `${l}\n`;
  };
  return { line, end: () => close(ctx.endAt ?? performance.now()), seen: () => seen, before: () => text };
}

/** the binaries rustdoc ran (PROCTOR_CARGO_DOC: rustdoc does not keep them), into the coverage's objects (src/coverage.ts, readLlvm) */
function keepDocObjects(dir, coverage, tag) {
  const objects = join(coverage, 'objects');
  mkdirSync(objects, { recursive: true });
  for (const x of readdirOr(dir)) if (existsSync(join(dir, x, 'object'))) copyFileSync(join(dir, x, 'object'), join(objects, `doc-${tag.replace(/[^\w.-]/g, '_')}-${x}`));
}

/**
 * The libraries' doc tests (cargo test --doc), K at a time, cargo building every package (their
 * features as cargo test's), with a rustdoc of ours that skips the others' doc tests (without sh:
 * their packages alone where cargo builds them alone the same, else the others' skipped by their
 * listed names, docSkips). Those of every library at once, those of one with
 * names apart (their names are their files', which two libraries may share). With coverage, one
 * library at a time: rustdoc builds them instrumented and runs each binary through cargo's runner,
 * ours, which keeps it with its directory and environment (rustdoc does not keep it) under a
 * directory of its own: whole, its profile goes with the binaries' (DIR), its binary to DIR/objects;
 * with --each, each doc test's profile is its own (docProfiles). Whether they passed.
 */
async function docTests(ctx, docs, each, coverage) {
  const { env, ours, work, threads, pkgs, pFlags } = ctx;
  const groups = coverage ? docs.map((d) => [d]) : [docs.filter((d) => !d.names), ...docs.filter((d) => d.names).map((d) => [d])].filter((g) => g.length);
  const libs = pkgs.flatMap((p) => p.targets.filter((t) => kindOf(t) === 'lib' && t.doctest).map(crateOf));
  let ok = true;
  for (const [i, g] of groups.entries()) {
    const want = new Set(g.map((d) => d.crate));
    const skip = libs.filter((c) => !want.has(c));
    const rustdoc = skip.length ? rustdocOf(ctx, i) : undefined;
    const skipping = rustdoc ? { RUSTDOC: rustdoc.path, PROCTOR_RUSTDOC: rustdoc.real, PROCTOR_RUSTDOC_SKIP: skip.join('\n') } : {};
    const d = g[0];
    const dir = coverage ? join(work, `doc-${i}`) : undefined;
    const runEnv = coverage
      ? {
          ...env,
          ...ours.env,
          ...ours.restore,
          ...skipping,
          RUSTDOCFLAGS: `${process.env.RUSTDOCFLAGS ?? ''} -C instrument-coverage`.trim(),
          PROCTOR_CARGO_DOC: dir,
          PROCTOR_CARGO_NODE: process.execPath,
          ...(each ? {} : { PROCTOR_CARGO_DOC_TOP: '1' }),
        }
      : { ...env, ...skipping };
    const names = g.flatMap((d) => d.names ?? []);
    // without ours (no sh): their packages alone where cargo builds them alone as with the others;
    // else the others' doc tests skipped by their names (selected ones: namedOnly's skips); else
    // (the names do not tell them apart) their packages alone
    const own = pkgs.filter((p) => g.some((d) => d.pkg === `${p.name}@${p.version}`));
    const alone = !!skip.length && !rustdoc && sameFeatures(ctx.cwd, ctx.meta, pkgs, own, env);
    const all = ['test', '--no-fail-fast', ...pFlags, '--doc'];
    const bySkips = skip.length && !rustdoc && !alone && !names.length ? (docDirs(ctx, want, skip) ?? (await docSkips(ctx, all, runEnv, want))) : undefined;
    const among = !skip.length || !!rustdoc || (!alone && (!!bySkips || names.length > 0));
    const args = among ? all : ['test', '--no-fail-fast', ...own.flatMap((p) => ['-p', `${p.name}@${p.version}`]), '--doc'];
    const how = { skipDocs: among ? skip : [], hide: among && !rustdoc };
    const head = ['--', `--test-threads=${threads}`, ...(bySkips ?? [])];
    const tail = [...head, ...(names.length ? await namedOnly(ctx, [...args, ...head], runEnv, names) : [])];
    if (!coverage) {
      if ((await cargo([...args, ...tail], runEnv, ctx, how)).code !== 0) ok = false;
      continue;
    }
    mkdirSync(dir);
    const r = await cargo([...args, ...ours.flags, ...tail], runEnv, ctx, { keep: true, ...how });
    if (each) await docProfiles(r.text, dir, coverage, d, ours.chain(join(ctx.cwd, 'target', ours.triple ?? '')), work);
    else keepDocObjects(dir, coverage, d.pkg);
    if (r.code !== 0) ok = false;
  }
  return ok;
}

/*
 * rustdoc splits the test arguments cargo hands it at spaces, and a doc test's name has them
 * (crates/b/src/lib.rs - f (line 1)): libtest's filters there are parts of names without spaces,
 * a test runs when one of them is in its name (else when there is none), unless one of --skip's is.
 */

/**
 * The doc tests of the crates want and not of those skip, in one cargo test of all the packages, by
 * their packages' directories from the workspace's (rustdoc names a doc test by its file from there):
 * --skip the others' (crates/b/), else (the workspace's own package is one of them: its files have
 * no directory of their own) only the crates' own as filters. Only where every name is known to
 * hold its crate's directory and none another's (docNames); undefined else: then by their listed
 * names (docSkips).
 */
function docDirs({ meta, pkgs }, want, skip) {
  const dirOf = new Map();
  for (const p of pkgs) {
    const d = relative(meta.workspace_root, dirname(p.manifest_path));
    for (const t of p.targets) if (kindOf(t) === 'lib' && t.doctest) dirOf.set(crateOf(t), { dir: d ? `${d}${sep}` : '', t });
  }
  const w = [...want].map((c) => dirOf.get(c));
  const u = skip.map((c) => dirOf.get(c));
  if ([...w, ...u].some((x) => !x)) return undefined;
  // (a filter in a name of a crate: within its directory, or across that directory's end)
  const hits = (f, d) => d.includes(f) || [...f].some((_, k) => k > 0 && d.endsWith(f.slice(0, k)));
  const fine = (fs, others) =>
    fs.every((x) => x.dir && !/\s/.test(x.dir) && !x.dir.startsWith('..')) &&
    fs.every((x) => docNames(meta.workspace_root, x.t, [])) &&
    others.every((o) => fs.every((x) => !hits(x.dir, o.dir)) && docNames(meta.workspace_root, o.t, fs.map((x) => x.dir)));
  if (fine(u, w)) return u.flatMap((x) => ['--skip', x.dir]);
  if (fine(w, u)) return w.map((x) => x.dir);
  return undefined;
}

/**
 * Whether the names of a library's doc tests are known to be within its directory and to hold none
 * of others (directories from the workspace's): rustdoc names a doc test by the file its comment is
 * in, from the workspace's directory, a module's file by a #[path] from its file's directory, and a
 * file include! takes by the path it gives (absolute from OUT_DIR, say). So its sources (those of
 * its root's directory, and of each #[path]) take no file by include! but by a relative path of
 * literal text, and none by an absolute #[path]; and no name they make holds one of others.
 */
function docNames(ws, t, others) {
  const seen = new Set();
  const files = [];
  const walk = (d) => {
    for (const e of readdirOr(d)) {
      const f = join(d, e);
      let st;
      try {
        st = statSync(f);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(f);
      else if (e.endsWith('.rs')) files.push(f);
    }
  };
  walk(dirname(t.src_path));
  for (let i = 0; i < files.length; i++) {
    const f = resolve(files[i]);
    if (seen.has(f)) continue;
    seen.add(f);
    let text;
    try {
      text = readFileSync(f, 'utf8');
    } catch {
      return false;
    }
    const here = relative(ws, dirname(f));
    for (const m of text.matchAll(/#\s*\[\s*path\s*=\s*"([^"]*)"|\binclude!\s*\(\s*(?:"([^"]*)"\s*\))?/g)) {
      const lit = m[1] ?? m[2];
      if (lit === undefined || isAbsolute(lit)) return false;
      // (rustdoc keeps the path as it is: crates/a/src/../../shared/x.rs)
      const name = `${here}${sep}${lit}`;
      if (others.some((o) => name.includes(o))) return false;
      if (m[1] !== undefined) files.push(resolve(dirname(f), lit));
    }
  }
  return true;
}

/**
 * The doc tests of the crates want alone, in one cargo test of all the packages (args: its cargo
 * test --doc), by their names as it lists them (under each library's Doc-tests line; a name is the
 * file's from the workspace's directory, absolute for a file include! takes by its path, from
 * OUT_DIR): --skip, for each of the others', a part of its name that none of want's has; else (one
 * has none) as filters, for each of want's, a part that none of the others' has. Undefined when the
 * names do not tell them apart (one in both) or cargo cannot list them.
 */
async function docSkips(ctx, args, env, want) {
  const listed = await cargo([...args, '--', '--list'], env, ctx, { sink: () => {}, keep: true });
  if (listed.code !== 0) return undefined;
  const mine = [];
  const others = [];
  let into;
  for (const l of listed.text.split('\n')) {
    const d = /^\s*Doc-tests (\S+)$/.exec(l);
    if (d) into = want.has(d[1]) ? mine : others;
    else if (into && l.endsWith(': test')) into.push(l.slice(0, -': test'.length));
  }
  // a part of each name of from (no spaces: rustdoc splits there) in none of against
  const parts = (from, against) => {
    const out = [];
    for (const n of from) {
      if (out.some((x) => n.includes(x))) continue;
      const part = n.split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length).find((x) => against.every((m) => !m.includes(x)));
      if (!part) return undefined;
      out.push(part);
    }
    return out;
  };
  const skips = parts(others, mine);
  if (skips) return skips.flatMap((x) => ['--skip', x]);
  return mine.length ? parts(mine, others) : undefined;
}

/**
 * The selected doc tests (names) alone: the others that cargo test (args, with its filters) lists
 * skipped, each by a part of its name that none of those has (its file, its item, its line). As
 * the names' parts when it lists none (which would run more of them).
 */
async function namedOnly(ctx, args, env, names) {
  const at = args.indexOf('--');
  const listed = await cargo([...args.slice(0, at), '--', ...args.slice(at + 1).filter((x) => !x.startsWith('--test-threads=')), '--list'], env, ctx, { sink: () => {}, keep: true });
  const all = listed.code === 0 ? listed.text.split('\n').flatMap((l) => (l.endsWith(': test') ? [l.slice(0, -': test'.length)] : [])) : [];
  if (!all.length) return names;
  const mine = new Set(names);
  const skips = new Set();
  for (const n of all) {
    if (mine.has(n) || [...skips].some((x) => n.includes(x))) continue;
    const part = n.split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length).find((x) => names.every((m) => !m.includes(x)));
    if (part) skips.add(part);
  }
  return [...skips].flatMap((x) => ['--skip', x]);
}

/**
 * Our rustdoc (src/cargo-rustdoc.sh, where there is sh): rustdoc, but a doc test run (--test) of a
 * crate that PROCTOR_RUSTDOC_SKIP names runs nothing. The project's rustdoc behind it: RUSTDOC,
 * build.rustdoc, else rustdoc.
 */
function rustdocOf({ cwd, work }, i) {
  if (!SH) return undefined;
  const path = join(work, `rustdoc-${i}`);
  copyFileSync(RUSTDOC_SH, path);
  chmodSync(path, 0o755);
  const set = configValue(cwd, ['build', 'rustdoc']);
  const real = process.env.RUSTDOC ?? (set ? (/[\\/]/.test(set.value) ? resolve(set.base, set.value) : set.value) : 'rustdoc');
  return { path, real };
}

// ---- runners ------------------------------------------------------------------------------------

/**
 * Our runner, as cargo takes it, and the project's, to run a binary through. Without one of the
 * project's, ours is target.'cfg(all())'.runner (--config, an array: a path may have spaces). With
 * one, ours is each triple's, its first argument --proctor-chain=FILE, the project's runner of that
 * triple (an argument a line), so that each binary goes through its own: --config
 * target.<triple>.runner where the project's is a cfg one (a triple's runner comes before the cfg
 * ones), CARGO_TARGET_<TRIPLE>_RUNNER where it is the triple's (the environment comes before the
 * files, and two --config values would merge), a string of paths without spaces, which the
 * binaries see as it was (restore: PROCTOR_CARGO_RESTORE, NAME=VALUE or NAME, unset, a line each).
 */
function runners(cwd, work, env0 = process.env) {
  const mine = SH ? ['sh', RUN_SH] : [process.execPath, SELF, '--capture'];
  const files = configFiles(cwd, env0).map((f) => ({ f, entries: tomlEntries(f) }));
  const envRunner = (t) => `CARGO_TARGET_${t.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_RUNNER`;
  const hasEnv = Object.keys(env0).some((k) => /^CARGO_TARGET_.+_RUNNER$/.test(k));
  const hasFile = files.some(({ entries }) => entries.some((e) => e.key[0] === 'target' && e.key[2] === 'runner'));
  if (!hasEnv && !hasFile) return { flags: ['--config', `target.'cfg(all())'.runner=${JSON.stringify(mine)}`], env: {}, restore: {}, chain: () => undefined };
  // the triples cargo builds for: --target is the adapter's to give, CARGO_BUILD_TARGET, build.target, else the host
  const fromFiles = (key) => {
    for (const { f, entries } of files) {
      const e = entries.find((x) => x.key.length === key.length && x.key.every((k, i) => k === key[i]));
      if (e) return { value: e.value, base: dirname(dirname(f)) };
    }
  };
  const bt = env0.CARGO_BUILD_TARGET?.split(/\s+/).filter(Boolean) ?? [fromFiles(['build', 'target'])?.value].flat().filter(Boolean);
  const rustc = env0.RUSTC ?? 'rustc';
  const triples = bt.length ? bt.map((t) => (t.endsWith('.json') ? basename(t, '.json') : t)) : [/^host: (\S+)$/m.exec(spawnSync(rustc, ['-vV'], { encoding: 'utf8' }).stdout ?? '')?.[1] ?? 'unknown'];
  const flags = [];
  const env = {};
  const restore = [];
  const chains = new Map();
  for (const [i, triple] of triples.entries()) {
    // the triple's: the environment's, then the deepest file's
    const own = env0[envRunner(triple)] !== undefined ? { value: env0[envRunner(triple)], base: cwd, env: true } : fromFiles(['target', triple, 'runner']);
    let project = own;
    if (!own) {
      // the cfg ones: cargo refuses two that match
      const cfgs = new Map();
      for (const { f, entries } of [...files].reverse()) for (const e of entries) if (e.key[0] === 'target' && e.key[2] === 'runner' && e.key.length === 3 && e.key[1].startsWith('cfg(')) cfgs.set(e.key[1], { value: e.value, base: dirname(dirname(f)) });
      if (cfgs.size) {
        const facts = cfgFacts(rustc, triple);
        const matching = [...cfgs].filter(([k]) => cfgMatches(k, facts));
        if (matching.length > 1) return { error: `several matching instances of \`target.'cfg(..)'.runner\` in configurations: ${matching.map(([k]) => k).join(', ')}` };
        project = matching[0]?.[1];
      }
    }
    const arg = [];
    if (project) {
      const chain = pathAndArgs(project);
      chains.set(triple, chain);
      const file = join(work, `chain-${i}`);
      writeFileSync(file, chain.join('\n'));
      arg.push(`--proctor-chain=${file}`);
    }
    if (own) {
      let ours = [...mine, ...arg];
      if (ours.some((p) => /\s/.test(p))) {
        // the environment's runner is a string, split at spaces: our script where its path has none
        if (!SH || /\s/.test(work)) return { error: `cannot run the binaries through the project's runner (${envRunner(triple)}): the path of ours has spaces` };
        const copy = join(work, 'cargo-run.sh');
        if (!existsSync(copy)) copyFileSync(RUN_SH, copy);
        ours = ['sh', copy, ...arg];
      }
      const name = envRunner(triple);
      env[name] = ours.join(' ');
      restore.push(env0[name] !== undefined ? `${name}=${env0[name]}` : name);
    } else flags.push('--config', `target.${JSON.stringify(triple)}.runner=${JSON.stringify([...mine, ...arg])}`);
  }
  const chain = (exe) => (chains.size <= 1 && triples.length <= 1 ? [...chains.values()][0] : [...chains].find(([t]) => exe.split(/[\\/]/).includes(t))?.[1]);
  return { flags, env, restore: restore.length ? { PROCTOR_CARGO_RESTORE: restore.join('\n') } : {}, chain, ...(triples.length > 1 ? { triple: triples[0] } : {}) };
}

/** a value of the config files cargo reads from here (the deepest first's), and the directory its paths are from */
function configValue(cwd, key, env = process.env) {
  for (const f of configFiles(cwd, env)) {
    const e = tomlEntries(f).find((x) => x.key.length === key.length && x.key.every((k, i) => k === key[i]));
    if (e) return { value: e.value, base: dirname(dirname(f)) };
  }
}

/** a runner's program and arguments, as cargo takes them: a string split at spaces; a program with a path in it from the directory of the file's .cargo (the working directory's for the environment) */
function pathAndArgs({ value, base }) {
  const [prog, ...args] = Array.isArray(value) ? value : String(value).split(/\s+/).filter(Boolean);
  return [/[\\/]/.test(prog) ? resolve(base, prog) : prog, ...args];
}

/** the config files cargo reads from here, the deepest first: .cargo/config (else config.toml) up the directories, then $CARGO_HOME's */
function configFiles(cwd, env = process.env) {
  const out = [];
  const pick = (d) => ['config', 'config.toml'].map((f) => join(d, f)).find((f) => existsSync(f));
  for (let d = resolve(cwd); ; d = dirname(d)) {
    const f = pick(join(d, '.cargo'));
    if (f) out.push(f);
    if (dirname(d) === d) break;
  }
  const home = pick(env.CARGO_HOME ?? join(homedir(), '.cargo'));
  if (home && !out.includes(home)) out.push(home);
  return out;
}

/**
 * A TOML file's key/value pairs, each key whole (its table's, then its own; an inline table's keys
 * as its pairs'): enough of TOML for cargo's target runners and build target. Nothing where it does not parse.
 */
function tomlEntries(file) {
  const text = readFileSync(file, 'utf8');
  let i = 0;
  const out = [];
  const ws = () => {
    while (text[i] === ' ' || text[i] === '\t') i++;
  };
  const blank = () => {
    for (;;) {
      ws();
      if (text[i] === '#') while (i < text.length && text[i] !== '\n') i++;
      if (text[i] !== '\n' && text[i] !== '\r') return;
      i++;
    }
  };
  const ESC = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', e: '\x1b' };
  const str = () => {
    const q = text[i];
    const long = text.startsWith(q.repeat(3), i);
    i += long ? 3 : 1;
    if (long && text[i] === '\n') i++;
    let s = '';
    while (i < text.length && !(long ? text.startsWith(q.repeat(3), i) && text[i + 3] !== q : text[i] === q)) {
      if (!long && text[i] === '\n') throw new Error('newline in a string');
      if (q === '"' && text[i] === '\\') {
        const c = text[i + 1];
        i += 2;
        if (c === 'u' || c === 'U') {
          const n = c === 'u' ? 4 : 8;
          s += String.fromCodePoint(Number.parseInt(text.slice(i, i + n), 16));
          i += n;
        } else if (long && (c === '\n' || c === ' ' || c === '\r')) blank();
        else s += ESC[c] ?? c;
        continue;
      }
      s += text[i++];
    }
    i += long ? 3 : 1;
    return s;
  };
  const key = () => {
    const parts = [];
    for (;;) {
      ws();
      if (text[i] === '"' || text[i] === "'") parts.push(str());
      else {
        const m = /^[A-Za-z0-9_-]+/.exec(text.slice(i, i + 256));
        if (!m) throw new Error(`a key at ${i}`);
        parts.push(m[0]);
        i += m[0].length;
      }
      ws();
      if (text[i] !== '.') return parts;
      i++;
    }
  };
  const put = (k, v) => {
    if (v?.table) for (const [kk, vv] of v) put([...k, ...kk], vv);
    else out.push({ key: k, value: v });
  };
  const value = () => {
    ws();
    if (text[i] === '"' || text[i] === "'") return str();
    if (text[i] === '[') {
      i++;
      const xs = [];
      for (;;) {
        blank();
        if (text[i] === ']') {
          i++;
          return xs;
        }
        xs.push(value());
        blank();
        if (text[i] === ',') i++;
      }
    }
    if (text[i] === '{') {
      i++;
      const pairs = [];
      for (;;) {
        ws();
        if (text[i] === '}') {
          i++;
          return Object.assign(pairs, { table: true });
        }
        const k = key();
        if (text[i++] !== '=') throw new Error(`= at ${i}`);
        pairs.push([k, value()]);
        ws();
        if (text[i] === ',') i++;
      }
    }
    const m = /^[^,\]}\s#]+/.exec(text.slice(i, i + 256));
    if (!m) throw new Error(`a value at ${i}`);
    i += m[0].length;
    return m[0];
  };
  try {
    let table = [];
    for (;;) {
      blank();
      if (i >= text.length) return out;
      if (text[i] === '[') {
        const many = text[i + 1] === '[';
        i += many ? 2 : 1;
        table = key();
        i += many ? 2 : 1;
        continue;
      }
      const k = key();
      if (text[i++] !== '=') throw new Error(`= at ${i}`);
      const v = value();
      put([...table, ...k], v);
    }
  } catch {
    return [];
  }
}

/** what rustc says of a target: its cfg names, and the values of each */
function cfgFacts(rustc, triple) {
  const facts = new Map();
  for (const l of (spawnSync(rustc, ['--print', 'cfg', '--target', triple], { encoding: 'utf8' }).stdout ?? '').split('\n')) {
    const m = /^([A-Za-z_][\w]*)(?:="(.*)")?$/.exec(l.trim());
    if (m) facts.set(m[1], [...(facts.get(m[1]) ?? []), m[2]]);
  }
  return facts;
}

/** whether cfg(..) holds of a target: all(..), any(..), not(..), a name, name = "value" */
function cfgMatches(expr, facts) {
  let i = 0;
  const s = expr;
  const ws = () => {
    while (/\s/.test(s[i] ?? '')) i++;
  };
  const ident = () => {
    ws();
    const m = /^[A-Za-z_][\w]*/.exec(s.slice(i));
    if (!m) throw new Error(`cfg: a name at ${i} of ${s}`);
    i += m[0].length;
    return m[0];
  };
  const list = () => {
    ws();
    if (s[i++] !== '(') throw new Error(`cfg: ( at ${i} of ${s}`);
    const xs = [];
    for (;;) {
      ws();
      if (s[i] === ')') {
        i++;
        return xs;
      }
      xs.push(pred());
      ws();
      if (s[i] === ',') i++;
    }
  };
  const pred = () => {
    const name = ident();
    ws();
    if (name === 'all' && s[i] === '(') return list().every(Boolean);
    if (name === 'any' && s[i] === '(') return list().some(Boolean);
    if (name === 'not' && s[i] === '(') return !list()[0];
    if (s[i] === '=') {
      i++;
      ws();
      const q = s.indexOf('"', i + 1);
      const v = s.slice(i + 1, q);
      i = q + 1;
      return (facts.get(name) ?? []).includes(v);
    }
    return facts.has(name);
  };
  try {
    if (ident() !== 'cfg') return false;
    return list()[0] ?? false;
  } catch {
    return false;
  }
}

// ---- our runner without sh ----------------------------------------------------------------------

/** src/cargo-run.sh's three ways, without sh */
function capture(argv) {
  let chain = [];
  if (argv[0]?.startsWith('--proctor-chain=')) {
    chain = readFileSync(argv[0].slice('--proctor-chain='.length), 'utf8').split('\n');
    argv = argv.slice(1);
  }
  const ours = {};
  const env = {};
  for (const [k, v] of Object.entries(process.env)) (k.startsWith('PROCTOR_CARGO_') ? ours : env)[k] = v;
  for (const kv of ours.PROCTOR_CARGO_RESTORE?.split('\n') ?? []) {
    const i = kv.indexOf('=');
    if (i > 0) env[kv.slice(0, i)] = kv.slice(i + 1);
    else if (kv) delete env[kv];
  }
  const envText = () => Object.entries(env).map(([k, v]) => `${k}=${v}\0`).join('');
  const record = (f) => {
    writeFileSync(`${f}.cwd`, `${process.cwd()}\n`);
    writeFileSync(`${f}.argv`, argv.map((x) => `${x}\0`).join(''));
    writeFileSync(`${f}.env`, envText());
  };
  const exec = (args, e) => {
    const [x, ...rest] = [...chain, ...args];
    const r = spawnSync(x, rest, { stdio: 'inherit', env: e });
    if (r.error) process.stderr.write(`${r.error.message}\n`);
    return r.status ?? (r.signal ? 128 + (constants.signals[r.signal] ?? 0) : 101);
  };
  if (ours.PROCTOR_CARGO_CAPTURE) return record(join(ours.PROCTOR_CARGO_CAPTURE, basename(argv[0])));
  // (rustdoc's doc tests: it says how they ended)
  const doc = /^rust_out(\.exe)?$/.test(basename(argv[0]));
  if (ours.PROCTOR_CARGO_DOC && (!ours.PROCTOR_CARGO_EXEC || doc)) {
    if (!existsSync(ours.PROCTOR_CARGO_DOC)) process.exit(101);
    let d = join(ours.PROCTOR_CARGO_DOC, String(process.pid));
    for (;;) {
      try {
        mkdirSync(d);
        break;
      } catch (e) {
        if (e.code !== 'EEXIST') process.exit(101);
        d += '_';
      }
    }
    copyFileSync(argv[0], join(d, 'object'));
    writeFileSync(join(d, 'cwd'), `${process.cwd()}\n`);
    writeFileSync(join(d, 'env'), envText());
    process.exit(exec(argv, ours.PROCTOR_CARGO_DOC_TOP ? env : { ...env, LLVM_PROFILE_FILE: join(d, '%m-%p.profraw') }));
  }
  if (!ours.PROCTOR_CARGO_EXEC || doc) process.exit(exec(argv, env));
  const t = ours.PROCTOR_CARGO_THREADS;
  const libtest = !!ours.PROCTOR_CARGO_LIBTEST || isLibtest(argv[0]);
  // --test-threads=K, ours: for libtest's binaries, not for the others
  const args = libtest ? [...argv, ...(t ? [`--test-threads=${t}`] : [])] : argv.filter((x, i) => i === 0 || x !== ours.PROCTOR_CARGO_STRIP);
  const f = join(ours.PROCTOR_CARGO_EXEC, basename(argv[0]));
  // the thread that ends it (src/cargo-exit.c), through the project's runner too
  const pre = libtest ? ours.PROCTOR_CARGO_PRELOAD : undefined;
  const s = exec(args, pre ? withExit(pre, env, `${f}.exit`, argv[0]) : env);
  if (s !== 0) {
    record(f);
    writeSync(1, `${MARK}${s} ${basename(argv[0])}\n`);
    const wait = new Int32Array(new SharedArrayBuffer(4));
    while (!existsSync(`${f}.go`)) Atomics.wait(wait, 0, 0, 5);
  }
  process.exit(s);
}

// ---- the test that ends a binary ----------------------------------------------------------------

/**
 * an environment that preloads src/cargo-exit.c's library (pre) for the binary exe (not a runner on
 * the way): its word in file (the thread that ended it), where file is given; the files it reads in
 * the directory reads (reads-<pid>.txt), where that is
 */
function withExit(pre, env, file, exe, reads) {
  return {
    ...env,
    ...(file ? { PROCTOR_CARGO_EXIT_FILE: file } : {}),
    ...(reads ? { PROCTOR_CARGO_READS: reads } : {}),
    PROCTOR_CARGO_EXIT_EXE: resolve(exe),
    LD_PRELOAD: env.LD_PRELOAD ? `${pre} ${env.LD_PRELOAD}` : pre,
    ...(env.LD_PRELOAD !== undefined ? { PROCTOR_CARGO_EXIT_LD: env.LD_PRELOAD } : {}),
  };
}

/**
 * src/cargo-exit.c's library for a run: exit, for the thread that ends a binary of libtest when it
 * runs several tests at once (threads > 1); reads, for the files the binaries read with coverage
 * (the map's: src/coverage.ts, readLlvm)
 */
function preloads(cwd, env, threads, coverage) {
  const pre = threads > 1 || coverage ? exitPreload(cwd, env) : undefined;
  return { exit: threads > 1 ? pre : undefined, reads: coverage ? pre : undefined, coverage };
}

/**
 * the thread that ended a binary, as src/cargo-exit.c wrote it: the test's number in the order
 * libtest starts them (-1: none), the name it was first given and the one it had (their first 15 bytes)
 */
function threadOf(file) {
  let b;
  try {
    b = readFileSync(file);
  } catch {
    return undefined;
  }
  const i = b.indexOf(10);
  const j = i < 0 ? -1 : b.indexOf(10, i + 1);
  if (j < 0) return undefined;
  const k = b.indexOf(10, j + 1);
  // then each number's first name, a line each
  const names = [];
  for (let at = k; at >= 0; ) {
    const e = b.indexOf(10, at + 1);
    names.push(b.subarray(at + 1, e < 0 ? b.length : e));
    at = e;
  }
  return { number: Number(b.subarray(0, i).toString()), first: b.subarray(i + 1, j), now: b.subarray(j + 1, k < 0 ? b.length : k), names };
}

/**
 * the test of each thread number, the names lined up with the tests in the order libtest starts them
 * (a thread main started that is not one of theirs, unnamed or named otherwise, has none)
 */
function testsByNumber(ran, names) {
  const out = [];
  let i = 0;
  for (const [n, bytes] of names.entries()) if (i < ran.length && named(ran[i], bytes)) out[n] = ran[i++];
  return out;
}

/** whether a test's name begins with a thread's name (its bytes: the kernel cuts a name at 15, maybe within a character) */
function named(name, bytes) {
  if (!bytes?.length) return false;
  const n = Buffer.from(name);
  return n.length === bytes.length ? n.equals(bytes) : bytes.length === 15 && n.length > 15 && n.subarray(0, 15).equals(bytes);
}

/**
 * src/cargo-exit.c, built (cc), for the binaries of libtest to say which test's thread ended them:
 * on Linux, for binaries of this machine's kind (a target triple of its architecture and Linux: one
 * of another would not load it; through the project's runner too, which passes it on), without a
 * sanitizer (which wants its own library first), kept in the cache (src/cargo-meta.mjs) by its
 * source. Undefined where it cannot be: then a test that ends its binary is found by running the
 * binary's tests again one at a time (ending).
 */
function exitPreload(cwd, env) {
  if (process.platform !== 'linux' || env.PROCTOR_CARGO_NO_EXIT) return undefined;
  const bt = env.CARGO_BUILD_TARGET?.split(/\s+/).filter(Boolean) ?? [configValue(cwd, ['build', 'target'], env)?.value].flat().filter(Boolean);
  const arch = { x64: 'x86_64', arm64: 'aarch64', ia32: 'i686', ppc64: 'powerpc64le', riscv64: 'riscv64', loong64: 'loongarch64' }[process.arch] ?? process.arch;
  if (!bt.every((t) => typeof t === 'string' && !t.endsWith('.json') && t.startsWith(`${arch}-`) && t.includes('-linux-'))) return undefined;
  if (/sanitizer/.test(`${env.RUSTFLAGS ?? ''} ${env.CARGO_ENCODED_RUSTFLAGS ?? ''}`)) return undefined;
  let src;
  try {
    src = readFileSync(EXIT_C);
  } catch {
    return undefined;
  }
  const dir = cacheDir(env);
  const so = join(dir, `cargo-exit-${process.arch}-${createHash('sha1').update(src).digest('hex').slice(0, 16)}.so`);
  // a path in LD_PRELOAD ends at a space or a colon
  if (/[\s:]/.test(so)) return undefined;
  if (existsSync(so)) return so;
  try {
    mkdirSync(dir, { recursive: true });
    const tmp = `${so}.${process.pid}`;
    // (dlsym: libdl where the C library does not hold it)
    const cc = (more) => spawnSync('cc', ['-shared', '-fPIC', '-O2', '-o', tmp, EXIT_C, ...more], { stdio: 'ignore' }).status === 0;
    if (!cc([]) && !cc(['-ldl'])) return undefined;
    renameSync(tmp, so);
    return so;
  } catch {
    return undefined;
  }
}

// ---- doc tests ----------------------------------------------------------------------------------

/**
 * The doc tests' profiles, apart (coverage DIR/NNNN with its test.json, the binaries under
 * DIR/objects, src/coverage.ts readLlvm): a merged binary's tests (edition 2024) each run alone again;
 * a binary of one doc test is the test it is, by its code: rustdoc names the function it wraps a doc
 * test's code in after its file and line (_doctest_main_src_lib_rs_12_0, for src/lib.rs's at line
 * 12); one with a main of its own is the doc test of its file whose fence comes last before the first
 * line of its main (llvm-cov's), or the one left. The others have no profile of their own.
 */
async function docProfiles(text, dir, coverage, d, runner, work) {
  const ran = readdirOr(dir)
    .sort()
    .map((x) => join(dir, x))
    .filter((r) => existsSync(join(r, 'object')));
  if (!ran.length) return;
  let n = readdirOr(coverage).filter((x) => /^\d{4}$/.test(x)).length;
  const objects = join(coverage, 'objects');
  mkdirSync(objects, { recursive: true });
  const keep = (from, tag) => copyFileSync(join(from, 'object'), join(objects, `doc-${d.pkg.replace(/[^\w.-]/g, '_')}-${tag}`));
  const apart = (name) => {
    const to = join(coverage, String(++n).padStart(4, '0'));
    mkdirSync(to, { recursive: true });
    writeFileSync(join(to, 'test.json'), JSON.stringify({ file: d.libSrc, name: [name] }));
    return to;
  };
  const envOf = (r) => {
    const env = {};
    for (const kv of readFileSync(join(r, 'env'), 'utf8').split('\0')) {
      const at = kv.indexOf('=');
      if (at > 0 && !/^(PROCTOR_CARGO_|RUSTDOC_DOCTEST_|LLVM_PROFILE_FILE=)/.test(kv)) env[kv.slice(0, at)] = kv.slice(at + 1);
    }
    return env;
  };
  // a merged binary runs its doc tests in its process (its arguments it does not take), or its n-th
  // alone with RUSTDOC_DOCTEST_RUN_NB_TEST=n, n in the order of their names
  const merged = ran.filter((r) => isLibtest(join(r, 'object')));
  const inMerged = new Set();
  for (const r of merged) {
    keep(r, `m${basename(r)}`);
    const b = { exe: join(r, 'object'), runner };
    const env = envOf(r);
    const cwd = readFileSync(join(r, 'cwd'), 'utf8').replace(/\n$/, '');
    const all = await run(b, [], { cwd, env: { ...env, LLVM_PROFILE_FILE: join(r, 'all-%p.profraw') }, quiet: true });
    // (a no_run one is there too, and runs nothing)
    const tests = [...all.text.matchAll(/^test (.+?)((?: - (?:should panic|compile fail|compile))*) \.\.\. (ok|FAILED|ignored)/gm)].map((m) => ({ name: m[1], runs: m[3] !== 'ignored' && !m[2].includes('compile') }));
    tests.sort((x, y) => Buffer.compare(Buffer.from(x.name), Buffer.from(y.name)));
    for (const [nb, t] of tests.entries()) {
      inMerged.add(t.name);
      if (!t.runs || (d.names && !d.names.some((x) => t.name.includes(x)))) continue;
      const to = apart(t.name);
      await run(b, [], { cwd, env: { ...env, RUSTDOC_DOCTEST_RUN_NB_TEST: String(nb), LLVM_PROFILE_FILE: join(to, '%m-%p.profraw') } });
    }
  }
  // the doc tests whose binaries ran: not an ignored one, a compile one (no_run, compile_fail), one
  // that did not compile, nor a merged one
  const failures = new Map();
  for (const m of text.matchAll(/^---- (.+?) stdout ----\n([\s\S]*?)(?=\n---- |\nfailures:\n)/gm)) failures.set(m[1], m[2]);
  const left = new Map();
  for (const m of text.matchAll(/^test (.+?) \.\.\. (ok|FAILED|ignored)/gm)) {
    if (m[2] === 'ignored' || / - compile( fail)?$/.test(m[1])) continue;
    if (m[2] === 'FAILED' && /Couldn't compile the test/.test(failures.get(m[1]) ?? '')) continue;
    const name = m[1].replace(/ - should panic$/, '');
    const at = /^(.+?\.rs) - .* \(line (\d+)\)$/.exec(name);
    if (at && !inMerged.has(name)) left.set(name, { file: at[1], line: Number(at[2]), key: `${at[1].replace(/[^A-Za-z0-9]/g, '_')}_${at[2]}_` });
  }
  const found = new Map();
  const take = (r, name) => {
    found.set(r, name);
    left.delete(name);
  };
  const alone = ran.filter((r) => !merged.includes(r));
  for (const r of alone) {
    const marks = doctestMarks(join(r, 'object'));
    const its = [...left].filter(([, t]) => marks.some((m) => m.startsWith(t.key)));
    if (its.length === 1) take(r, its[0][0]);
  }
  let unknown = alone.filter((r) => !found.has(r));
  if (unknown.length === 1 && left.size === 1) take(unknown[0], [...left.keys()][0]);
  unknown = alone.filter((r) => !found.has(r));
  if (unknown.length && left.size) {
    const tools = { profdata: llvmTool('llvm-profdata'), cov: llvmTool('llvm-cov') };
    for (const r of unknown) {
      const at = mainLine(r, tools, work);
      if (!at) continue;
      const its = [...left].filter(([, t]) => (at.file === t.file || at.file.endsWith(`/${t.file}`) || at.file.endsWith(`\\${t.file}`)) && t.line < at.line).sort(([, x], [, y]) => y.line - x.line);
      if (its.length) take(r, its[0][0]);
    }
  }
  for (const [r, name] of found) {
    keep(r, basename(r));
    const to = apart(name);
    for (const f of readdirOr(r)) if (f.endsWith('.profraw')) copyFileSync(join(r, f), join(to, f));
  }
}

/** what follows rustdoc's _doctest_main_ in a binary (its wrapper of a doc test's code: file, line, n) */
function doctestMarks(file) {
  const buf = readFileSync(file);
  const tag = Buffer.from('_doctest_main_');
  const out = new Set();
  const word = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
  for (let i = buf.indexOf(tag); i >= 0; i = buf.indexOf(tag, i + tag.length)) {
    let j = i + tag.length;
    while (j < buf.length && j - i < 512 && word(buf[j])) j++;
    out.add(buf.toString('latin1', i + tag.length, j));
  }
  return [...out];
}

/** a doc test binary's main (rust_out::main): its file and first line, by llvm-cov, from its profile */
function mainLine(r, tools, work) {
  const raws = readdirOr(r)
    .filter((f) => f.endsWith('.profraw'))
    .map((f) => join(r, f));
  if (!raws.length) return undefined;
  const merged = join(work, `main-${basename(r)}.profdata`);
  if (spawnSync(tools.profdata, ['merge', '-sparse', '-o', merged, ...raws], { stdio: 'ignore' }).status !== 0) return undefined;
  const x = spawnSync(tools.cov, ['export', '-format=text', '-skip-expansions', `-instr-profile=${merged}`, join(r, 'object')], { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'ignore'] });
  if (x.status !== 0) return undefined;
  try {
    const main = JSON.parse(x.stdout).data?.[0]?.functions?.find((f) => /(^|[^A-Za-z0-9_])_?ZN8rust_out4main|^rust_out::main$|8rust_out4main/.test(f.name));
    const region = main?.regions?.[0];
    return region && main.filenames?.[region[5]] !== undefined ? { file: main.filenames[region[5]], line: region[0] } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A test's raw profiles, once it ended and they pass 8 MB: those of each binary merged into
 * one indexed profile in their place, <binary id>.raws.profdata (src/coverage.ts, readLlvm, takes it
 * for that binary's). A profile llvm-profdata cannot read (a process killed while it wrote it: an
 * empty file) is left out of the merge and stays, for readLlvm to pass over.
 */
async function compactProfiles(dir) {
  // a test that starts the project's binary again and again leaves a profile of the whole binary
  // each time (newvcs's tests start nv 14 times a test, 1.7 MB a profile: 25 GB for a run of its
  // 1,083 tests)
  const limit = 8 << 20;
  const raws = readdirOr(dir).filter((f) => f.endsWith('.profraw'));
  if (raws.length < 2 || raws.reduce((a, f) => a + (statSync(join(dir, f), { throwIfNoEntry: false })?.size ?? 0), 0) < limit) return;
  const byId = new Map();
  for (const f of raws) {
    const id = rawBinaryId(join(dir, f));
    if (id) byId.set(id, [...(byId.get(id) ?? []), f]);
  }
  compactProfiles.tool ??= llvmTool('llvm-profdata');
  for (const [id, fs] of byId) {
    if (fs.length < 2) continue;
    const ok = await new Promise((done) => spawn(compactProfiles.tool, ['merge', '-sparse', '--failure-mode=all', '-o', join(dir, `${id}.raws.profdata`), ...fs.map((f) => join(dir, f))], { stdio: 'ignore' }).on('close', (c) => done(c === 0)).on('error', () => done(false)));
    if (ok) for (const f of fs) rmSync(join(dir, f), { force: true });
  }
}

/** a raw LLVM profile's first binary id (its header, versions 8 to 10: src/coverage.ts, profrawBinaryIds), hex */
function rawBinaryId(file) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const h = Buffer.alloc(24);
    if (readSync(fd, h, 0, 24, 0) < 24 || h.readBigUInt64LE(0) !== 0xff6c70726f667281n) return undefined;
    const fields = { 8: 11, 9: 14, 10: 16 }[Number(h.readBigUInt64LE(8) & 0xffffffffn)];
    if (!fields) return undefined;
    const size = Number(h.readBigUInt64LE(16));
    if (size < 8 || size > 1 << 16) return undefined;
    const b = Buffer.alloc(size);
    if (readSync(fd, b, 0, size, fields * 8) < size) return undefined;
    const n = Number(b.readBigUInt64LE(0));
    return n > 0 && 8 + n <= size ? b.subarray(8, 8 + n).toString('hex') : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * llvm-profdata and llvm-cov: the llvm-tools of the toolchain that builds here (its LLVM wrote the
 * profiles), else rustup's of any toolchain, else those on PATH (src/coverage.ts's)
 */
function llvmTool(name) {
  const env = process.env[`PROCTOR_${name.toUpperCase().replace(/-/g, '_')}`];
  if (env) return env;
  const root = spawnSync(process.env.RUSTC || 'rustc', ['--print', 'sysroot'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).stdout?.trim();
  if (root) for (const b of globSync('lib/rustlib/*/bin', { cwd: root })) if (existsSync(join(root, b, name))) return join(root, b, name);
  const home = process.env.RUSTUP_HOME ?? join(homedir(), '.rustup');
  for (const tc of globSync('toolchains/*/lib/rustlib/*/bin', { cwd: home })) if (existsSync(join(home, tc, name))) return join(home, tc, name);
  return name;
}

// ---- cargo and the binaries ---------------------------------------------------------------------

/**
 * cargo with its stderr on stdout, in the order it writes them (with sh; without, as they come), each
 * line through onLine, one after another (it may wait), what it gives to sink.
 */
function cargoStream(args, env, onLine, sink = say, cwd = process.cwd()) {
  return new Promise((done) => {
    const p = SH ? spawn('sh', ['-c', 'exec "$@" 2>&1', 'sh', 'cargo', ...args], { cwd, env, stdio: ['ignore', 'pipe', 'inherit'] }) : spawn('cargo', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let queue = Promise.resolve();
    const put = (ls) => {
      queue = queue.then(async () => {
        let out = '';
        for (const l of ls) out += (await onLine(l)) ?? '';
        if (out) sink(out);
      });
    };
    const lines = (stream) => {
      let rest = '';
      stream.setEncoding('utf8');
      stream.on('data', (d) => {
        const ls = (rest + d).split('\n');
        rest = ls.pop();
        put(ls);
      });
      stream.on('end', () => rest && put([rest]));
    };
    lines(p.stdout);
    if (p.stderr) lines(p.stderr);
    p.on('error', (e) => put([`error: ${e.message}`]));
    p.on('close', (code) => queue.then(() => done({ code: code ?? 101 })));
  });
}

/**
 * cargo test, a Running line naming its binary's source from here (cargo names it from its package's
 * directory: srcOf), a Doc-tests line the library's, none for a library whose doc tests our rustdoc
 * skips (skipDocs). With heads, the Running lines go there with their binaries; with keep, its lines
 * are kept (text).
 */
async function cargo(args, env, { cwd, srcOf, docSrc }, { heads, sink = say, keep = false, skipDocs = [], hide = false } = {}) {
  const kept = [];
  // (hide: a skipped library's doc tests ran, none of them: what libtest said of them, up to its result)
  let hiding = false;
  const r = await cargoStream(
    args,
    env,
    (l) => {
      if (hiding) {
        if (/^\s*(?:Doc-tests|Running) /.test(l)) hiding = false;
        else {
          if (l.startsWith('test result: ')) hiding = 'end';
          else if (hiding === 'end' && !l.trim()) hiding = false;
          return '';
        }
      }
      const m = RUNNING.exec(l);
      if (m) {
        const exe = resolve(cwd, m[5]);
        const src = srcOf(m[4], exe);
        const head = `${m[2]}${m[3] ?? ''}${src} (${m[5]})`;
        const before = m[1] ? `${m[1]}\n` : '';
        if (!heads) return `${before}${head}\n`;
        heads.push({ head, src, exe });
        return before;
      }
      const d = /^\s*Doc-tests (\S+)$/.exec(l);
      if (d && skipDocs.includes(d[1])) {
        hiding = hide;
        return '';
      }
      if (keep) kept.push(l);
      const lib = d && docSrc(d[1]);
      if (lib) return `     Running ${lib} (doc tests)\n`;
      return `${l}\n`;
    },
    sink,
    cwd,
  );
  return { code: r.code, text: kept.join('\n') };
}

/** what the runner recorded of a binary cargo would run: its arguments, directory and environment (without what we gave cargo for our runner: env's) */
function captured(f, base, ours) {
  if (!existsSync(`${f}.env`)) return undefined;
  const argv = readFileSync(`${f}.argv`, 'utf8').split('\0').slice(0, -1);
  const env = {};
  for (const kv of readFileSync(`${f}.env`, 'utf8').split('\0')) {
    const i = kv.indexOf('=');
    if (i > 0 && !kv.startsWith('PROCTOR_CARGO_') && !kv.startsWith('PROCTOR_GATE')) env[kv.slice(0, i)] = kv.slice(i + 1);
  }
  for (const k of Object.keys(ours)) {
    if (base[k] === undefined) delete env[k];
    else env[k] = base[k];
  }
  return { args: argv.slice(1), cwd: readFileSync(`${f}.cwd`, 'utf8').replace(/\n$/, ''), env };
}

/**
 * A binary's process (through the project's runner, if it has one): its exit status, its output
 * (stdout and stderr in the order they come, and to our stdout as they come with show) and its time.
 * What stderr writes while a line of stdout is not ended waits for that line's end: one at a time,
 * libtest writes "test NAME ... " when the test starts and its result when it ends, and a test that
 * writes to stderr itself (not through print, which libtest captures, as a test that runs the code of
 * a command does) would put that inside the line, which then says no result (newvcs: §87).
 */
function run(b, args, opts, show = false) {
  const [exe, argv] = b.runner ? [b.runner[0], [...b.runner.slice(1), b.exe, ...args]] : [b.exe, args];
  return new Promise((done) => {
    const t0 = performance.now();
    const since = Date.now();
    const chunks = [];
    // quiet: its stdout alone (a line of stderr would land inside one of stdout)
    const p = spawn(exe, argv, { ...opts, stdio: ['ignore', 'pipe', opts.quiet ? 'ignore' : 'pipe'] });
    const take = (c) => {
      chunks.push(c);
      if (show) process.stdout.write(c);
    };
    // stderr's, while stdout is inside a line
    let held = [];
    let inLine = false;
    const release = () => {
      for (const c of held) take(c);
      held = [];
    };
    p.stdout.on('data', (c) => {
      const nl = held.length ? c.indexOf(0x0a) : -1;
      if (nl >= 0 && nl < c.length - 1) {
        take(c.subarray(0, nl + 1));
        release();
        c = c.subarray(nl + 1);
      }
      take(c);
      inLine = c[c.length - 1] !== 0x0a;
      if (!inLine) release();
    });
    p.stderr?.on('data', (c) => (inLine ? held.push(c) : take(c)));
    p.on('error', (e) => take(Buffer.from(`${e.message}\n`)));
    p.on('close', (code, signal) => {
      release();
      done({ code: code ?? (signal ? 128 + (constants.signals[signal] ?? 0) : 1), text: Buffer.concat(chunks).toString('utf8'), secs: ((performance.now() - t0) / 1000).toFixed(3), since });
    });
  });
}

/**
 * libtest's or not (harness = false, which cargo says nowhere): whether it takes libtest's options,
 * as a harness that is libtest's (libtest-mimic's) does too. Read once a build: what it found is kept
 * beside the binary.
 */
function isLibtest(exe) {
  let st;
  try {
    st = statSync(exe);
  } catch {
    return false;
  }
  const dir = dirname(exe);
  let known = harness.get(dir);
  if (!known) {
    known = { file: join(dir, '.proctor-harness.json'), of: {} };
    try {
      known.of = JSON.parse(readFileSync(known.file, 'utf8'));
    } catch {}
    harness.set(dir, known);
  }
  const sig = `${st.size}:${st.mtimeMs}`;
  const k = basename(exe);
  if (known.of[k]?.sig === sig) return known.of[k].libtest;
  const libtest = holds(exe, 'test-threads');
  known.of[k] = { sig, libtest };
  try {
    const tmp = `${known.file}.${process.pid}`;
    writeFileSync(tmp, JSON.stringify(known.of));
    renameSync(tmp, known.file);
  } catch {}
  return libtest;
}

/** whether a file holds the text, read as far as it does (libtest's options come early in its binary) */
function holds(file, text) {
  const needle = Buffer.from(text);
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc((256 << 10) + needle.length);
    let carry = 0;
    for (;;) {
      const n = readSync(fd, buf, carry, buf.length - carry, null);
      if (!n) return false;
      const end = carry + n;
      if (buf.subarray(0, end).includes(needle)) return true;
      carry = Math.min(needle.length - 1, end);
      buf.copyWithin(0, end - carry, end);
    }
  } finally {
    closeSync(fd);
  }
}

/** a test as libtest writes it, passed or failed with why (since: when it started, as timed writes it) */
function asLibtest(name, ok, secs, why = '', since) {
  return (
    `\nrunning 1 test\ntest ${name} ... ${ok ? 'ok' : 'FAILED'} <${secs}s${since ? ` @${since}` : ''}>\n` +
    (ok ? '' : `\nfailures:\n\n---- ${name} stdout ----\n${why}\n\nfailures:\n    ${name}\n`) +
    `\ntest result: ${ok ? 'ok' : 'FAILED'}. ${ok ? 1 : 0} passed; ${ok ? 0 : 1} failed; 0 ignored; 0 measured; 0 filtered out; finished in ${secs}s\n\n`
  );
}

/** a program without libtest as a test named after its target: its exit status the test's */
function asTest(name, r) {
  return `${r.text}${asLibtest(name, r.code === 0, r.secs, `the program exited with status ${r.code}\n${r.text.trim()}`, r.since)}`;
}

/** whether a binary of libtest ran to its end: its result line */
function ended(text) {
  return /^test result: /m.test(text);
}

/** the tests a binary of libtest said it started and gave no result (one at a time, the one it is in) */
function started(text) {
  const done = new Set([...text.matchAll(RESULT)].map((m) => m[1]));
  return [...text.matchAll(/^test (.+?)(?: - (?:should panic|compile fail|compile|no_run))* \.\.\. /gm)].map((m) => m[1]).filter((n) => !done.has(n));
}

/**
 * A binary of libtest that ended before its tests did (process::exit, an abort): its tests without a
 * result skipped, the one it ended in did not finish, the others did not run (with K at a time, the
 * one is its thread's, thread, else it is known, from its own process, else found by running them
 * again one at a time); then the binary's own failure, named after its target. sel: the tests it
 * ran (--exact ...).
 */
async function ending(b, r, threads, work, sel = [], known, thread) {
  const quiet = { cwd: b.cwd, env: { ...b.env, LLVM_PROFILE_FILE: join(work, 'ending-%m-%p.profraw') }, quiet: true };
  // its tests (and benches, which libtest runs as tests here), as --list says
  const list = async (more) => {
    const l = await run(b, [...b.args, ...sel, ...more, '--list', '--format', 'terse'], quiet);
    return l.code === 0 ? l.text.split('\n').flatMap((x) => { const m = /^(.*): (test|bench)$/.exec(x); return m ? [{ name: m[1], bench: m[2] === 'bench' }] : []; }) : undefined;
  };
  const all = (await list([])) ?? [];
  const done = new Set([...r.text.matchAll(RESULT)].map((m) => m[1]));
  const left = all.filter((t) => !t.bench && !done.has(t.name)).map((t) => t.name);
  // the test that started and did not end (one at a time), else the one whose thread ended it
  // (src/cargo-exit.c: libtest starts a thread for each test it runs, in the order of --list less
  // the ignored ones; the name the thread was given says it is that one), else the one known (its
  // own process ended)
  // (a test's line without its result is one that started only when they ran one at a time: with
  // more, it is a result cut short as the binary ended)
  const alone = threads === 1 ? started(r.text) : [];
  let culprit = alone.at(-1) ?? (known && left.includes(known) ? known : undefined);
  if (!alone.length && thread && left.length) {
    const args = [...b.args, ...sel];
    const ignored = new Set(args.includes('--include-ignored') ? [] : ((await list(['--ignored'])) ?? []).map((t) => t.name));
    const ran = all.map((t) => t.name).filter((n) => args.includes('--ignored') === ignored.has(n) || args.includes('--include-ignored'));
    // (by the names, where they were kept: threads main started before libtest's take numbers too)
    const at = thread.number < 0 ? undefined : thread.names?.length ? testsByNumber(ran, thread.names)[thread.number] : ran[thread.number];
    const fits = (n) => (thread.first.length ? named(n, thread.first) : named(n, thread.now));
    const by = (bytes) => left.filter((n) => named(n, bytes));
    const one = (xs) => (xs.length === 1 ? xs[0] : undefined);
    culprit = (at !== undefined && left.includes(at) && fits(at) ? at : undefined) ?? one(by(thread.first)) ?? one(by(thread.now)) ?? culprit;
  }
  if (!culprit && threads > 1 && left.length) {
    const again = await run(b, [...b.args, '--test-threads=1', '--exact', ...left], quiet);
    if (!ended(again.text)) culprit = started(again.text).at(-1);
  }
  const exited = `the test binary exited with status ${r.code}`;
  let out = r.text.endsWith('\n') || !r.text ? '' : '\n';
  for (const n of left) {
    const why = n === culprit ? `the test did not finish: ${exited}` : `the test did not ${threads > 1 ? 'run or finish' : 'run'}: ${exited}${culprit ? ` during ${culprit}` : ''}`;
    out += `test ${n} ... ignored, ${why}\n`;
  }
  const how = culprit ? `during ${culprit}` : left.length ? 'before its tests ended' : 'after its tests ran';
  return out + asLibtest(b.name, false, r.secs, `${exited} ${how}\n${r.text.trim().split('\n').slice(-40).join('\n')}`);
}

/** a binary's selected tests: all of them when its own name is one (a retry of its failure), else --only's */
function selected(b) {
  return b.only?.includes(b.name) ? undefined : b.only;
}

/**
 * Whole: each binary in cargo's order with libtest's --test-threads=K and the selected tests, its
 * output as it comes. Whether every binary passed.
 */
async function whole(bins, { threads, work, exit, reads, coverage }) {
  let ok = true;
  for (const b of bins) {
    say(`${b.head}\n`);
    if (!isLibtest(b.exe)) {
      if (b.only && !b.only.includes(b.name)) {
        say(NO_TESTS);
        continue;
      }
      const r = await run(b, b.args, { cwd: b.cwd, env: b.env });
      say(asTest(b.name, r));
      if (r.code !== 0) ok = false;
      continue;
    }
    const only = selected(b);
    const sel = only ? ['--exact', ...only] : [];
    // the thread that ends it (src/cargo-exit.c), through the project's runner too
    const said = join(work, `${basename(b.exe)}.exit`);
    const pre = exit ?? reads;
    if (reads) mkdirSync(coverage, { recursive: true });
    const env = pre ? withExit(pre, b.env, exit ? said : undefined, resolve(b.cwd, b.exe), reads ? coverage : undefined) : b.env;
    const r = await run(b, [...b.args, `--test-threads=${threads}`, ...sel], { cwd: b.cwd, env }, true);
    if (r.code !== 0) ok = false;
    if (!ended(r.text) && r.code !== 0) say(await ending(b, r, threads, work, sel, undefined, threadOf(said)));
    else if (!only && b.only) say(`test ${b.name} ... ok\n`);
  }
  return ok;
}

/**
 * --each: each test of the binaries alone in its process, where and with what cargo would run its
 * binary, K at a time over all of them; a binary's Running line and its tests' output once its tests
 * are done. A test that ends its process makes the binary run whole, as cargo test runs it, for its
 * results (the test it ends in known from its own), and the tests without a result there keep no
 * profile. Whether every test passed.
 */
async function eachTest(bins, threads, coverage, work, reads) {
  let n = coverage ? readdirOr(coverage).filter((d) => /^\d{4}$/.test(d)).length : 0;
  let ok = true;
  const jobs = [];
  await Promise.all(
    bins.map(async (b) => {
      b.out = [];
      if (!isLibtest(b.exe)) {
        if (!b.only || b.only.includes(b.name)) jobs.push({ b, name: b.name, program: true });
        return;
      }
      const listed = await run(b, ['--list', '--format', 'terse'], { cwd: b.cwd, env: b.env, quiet: true });
      if (listed.code !== 0) {
        ok = false;
        b.out.push(`${listed.text}\nerror: the test binary's --list exited with status ${listed.code}\n`);
        return;
      }
      const only = selected(b);
      for (const l of listed.text.split('\n')) if (l.endsWith(': test') && (!only || only.includes(l.slice(0, -': test'.length)))) jobs.push({ b, name: l.slice(0, -': test'.length) });
    }),
  );
  // the binaries in cargo's order, their tests in their list's
  jobs.sort((x, y) => bins.indexOf(x.b) - bins.indexOf(y.b));
  for (const b of bins) b.left = jobs.filter((j) => j.b === b).length;
  // a binary's output once it and those before it are done: cargo's order, whichever ends first
  let next = 0;
  const show = (b) => {
    b.done = true;
    for (; next < bins.length && bins[next].done; next++) say(`${bins[next].head}\n${bins[next].out.length ? bins[next].out.join('') : NO_TESTS}`);
  };
  for (const b of bins) if (!b.left) show(b);
  const one = async (j) => {
    const { b, name } = j;
    let env = b.env;
    if (coverage && !j.program) {
      j.dir = join(coverage, String(++n).padStart(4, '0'));
      mkdirSync(j.dir, { recursive: true });
      writeFileSync(join(j.dir, 'test.json'), JSON.stringify({ file: b.src, name: name.split('::') }));
      env = { ...env, LLVM_PROFILE_FILE: join(j.dir, '%m-%p.profraw') };
      // the files the test reads, beside its profile
      if (reads) env = withExit(reads, env, undefined, resolve(b.cwd, b.exe), j.dir);
    }
    const r = await run(b, j.program ? b.args : ['--exact', name, '--test-threads=1', ...b.args], { cwd: b.cwd, env });
    if (j.dir) await compactProfiles(j.dir);
    j.failed = r.code !== 0;
    if (!j.program && !ended(r.text)) j.cut = b.cut = true;
    j.text = j.program ? asTest(name, r) : timed(r);
    if (--b.left) return;
    const mine = jobs.filter((x) => x.b === b);
    if (b.cut) {
      // as cargo test runs it: the binary whole, its profiles the build's
      const only = selected(b);
      const sel = only ? ['--exact', ...only] : [];
      const w = await run(b, [...b.args, `--test-threads=${threads}`, ...sel], { cwd: b.cwd, env: b.env });
      if (w.code !== 0) ok = false;
      b.out.push(w.text);
      const said = new Set([...w.text.matchAll(RESULT)].map((m) => m[1]));
      if (!ended(w.text) && w.code !== 0) b.out.push(await ending(b, w, threads, work, sel, mine.find((x) => x.cut && !said.has(x.name))?.name));
      for (const x of mine) if (x.dir && !said.has(x.name)) rmSync(x.dir, { recursive: true, force: true });
    } else {
      if (mine.some((x) => x.failed)) ok = false;
      for (const x of mine) b.out.push(x.text);
      if (!selected(b) && b.only) b.out.push(`test ${b.name} ... ok\n`);
    }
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

/**
 * a test's output with its time, its process's (stable libtest gives none), as --report-time writes
 * it; and when its process started (ms since the epoch), proctor's extension (src/results.ts)
 */
function timed(r) {
  return r.text.replace(/^(test .+? \.\.\. (?:ok|FAILED))$/m, `$1 <${r.secs}s @${r.since}>`);
}
