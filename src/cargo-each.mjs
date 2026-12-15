#!/usr/bin/env node
// cargo test for the cargo adapter, run as cargo runs it:
//
//   node src/cargo-each.mjs [--threads K] [--each] [--coverage DIR] [--only NAME]... [--] UNIT...
//
// Run in a package's root or a workspace's. A unit is a target's source from here (src/lib.rs,
// src/bin/x.rs, tests/x.rs, crates/a/src/lib.rs); cargo metadata says its package and target. For
// each package of the units, cargo test --no-fail-fast builds their targets (-p, --lib, --bin,
// --test) with a target runner of ours (src/cargo-run.sh, or this script with --capture where there is
// no sh), which runs nothing: it records each binary cargo would run, its arguments, its directory
// (its package's) and its environment (CARGO_MANIFEST_DIR, CARGO_PKG_*, CARGO_BIN_EXE_*). Once every
// package is built, the binaries run in cargo's order, there and with those, through the project's
// own runner if it has one (.cargo/config.toml's target.<triple>.runner or target.'cfg(..)'.runner,
// CARGO_TARGET_<TRIPLE>_RUNNER), then cargo test --doc runs the libraries' doc tests. As cargo test,
// nothing runs when a package does not build.
//
// Whole, a binary runs with libtest's --test-threads=K and the selected tests (--only, libtest's
// --exact). With --each, each test runs alone in a process of its own, K at a time over all the
// binaries; with --coverage each test's process writes its LLVM profile to DIR/NNNN beside
// DIR/NNNN/test.json, the test it belongs to (src/coverage.ts, readLlvm): coverage per test, at the
// cost of a process per test. A test that ends its process (process::exit, an abort) makes its
// binary run whole once more, for what cargo test gives, and the tests without a result there keep
// no profile.
//
// What it prints is cargo test's stream (src/results.ts, libtest), cargo's Running lines naming the
// unit (the target's source from here, where cargo names it from its package), and a library's doc
// tests under a Running line of the library. A binary without libtest (harness = false) is a test
// named after its target, its exit status the test's; so is a binary of libtest that ends before its
// tests do (the test binary's failure, which no test's explains), and that name in --only runs the
// binary whole (and says when it passes).

import { spawn, spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const say = (s) => process.stdout.write(s);
/** a doc test's name (rustdoc's: its file, the item, its line) */
const DOC_TEST = /^\S+\.rs - .* \(line \d+\)$/;
const NO_TESTS = '\nrunning 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\n';
const RUN_SH = fileURLToPath(new URL('cargo-run.sh', import.meta.url));
const SELF = fileURLToPath(import.meta.url);
/** sh runs our runner and keeps cargo's stdout and stderr in order; without it (Windows), node does */
const SH = (process.env.PROCTOR_CARGO_RUNNER ?? (process.platform === 'win32' ? 'node' : 'sh')) === 'sh';

if (process.argv[2] === '--capture') capture(process.argv.slice(3));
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
  const done = (code) => {
    rmSync(work, { recursive: true, force: true });
    process.exit(code);
  };
  // the build's own profiles (a build script's, a proc macro's, a binary's --list) where no test's are
  // (readLlvm reads the directories with a test.json, and the top one only for the binaries' own)
  const env = { ...process.env, ...(a.each && a.coverage ? { LLVM_PROFILE_FILE: join(a.coverage, 'build', '%m-%p.profraw') } : {}) };
  const ours = runners(cwd, work);
  if (ours.error) {
    say(`error: ${ours.error}\n`);
    done(101);
  }
  let failed = false;
  let built = true;
  /** the binaries cargo would run, in its order, and the doc tests after them */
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
    if (!testNames || testNames.length) {
      // cargo runs our runner, which only records what it would run
      const dir = join(work, `${bins.length}-${pkg.name}`);
      mkdirSync(dir);
      const heads = [];
      const r = await cargo(['test', '--no-fail-fast', ...flags, ...ours.flags], { ...env, ...ours.env, PROCTOR_CARGO_CAPTURE: dir, PROCTOR_CARGO_NODE: process.execPath }, cwd, pkgDir, libSrc, heads);
      if (r.code !== 0) built = false;
      for (const h of heads) {
        const c = captured(join(dir, basename(h.exe)), ours.env);
        if (c) bins.push({ ...h, ...c, named, only: testNames, runner: ours.chain(h.exe) });
        else {
          failed = true;
          say(`${h.head}\nerror: the runner did not record the binary\n`);
        }
      }
    }
    // rustdoc matches a doc test's name as it shows it only in part (not --exact): its file and line
    // make it the only one that has it
    if (lib && (!docNames || docNames.length)) docs.push({ pkg: `${pkg.name}@${pkg.version}`, names: docNames, pkgDir, libSrc });
  }
  // as cargo test: a package that does not build, and none of the tests run
  if (!built) {
    say('error: a package did not build, so no test runs (as cargo test)\n');
    done(101);
  }
  if (!(await (a.each ? each(bins, threads, a.coverage) : whole(bins, threads)))) failed = true;
  for (const d of docs) {
    const args = ['test', '--no-fail-fast', '-p', d.pkg, '--doc', '--'];
    if (!(a.each && a.coverage)) {
      if ((await cargo([...args, `--test-threads=${threads}`, ...(d.names ?? [])], env, cwd, d.pkgDir, d.libSrc)).code !== 0) failed = true;
      continue;
    }
    // coverage per doc test: rustdoc runs each doc test's binary through cargo's runner, ours, which
    // records it and gives it a profile of its own, one at a time (an edition 2024 crate's doc tests
    // that rustdoc merges into one binary of libtest run here alone again, each with its own)
    const dir = join(work, `doc-${d.pkg}`);
    mkdirSync(dir);
    const chain = ours.chain(join(cwd, 'target', ours.triple ?? ''));
    const docEnv = { ...env, ...ours.env, RUSTDOCFLAGS: `${process.env.RUSTDOCFLAGS ?? ''} -C instrument-coverage`.trim(), PROCTOR_CARGO_DOC: dir, PROCTOR_CARGO_NODE: process.execPath, ...(chain ? { PROCTOR_CARGO_CHAIN: chain.join('\n') } : {}) };
    const r = await cargo([...args.slice(0, -1), ...ours.flags, '--', '--test-threads=1', ...(d.names ?? [])], docEnv, cwd, d.pkgDir, d.libSrc, undefined, true);
    if (r.code !== 0) failed = true;
    await docProfiles(r.text, dir, a.coverage, d, chain);
  }
  done(failed ? 101 : 0);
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

