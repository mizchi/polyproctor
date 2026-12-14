#!/usr/bin/env node
// ppr (the proctor CLI), fast start: the CLI from dist/ (src/ as JS, built by scripts/build.mjs with oxc-transform), with
// Node's compile cache in .proctor/compile-cache. `node src/cli.ts` runs the same CLI, but Node strips the
// types of every module at each start (about 55ms of 100ms); this rebuilds what changed and runs JS.

import { enableCompileCache } from 'node:module';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
enableCompileCache?.(join(root, '.proctor/compile-cache'));
const { build, stale } = await import('../scripts/build.mjs');
const todo = stale();
if (todo.length) await build(todo);
process.setSourceMapsEnabled(true);
await import('../dist/cli.js');
