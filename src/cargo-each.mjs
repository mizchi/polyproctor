#!/usr/bin/env node
// cargo test for the cargo adapter, run as cargo runs it:
//
//   node src/cargo-each.mjs [--threads K] [--each] [--coverage DIR] [--only [UNIT:]NAME]... [--] UNIT...
//
// Run in a package's root or a workspace's. A unit is a target's source from here (src/lib.rs,
// src/bin/x.rs, tests/x.rs, crates/a/src/lib.rs); cargo metadata says its package and target, and
// cargo's Running line which binary is whose. For each package of the units, cargo test
// --no-fail-fast builds their targets (-p, --lib, --bin, --test) with a target runner of ours
// (src/cargo-run.sh, or this script with --capture where there is no sh), which runs nothing: it
// records each binary cargo would run, its arguments, its directory (its package's) and its
// environment (CARGO_MANIFEST_DIR, CARGO_PKG_*, CARGO_BIN_EXE_*). Once every package is built, the
// binaries run in cargo's order, there and with those, through the project's own runner if it has
// one (.cargo/config.toml's target.<triple>.runner or target.'cfg(..)'.runner,
// CARGO_TARGET_<TRIPLE>_RUNNER), then cargo test --doc runs the libraries' doc tests. As cargo test,
// nothing runs when a package does not build. When the units are one package's, all of the run's,
// run whole, one cargo test builds them all before it runs one: then our runner runs each binary as
// cargo hands it over, with nothing to record (unless it fails).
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
import { closeSync, copyFileSync, existsSync, globSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { constants, homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const say = (s) => process.stdout.write(s);
/** a doc test's name (rustdoc's: its file, the item, its line) */
const DOC_TEST = /^\S+\.rs - .* \(line \d+\)$/;
const NO_TESTS = '\nrunning 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\n';
const notBuilt = (names) => `error: ${names.length ? names.join(', ') : 'a package'} did not build, so no test runs (as cargo test)\n`;
const RUN_SH = fileURLToPath(new URL('cargo-run.sh', import.meta.url));
const SELF = fileURLToPath(import.meta.url);
/** sh runs our runner and keeps cargo's stdout and stderr in order; without it (Windows), node does */
const SH = (process.env.PROCTOR_CARGO_RUNNER ?? (process.platform === 'win32' ? 'node' : 'sh')) === 'sh';
/** a binary's Running line, as cargo writes it (after what the binary before it wrote, when that did not end its line) */
const RUNNING = /^(.*?)( {4,}Running )(unittests )?(\S+) \((.+)\)$/;
/** our runner's line, when a binary it ran failed: its exit status, the binary's file */
const MARK = '\x1eproctor-cargo-ended ';
/** a libtest result line: its name, then what libtest and rustdoc say of the test */
const RESULT = /^test (.+?)(?: - (?:should panic|compile fail|compile|no_run))* \.\.\. (?:ok|FAILED|ignored)/gm;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** what is known of the binaries of a directory (.proctor-harness.json there): whether each is libtest's, by its size and time */
const harness = new Map();

if (process.argv[2] === '--capture') capture(process.argv.slice(3));
else await main();

async function main() {
  const { values: a, positionals: units } = parseArgs({ allowPositionals: true, options: { threads: { type: 'string', default: '1' }, each: { type: 'boolean' }, coverage: { type: 'string' }, only: { type: 'string', multiple: true } } });
  const cwd = process.cwd();
  const threads = Math.max(1, Number(a.threads) || 1);
  const onlyOf = selection(a.only);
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
  const ctx = { cwd, env, ours, work, targets, threads };
  // the run's capture, for its batches (src/executor.ts): all their units, built
  const gateOut = process.env.PROCTOR_GATE_WRITE;
  if (gateOut) {
    const packs = await captureAll(ctx, byPkg, () => true, say);
    const tmp = join(gateOut, `capture.json.${process.pid}`);
    writeFileSync(tmp, JSON.stringify({ built: packs.every((p) => p.built), env: clean(env), packs }));
    renameSync(tmp, join(gateOut, 'capture.json'));
    done(packs.every((p) => p.built) ? 0 : 101);
  }
  // what a unit runs: all its tests, or the names --only gives it
  const testsOf = (u) => onlyOf(u)?.filter((n) => !DOC_TEST.test(n));
  const runs = (u) => testsOf(u)?.length !== 0;
  const docs = [];
  for (const [, mine] of byPkg) {
    const pkg = mine[0].pkg;
    const lib = mine.find(({ t }) => t.kind.includes('lib') && t.doctest);
    if (!lib) continue;
    const libSrc = relative(cwd, lib.t.src_path);
    // rustdoc matches a doc test's name as it shows it only in part (not --exact): its file and line
    // make it the only one that has it
    const names = onlyOf(libSrc)?.filter((n) => DOC_TEST.test(n));
    if (!names || names.length) docs.push({ pkg: `${pkg.name}@${pkg.version}`, names, pkgDir: dirname(pkg.manifest_path), libSrc });
  }
  let failed = false;
  // (the environment's runner of the project's: the binaries would see ours in it)
  if (!process.env.PROCTOR_GATE && !each && !a.only && byPkg.size === 1 && !ours.triple && !Object.keys(ours.env).length) {
    const mine = [...byPkg.values()][0];
    // all that cargo test tests of the package (without coverage, which its doc tests need apart): one
    // cargo test of it, its doc tests too
    const tested = mine[0].pkg.targets.filter((t) => t.test).map((t) => t.src_path);
    const all = !a.coverage && tested.length === mine.length && tested.every((x) => mine.some(({ t }) => t.src_path === x));
    if (all) docs.length = 0;
    const r = await direct(ctx, mine, all);
    if (!r.built) {
      say(notBuilt([]));
      done(101);
    }
    if (!r.ok) failed = true;
  } else {
    let packs = process.env.PROCTOR_GATE ? await fromGate(process.env.PROCTOR_GATE, byPkg, env) : undefined;
    if (packs) for (const p of packs) say(p.text);
    else packs = await captureAll(ctx, byPkg, runs, say);
    // as cargo test: a package that does not build, and none of the tests run
    const unbuilt = packs.notBuilt ?? packs.filter((p) => !p.built).map((p) => p.name);
    if (unbuilt.length) {
      say(notBuilt(unbuilt));
      done(101);
    }
    if (packs.some((p) => p.lost)) failed = true;
    const bins = packs.flatMap((p) => p.bins).filter((b) => units.includes(b.src) && runs(b.src)).map((b) => ({ ...b, only: testsOf(b.src) }));
    if (!(await (each ? eachTest(bins, threads, a.coverage, work) : whole(bins, threads, work)))) failed = true;
  }
  for (const d of docs) if (!(await docTests(ctx, d, each, a.coverage))) failed = true;
  done(failed ? 101 : 0);
}

/** --only: a test of the unit before it (UNIT:NAME, the unit's .rs then a colon), or of every unit (NAME) */
function selection(only) {
  if (!only?.length) return () => undefined;
  const any = [];
  const by = new Map();
  for (const o of only) {
    const m = /^(.+?\.rs):(?!:)(.+)$/.exec(o);
    if (m) by.set(m[1], [...(by.get(m[1]) ?? []), m[2]]);
    else any.push(o);
  }
  return (u) => [...any, ...(by.get(u) ?? [])];
}

/** cargo test's flag for a target */
function targetFlag(t) {
  return t.kind.includes('test') ? ['--test', t.name] : t.kind.includes('bin') ? ['--bin', t.name] : ['--lib'];
}

/**
 * For each package, the cargo test of its units' targets, with our runner, which only records each
 * binary: whether the package built, its binaries in cargo's order (the Running line's source, the
 * target's name, where and with what cargo would run it), and cargo's output (sink).
 */
async function captureAll({ cwd, env, ours, work, targets }, byPkg, runs, sink) {
  const packs = [];
  for (const [id, mine] of byPkg) {
    const pkg = mine[0].pkg;
    const wanted = mine.filter(({ t }) => runs(relative(cwd, t.src_path)));
    if (!wanted.length) {
      packs.push({ id, name: pkg.name, built: true, bins: [], text: '' });
      continue;
    }
    const dir = join(work, `capture-${packs.length}`);
    mkdirSync(dir);
    const heads = [];
    let text = '';
    const flags = ['-p', `${pkg.name}@${pkg.version}`, ...wanted.flatMap(({ t }) => targetFlag(t))];
    const r = await cargo(['test', '--no-fail-fast', ...flags, ...ours.flags], { ...env, ...ours.env, PROCTOR_CARGO_CAPTURE: dir, PROCTOR_CARGO_NODE: process.execPath }, cwd, dirname(pkg.manifest_path), undefined, {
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
    packs.push({ id, name: pkg.name, built: r.code === 0, bins, text, ...(lost ? { lost } : {}) });
  }
  return packs;
}

/**
 * The run's capture (PROCTOR_GATE), once it is there: the packages of ours, each binary's
 * environment ours with what cargo added to the capture's. Undefined when the capture ended without
 * one, or has not one of our packages: then this batch captures its own.
 */
async function fromGate(dir, byPkg, env) {
  const file = join(dir, 'capture.json');
  while (!existsSync(file)) {
    if (existsSync(join(dir, 'exit'))) return undefined;
    await sleep(5);
  }
  const g = JSON.parse(readFileSync(file, 'utf8'));
  const packs = [...byPkg.keys()].map((id) => g.packs.find((p) => p.id === id));
  if (packs.some((p) => !p)) return undefined;
  const own = packs.map((p) => ({ ...p, bins: p.bins.map((b) => ({ ...b, env: rebase(b.env, g.env, env) })) }));
  return Object.assign(own, g.built ? {} : { notBuilt: g.packs.filter((p) => !p.built).map((p) => p.name) });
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
 * One package's units, run whole as cargo test runs them: one cargo test builds them all before it
 * runs one, and our runner runs each binary there and then (src/cargo-run.sh, PROCTOR_CARGO_EXEC),
 * through the project's runner, a binary of libtest with --test-threads=K. When a binary fails, the
 * runner records it, says so (MARK, a line this takes out) and waits until this has read what the
 * binary did (its .go), so that nothing else runs meanwhile: a binary without libtest is a test named
 * after its target, one of libtest that ended before its tests did a failed test of its own (ending).
 * cargo's own words on a binary that failed go too (as when the binaries run from here).
 */
async function direct({ cwd, env, ours, work, targets, threads }, mine, all) {
  const pkg = mine[0].pkg;
  const pkgDir = dirname(pkg.manifest_path);
  const lib = mine.find(({ t }) => t.kind.includes('lib'));
  const libSrc = lib && relative(cwd, lib.t.src_path);
  // all its targets: cargo test of the package, as cargo test runs, --test-threads=K for its binaries
  // of libtest and rustdoc (the runner takes it from the others); else its units' targets
  const threadsArg = `--test-threads=${threads}`;
  const args = all ? ['test', '--no-fail-fast', '-p', `${pkg.name}@${pkg.version}`, ...ours.flags, '--', threadsArg] : ['test', '--no-fail-fast', '-p', `${pkg.name}@${pkg.version}`, ...mine.flatMap(({ t }) => targetFlag(t)), ...ours.flags];
  const rec = join(work, 'direct');
  mkdirSync(rec);
  const chain = ours.chain('');
  const runEnv = { ...env, PROCTOR_CARGO_EXEC: rec, ...(all ? { PROCTOR_CARGO_STRIP: threadsArg } : { PROCTOR_CARGO_THREADS: String(threads) }), PROCTOR_CARGO_NODE: process.execPath, ...(chain ? { PROCTOR_CARGO_CHAIN: chain.join('\n') } : {}) };
  let seg;
  let seen = false;
  let cargoSays = false;
  const close = async () => {
    if (!seg) return '';
    const s = seg;
    seg = undefined;
    const r = { code: s.code, text: s.text, secs: ((performance.now() - s.t0) / 1000).toFixed(3) };
    if (!isLibtest(s.exe)) return asLibtest(s.name, s.code === 0, r.secs, `the program exited with status ${s.code}\n${s.text.trim()}`);
    if (s.code === 0 || ended(s.text)) return '';
    const c = captured(join(rec, basename(s.exe)), env, ours.env);
    if (c) c.args = c.args.filter((x) => x !== threadsArg);
    return ending({ exe: s.exe, name: s.name, runner: chain, ...(c ?? { args: [], cwd: pkgDir, env }) }, r, threads, work);
  };
  const r = await cargoStream(args, runEnv, async (l) => {
    const m = RUNNING.exec(l);
    if (m) {
      if (seg && m[1]) seg.text += m[1];
      const out = `${m[1] ? `${m[1]}\n` : ''}${await close()}`;
      seen = true;
      const src = relative(cwd, resolve(pkgDir, m[4]));
      seg = { exe: resolve(cwd, m[5]), name: targets.get(src)?.t.name ?? basename(m[5]), text: '', code: 0, t0: performance.now() };
      return `${out}${m[2]}${m[3] ?? ''}${src} (${m[5]})\n`;
    }
    if (/^\s*Doc-tests \S+$/.test(l)) return `${await close()}${libSrc ? `     Running ${libSrc} (doc tests)` : l}\n`;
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
    return `${l}\n`;
  });
  say(await close());
  return { built: seen || r.code === 0, ok: r.code === 0 };
}

/**
 * A library's doc tests (cargo test --doc), K at a time. With coverage, rustdoc builds them
 * instrumented and runs each binary through cargo's runner, ours, which keeps it with its directory
 * and environment (rustdoc does not keep it) under a directory of its own: whole, its profile goes
 * with the binaries' (DIR), its binary to DIR/objects; with --each, each doc test's profile is its
 * own (docProfiles). Whether they passed.
 */
async function docTests({ cwd, env, ours, work, threads }, d, each, coverage) {
  const args = ['test', '--no-fail-fast', '-p', d.pkg, '--doc'];
  const tail = ['--', `--test-threads=${threads}`, ...(d.names ?? [])];
  if (!coverage) return (await cargo([...args, ...tail], env, cwd, d.pkgDir, d.libSrc)).code === 0;
  const dir = join(work, `doc-${d.pkg}`);
  mkdirSync(dir);
  const chain = ours.chain(join(cwd, 'target', ours.triple ?? ''));
  const docEnv = {
    ...env,
    ...ours.env,
    RUSTDOCFLAGS: `${process.env.RUSTDOCFLAGS ?? ''} -C instrument-coverage`.trim(),
    PROCTOR_CARGO_DOC: dir,
    PROCTOR_CARGO_NODE: process.execPath,
    ...(each ? {} : { PROCTOR_CARGO_DOC_TOP: '1' }),
    ...(chain ? { PROCTOR_CARGO_CHAIN: chain.join('\n') } : {}),
  };
  const r = await cargo([...args, ...ours.flags, ...tail], docEnv, cwd, d.pkgDir, d.libSrc, { keep: true });
  if (each) await docProfiles(r.text, dir, coverage, d, chain, work);
  else {
    const objects = join(coverage, 'objects');
    mkdirSync(objects, { recursive: true });
    for (const x of readdirOr(dir)) if (existsSync(join(dir, x, 'object'))) copyFileSync(join(dir, x, 'object'), join(objects, `doc-${d.pkg.replace(/[^\w.-]/g, '_')}-${x}`));
  }
  return r.code === 0;
}


// ---- runners ------------------------------------------------------------------------------------

/**
 * Our runner, as cargo takes it, and the project's, to run a binary through. Without one of the
 * project's, ours is target.'cfg(all())'.runner (--config, an array: a path may have spaces). With
 * one, ours is the triple's: --config target.<triple>.runner where the project's is a cfg one (a
 * triple's runner comes before the cfg ones), CARGO_TARGET_<TRIPLE>_RUNNER where it is the triple's
 * (the environment comes before the files, and two --config values would merge), a string of paths
 * without spaces.
 */
function runners(cwd, work) {
  const mine = SH ? ['sh', RUN_SH] : [process.execPath, SELF, '--capture'];
  const files = configFiles(cwd).map((f) => ({ f, entries: tomlEntries(f) }));
  const envRunner = (t) => `CARGO_TARGET_${t.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_RUNNER`;
  const hasEnv = Object.keys(process.env).some((k) => /^CARGO_TARGET_.+_RUNNER$/.test(k));
  const hasFile = files.some(({ entries }) => entries.some((e) => e.key[0] === 'target' && e.key[2] === 'runner'));
  if (!hasEnv && !hasFile) return { flags: ['--config', `target.'cfg(all())'.runner=${JSON.stringify(mine)}`], env: {}, chain: () => undefined };
  // the triples cargo builds for: --target is the adapter's to give, CARGO_BUILD_TARGET, build.target, else the host
  const fromFiles = (key) => {
    for (const { f, entries } of files) {
      const e = entries.find((x) => x.key.length === key.length && x.key.every((k, i) => k === key[i]));
      if (e) return { value: e.value, base: dirname(dirname(f)) };
    }
  };
  const bt = process.env.CARGO_BUILD_TARGET?.split(/\s+/).filter(Boolean) ?? [fromFiles(['build', 'target'])?.value].flat().filter(Boolean);
  const rustc = process.env.RUSTC ?? 'rustc';
  const triples = bt.length ? bt.map((t) => (t.endsWith('.json') ? basename(t, '.json') : t)) : [/^host: (\S+)$/m.exec(spawnSync(rustc, ['-vV'], { encoding: 'utf8' }).stdout ?? '')?.[1] ?? 'unknown'];
  const flags = [];
  const env = {};
  const chains = new Map();
  for (const triple of triples) {
    // the triple's: the environment's, then the deepest file's
    const own = process.env[envRunner(triple)] !== undefined ? { value: process.env[envRunner(triple)], base: cwd, env: true } : fromFiles(['target', triple, 'runner']);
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
    if (project) chains.set(triple, pathAndArgs(project));
    if (own) {
      let [prog, ...rest] = mine;
      if (mine.some((p) => /\s/.test(p))) {
        // the environment's runner is a string, split at spaces: our script where its path has none
        if (!SH || /\s/.test(work)) return { error: `cannot run the binaries through the project's runner (${envRunner(triple)}): the path of ours has spaces` };
        rest = [join(work, 'cargo-run.sh')];
        copyFileSync(RUN_SH, rest[0]);
        prog = 'sh';
      }
      env[envRunner(triple)] = [prog, ...rest].join(' ');
    } else flags.push('--config', `target.${JSON.stringify(triple)}.runner=${JSON.stringify(mine)}`);
  }
  const chain = (exe) => (chains.size <= 1 ? [...chains.values()][0] : [...chains].find(([t]) => exe.split(/[\\/]/).includes(t))?.[1]);
  return { flags, env, chain, ...(triples.length > 1 ? { triple: triples[0] } : {}) };
}

/** a runner's program and arguments, as cargo takes them: a string split at spaces; a program with a path in it from the directory of the file's .cargo (the working directory's for the environment) */
function pathAndArgs({ value, base }) {
  const [prog, ...args] = Array.isArray(value) ? value : String(value).split(/\s+/).filter(Boolean);
  return [/[\\/]/.test(prog) ? resolve(base, prog) : prog, ...args];
}

/** the config files cargo reads from here, the deepest first: .cargo/config (else config.toml) up the directories, then $CARGO_HOME's */
function configFiles(cwd) {
  const out = [];
  const pick = (d) => ['config', 'config.toml'].map((f) => join(d, f)).find((f) => existsSync(f));
  for (let d = resolve(cwd); ; d = dirname(d)) {
    const f = pick(join(d, '.cargo'));
    if (f) out.push(f);
    if (dirname(d) === d) break;
  }
  const home = pick(process.env.CARGO_HOME ?? join(homedir(), '.cargo'));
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
  const ours = {};
  const env = {};
  for (const [k, v] of Object.entries(process.env)) (k.startsWith('PROCTOR_CARGO_') ? ours : env)[k] = v;
  const envText = () => Object.entries(env).map(([k, v]) => `${k}=${v}\0`).join('');
  const record = (f) => {
    writeFileSync(`${f}.cwd`, `${process.cwd()}\n`);
    writeFileSync(`${f}.argv`, argv.map((x) => `${x}\0`).join(''));
    writeFileSync(`${f}.env`, envText());
  };
  const exec = (args, e) => {
    const [x, ...rest] = [...(ours.PROCTOR_CARGO_CHAIN?.split('\n') ?? []), ...args];
    const r = spawnSync(x, rest, { stdio: 'inherit', env: e });
    if (r.error) process.stderr.write(`${r.error.message}\n`);
    return r.status ?? (r.signal ? 128 + (constants.signals[r.signal] ?? 0) : 101);
  };
  if (ours.PROCTOR_CARGO_CAPTURE) return record(join(ours.PROCTOR_CARGO_CAPTURE, basename(argv[0])));
  if (ours.PROCTOR_CARGO_DOC) {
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
  // (rustdoc's doc tests: it says how they ended)
  if (!ours.PROCTOR_CARGO_EXEC || /^rust_out(\.exe)?$/.test(basename(argv[0]))) process.exit(exec(argv, env));
  const t = ours.PROCTOR_CARGO_THREADS;
  const libtest = isLibtest(argv[0]);
  // --test-threads=K, ours: for libtest's binaries, not for the others
  const args = libtest ? [...argv, ...(t ? [`--test-threads=${t}`] : [])] : argv.filter((x, i) => i === 0 || x !== ours.PROCTOR_CARGO_STRIP);
  const s = exec(args, env);
  if (s !== 0) {
    const f = join(ours.PROCTOR_CARGO_EXEC, basename(argv[0]));
    record(f);
    writeSync(1, `${MARK}${s} ${basename(argv[0])}\n`);
    const wait = new Int32Array(new SharedArrayBuffer(4));
    while (!existsSync(`${f}.go`)) Atomics.wait(wait, 0, 0, 5);
  }
  process.exit(s);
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
    const at = /^(\S+\.rs) - .* \(line (\d+)\)$/.exec(name);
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

/** llvm-profdata and llvm-cov: rustup's llvm-tools (rustc's LLVM) when there, else those on PATH (src/coverage.ts's) */
function llvmTool(name) {
  const env = process.env[`PROCTOR_${name.toUpperCase().replace(/-/g, '_')}`];
  if (env) return env;
  const home = process.env.RUSTUP_HOME ?? join(homedir(), '.rustup');
  for (const tc of globSync('toolchains/*/lib/rustlib/*/bin', { cwd: home })) if (existsSync(join(home, tc, name))) return join(home, tc, name);
  return name;
}

// ---- cargo and the binaries ---------------------------------------------------------------------

/**
 * cargo with its stderr on stdout, in the order it writes them (with sh; without, as they come), each
 * line through onLine, one after another (it may wait), what it gives to sink.
 */
function cargoStream(args, env, onLine, sink = say) {
  return new Promise((done) => {
    const p = SH ? spawn('sh', ['-c', 'exec "$@" 2>&1', 'sh', 'cargo', ...args], { env, stdio: ['ignore', 'pipe', 'inherit'] }) : spawn('cargo', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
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
 * directory), a Doc-tests line the library's (lib). With heads, the Running lines go there with their
 * binaries; with keep, its lines are kept (text).
 */
async function cargo(args, env, cwd, pkgDir, lib, { heads, sink = say, keep = false } = {}) {
  const kept = [];
  const r = await cargoStream(
    args,
    env,
    (l) => {
      const m = RUNNING.exec(l);
      if (m) {
        const src = relative(cwd, resolve(pkgDir, m[4]));
        const head = `${m[2]}${m[3] ?? ''}${src} (${m[5]})`;
        const before = m[1] ? `${m[1]}\n` : '';
        if (!heads) return `${before}${head}\n`;
        heads.push({ head, src, exe: resolve(cwd, m[5]) });
        return before;
      }
      if (keep) kept.push(l);
      if (lib && /^\s*Doc-tests \S+$/.test(l)) return `     Running ${lib} (doc tests)\n`;
      return `${l}\n`;
    },
    sink,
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
 */
function run(b, args, opts, show = false) {
  const [exe, argv] = b.runner ? [b.runner[0], [...b.runner.slice(1), b.exe, ...args]] : [b.exe, args];
  return new Promise((done) => {
    const t0 = performance.now();
    const chunks = [];
    // quiet: its stdout alone (a line of stderr would land inside one of stdout)
    const p = spawn(exe, argv, { ...opts, stdio: ['ignore', 'pipe', opts.quiet ? 'ignore' : 'pipe'] });
    const take = (c) => {
      chunks.push(c);
      if (show) process.stdout.write(c);
    };
    p.stdout.on('data', take);
    p.stderr?.on('data', take);
    p.on('error', (e) => take(Buffer.from(`${e.message}\n`)));
    p.on('close', (code, signal) => done({ code: code ?? (signal ? 128 + (constants.signals[signal] ?? 0) : 1), text: Buffer.concat(chunks).toString('utf8'), secs: ((performance.now() - t0) / 1000).toFixed(3) }));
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

/** a test as libtest writes it, passed or failed with why */
function asLibtest(name, ok, secs, why = '') {
  return (
    `\nrunning 1 test\ntest ${name} ... ${ok ? 'ok' : 'FAILED'} <${secs}s>\n` +
    (ok ? '' : `\nfailures:\n\n---- ${name} stdout ----\n${why}\n\nfailures:\n    ${name}\n`) +
    `\ntest result: ${ok ? 'ok' : 'FAILED'}. ${ok ? 1 : 0} passed; ${ok ? 0 : 1} failed; 0 ignored; 0 measured; 0 filtered out; finished in ${secs}s\n\n`
  );
}

/** a program without libtest as a test named after its target: its exit status the test's */
function asTest(name, r) {
  return `${r.text}${asLibtest(name, r.code === 0, r.secs, `the program exited with status ${r.code}\n${r.text.trim()}`)}`;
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
 * one is found by running them again one at a time, else it is known, from its own process); then
 * the binary's own failure, named after its target. sel: the tests it ran (--exact ...).
 */
async function ending(b, r, threads, work, sel = [], known) {
  const quiet = { cwd: b.cwd, env: { ...b.env, LLVM_PROFILE_FILE: join(work, 'ending-%m-%p.profraw') }, quiet: true };
  const listed = await run(b, [...b.args, ...sel, '--list', '--format', 'terse'], quiet);
  const done = new Set([...r.text.matchAll(RESULT)].map((m) => m[1]));
  const left = listed.code === 0 ? listed.text.split('\n').flatMap((l) => (l.endsWith(': test') && !done.has(l.slice(0, -': test'.length)) ? [l.slice(0, -': test'.length)] : [])) : [];
  let culprit = started(r.text).at(-1) ?? (known && left.includes(known) ? known : undefined);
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
async function whole(bins, threads, work) {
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
    const r = await run(b, [...b.args, `--test-threads=${threads}`, ...sel], { cwd: b.cwd, env: b.env }, true);
    if (r.code !== 0) ok = false;
    if (!ended(r.text) && r.code !== 0) say(await ending(b, r, threads, work, sel));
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
async function eachTest(bins, threads, coverage, work) {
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
  const show = (b) => say(`${b.head}\n${b.out.length ? b.out.join('') : NO_TESTS}`);
  for (const b of bins) if (!b.left) show(b);
  const one = async (j) => {
    const { b, name } = j;
    let env = b.env;
    if (coverage && !j.program) {
      j.dir = join(coverage, String(++n).padStart(4, '0'));
      mkdirSync(j.dir, { recursive: true });
      writeFileSync(join(j.dir, 'test.json'), JSON.stringify({ file: b.src, name: name.split('::') }));
      env = { ...env, LLVM_PROFILE_FILE: join(j.dir, '%m-%p.profraw') };
    }
    const r = await run(b, j.program ? b.args : ['--exact', name, '--test-threads=1', ...b.args], { cwd: b.cwd, env });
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

/** a test's output with its time, its process's (stable libtest gives none), as --report-time writes it */
function timed(r) {
  return r.text.replace(/^(test .+? \.\.\. (?:ok|FAILED))$/m, `$1 <${r.secs}s>`);
}
