'use strict';
// Preloaded (node --require) where NODE_V8_COVERAGE is set. When node transforms TS
// (--experimental-transform-types: process.features.typescript), the text it runs of each TS file it
// loads, beside the coverage node writes at exit: a file for each URL and text in the coverage
// directory, `<digest>-<i>.texts` (JSON { url, text }; not .json, so no reader of node's coverage takes
// it for one), written once for all the processes of a run. readV8 (src/coverage.ts) takes the text from
// there rather than load the transform and run it again. ppr's executor preloads this where
// NODE_V8_COVERAGE is set (src/executor.ts); elsewhere: node --require <ppr>/src/node-texts-hook.cjs.
// --require, not --import: --import has node load a CommonJS main by its ES module loader.
//
// node keeps no text it transformed where JS can read it (the inspector can, but its Debugger.enable
// hashes every script loaded, the transform's own too: 15-40ms a process). So each TS file is
// transformed here instead of in node, once, by the call node makes (node:module's
// stripTypeScriptTypes, from the text as node has it, by the name node gives it, with node's source
// maps on), in the load hook, and node runs that text as JS, by the step it runs the JS of a TS file by:
// - where its ES module loader transforms, by the URL (an import, a require in imported CommonJS, an ES
//   module of a graph required): the text, as module or commonjs;
// - where Module.prototype._compile does, by the path (require, a CommonJS main): as module or
//   commonjs, and a .ts of no package type as a format _compile does not transform and tells CommonJS
//   from ESM by, as it does format typescript once transformed.
// Not where node compiles the TS as it was loaded, after it read its exports (the CommonJS of a graph
// required, a file imported CommonJS re-exports), nor in a frame of the program's: no _compile of
// this one's, under every CommonJS module's code. The step is the first of the loaders' frames.
// node warns at its first transform (Transform Types, once): the first transform here does, and node's
// own, where it transforms after (a file this cannot transform: node throws its error), is not given
// again. stripTypeScriptTypes warns at its first call: not the run's to say, but the program's first call
// does. A process whose main is not a file (-e, stdin, the REPL) has no hook, nor a worker, nor a TS
// file under node_modules (node throws); readV8 checks each text against the record's map.

