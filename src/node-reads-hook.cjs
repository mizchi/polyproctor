'use strict';
// Preloaded (node --require, by NODE_OPTIONS) into the processes the tests node-each runs start
// (src/node-each-hook.mjs puts it in their env), and into theirs, and into their workers (node preloads
// it in each thread): the files the process reads through node:fs (readFile, open, createReadStream,
// for reading; not node_modules'), as the hook records them in a test's own process. Each path once
// (absolute: by the process's cwd), a line of JSON (the path as a string), in a file of its own in the
// directory PROCTOR_EACH_READS named when the process started (the chunk of the test that started it):
// reads-<pid>-<ns>.txt, written as it reads (a process killed, or still running when the test file
// ends, has what it read until then), opened at its first read (none for a process that reads none).
// src/node-each.mjs gives them to the tests of the chunk. Where PROCTOR_EACH_READS is not set, nothing.
// The directory is made by the hook (<out>.kids); once node-each has read and removed it, a process
// still running writes nothing more.

const dir = process.env.PROCTOR_EACH_READS;
if (dir) {
  const fs = require('node:fs');
  const { join, resolve } = require('node:path');
  const { fileURLToPath } = require('node:url');
  const { mkdirSync, openSync, writeSync } = fs;
  const seen = new Set();
  // undefined: not open yet; null: no file to write (its directory gone)
  let fd;
  const put = (f) => {
    if (fd === null) return;
    try {
      if (fd === undefined) {
        try {
          mkdirSync(dir);
        } catch (e) {
          if (e.code !== 'EEXIST') throw e;
        }
        fd = openSync(join(dir, `reads-${process.pid}-${process.hrtime.bigint()}.txt`), 'a');
      }
      writeSync(fd, `${JSON.stringify(f)}\n`);
    } catch {
      fd = null;
    }
  };
  const pathOf = (p) => (typeof p === 'string' ? resolve(p) : p instanceof URL && p.protocol === 'file:' ? fileURLToPath(p) : Buffer.isBuffer(p) ? resolve(p.toString()) : undefined);
  const forReading = (flags) => flags === undefined || flags === null || (typeof flags === 'string' ? flags.startsWith('r') : typeof flags === 'number' ? (flags & 3) !== fs.constants.O_WRONLY : true);
  const note = (p, flags) => {
    let f;
    try {
      f = pathOf(p);
    } catch {
      return;
    }
    if (f === undefined || seen.has(f) || !forReading(flags) || f.includes('/node_modules/')) return;
    seen.add(f);
    put(f);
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
  require('node:module').syncBuiltinESMExports();
}
