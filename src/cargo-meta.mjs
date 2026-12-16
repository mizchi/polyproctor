// cargo metadata (--no-deps) for the cargo adapter (src/adapters.ts) and src/cargo-each.mjs, kept
// while what it was read from stays as it was, and the packages cargo test tests from a directory.
//
// The packages, their targets and the workspace come from the manifests, the target directory from
// the config files and the environment, and the targets cargo finds by itself (src/lib.rs,
// src/main.rs, src/bin/*, tests/*, examples/*, benches/*, build.rs) from what the packages'
// directories hold. So the copy kept (in $PROCTOR_CACHE, else $XDG_CACHE_HOME/proctor or
// ~/.cache/proctor, one for each directory and environment) holds what each of those says: the
// text of the manifests and config files (its digest), whether src/lib.rs, src/main.rs and build.rs
// are there, and the names in each of those directories; and stands while every one is the same
// (by content, not by size and time: a file written over in the same second at the same size is seen).

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const ENV = ['CARGO', 'CARGO_HOME', 'CARGO_TARGET_DIR', 'CARGO_BUILD_TARGET_DIR', 'RUSTUP_TOOLCHAIN', 'CARGO_MANIFEST_PATH'];
export const cacheDir = (env = process.env) => env.PROCTOR_CACHE ?? join(env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'proctor');

const isFile = (p) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
const digest = (b) => createHash('sha1').update(b).digest('hex').slice(0, 20);
/** what a source says: a file's text ('f', its digest), whether a file is there ('e'), a directory's names ('d') */
const say = (kind, p) => {
  try {
    if (kind === 'f') return digest(readFileSync(p));
    if (kind === 'e') return isFile(p) ? '1' : null;
    return digest(readdirSync(p, { withFileTypes: true }).map((e) => `${e.isDirectory() ? 'd' : 'f'}:${e.name}`).sort().join('\n'));
  } catch {
    return null;
  }
};

/**
 * what metadata was read from: the manifests, the config files and toolchain files from here up
 * (their text), the files cargo finds targets by (src/lib.rs, src/main.rs, build.rs: there or not),
 * the directories it finds them in (src/bin, tests, examples, benches and their directories) and
 * where a workspace's members are (a glob's: their names)
 */
