// src/*.ts -> dist/*.js with oxc-transform (types removed, ./x.ts imports rewritten to ./x.js, a source
// map beside each file). Only the files whose source changed are transformed again: bin/ppr.mjs calls
// build() before every run, so a stale dist/ never runs. A source changed when its content did: the
// digest of each one built is kept in dist/.sources.json (about 1ms to read and digest them all), so
// neither a clock that went back nor a file rewritten with its old time leaves dist/ stale.
//
//   node scripts/build.mjs [--check]     build (or with --check, exit 1 when dist/ is stale)

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const src = join(root, 'src');
const dist = join(root, 'dist');

const stampsFile = join(dist, '.sources.json');
const digest = (text) => createHash('sha1').update(text).digest('hex');
const stamps = () => {
  try {
    return JSON.parse(readFileSync(stampsFile, 'utf8'));
  } catch {
    return {};
  }
};

/** the sources whose dist file is missing or was built from other content */
export function stale() {
  const built = stamps();
  const out = [];
  for (const f of readdirSync(src)) {
    if (!f.endsWith('.ts') || f.endsWith('.d.ts')) continue;
    if (built[f] !== digest(readFileSync(join(src, f))) || !existsSync(join(dist, f.replace(/\.ts$/, '.js')))) out.push(f);
  }
  return out;
}

export async function build(files = stale()) {
  if (!files.length) return [];
  const { transform } = await import('oxc-transform');
  mkdirSync(dist, { recursive: true });
  const built = stamps();
  await Promise.all(
    files.map(async (f) => {
      const text = readFileSync(join(src, f), 'utf8');
      const r = await transform(join(src, f), text, { sourcemap: true, typescript: { rewriteImportExtensions: 'rewrite' } });
      if (r.errors.length) throw new Error(`${f}: ${r.errors.map((e) => e.message).join('; ')}`);
      const name = f.replace(/\.ts$/, '.js');
      writeFileSync(join(dist, `${name}.map`), JSON.stringify({ ...r.map, sources: [`../src/${f}`] }));
      writeFileSync(join(dist, name), `${r.code}\n//# sourceMappingURL=${name}.map\n`);
      built[f] = digest(text);
    }),
  );
  // a source that is gone takes its dist file with it
  const have = new Set(readdirSync(src));
  for (const f of readdirSync(dist)) {
    const base = f.replace(/\.js(\.map)?$/, '');
    if (base !== f && !have.has(`${base}.ts`)) unlinkSync(join(dist, f));
  }
  for (const f of Object.keys(built)) if (!have.has(f)) delete built[f];
  // (written after the files: a build cut short leaves its sources stale)
  writeFileSync(stampsFile, JSON.stringify(built));
  return files;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const s = stale();
    if (s.length) {
      console.error(`dist/ is stale: ${s.join(', ')}`);
      process.exit(1);
    }
  } else {
    const t0 = performance.now();
    const done = await build();
    console.error(`built ${done.length} files in ${(performance.now() - t0).toFixed(0)}ms`);
  }
}
