#!/usr/bin/env node
// ppr (the proctor CLI), fast start: the CLI from dist/ (src/ as JS, built by scripts/build.mjs with oxc-transform), with
// Node's compile cache in .proctor/compile-cache. `node src/cli.ts` runs the same CLI, but Node strips the
// types of every module at each start (about 55ms of 100ms); this rebuilds what changed and runs JS.
// The package from npm has dist/ built (npm pack builds it: package.json's prepack), so an install
// that cannot be written (another user's global one, a read-only store) runs as it is: the compile
// cache only where the package can be written, a build only when src/ is not what dist/ was built from.

import { accessSync, constants } from 'node:fs';
import { enableCompileCache } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// (a path, not a URL's pathname: a space and other characters a URL escapes, a Windows drive)
const root = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const writable = (() => {
  try {
    accessSync(root, constants.W_OK);
    return true;
  } catch {
    return false;
  }
})();
if (writable) enableCompileCache?.(join(root, '.proctor/compile-cache'));
const { build, stale } = await import('../scripts/build.mjs');
const todo = stale();
if (todo.length) {
  try {
    await build(todo);
  } catch (e) {
    if (!['EACCES', 'EPERM', 'EROFS'].includes(e?.code)) throw e;
    console.error(`error: dist/ was not built from this src/ (${todo.slice(0, 3).join(', ')}${todo.length > 3 ? ', …' : ''}), and ${root} cannot be written (${e.code})`);
    console.error(`  fix: run \`node ${join(root, 'scripts', 'build.mjs')}\` as a user who can write there, or install the package from npm (its dist/ is built)`);
    process.exit(2);
  }
}
process.setSourceMapsEnabled(true);
await import('../dist/cli.js');