/** our runner without sh (src/cargo-run.sh's): it records the binary cargo would run, its arguments, its directory and its environment */
function capture(argv) {
  if (process.env.PROCTOR_CARGO_DOC) {
    const doc = process.env.PROCTOR_CARGO_DOC;
    const n = existsSync(join(doc, 'next')) ? Number(readFileSync(join(doc, 'next'), 'utf8')) : 0;
    writeFileSync(join(doc, 'next'), String(n + 1));
    const d = join(doc, String(n));
    mkdirSync(d, { recursive: true });
    copyFileSync(argv[0], join(d, 'object'));
    writeFileSync(join(d, 'cwd'), `${process.cwd()}\n`);
    writeFileSync(join(d, 'env'), Object.entries(process.env).map(([k, v]) => `${k}=${v}\0`).join(''));
    const chain = process.env.PROCTOR_CARGO_CHAIN?.split('\n') ?? [];
    const [exe, ...args] = [...chain, ...argv];
    const r = spawnSync(exe, args, { stdio: 'inherit', env: { ...process.env, LLVM_PROFILE_FILE: join(d, '%m-%p.profraw') } });
    process.exit(r.status ?? 101);
  }
  const f = join(process.env.PROCTOR_CARGO_CAPTURE, basename(argv[0]));
  writeFileSync(`${f}.cwd`, `${process.cwd()}\n`);
  writeFileSync(`${f}.argv`, argv.map((x) => `${x}\0`).join(''));
  writeFileSync(`${f}.env`, Object.entries(process.env).map(([k, v]) => `${k}=${v}\0`).join(''));
}

/**
 * The doc tests' profiles, apart (coverage DIR/NNNN with its test.json, the binaries under
 * DIR/objects, src/coverage.ts readLlvm): a merged binary's tests (edition 2024) each run alone again;
 * a binary of one doc test is the test whose binary rustdoc ran in that place (one at a time, in its
 * order: not a merged one, a no_run one, a compile_fail one, an ignored one, nor one that did not
 * compile). Where they do not add up, those doc tests have no profile of their own.
 */
