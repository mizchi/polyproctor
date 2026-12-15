// cargo metadata (--no-deps) for the cargo adapter (src/adapters.ts) and src/cargo-each.mjs, kept
// while what it was read from stays as it was, and the packages cargo test tests from a directory.
//
// The packages, their targets and the workspace come from the manifests, the target directory from
// the config files and the environment, and the targets cargo finds by itself (src/lib.rs,
// src/main.rs, src/bin/*, tests/*, examples/*, benches/*, build.rs) from what the packages'
// directories hold. So the copy kept (in $PROCTOR_CACHE, else $XDG_CACHE_HOME/proctor or
// ~/.cache/proctor, one for each directory and environment) holds the size and time of each of
// those files and directories (a directory's time changes when a file in it comes or goes), and
// stands while every one is the same.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const ENV = ['CARGO', 'CARGO_HOME', 'CARGO_TARGET_DIR', 'CARGO_BUILD_TARGET_DIR', 'RUSTUP_TOOLCHAIN', 'CARGO_MANIFEST_PATH'];
export const cacheDir = (env = process.env) => env.PROCTOR_CACHE ?? join(env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'proctor');

const stamp = (p) => {
  try {
    const st = statSync(p);
    return `${st.size}:${st.mtimeMs}`;
  } catch {
    return null;
  }
};

/**
 * what metadata was read from: the manifests, the config files and toolchain files from here up, the
 * files and directories cargo finds targets in (src/lib.rs, src/main.rs, build.rs; src/bin, tests,
 * examples, benches and their directories), and where a workspace's members are (a glob's)
 */
function sources(meta, cwd, env) {
  const paths = new Set();
  const root = resolve(meta.workspace_root);
  for (const p of meta.packages) {
    const d = dirname(p.manifest_path);
    paths.add(p.manifest_path);
    for (const f of ['src/lib.rs', 'src/main.rs', 'build.rs']) paths.add(join(d, f));
    for (const x of ['src/bin', 'tests', 'examples', 'benches']) {
      paths.add(join(d, x));
      try {
        for (const e of readdirSync(join(d, x), { withFileTypes: true })) if (e.isDirectory()) paths.add(join(d, x, e.name));
      } catch {}
    }
    // a member that comes beside it (members = ["crates/*"])
    const up = dirname(resolve(d));
    if (resolve(d) !== root && up.startsWith(root)) paths.add(up);
  }
  paths.add(join(root, 'Cargo.toml'));
  // the manifest cargo finds from here, the config files and toolchain files on the way up
  for (let d = resolve(cwd); ; d = dirname(d)) {
    for (const f of ['Cargo.toml', '.cargo/config', '.cargo/config.toml', 'rust-toolchain', 'rust-toolchain.toml']) paths.add(join(d, f));
    if (dirname(d) === d) break;
  }
  const home = env.CARGO_HOME ?? join(homedir(), '.cargo');
  paths.add(join(home, 'config'));
  paths.add(join(home, 'config.toml'));
  return [...paths].sort();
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
    if (kept.stamps.every(([p, s]) => stamp(p) === s)) return kept.meta;
  } catch {}
  const r = spawnSync('cargo', ['metadata', '--no-deps', '--format-version', '1'], { cwd, env, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`cargo metadata: ${(r.stderr ?? '').trim() || r.error?.message || `exit ${r.status}`}`);
  const meta = JSON.parse(r.stdout);
  try {
    mkdirSync(cacheDir(env), { recursive: true });
    const tmp = `${file}.${process.pid}`;
    writeFileSync(tmp, JSON.stringify({ stamps: sources(meta, cwd, env).map((p) => [p, stamp(p)]), meta }));
    renameSync(tmp, file);
  } catch {}
  return meta;
}

/**
 * The packages cargo test tests from cwd, as cargo selects them without -p: from the workspace's
 * root, its default members (all its members in a virtual workspace, the root's package in another,
 * without default-members); from a member's directory, that package.
 */
export function selectedPackages(meta, cwd) {
  let manifest;
  for (let d = resolve(cwd); ; d = dirname(d)) {
    if (stamp(join(d, 'Cargo.toml')) !== null) {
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
