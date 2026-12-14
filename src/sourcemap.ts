// Source maps (v3) for V8's coverage (src/coverage.ts, readV8): a script V8 ran is not always the
// source on disk. node --experimental-transform-types runs a TS file transformed (an enum, a
// namespace, a parameter property: code moves), a loader (tsx) or a build (tsc, esbuild, a bundle)
// runs generated JS, and V8's offsets are the generated code's. Its source map says where each piece
// of it came from, and this file moves V8's ranges onto the sources.
//
// Where a map comes from (src/coverage.ts readV8), for a script by its URL:
//   - node's source-map-cache in the coverage JSON (NODE_V8_COVERAGE keeps the map of each script
//     that names one, a TS file node transformed too): the generated lines' lengths and the map
//   - the same, as src/node-each-hook.mjs writes it (the inspector's sourceMapURL and the source)
//   - the generated text (the entry's own source, else on disk): a //# sourceMappingURL= at its
//     end, inline (data:) or a file beside it
// Strip-only TS (node's default) has no map: its offsets are the file's, types blanked.
//
// A map is coarse: a transformer may map a statement, not each token (amaro, node's, does). So the
// ranges move by the segments, not by the characters, and toward "ran" (a test then reaches more
// lines than it ran, never fewer): a range that ran widens (from the segment at or before its start
// to the next segment after its last character on that line of the source, or as far after the last
// segment in it as the generated text goes), one that did not narrows (from the first segment at or
// after its start to as far after the last segment in it as the generated text goes, not past the
// source's next segment), or goes when no segment is in it. The module's range is each source whole.
// A range whose ends fall in different sources stays in its start's (one that ran, to its end) or
// goes.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/** a v3 source map, as JSON */
export interface RawSourceMap {
  version: number;
  sources: (string | null)[];
  sourceRoot?: string;
  mappings: string;
  sections?: unknown[];
}
/** what node's source-map-cache holds per script URL: the generated lines' lengths and the map */
export interface SourceMapEntry {
  lineLengths: number[];
  data: RawSourceMap | null;
  url?: string | null;
}

const B64 = new Int8Array(128).fill(-1);
for (const [i, c] of [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].entries()) B64[c.charCodeAt(0)] = i;

/** a map's segments: per generated line, [column, source, source line, source column], all from 0 */
export function decodeMappings(mappings: string): [number, number, number, number][][] {
  const out: [number, number, number, number][][] = [[]];
  let [src, line, col] = [0, 0, 0];
  let i = 0;
  let genCol = 0;
  const vlq = (): number => {
    let r = 0;
    let shift = 0;
    for (;;) {
      const d = B64[mappings.charCodeAt(i++)] ?? -1;
      if (d < 0) throw new Error('bad mappings');
      r |= (d & 31) << shift;
      if (!(d & 32)) break;
      shift += 5;
    }
    return r & 1 ? -(r >>> 1) : r >>> 1;
  };
  while (i < mappings.length) {
    const c = mappings[i];
    if (c === ';') {
      out.push([]);
      genCol = 0;
      i++;
      continue;
    }
    if (c === ',') {
      i++;
      continue;
    }
    genCol += vlq();
    // a segment of one field maps to no source
    if (i >= mappings.length || mappings[i] === ',' || mappings[i] === ';') continue;
    src += vlq();
    line += vlq();
    col += vlq();
    if (i < mappings.length && mappings[i] !== ',' && mappings[i] !== ';') vlq(); // a name
    out[out.length - 1].push([genCol, src, line, col]);
  }
  for (const l of out) l.sort((a, b) => a[0] - b[0]);
  return out;
}

