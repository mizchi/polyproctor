// Preloaded (--import) by src/node-each.mjs into a node --test process (test isolation none, one test
// file): V8's precise coverage from inside the process, taken between its tests. Taking it resets
// V8's counters, so each take holds what ran since the one before. With PROCTOR_EACH_OUT=<file>, it
// writes there, at exit, the takes in order (chunks):
//
//   import   before the first test: the file's load (its imports, its top level, its before hooks)
//   test     from a test's start to its end, or to its first subtest's start, or between two of its
//            subtests: what the test ran itself (its beforeEach and afterEach hooks too)
//   between  after a test, before the next one: what the one before left running (a timer) and what
//            the next one's suite set up (a describe's before hook)
//   end      after the last test, to the exit
//
// A test by its full name (t.fullName, the path of titles joined by ' > ', as the TAP reports
// them). overlap: tests ran at once (concurrency in the file), and the chunks are not theirs alone.
// Of a chunk, the scripts of file: URLs that ran (not node's own, not node_modules', not this one),
// and the files read through node:fs (readFile, open, createReadStream, for reading; not node_modules'):
// data a test depends on that its coverage does not name (src/affected.ts). And the source maps of
// the scripts that ran and name one (a TS file node transformed, --experimental-transform-types; a
// loader's or a build's output), in the shape of node's source-map-cache (NODE_V8_COVERAGE): the
// generated lines' lengths and the map, its sources as URLs (src/sourcemap.ts, src/coverage.ts readV8);
// and of a TS file node transformed (its map maps it onto itself) its generated text, which readV8
// would otherwise transform again to have it (texts; src/node-each.mjs puts it on the script once).
//
// The processes a test starts: node's own coverage (NODE_V8_COVERAGE), in a directory per chunk
// (<out>.kids/<n>, the chunk's `kids`), which src/node-each.mjs gives the chunk's tests. The env the
// process has then, and a child started with an env of its own (child_process, its env without
// NODE_V8_COVERAGE) gets it too. A child writes its coverage when it exits: one still running when
// the file ends counts for nothing (src/node-each.mjs reads the directories then), as does one killed.
// One started with a NODE_V8_COVERAGE of its own (a test that reads it, a runner's batch) writes there:
// the files that appear there while it runs are linked into the chunk's when it ends (src/node-own-coverage.cjs,
// §96). Not those of one that a process it starts starts so: src/node-reads-hook.cjs does not wrap their
// child_process (loading it would cost each process some 2ms, §79).
// A process that itself started with NODE_V8_COVERAGE (an outer node-each's child, a suite's command
// that sets it): taking resets V8's counts, so what node writes at the exit holds only what ran since
// the last take; the hook writes there as well, at the exit, all it took (itself too), as one file.
// And the files they read: src/node-reads-hook.cjs, preloaded in each (NODE_OPTIONS, --require), writes
// them in the chunk's directory too (PROCTOR_EACH_READS), the env's from now on, and in an env a child
// is given: NODE_OPTIONS with the hook, ahead of the env's own options (a program that is not node
// does not read them: none of its reads).

