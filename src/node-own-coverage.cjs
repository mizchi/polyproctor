'use strict';
// A process started with a NODE_V8_COVERAGE of its own (a test that reads its child's coverage, a
// runner's batch: src/executor.ts) has node write its coverage there, where src/node-each.mjs does not
// look: what it ran was no test's, and a change to that code selected nothing (§96). Where a test's
// process (src/node-each-hook.mjs) starts one so, the coverage files that appear in that directory
// while it runs (its own, and those of the processes it started there) are linked, when it ends, into
// the directory of the test that started it (the chunk's, which src/node-each.mjs gives that test). The directory keeps them: whoever set it reads
// them as before. Not where a process the test started starts one so (src/node-reads-hook.cjs does not
// wrap child_process: loading it would cost each process some 2ms, §79).

const { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');

/** node's coverage files (coverage-<pid>-<time>-<n>.json, and src/node-each-hook.mjs's -each.json) */
const files = (dir) => {
  try {
    return readdirSync(dir).filter((f) => f.startsWith('coverage-') && f.endsWith('.json'));
  } catch {
    return [];
  }
};

/**
 * For a process about to start with this env and cwd: when its NODE_V8_COVERAGE is a directory other
 * than `into`, what to call when it ends, which links the files it wrote there into `into`; else none.
 */
function ownCoverage(env, cwd, into) {
  const own = env ? env.NODE_V8_COVERAGE : undefined;
  if (!own || !into) return undefined;
  const dir = resolve(typeof cwd === 'string' ? cwd : process.cwd(), own);
  if (dir === resolve(into)) return undefined;
  const before = new Set(files(dir));
  let done = false;
  return () => {
    if (done) return;
    done = true;
    // the chunks node-each has read and removed (a process still running when its file ended): none
    if (!existsSync(dirname(into))) return;
    try {
      mkdirSync(into);
    } catch (e) {
      if (e.code !== 'EEXIST') return;
    }
    for (const f of files(dir)) {
      if (before.has(f)) continue;
      const to = join(into, f);
      try {
        linkSync(join(dir, f), to);
      } catch (e) {
        if (e.code === 'EEXIST') continue;
        try {
          // another file system
          copyFileSync(join(dir, f), to);
        } catch {
          // gone first
        }
      }
    }
  };
}

/** child_process's function n, wrapped so that a process it starts with a coverage directory of its own links what it wrote into `into()` when it ends */
function linkingOwn(n, f, into) {
  const sync = n.endsWith('Sync');
  // spawn, fork, execFile: (file, args?, options); exec: (command, options)
  const argsAt = !n.startsWith('exec') || n.startsWith('execFile');
  return function (...a) {
    const i = argsAt && Array.isArray(a[1]) ? 2 : 1;
    const o = a[i] !== null && typeof a[i] === 'object' && !Array.isArray(a[i]) ? a[i] : undefined;
    const end = ownCoverage(o && o.env !== null && typeof o.env === 'object' ? o.env : process.env, o ? o.cwd : undefined, into());
    if (!end) return f.apply(this, a);
    if (sync)
      try {
        return f.apply(this, a);
      } finally {
        end();
      }
    const child = f.apply(this, a);
    if (child && typeof child.once === 'function') child.once('exit', end);
    return child;
  };
}

module.exports = { ownCoverage, linkingOwn };