/** the map a generated text names at its end (//# sourceMappingURL=), inline or beside it (base: its path) */
export function mapOfText(text: string, base?: string): { data: RawSourceMap; at?: string } | undefined {
  if (text.lastIndexOf('sourceMappingURL=') < 0) return undefined;
  const m = /\/\/[#@]\s*sourceMappingURL=(\S+)\s*$/.exec(text.slice(-100000));
  if (!m) return undefined;
  try {
    if (m[1].startsWith('data:')) {
      const comma = m[1].indexOf(',');
      const head = m[1].slice(0, comma);
      const body = m[1].slice(comma + 1);
      return { data: JSON.parse(head.endsWith(';base64') ? Buffer.from(body, 'base64').toString('utf8') : decodeURIComponent(body)) };
    }
    if (base === undefined || /^[a-z]+:/i.test(m[1])) return undefined;
    const at = resolve(dirname(base), decodeURIComponent(m[1]));
    return existsSync(at) ? { data: JSON.parse(readFileSync(at, 'utf8')), at } : undefined;
  } catch {
    return undefined;
  }
}

/** the lengths of a text's lines, as node's source-map-cache counts them */
export const lineLengthsOf = (text: string) => text.split(/\n|\u2028|\u2029/).map((l) => l.length);

export interface V8Range {
  startOffset: number;
  endOffset: number;
  count: number;
}
export interface V8Fn {
  functionName?: string;
  ranges: V8Range[];
  isBlockCoverage?: boolean;
}

/** a script's sources (those on disk that its map maps to), and what moves its functions onto them */
export interface Mapper {
  sources: string[];
  map: (fns: V8Fn[]) => Map<string, V8Fn[]>;
}

/**
 * What moves a script's functions onto its sources: per source (an absolute path, by toPath), its
 * functions with their ranges at the source's offsets (see the top of this file). sourceText: a
 * source's text, undefined for one not on disk (left out). undefined: the map maps nothing here.
 */
export function mapperOf(entry: { lineLengths: number[]; data: RawSourceMap }, toPath: (source: string) => string | undefined, sourceText: (path: string) => string | undefined): Mapper | undefined {
  if (entry.data.sections || !entry.data.mappings) return undefined;
  let lines: [number, number, number, number][][];
  try {
    lines = decodeMappings(entry.data.mappings);
  } catch {
    return undefined;
  }
  // the sources: each one's path and text, its line starts
  const root = entry.data.sourceRoot ?? '';
  const srcs = entry.data.sources.map((s) => {
    if (s === null) return undefined;
    const p = toPath(root && !/^[a-z]+:|^\//i.test(s) ? `${root.replace(/\/?$/, '/')}${s}` : s);
    const text = p === undefined ? undefined : sourceText(p);
    if (p === undefined || text === undefined) return undefined;
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
    return { path: p, text, starts };
  });
  // the segments, by generated offset: [generated offset, source, source offset, source line]
  const genStarts: number[] = [];
  let off = 0;
  for (const n of entry.lineLengths) {
    genStarts.push(off);
    off += n + 1;
  }
  const segs: [number, number, number, number][] = [];
  lines.forEach((ls, gl) => {
    if (gl >= genStarts.length) return;
    for (const [gc, s, sl, sc] of ls) {
      const S = srcs[s];
      if (!S || sl >= S.starts.length) continue;
      segs.push([genStarts[gl] + gc, s, Math.min(S.starts[sl] + sc, S.text.length), sl]);
    }
  });
  if (!segs.length) return undefined;
  segs.sort((a, b) => a[0] - b[0]);
  // each source's segment offsets, sorted: the next one after an offset on its line
  const bySrc = srcs.map((_, s) => [...new Set(segs.filter((x) => x[1] === s).map((x) => x[2]))].sort((a, b) => a - b));
  const glb = (g: number) => {
    let [lo, hi] = [0, segs.length - 1];
    let r = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (segs[m][0] <= g) [r, lo] = [m, m + 1];
      else hi = m - 1;
    }
    return r;
  };
  const lineEnd = (s: number, o: number) => {
    const S = srcs[s]!;
    let l = 0;
    let [lo, hi] = [0, S.starts.length - 1];
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (S.starts[m] <= o) [l, lo] = [m, m + 1];
      else hi = m - 1;
    }
    return l + 1 < S.starts.length ? S.starts[l + 1] - 1 : S.text.length;
  };
  // the next segment of the source after o; else the source's end
  const next = (s: number, o: number) => {
    const xs = bySrc[s];
    let [lo, hi] = [0, xs.length - 1];
    let r = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (xs[m] > o) [r, hi] = [m, m - 1];
      else lo = m + 1;
    }
    return r >= 0 ? xs[r] : srcs[s]!.text.length;
  };
  // the same, on o's line; else the line's end
  const after = (s: number, o: number) => Math.min(next(s, o), lineEnd(s, o));
  const total = off - 1;
  const sources = [...new Set(srcs.flatMap((S, s) => (S && bySrc[s].length ? [S.path] : [])))];
  const map = (fns: V8Fn[]) => {
    const out = new Map<number, V8Fn[]>();
    const push = (s: number, fn: V8Fn, r: V8Range) => {
      let fs = out.get(s);
      if (!fs) out.set(s, (fs = []));
      if (fs.at(-1) !== fn) fs.push(fn);
      fn.ranges.push(r);
    };
    fns.forEach((f, fi) => {
      const mine = new Map<number, V8Fn>();
      const fnOf = (s: number) => {
        let x = mine.get(s);
        if (!x) mine.set(s, (x = { ...(f.functionName !== undefined ? { functionName: f.functionName } : {}), ranges: [], ...(f.isBlockCoverage !== undefined ? { isBlockCoverage: f.isBlockCoverage } : {}) }));
        return x;
      };
      f.ranges.forEach((r, ri) => {
        // the module: each source whole
        if (fi === 0 && ri === 0 && r.startOffset === 0 && r.endOffset >= total) {
          srcs.forEach((S, s) => S && push(s, fnOf(s), { startOffset: 0, endOffset: S.text.length, count: r.count }));
          return;
        }
        if (r.endOffset <= r.startOffset) return;
        if (r.count > 0) {
          // widen: from the segment at or before its start, to the next after its last character (or
          // as far after the last segment in it as the generated text goes, if further)
          let a = glb(r.startOffset);
          if (a < 0) a = 0;
          if (segs[a][0] >= r.endOffset) return;
          const b = glb(r.endOffset - 1);
          const s = segs[a][1];
          const S = srcs[s]!;
          const end = segs[b][1] === s && segs[b][2] >= segs[a][2] ? Math.max(after(s, segs[b][2]), Math.min(segs[b][2] + r.endOffset - segs[b][0], S.text.length)) : S.text.length;
          push(s, fnOf(s), { startOffset: segs[a][2], endOffset: Math.max(end, segs[a][2] + 1), count: r.count });
        } else {
          // narrow: from the first segment at or after its start, to its end as far after the last
          // segment in it as the generated text goes, not past the source's next segment
          let a = glb(r.startOffset);
          if (a < 0 || segs[a][0] < r.startOffset) a++;
          const b = glb(r.endOffset - 1);
          if (a >= segs.length || b < a || segs[a][1] !== segs[b][1] || segs[b][2] < segs[a][2]) return;
          const s = segs[a][1];
          const end = Math.min(segs[b][2] + r.endOffset - segs[b][0], next(s, segs[b][2]));
          push(s, fnOf(s), { startOffset: segs[a][2], endOffset: Math.max(end, segs[b][2] + 1), count: r.count });
        }
      });
    });
    const res = new Map<string, V8Fn[]>();
    for (const [s, fs] of out) res.set(srcs[s]!.path, fs);
    return res;
  };
  return sources.length ? { sources, map } : undefined;
}
