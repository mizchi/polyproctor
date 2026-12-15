// Preloaded (node --import) where NODE_V8_COVERAGE is set. When node transforms TS
// (--experimental-transform-types: process.features.typescript), the text it runs of each TS file it
// loads, beside the coverage node writes at exit: a file for each URL and TS text in the coverage
// directory, `<digest>.texts` (JSON { url, text }; not .json, so no reader of node's coverage takes it
// for one), written once for all the processes of a run. readV8 (src/coverage.ts) takes the text from
// there rather than load the transform and run it again. ppr's executor preloads this where
// NODE_V8_COVERAGE is set (src/executor.ts); elsewhere: node --import <ppr>/src/node-texts-hook.mjs.
//
// node keeps no text it transformed where JS can read it (the inspector can, but its Debugger.enable
// hashes every script loaded, the transform's own too: 15-40ms a process). So an ES module imported
// is transformed here instead of in node, once, by the call node makes (its loader's module-typescript:
// node:module's stripTypeScriptTypes, from the text decoded as node decodes it, with the module's URL
// and node's source maps on), and node runs that text as JS. The first TS file node transforms itself,
// so that it warns as it does (once, there); and what it loads otherwise (require, CommonJS TS) too:
// those are transformed again at exit, where node has the transform loaded. readV8 checks each text
// against the record's map. A process that loads no TS has the hook on its loads alone.

const cov = process.env.NODE_V8_COVERAGE;
const { registerHooks, stripTypeScriptTypes } = process.getBuiltinModule('node:module');
if (cov && process.features?.typescript === 'transform' && process.sourceMapsEnabled && registerHooks && stripTypeScriptTypes) {
  // as node takes it: from the directory the process starts in
  const dir = process.getBuiltinModule('node:path').resolve(cov);
  // node's stripTypeScriptTypes warns, once, that it is experimental: not the run's to say
  const quiet = (f) => {
    const warn = process.emitWarning;
    process.emitWarning = () => {};
    try {
      return f();
    } finally {
      process.emitWarning = warn;
    }
  };
  const transform = (ts, url) => quiet(() => stripTypeScriptTypes(ts, { mode: 'transform', sourceMap: true, sourceUrl: url }));
  // URL → { ts, text }: text where it was transformed here, else node's own (transformed at exit)
  const loaded = new Map();
  const decoder = new TextDecoder();
  registerHooks({
    load(url, context, nextLoad) {
      const r = nextLoad(url, context);
      if (typeof r.format !== 'string' || !r.format.endsWith('typescript') || r.source == null || !url.startsWith('file:') || /\/node_modules\//.test(url)) return r;
      const ts = typeof r.source === 'string' ? r.source : decoder.decode(r.source);
      const mine = loaded.size > 0 && r.format === 'module-typescript' && (context.conditions ?? []).includes('import');
      let text;
      if (mine) {
        try {
          text = transform(ts, url);
        } catch {
          // node's, which throws its own error
        }
      }
      loaded.set(url, { ts, text });
      return text === undefined ? r : { ...r, format: 'module', source: text };
    },
  });
  process.on('exit', () => {
    if (!loaded.size) return;
    try {
      const { createHash } = process.getBuiltinModule('node:crypto');
      const { closeSync, existsSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } = process.getBuiltinModule('node:fs');
      mkdirSync(dir, { recursive: true });
      for (const [url, { ts, text }] of loaded) {
        const f = `${dir}/${createHash('sha256').update(`${url}\0${ts}`).digest('hex').slice(0, 32)}.texts`;
        if (existsSync(f)) continue;
        // one process for each text (the workers of a run end together), and whole or not at all
        let fd;
        try {
          fd = openSync(`${f}.tmp`, 'wx');
        } catch {
          continue;
        }
        let done = false;
        try {
          writeSync(fd, JSON.stringify({ url, text: text ?? transform(ts, url) }));
          done = true;
        } catch {
          // no text node ran
        }
        closeSync(fd);
        if (done) renameSync(`${f}.tmp`, f);
        else unlinkSync(`${f}.tmp`);
      }
    } catch {
      // no texts: readV8 transforms the files again
    }
  });
}