function sources(meta, cwd, env) {
  const paths = new Map();
  const root = resolve(meta.workspace_root);
  for (const p of meta.packages) {
    const d = dirname(p.manifest_path);
    paths.set(p.manifest_path, 'f');
    for (const f of ['src/lib.rs', 'src/main.rs', 'build.rs']) paths.set(join(d, f), 'e');
    for (const x of ['src/bin', 'tests', 'examples', 'benches']) {
      paths.set(join(d, x), 'd');
      try {
        for (const e of readdirSync(join(d, x), { withFileTypes: true })) if (e.isDirectory()) paths.set(join(d, x, e.name), 'd');
      } catch {}
    }
    // a member that comes beside it (members = ["crates/*"])
    const up = dirname(resolve(d));
    if (resolve(d) !== root && up.startsWith(root)) paths.set(up, 'd');
  }
  paths.set(join(root, 'Cargo.toml'), 'f');
  // the manifest cargo finds from here, the config files and toolchain files on the way up
  for (let d = resolve(cwd); ; d = dirname(d)) {
    for (const f of ['Cargo.toml', '.cargo/config', '.cargo/config.toml', 'rust-toolchain', 'rust-toolchain.toml']) paths.set(join(d, f), 'f');
    if (dirname(d) === d) break;
  }
  const home = env.CARGO_HOME ?? join(homedir(), '.cargo');
  paths.set(join(home, 'config'), 'f');
  paths.set(join(home, 'config.toml'), 'f');
  return [...paths].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** cargo metadata --no-deps --format-version 1 in cwd, from the copy kept when it still stands */
export function cargoMetadata(cwd, env = process.env) {
  let real = cwd;
  try {
    real = realpathSync(cwd);
  } catch {}
  const key = createHash('sha1').update(JSON.stringify([real, ...ENV.map((k) => env[k] ?? '')])).digest('hex').slice(0, 20);
  const file = join(cacheDir(env), `cargo-metadata-${key}.json`);
  try {
    const kept = JSON.parse(readFileSync(file, 'utf8'));
    if (kept.v === 2 && kept.says.every(([p, kind, x]) => say(kind, p) === x)) return kept.meta;
  } catch {}
  const r = spawnSync('cargo', ['metadata', '--no-deps', '--format-version', '1'], { cwd, env, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`cargo metadata: ${(r.stderr ?? '').trim() || r.error?.message || `exit ${r.status}`}`);
  const meta = JSON.parse(r.stdout);
  try {
    mkdirSync(cacheDir(env), { recursive: true });
    const tmp = `${file}.${process.pid}`;
    writeFileSync(tmp, JSON.stringify({ v: 2, says: sources(meta, cwd, env).map(([p, kind]) => [p, kind, say(kind, p)]), meta }));
    renameSync(tmp, file);
  } catch {}
  return meta;
}

/**
 * Whether the packages some, selected alone (cargo test -p of them), are built with the features
 * they get among all (cargo unifies the features of the packages it selects): cargo tree of each,
 * every package that some build with the same features in both (once more as host and target with
 * those of each). Kept (in the cache) while the manifests, Cargo.lock, the config files and the
 * environment stay. False when cargo tree cannot say.
 */
export function sameFeatures(cwd, meta, all, some, env = process.env) {
  const ids = (ps) => ps.map((p) => p.id).sort();
  const fixed = sources(meta, cwd, env).filter(([, kind]) => kind === 'f').map(([p]) => [p, say('f', p)]);
  const key = digest(JSON.stringify([ids(all), ids(some), say('f', join(meta.workspace_root, 'Cargo.lock')), fixed, ...ENV.map((k) => env[k] ?? ''), env.CARGO_BUILD_TARGET ?? '']));
  const file = join(cacheDir(env), `cargo-features-${key}.json`);
  try {
    return JSON.parse(readFileSync(file, 'utf8')).same === true;
  } catch {}
  // each package's features, as many ways as it is built (a line each: name version (source) [features])
  const tree = (ps) => {
    const r = spawnSync('cargo', ['tree', '-e', 'normal,build,dev', '--prefix', 'none', '--format', '{p} [{f}]', ...ps.flatMap((p) => ['-p', `${p.name}@${p.version}`])], { cwd, env, encoding: 'utf8', maxBuffer: 256 << 20 });
    if (r.status !== 0) return undefined;
    const by = new Map();
    for (const l of r.stdout.split('\n')) {
      const m = /^(.+?) \[([^\]]*)\](?: \(\*\))?$/.exec(l.trim());
      if (!m) continue;
      if (!by.has(m[1])) by.set(m[1], new Set());
      by.get(m[1]).add(m[2]);
    }
    return by;
  };
  const a = tree(all);
  const b = a && tree(some);
  const same = !!b && [...b].every(([p, fs]) => a.has(p) && a.get(p).size === fs.size && [...fs].every((f) => a.get(p).has(f)));
  if (a && b) {
    try {
      mkdirSync(cacheDir(env), { recursive: true });
      const tmp = `${file}.${process.pid}`;
      writeFileSync(tmp, JSON.stringify({ same }));
      renameSync(tmp, file);
    } catch {}
  }
  return same;
}

/**
 * The packages cargo test tests from cwd, as cargo selects them without -p: from the workspace's
 * root, its default members (all its members in a virtual workspace, the root's package in another,
 * without default-members); from a member's directory, that package.
 */
export function selectedPackages(meta, cwd) {
  let manifest;
  for (let d = resolve(cwd); ; d = dirname(d)) {
    if (isFile(join(d, 'Cargo.toml'))) {
      manifest = join(d, 'Cargo.toml');
      break;
    }
    if (dirname(d) === d) break;
  }
  const byManifest = (m) => meta.packages.filter((p) => resolve(p.manifest_path) === resolve(m));
  if (manifest && resolve(dirname(manifest)) !== resolve(meta.workspace_root)) {
    const own = byManifest(manifest);
    if (own.length) return own;
  }
  if (meta.workspace_default_members) return meta.packages.filter((p) => meta.workspace_default_members.includes(p.id));
  const root = byManifest(join(meta.workspace_root, 'Cargo.toml'));
  return root.length ? root : meta.packages.filter((p) => meta.workspace_members.includes(p.id));
}

const LIB = new Set(['lib', 'rlib', 'dylib', 'cdylib', 'staticlib', 'proc-macro']);
/** a target's kind as cargo test's flags name it: lib, bin, test, example, bench (or none: a build script) */
export const kindOf = (t) => (t.kind.some((k) => LIB.has(k)) ? 'lib' : ['bin', 'test', 'example', 'bench'].find((k) => t.kind.includes(k)));

/** the targets cargo test tests of a package without target flags: those with test = true (examples are built, not tested, unless they say so) */
export const testedTargets = (p) => p.targets.filter((t) => kindOf(t) && t.test);