async function docProfiles(text, dir, coverage, d, runner) {
  const ran = readdirOr(dir)
    .filter((x) => /^\d+$/.test(x))
    .sort((x, y) => Number(x) - Number(y))
    .map((x) => join(dir, x));
  if (!ran.length) return;
  let n = readdirOr(coverage).filter((x) => /^\d{4}$/.test(x)).length;
  const objects = join(coverage, 'objects');
  mkdirSync(objects, { recursive: true });
  const keep = (from, i) => copyFileSync(join(from, 'object'), join(objects, `${basename(dirname(from))}-${i}`));
  const apart = (name) => {
    const to = join(coverage, String(++n).padStart(4, '0'));
    mkdirSync(to, { recursive: true });
    writeFileSync(join(to, 'test.json'), JSON.stringify({ file: d.libSrc, name: [name] }));
    return to;
  };
  // a merged binary runs its doc tests in its process (its arguments it does not take), or its n-th
  // alone with RUSTDOC_DOCTEST_RUN_NB_TEST=n, n in the order of their names
  const merged = ran.filter((r) => isLibtest(join(r, 'object')));
  const inMerged = new Set();
  for (const [i, r] of merged.entries()) {
    keep(r, `m${i}`);
    const b = { exe: join(r, 'object'), runner };
    const env = {};
    for (const kv of readFileSync(join(r, 'env'), 'utf8').split('\0')) {
      const at = kv.indexOf('=');
      if (at > 0 && !/^(PROCTOR_CARGO_|RUSTDOC_DOCTEST_|LLVM_PROFILE_FILE=)/.test(kv)) env[kv.slice(0, at)] = kv.slice(at + 1);
    }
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
  // the doc tests whose binaries ran, in rustdoc's order
  const failures = new Map();
  for (const m of text.matchAll(/^---- (.+?) stdout ----\n([\s\S]*?)(?=\n---- |\nfailures:\n)/gm)) failures.set(m[1], m[2]);
  const order = [];
  for (const m of text.matchAll(/^test (.+?) \.\.\. (ok|FAILED|ignored)/gm)) {
    if (m[2] === 'ignored' || / - compile( fail)?$/.test(m[1])) continue;
    if (m[2] === 'FAILED' && /Couldn't compile the test/.test(failures.get(m[1]) ?? '')) continue;
    const name = m[1].replace(/ - should panic$/, '');
    if (!inMerged.has(name)) order.push(name);
  }
  const alone = ran.filter((r) => !merged.includes(r));
  if (order.length !== alone.length) return;
  for (const [i, r] of alone.entries()) {
    keep(r, i);
    const to = apart(order[i]);
    for (const f of readdirOr(r)) if (f.endsWith('.profraw')) copyFileSync(join(r, f), join(to, f));
  }
}

// ---- cargo and the binaries ---------------------------------------------------------------------

/**
 * cargo with its stderr on stdout, in the order it writes them, a Running line naming its binary's
 * source from here (cargo names it from its package's directory), a Doc-tests line the library's
 * (lib). With heads, the Running lines go there with their binaries.
 */
function cargo(args, env, cwd, pkgDir, lib, heads, keep = false) {
  const kept = [];
  return new Promise((done) => {
    const p = SH ? spawn('sh', ['-c', 'exec "$@" 2>&1', 'sh', 'cargo', ...args], { env, stdio: ['ignore', 'pipe', 'inherit'] }) : spawn('cargo', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const line = (l) => {
      const r = /^(\s*Running )(unittests )?(\S+) \((.+)\)$/.exec(l);
      if (r) {
        const src = relative(cwd, resolve(pkgDir, r[3]));
        const head = `${r[1]}${r[2] ?? ''}${src} (${r[4]})`;
        if (!heads) return `${head}\n`;
        heads.push({ head, src, exe: resolve(cwd, r[4]) });
        return '';
      }
      if (keep) kept.push(l);
      if (lib && /^\s*Doc-tests \S+$/.test(l)) return `     Running ${lib} (doc tests)\n`;
      return `${l}\n`;
    };
    const lines = (stream) => {
      let rest = '';
      stream.setEncoding('utf8');
      stream.on('data', (d) => {
        const ls = (rest + d).split('\n');
        rest = ls.pop();
        say(ls.map(line).join(''));
      });
      stream.on('end', () => rest && say(line(rest)));
    };
    lines(p.stdout);
    if (p.stderr) lines(p.stderr);
    p.on('error', (e) => say(`error: ${e.message}\n`));
    p.on('close', (code) => done({ code: code ?? 101, text: kept.join('\n') }));
  });
}

/** what the runner recorded of a binary cargo would run: its arguments, directory and environment (without what we gave cargo for our runner) */
function captured(f, ours) {
  if (!existsSync(`${f}.env`)) return undefined;
  const argv = readFileSync(`${f}.argv`, 'utf8').split('\0').slice(0, -1);
  const env = {};
  for (const kv of readFileSync(`${f}.env`, 'utf8').split('\0')) {
    const i = kv.indexOf('=');
    if (i > 0 && !kv.startsWith('PROCTOR_CARGO_')) env[kv.slice(0, i)] = kv.slice(i + 1);
  }
  for (const k of Object.keys(ours)) {
    if (process.env[k] === undefined) delete env[k];
    else env[k] = process.env[k];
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
    p.on('close', (code, signal) => done({ code: code ?? (signal ? 101 : 1), text: Buffer.concat(chunks).toString('utf8'), secs: ((performance.now() - t0) / 1000).toFixed(3) }));
  });
}

/** libtest's or not (harness = false, which cargo says nowhere): whether it takes libtest's options, as a harness that is libtest's (libtest-mimic's) does too */
function isLibtest(exe) {
  // read as far as it says so: libtest's options come early in its binary
  const fd = openSync(exe, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    let carry = Buffer.alloc(0);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (!n) return false;
      const chunk = Buffer.concat([carry, buf.subarray(0, n)]);
      if (chunk.includes('test-threads')) return true;
      carry = chunk.subarray(-16);
    }
  } finally {
    closeSync(fd);
  }
}

/** a binary's target, by the name of its file: the test a binary without libtest is, and a binary's own failure */
function targetName(exe, named) {
  const rank = (t) => ['test', 'bin', 'lib'].findIndex((k) => t.kind.includes(k));
  return [...(named[basename(exe).replace(/(\.exe)?$/, '').replace(/-[0-9a-f]{16}$/, '')] ?? [])].sort((x, y) => rank(x) - rank(y))[0]?.name ?? basename(exe);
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

/** a binary of libtest that ended before its tests did (process::exit, an abort): its own failure, named after its target */
function cut(b, r) {
  const name = targetName(b.exe, b.named);
  const during = [...r.text.matchAll(/^test (.+?) \.\.\. ?$/gm)].at(-1)?.[1];
  const why = `the test binary exited with status ${r.code} ${during ? `during ${during}` : 'before its tests ended'}`;
  return `${r.text.endsWith('\n') || !r.text ? '' : '\n'}${asLibtest(name, false, r.secs, `${why}\n${r.text.trim().split('\n').slice(-40).join('\n')}`)}`;
}

/** a binary's selected tests: all of them when its own name is one (a retry of its failure), else --only's */
function selected(b) {
  return b.only?.includes(targetName(b.exe, b.named)) ? undefined : b.only;
}

/**
 * Whole: each binary in cargo's order with libtest's --test-threads=K and the selected tests, its
 * output as it comes. Whether every binary passed.
 */
async function whole(bins, threads) {
  let ok = true;
  for (const b of bins) {
    say(`${b.head}\n`);
    const name = targetName(b.exe, b.named);
    if (!isLibtest(b.exe)) {
      if (b.only && !b.only.includes(name)) {
        say(NO_TESTS);
        continue;
      }
      const r = await run(b, b.args, { cwd: b.cwd, env: b.env });
      say(asTest(name, r));
      if (r.code !== 0) ok = false;
      continue;
    }
    const only = selected(b);
    const r = await run(b, [...b.args, `--test-threads=${threads}`, ...(only ? ['--exact', ...only] : [])], { cwd: b.cwd, env: b.env }, true);
    if (r.code !== 0) ok = false;
    if (!ended(r.text) && r.code !== 0) say(cut(b, r));
    else if (!only && b.only) say(`test ${name} ... ok\n`);
  }
  return ok;
}

/**
 * --each: each test of the binaries alone in its process, where and with what cargo would run its
 * binary, K at a time over all of them; a binary's Running line and its tests' output once its tests
 * are done. A test that ends its process makes the binary run whole, as cargo test runs it, for its
 * results, and the tests without a result there keep no profile. Whether every test passed.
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
    if (!j.program && !ended(r.text)) b.cut = true;
    j.text = j.program ? asTest(name, r) : timed(r);
    if (--b.left) return;
    const mine = jobs.filter((x) => x.b === b);
    if (b.cut) {
      // as cargo test runs it: the binary whole, its profiles the build's
      const only = selected(b);
      const w = await run(b, [...b.args, `--test-threads=${threads}`, ...(only ? ['--exact', ...only] : [])], { cwd: b.cwd, env: b.env });
      if (w.code !== 0) ok = false;
      b.out.push(w.text);
      if (!ended(w.text) && w.code !== 0) b.out.push(cut(b, w));
      const said = new Set([...w.text.matchAll(/^test (.+?)(?: - (?:should panic|compile fail|no_run))* \.\.\. (?:ok|FAILED|ignored)/gm)].map((m) => m[1]));
      for (const x of mine) if (x.dir && !said.has(x.name)) rmSync(x.dir, { recursive: true, force: true });
    } else {
      if (mine.some((x) => x.failed)) ok = false;
      for (const x of mine) b.out.push(x.text);
      if (!selected(b) && b.only) b.out.push(`test ${targetName(b.exe, b.named)} ... ok\n`);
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