const cov = process.env.NODE_V8_COVERAGE;
const Module = require('node:module');
const { registerHooks, stripTypeScriptTypes: strip } = Module;
const main = process._eval == null && process.argv[1] !== undefined && process.argv[1] !== '-';
// a worker has node:worker_threads loaded before its preloads, the main thread not (its require: 1.6ms)
const thread = () => !(process.moduleLoadList?.includes('NativeModule worker_threads') ?? true) || require('node:worker_threads').isMainThread;
if (cov && main && process.features?.typescript === 'transform' && process.sourceMapsEnabled && registerHooks && strip && thread()) {
  // as node takes it: from the directory the process starts in
  const dir = require('node:path').resolve(cov);
  const { fileURLToPath } = require('node:url');
  // node's isUnderNodeModules: TS there throws before node transforms (or warns)
  const nodeModules = /^(?:.*)[\\/]node_modules[\\/]/;
  const MODE = 'Transform Types is an experimental feature and might change at any time';
  const STRIP = 'stripTypeScriptTypes is an experimental feature and might change at any time';

  // node's two warnings, each once in a thread
  let warned = false; // Transform Types: given (here or by node)
  let nodeWarned = false; // node has transformed (it gives Transform Types at its first, never again)
  let emitting = false; // Transform Types given here
  let stripWarned = false; // stripTypeScriptTypes: node's taken here, unseen
  // a TS file node transformed before (a preload before this one)
  if (Object.keys(Module._cache).some((f) => /\.[cm]?ts$/.test(f) && !nodeModules.test(f))) warned = nodeWarned = true;
  const warnOnce = () => {
    if (warned) return;
    warned = true;
    emitting = true;
    try {
      process.emitWarning(MODE, 'ExperimentalWarning', undefined, undefined);
    } finally {
      emitting = false;
    }
  };
  // where node may transform: its Transform Types, not again where it was given here
  let armed = 0;
  let warn0;
  let kept = false; // the program replaced process.emitWarning over the gate: the gate stays under it
  const gate = function (warning, type) {
    if (!emitting && !nodeWarned && warning === MODE && type === 'ExperimentalWarning') {
      nodeWarned = true;
      if (warned) {
        if (process.emitWarning === gate) process.emitWarning = warn0;
        return;
      }
      warned = true;
    }
    return Reflect.apply(warn0, this, arguments);
  };
  const arm = () => {
    if (nodeWarned || kept) return () => {};
    if (armed++ === 0) {
      warn0 = process.emitWarning;
      process.emitWarning = gate;
    }
    let done = false;
    return () => {
      if (done) return;
      done = true;
      if (--armed > 0) return;
      if (process.emitWarning === gate) process.emitWarning = warn0;
      else kept = true;
    };
  };

  const transform = (ts, name) => {
    const warn = process.emitWarning;
    process.emitWarning = function (warning, type) {
      if (warning === STRIP && type === 'ExperimentalWarning') stripWarned = true;
      else return Reflect.apply(warn, this, arguments);
    };
    try {
      return strip(ts, { mode: 'transform', sourceMap: true, sourceUrl: name });
    } finally {
      process.emitWarning = warn;
    }
  };
  // the program's first call warns, as node's does
  Module.stripTypeScriptTypes = function stripTypeScriptTypes(_code) { // its length, node's
    if (stripWarned) {
      stripWarned = false;
      process.emitWarning(STRIP, 'ExperimentalWarning', undefined, undefined);
    }
    return Reflect.apply(strip, this, arguments);
  };

  // URL → the texts node ran (a module required again, its file changed, has two)
  const texts = new Map();
  const ran = (url, text) => {
    warnOnce();
    if (!url.startsWith('file:')) return;
    const t = texts.get(url);
    if (t) t.add(text);
    else texts.set(url, new Set([text]));
  };

  // the step of node's loaders the load hook is called from, by the first of these frames:
  // - url: its ES module loader, which transforms by the URL (an import, a require in imported CommonJS);
  // - graph: a module of a graph required (ESM by the URL; CommonJS by the path, from the source as loaded);
  // - path: its CommonJS loader, for Module.prototype._compile (by the path);
  // - lex: the exports of imported CommonJS re-exported, by the source as loaded (TS), compiled after.
  const STEPS = new Map([
    ['loadAndTranslate', 'url'],
    ['loadAndTranslateForRequireInImportedCJS', 'url'],
    ['getModuleJobForRequire', 'graph'],
    ['loadAndTranslateForImportInRequiredESM', 'graph'],
    ['loadSource', ''],
  ]);
  const step = () => {
    const prepare = Error.prepareStackTrace;
    const limit = Error.stackTraceLimit;
    try {
      Error.prepareStackTrace = (_, sites) => sites;
      Error.stackTraceLimit = 40;
      const o = {};
      Error.captureStackTrace(o, step);
      const sites = o.stack;
      const named = (site) => site?.getFunctionName() ?? site?.getMethodName();
      for (let i = 0; i < sites.length; i++) {
        const s = STEPS.get(named(sites[i]));
        if (s === undefined) continue;
        if (s) return s;
        // loadSource: from the extension's handler (the module's load), or the exports' lexer
        const by = named(sites[i + 1]);
        return by === '.js' ? 'path' : by === 'cjsPreparseModuleExports' ? 'lex' : undefined;
      }
    } catch {
      // unknown
    } finally {
      Error.prepareStackTrace = prepare;
      Error.stackTraceLimit = limit;
    }
    return undefined;
  };
  // _compile's code, as read where it is node's (22 to 25): the name it transforms by (the path, or in
  // 24 the module's URL), and the format to give it for a text of a TS file of no package type: one it
  // does not transform, and tells CommonJS from ESM by, as it does the text of format typescript it
  // transformed (an unknown format: undefined is the result's own)
  const compile = Function.prototype.toString.call(Module.prototype._compile);
  const major = +process.versions.node.split('.')[0];
  const known = major >= 22 && major <= 25 && compile.includes("format === 'commonjs-typescript' || format === 'module-typescript' || format === 'typescript'");
  const BY = !known ? undefined : compile.includes('stripTypeScriptModuleTypes(content, filename);') ? 'path' : compile.includes('this[kURL] ??= convertCJSFilenameToURL(filename);') && compile.includes('stripTypeScriptModuleTypes(content, filename, this[kURL]);') ? 'url' : undefined;
  const DETECT = known && compile.includes("if (format !== 'module')") && compile.includes('wrapSafe(filename, content, this, format)') ? 'polyproctor-detect' : undefined;
  const JS = { 'module-typescript': 'module', 'commonjs-typescript': 'commonjs', typescript: DETECT };
  // CommonJS the ES module loader translates is compiled from the JS given (22, 25; 24 loads it by
  // Module._load, whose _compile transforms it again, by its extension's format: node's, both)
  const GIVEN = major === 22 || major === 25;
  const decoder = new TextDecoder();
  registerHooks({
    load(url, context, nextLoad) {
      let r;
      // node's ES module loader transforms a .ts file of no package type to tell CommonJS from ESM
      if (!nodeWarned && url.split(/[?#]/, 1)[0].endsWith('.ts')) {
        const disarm = arm();
        try {
          r = nextLoad(url, context);
        } finally {
          disarm();
        }
      } else r = nextLoad(url, context);
      const format = r?.format;
      if (format !== 'module-typescript' && format !== 'commonjs-typescript' && format !== 'typescript') {
        // the exports' lexer reads a file re-exported before node tells its format: a TS file's is
        // transformed by node where it is compiled, later
        if (format == null && !nodeWarned && r?.source != null && /\.[cm]?ts$/.test(url.split(/[?#]/, 1)[0]) && !nodeModules.test(url) && step() === 'lex') arm();
        return r;
      }
      // node throws before it transforms
      const source = r.source;
      if (source == null) return r;
      const s = step();
      let name, ts;
      // node's compile cache keeps texts it transformed (24): node's, from it
      const cached = Module.getCompileCacheDir?.() !== undefined;
      if (cached) {
        // node's
      } else if (s === 'url' || (s === 'graph' && format === 'module-typescript')) {
        // its translator's: of the text decoded, by the URL
        if (format === 'typescript' || nodeModules.test(url)) return r;
        if (format === 'commonjs-typescript' && !GIVEN) {
          queueMicrotask(arm());
          return r;
        }
        try {
          ts = typeof source === 'string' ? source : decoder.decode(source);
        } catch {
          // node throws
          return r;
        }
        name = url;
      } else if (s === 'path') {
        // _compile's: of a string, by the path; ESM where node requires it
        if (typeof source !== 'string') return r;
        let file;
        try {
          file = fileURLToPath(url);
        } catch {
          // a name not a path's
        }
        if (file !== undefined) {
          if (nodeModules.test(file) || (format === 'module-typescript' && !process.features.require_module)) return r;
          name = BY === 'path' ? file : BY === 'url' ? url : undefined;
          if (name !== undefined && JS[format] !== undefined) ts = source;
        }
      }
      if (ts !== undefined) {
        let text;
        try {
          text = transform(ts, name);
        } catch {
          // node's, which throws its own error
        }
        if (text !== undefined) {
          ran(url, text);
          return { ...r, format: JS[format], source: text };
        }
      }
      // node's: next, in this job (its translator, _compile), or where the source as loaded is compiled
      const disarm = arm();
      if (s !== 'lex' && s !== undefined) queueMicrotask(disarm);
      return r;
    },
  });

  // a text's file: `<the URL's digest>-<i>.texts`, at the first i with no file or the same text (a URL's
  // texts once in a run, each whole: linked from the process's own; where a file system has no links,
  // renamed). Not by the text's digest: 2ms at exit for 47K characters, as node:crypto's load is 1.5ms.
  const digest = (s) => {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
    h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
    h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  };
  process.on('exit', () => {
    if (!texts.size) return;
    let fs;
    try {
      fs = require('node:fs');
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      return;
    }
    // a file's text, undefined where there is none, null where it cannot be read
    const read = (f) => {
      try {
        return fs.readFileSync(f, 'utf8');
      } catch (e) {
        return e?.code === 'ENOENT' ? undefined : null;
      }
    };
    for (const [url, ts] of texts) for (const text of ts) {
      const json = JSON.stringify({ url, text });
      const base = `${dir}/${digest(url)}`;
      let tmp;
      try {
        for (let i = 0; i < 16; i++) {
          const f = `${base}-${i}.texts`;
          let had = read(f);
          if (had === undefined) {
            if (tmp === undefined) {
              tmp = `${base}.${process.pid}.tmp`;
              fs.writeFileSync(tmp, json, { flag: 'wx' });
            }
            try {
              fs.linkSync(tmp, f);
              break;
            } catch (e) {
              if (e?.code !== 'EEXIST') {
                fs.renameSync(tmp, f);
                tmp = undefined;
                break;
              }
            }
            had = read(f);
          }
          // there, or a file that cannot be read
          if (had === json || had === null) break;
        }
      } catch {
        // no text: readV8 transforms the file
      } finally {
        if (tmp !== undefined) {
          try {
            fs.unlinkSync(tmp);
          } catch {
            // none
          }
        }
      }
    }
  });
}
// not one of the program's modules
delete require.cache[__filename];