import cp from 'node:child_process';
import fs, { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

/** An option as one argument of NODE_OPTIONS: in double quotes, \\ and " escaped, where it has blanks, quotes or backslashes (src/executor.ts). */
const nodeOption = (arg) => (/[\s"\\]/.test(arg) ? `"${arg.replace(/[\\"]/g, '\\$&')}"` : arg);
/** a process a test starts with a coverage directory of its own: what it wrote there is the test's too (§96) */
const { linkingOwn } = createRequire(import.meta.url)('./node-own-coverage.cjs');
const ownHelper = new URL('./node-own-coverage.cjs', import.meta.url).href;
const readsHook = nodeOption(`--require=${fileURLToPath(new URL('./node-reads-hook.cjs', import.meta.url))}`);
/** NODE_OPTIONS with the reads hook, first: as they are where they have it */
const withReads = (o) => (typeof o === 'string' && o.includes('node-reads-hook.') ? o : [readsHook, o].filter(Boolean).join(' '));

const out = process.env.PROCTOR_EACH_OUT;
if (out) {
  const s = new Session();
  s.connect();
  // a session on the main thread answers at once
  const post = (method, params) => {
    let r;
    let err;
    s.post(method, params, (e, x) => {
      err = e;
      r = x;
    });
    if (err) throw err;
    return r;
  };
  post('Profiler.enable');
  post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  const self = import.meta.url;
  const ran = (script) => script.functions.some((f) => f.ranges.some((r) => r.count > 0));
  // the files read since the last take: a path, a file: URL; not a descriptor, not for writing
  let reads = new Set();
  const pathOf = (p) => (typeof p === 'string' ? resolve(p) : p instanceof URL && p.protocol === 'file:' ? fileURLToPath(p) : Buffer.isBuffer(p) ? resolve(p.toString()) : undefined);
  const forReading = (flags) => flags === undefined || flags === null || (typeof flags === 'string' ? flags.startsWith('r') : typeof flags === 'number' ? (flags & 3) !== fs.constants.O_WRONLY : true);
  const note = (p, flags) => {
    const f = pathOf(p);
    if (f !== undefined && forReading(flags) && !f.includes('/node_modules/')) reads.add(f);
  };
  const wrap = (o, name, flagsOf) => {
    const f = o[name];
    if (typeof f !== 'function') return;
    o[name] = function (p, ...rest) {
      note(p, flagsOf(rest));
      return f.call(this, p, ...rest);
    };
  };
  // readFile's options: an object with its flag, or the encoding (a string)
  const optFlags = (rest) => (typeof rest[0] === 'object' && rest[0] !== null ? (rest[0].flag ?? rest[0].flags) : undefined);
  for (const n of ['readFileSync', 'readFile']) wrap(fs, n, optFlags);
  for (const n of ['openSync', 'open']) wrap(fs, n, (rest) => rest[0]);
  wrap(fs, 'createReadStream', optFlags);
  wrap(fs.promises, 'readFile', optFlags);
  wrap(fs.promises, 'open', (rest) => rest[0]);
  // the coverage of the processes the tests start: the chunk's directory, in the env from now on
  // (none with node-each's --no-children)
  const outer = process.env.NODE_V8_COVERAGE;
  const children = process.env.PROCTOR_EACH_CHILDREN !== '0';
  delete process.env.PROCTOR_EACH_CHILDREN;
  const kids = `${out}.kids`;
  let kid = 0;
  const chunkDir = () => {
    process.env.NODE_V8_COVERAGE = join(kids, String(kid));
    process.env.PROCTOR_EACH_READS = join(kids, String(kid));
  };
  if (children) {
    mkdirSync(kids, { recursive: true });
    chunkDir();
    process.env.NODE_OPTIONS = withReads(process.env.NODE_OPTIONS);
  }
  // and in an env a child is given, what it has not: its options are after the command's arguments
  // (spawn, execFile, fork and their sync forms) or after the command (exec, execSync)
  const withCov = (f, argsAt) =>
    function (...a) {
      const i = argsAt && Array.isArray(a[1]) ? 2 : 1;
      const o = a[i];
      if (o !== null && typeof o === 'object' && !Array.isArray(o) && o.env !== null && typeof o.env === 'object') {
        const e = o.env;
        const add = {
          ...('NODE_V8_COVERAGE' in e ? {} : { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE }),
          ...('PROCTOR_EACH_READS' in e ? {} : { PROCTOR_EACH_READS: process.env.PROCTOR_EACH_READS }),
          ...(typeof e.NODE_OPTIONS === 'string' && e.NODE_OPTIONS.includes('node-reads-hook.') ? {} : { NODE_OPTIONS: withReads(e.NODE_OPTIONS) }),
        };
        a[i] = { ...o, env: { ...e, ...add } };
      }
      return f.apply(this, a);
    };
  for (const [n, argsAt] of children ? [['spawn', true], ['spawnSync', true], ['execFile', true], ['execFileSync', true], ['fork', true], ['exec', false], ['execSync', false]] : []) {
    const f = cp[n];
    if (typeof f !== 'function') continue;
    // (one with a coverage directory of its own links what it wrote there into the chunk's when it ends)
    const w = linkingOwn(n, withCov(f, argsAt), () => process.env.NODE_V8_COVERAGE);
    // promisify(exec) and promisify(execFile): { stdout, stderr }, as node's own custom form, through the wrapper
    if (f[promisify.custom])
      Object.defineProperty(w, promisify.custom, {
        value: (...a) => {
          let res;
          let rej;
          const p = new Promise((y, n) => {
            res = y;
            rej = n;
          });
          p.child = w(...a, (err, stdout, stderr) => (err ? rej(Object.assign(err, { stdout, stderr })) : res({ stdout, stderr })));
          return p;
        },
      });
    cp[n] = w;
  }
  syncBuiltinESMExports();
  // with an outer NODE_V8_COVERAGE: all that was taken, the hook's own script too
  const all = [];
  const take = () => {
    const got = post('Profiler.takePreciseCoverage').result;
    if (outer) all.push(...got.filter((x) => x.url.startsWith('file:') && !x.url.includes('/node_modules/') && ran(x)));
    const result = got.filter((x) => x.url.startsWith('file:') && x.url !== self && x.url !== ownHelper && !x.url.includes('/node_modules/') && ran(x));
    const r = [...reads];
    reads = new Set();
    if (!children) return { result, reads: r };
    const k = String(kid++);
    chunkDir();
    return { result, reads: r, kids: k };
  };
  const chunks = [];
  const open = [];
  let last;
  let overlap = false;
  const nameOf = (t) => t.fullName ?? t.name;
  const guard = (f) => (t) => {
    try {
      f(nameOf(t));
    } catch {
      overlap = true;
    }
  };
  beforeEach(
    guard((name) => {
      const t = take();
      const parent = open.at(-1);
      if (parent !== undefined) {
        // a subtest: what ran since is its parent's; a test that is not under the open one ran beside it
        if (!name.startsWith(`${parent} > `)) overlap = true;
        chunks.push({ at: 'test', test: parent, ...t });
      } else chunks.push(last === undefined ? { at: 'import', ...t } : { at: 'between', prev: last, next: name, ...t });
      open.push(name);
    }),
  );
  afterEach(
    guard((name) => {
      const t = take();
      if (open.at(-1) !== name) overlap = true;
      chunks.push({ at: 'test', test: name, ...t });
      const i = open.lastIndexOf(name);
      if (i >= 0) open.splice(i, 1);
      last = name;
    }),
  );
  // the maps of the scripts that ran: the inspector names each script's map (sourceMapURL) as it
  // tells of the scripts parsed so far, when the debugger starts (at once, on the main thread)
  const sourceMaps = () => {
    const urls = new Set(chunks.flatMap((k) => k.result.map((x) => x.url)));
    const named = [];
    s.on('Debugger.scriptParsed', ({ params: p }) => {
      if (p.sourceMapURL && urls.has(p.url)) named.push(p);
    });
    post('Debugger.enable');
    const cache = {};
    const texts = {};
    for (const p of named) {
      try {
        const at = new URL(p.sourceMapURL, p.url);
        let text;
        if (at.protocol === 'data:') {
          const comma = at.href.indexOf(',');
          const body = at.href.slice(comma + 1);
          text = at.href.slice(0, comma).endsWith(';base64') ? Buffer.from(body, 'base64').toString('utf8') : decodeURIComponent(body);
        } else if (at.protocol === 'file:') text = readFileSync(at, 'utf8');
        else continue;
        const data = JSON.parse(text);
        if (!Array.isArray(data.sources)) continue;
        const base = at.protocol === 'data:' ? p.url : at.href;
        data.sources = data.sources.map((x) => (x === null ? x : new URL(`${data.sourceRoot ?? ''}${x}`, base).href));
        data.sourceRoot = '';
        const src = post('Debugger.getScriptSource', { scriptId: p.scriptId }).scriptSource;
        cache[p.url] = { lineLengths: src.split(/\n|\u2028|\u2029/).map((l) => l.length), data, url: at.protocol === 'data:' ? null : at.href };
        if (data.sources.includes(p.url)) texts[p.url] = src;
      } catch {
        // a map that does not read: the script's own offsets
      }
    }
    return { cache, texts };
  };
  process.on('exit', () => {
    try {
      chunks.push({ at: 'end', ...take() });
      let maps = { cache: {}, texts: {} };
      try {
        maps = sourceMaps();
      } catch {
        // no maps: the scripts' own offsets
      }
      writeFileSync(out, JSON.stringify({ overlap, chunks, 'source-map-cache': maps.cache, texts: maps.texts }));
      if (outer) {
        mkdirSync(outer, { recursive: true });
        const result = all.map((x) => (maps.texts[x.url] === undefined ? x : { ...x, source: maps.texts[x.url] }));
        writeFileSync(join(outer, `coverage-${process.pid}-${Date.now()}-each.json`), JSON.stringify({ result, 'source-map-cache': maps.cache }));
      }
    } catch {
      // no coverage, the run as it was
    }
  });
}
