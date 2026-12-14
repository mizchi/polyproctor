// src/*.ts -> dist/*.js with oxc-transform (types removed, ./x.ts imports rewritten to ./x.js, a source
// map beside each file). Only the files whose source changed are transformed again: bin/proctor.mjs calls
// build() before every run, so a stale dist/ never runs.
//
//   node scripts/build.mjs [--check]     build (or with --check, exit 1 when dist/ is stale)

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const src = join(root, 'src');
const dist = join(root, 'dist');

/** the sources whose dist file is missing or older */
export function stale() {
  const out = [];
  for (const f of readdirSync(src)) {
    if (!f.endsWith('.ts') || f.endsWith('.d.ts')) continue;
    const js = join(dist, f.replace(/\.ts$/, '.js'));
    if (!existsSync(js) || statSync(js).mtimeMs < statSync(join(src, f)).mtimeMs) out.push(f);
  }
  return out;
}

export async function build(files = stale()) {
  if (!files.length) return [];
  const { transform } = await import('oxc-transform');
  mkdirSync(dist, { recursive: true });
  await Promise.all(
    files.map(async (f) => {
      const r = await transform(join(src, f), readFileSync(join(src, f), 'utf8'), { sourcemap: true, typescript: { rewriteImportExtensions: 'rewrite' } });
      if (r.errors.length) throw new Error(`${f}: ${r.errors.map((e) => e.message).join('; ')}`);
      const name = f.replace(/\.ts$/, '.js');
      writeFileSync(join(dist, `${name}.map`), JSON.stringify({ ...r.map, sources: [`../src/${f}`] }));
      writeFileSync(join(dist, name), `${r.code}\n//# sourceMappingURL=${name}.map\n`);
    }),
  );
  // a source that is gone takes its dist file with it
  const have = new Set(readdirSync(src));
  for (const f of readdirSync(dist)) {
    const base = f.replace(/\.js(\.map)?$/, '');
    if (base !== f && !have.has(`${base}.ts`)) unlinkSync(join(dist, f));
  }
  return files;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes('--check')) {
    const s = stale();
    if (s.length) (console.error(`dist/ is stale: ${s.join(', ')}`), process.exit(1));
  } else {
    const t0 = performance.now();
    const done = await build();
    console.error(`built ${done.length} files in ${(performance.now() - t0).toFixed(0)}ms`);
  }
}
