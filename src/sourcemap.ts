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
// A map is coarse: a transformer may map a statement, not each token (amaro, node's, does). When the
// generated text is known, the segments go down to the tokens it shares with its sources (in order,
// by a diff of their tokens, comments out): what the transformer copied (2 or more tokens in a row)
// maps character for character. A range that did not run in which it copied nothing is code it made
// (`ns || (ns = {})`): it says nothing of the source the map puts it on. An index map's sections are one map. Beyond the segments, the ranges move by them, not
// by the characters, and toward "ran" (a test then reaches more
// lines than it ran, never fewer): a range that ran widens (from the segment at or before its start
// to the next segment after its last character on that line of the source, or as far after the last
// segment in it as the generated text goes), one that did not narrows (from the first segment at or
// after its start to as far after the last segment in it as the generated text goes, not past the
// source's next segment), or goes when no segment is in it. The module's range is each source whole,
// but the code that runs when called (a function, a class's methods and instance fields) that no
// segment maps into: a bundle left it out (no test reached it through it). What runs on load (a
// constant, an enum, a class's head and static members) ran: an edit to it can keep it in. A range whose ends fall in different sources stays in its start's
// (one that ran, to its end) or goes.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/** a v3 source map, as JSON */
export interface RawSourceMap {
  version: number;
  sources?: (string | null)[];
  sourceRoot?: string;
  mappings: string;
  /** an index map: its maps, each at a generated line and column */
  sections?: { offset: { line: number; column: number }; map: RawSourceMap }[];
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

export interface MapperOptions {
  /** the generated text, when known (it must be as long as the map's lines say) */
  generated?: string;
  /** a text with its comments blanked, as long as it (for the tokens); default the text */
  code?: (path: string, text: string) => string;
  /** a source's top-level functions and classes, [start, end) */
  routines?: (path: string, text: string) => [number, number][] | undefined;
  /** a source's top-level statements, [start, end), sorted: the tokens of one segment stay in its statement */
  statements?: (path: string, text: string) => [number, number][] | undefined;
}

type Seg = [number, number, number, number];

/** a map's segments per generated line, its sources' names with their roots; an index map's sections as one */
function flatten(data: RawSourceMap): { sources: (string | null)[]; lines: Seg[][] } | undefined {
  const named = (m: RawSourceMap) => {
    const root = m.sourceRoot ?? '';
    return (m.sources ?? []).map((s) => (s === null ? null : root && !/^[a-z]+:|^\//i.test(s) ? `${root.replace(/\/?$/, '/')}${s}` : s));
  };
  try {
    if (!data.sections) return data.mappings ? { sources: named(data), lines: decodeMappings(data.mappings) } : undefined;
    const sources: (string | null)[] = [];
    const lines: Seg[][] = [];
    for (const { offset, map } of data.sections) {
      if (!map?.mappings || map.sections) continue;
      const base = sources.length;
      sources.push(...named(map));
      decodeMappings(map.mappings).forEach((ls, l) => {
        const at = offset.line + l;
        while (lines.length <= at) lines.push([]);
        for (const [c, s, sl, sc] of ls) lines[at].push([c + (l === 0 ? offset.column : 0), base + s, sl, sc]);
      });
    }
    for (const l of lines) l.sort((a, b) => a[0] - b[0]);
    return { sources, lines };
  } catch {
    return undefined;
  }
}

// the tokens of a text between two offsets: words, numbers, quoted strings, any other character
const TOKEN = /[A-Za-z_$À-￿][\w$À-￿]*|\d[\w.]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\S/g;
function tokens(text: string, from: number, to: number): { at: number; t: string }[] {
  const out: { at: number; t: string }[] = [];
  TOKEN.lastIndex = from;
  for (let m = TOKEN.exec(text); m && m.index < to; m = TOKEN.exec(text)) if (m.index + m[0].length <= to) out.push({ at: m.index, t: m[0] });
  return out;
}

/** the pairs of equal elements a shortest edit keeps (Myers' diff), in order; undefined past maxD edits */
export function common(a: string[], b: string[], maxD = 1000): [number, number][] | undefined {
  const [n, m] = [a.length, b.length];
  const trace: Int32Array[] = [];
  let v = new Int32Array(3);
  // v at step d: x for each diagonal k in [-d, d], at index k + d (+1 room each side)
  const get = (w: Int32Array, d: number, k: number) => (k < -d || k > d ? -1 : w[k + d + 1]);
  for (let d = 0; d <= Math.min(n + m, maxD); d++) {
    const w = new Int32Array(2 * d + 3);
    for (let k = -d; k <= d; k += 2) {
      let x = d === 0 ? 0 : k === -d || (k !== d && get(v, d - 1, k - 1) < get(v, d - 1, k + 1)) ? get(v, d - 1, k + 1) : get(v, d - 1, k - 1) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) [x, y] = [x + 1, y + 1];
      w[k + d + 1] = x;
      if (x >= n && y >= m) {
        trace.push(w);
        // back from the end: each step's snake, then its edit
        const pairs: [number, number][] = [];
        let [X, Y] = [n, m];
        for (let e = d; e > 0; e--) {
          const K = X - Y;
          const p = trace[e - 1];
          const pk = K === -e || (K !== e && get(p, e - 1, K - 1) < get(p, e - 1, K + 1)) ? K + 1 : K - 1;
          const px = get(p, e - 1, pk);
          const sx = pk === K + 1 ? px : px + 1;
          while (X > sx && Y > sx - K) {
            [X, Y] = [X - 1, Y - 1];
            pairs.push([X, Y]);
          }
          [X, Y] = [px, px - pk];
        }
        while (X > 0 && Y > 0) {
          [X, Y] = [X - 1, Y - 1];
          pairs.push([X, Y]);
        }
        return pairs.reverse();
      }
    }
    trace.push(w);
    v = w;
  }
  return undefined;
}

/**
 * What moves a script's functions onto its sources: per source (an absolute path, by toPath), its
 * functions with their ranges at the source's offsets (see the top of this file). sourceText: a
 * source's text, undefined for one not on disk (left out). undefined: the map maps nothing here.
 */
export function mapperOf(entry: { lineLengths: number[]; data: RawSourceMap }, toPath: (source: string) => string | undefined, sourceText: (path: string) => string | undefined, o: MapperOptions = {}): Mapper | undefined {
  const flat = flatten(entry.data);
  if (!flat) return undefined;
  // the sources: each one's path and text, its line starts
  const srcs = flat.sources.map((name) => {
    const p = name === null ? undefined : toPath(name);
    const text = p === undefined ? undefined : sourceText(p);
    if (p === undefined || text === undefined) return undefined;
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
    return { path: p, text, starts };
  });
  // the segments, by generated offset: [generated offset, source, source offset, 0]
  const genStarts: number[] = [];
  let off = 0;
  for (const n of entry.lineLengths) {
    genStarts.push(off);
    off += n + 1;
  }
  const total = off - 1;
  let segs: Seg[] = [];
  flat.lines.forEach((ls, gl) => {
    if (gl >= genStarts.length) return;
    for (const [gc, s, sl, sc] of ls) {
      const S = srcs[s];
      if (!S || sl >= S.starts.length) continue;
      segs.push([genStarts[gl] + gc, s, Math.min(S.starts[sl] + sc, S.text.length), 0]);
    }
  });
  if (!segs.length) return undefined;
  const sortSegs = () => {
    segs.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    segs = segs.filter((x, i) => i === 0 || x[0] !== segs[i - 1][0] || x[1] !== segs[i - 1][1] || x[2] !== segs[i - 1][2]);
  };
  sortSegs();
  // each source's segment offsets, sorted
  const offsetsOf = () => srcs.map((_, s) => [...new Set(segs.filter((x) => x[1] === s).map((x) => x[2]))].sort((a, b) => a - b));
  let bySrc = offsetsOf();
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
  // down to the tokens: between two segments, the generated text's tokens and its source's from the
  // segment to the source's next, within the statement the segment is in (or up to the next one)
  const copied: number[] = [];
  const unaligned: [number, number][] = [];
  if (o.generated !== undefined && o.generated.length === total) {
    // (the statements first: the sources' parse, whose comments o.code may take)
    const stmts = srcs.map((S) => (S && o.statements?.(S.path, S.text)) || undefined);
    const gen = o.code ? o.code('generated.js', o.generated) : o.generated;
    const code = srcs.map((S) => S && (o.code ? o.code(S.path, S.text) : S.text));
    const stmtEnd = (s: number, at: number) => {
      const xs = stmts[s];
      if (!xs) return srcs[s]!.text.length;
      let [lo, hi] = [0, xs.length - 1];
      while (lo <= hi) {
        const m = (lo + hi) >> 1;
        if (xs[m][1] <= at) lo = m + 1;
        else hi = m - 1;
      }
      // the first statement that ends after at: at is in it, or before it
      return lo < xs.length ? (xs[lo][0] <= at ? xs[lo][1] : xs[lo][0]) : srcs[s]!.text.length;
    };
    const more: Seg[] = [];
    // the tokens of each text once; a slice of them by offsets
    const genToks = tokens(gen, 0, total);
    const srcToks = code.map((t) => (t === undefined ? [] : tokens(t, 0, t.length)));
    const [genT, srcT] = [genToks.map((t) => t.t), srcToks.map((xs) => xs.map((t) => t.t))];
    const within = (xs: { at: number; t: string }[], from: number, to: number) => {
      let [lo, hi] = [0, xs.length];
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (xs[m].at < from) lo = m + 1;
        else hi = m;
      }
      let j = lo;
      while (j < xs.length && xs[j].at + xs[j].t.length <= to) j++;
      return [lo, j] as const;
    };
    // the generated text before the first segment maps nowhere: not aligned
    if (segs[0][0] > 0) unaligned.push([0, segs[0][0]]);
    // the equal tokens, in the generated text's order: [its token's index, source, the source token's offset]
    const eq: [number, number, number][] = [];
    segs.forEach(([g0, s, o0], i) => {
      const g1 = i + 1 < segs.length ? segs[i + 1][0] : total;
      const o1 = Math.min(next(s, o0), stmtEnd(s, o0));
      if (g1 <= g0) return;
      const [a0, a1] = within(genToks, g0, g1);
      const [b0, b1] = o1 > o0 ? within(srcToks[s], o0, o1) : [0, 0];
      const [na, nb] = [a1 - a0, b1 - b0];
      const pairs = !na || !nb ? [] : na * nb > 4e6 ? undefined : common(genT.slice(a0, a1), srcT[s].slice(b0, b1));
      if (!pairs) {
        unaligned.push([g0, g1]);
        return;
      }
      for (const [x, y] of pairs) eq.push([a0 + x, s, srcToks[s][b0 + y].at]);
    });
    // what the transformer copied: 2 or more tokens in a row in the generated text, in order in the
    // source (types may be gone between them there); a token alone among generated ones matched by chance
    const chained = (k: number) => k + 1 < eq.length && eq[k + 1][0] === eq[k][0] + 1 && eq[k + 1][1] === eq[k][1] && eq[k + 1][2] > eq[k][2];
    eq.forEach(([x, s, at], k) => {
      if (!chained(k) && !(k > 0 && chained(k - 1))) return;
      more.push([genToks[x].at, s, at, 0]);
      copied.push(genToks[x].at);
    });
    segs.push(...more);
    sortSegs();
    bySrc = offsetsOf();
    copied.sort((x, y) => x - y);
  }
  const refined = o.generated !== undefined && o.generated.length === total;
  // a range of the generated text in which no token was copied from a source, all of it aligned: code the transformer made
  const made = (from: number, to: number) => {
    if (!refined || unaligned.some(([a, b]) => a < to && b > from)) return false;
    let [lo, hi] = [0, copied.length - 1];
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (copied[m] < from) lo = m + 1;
      else hi = m - 1;
    }
    return !(lo < copied.length && copied[lo] < to);
  };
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
  // the same, on o's line; else the line's end
  const after = (s: number, o: number) => Math.min(next(s, o), lineEnd(s, o));
  const sources = [...new Set(srcs.flatMap((S, s) => (S && bySrc[s].length ? [S.path] : [])))];
  // the functions and classes of a source that no segment maps into: not in the script
  const absent = srcs.map((S, s) => {
    if (!S || !bySrc[s].length) return [];
    return (o.routines?.(S.path, S.text) ?? []).filter(([a, b]) => {
      const n = next(s, a - 1);
      return !(n >= a && n < b);
    });
  });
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
        // the module: each source whole, but what is not in the script
        if (fi === 0 && ri === 0 && r.startOffset === 0 && r.endOffset >= total) {
          srcs.forEach((S, s) => {
            if (!S || !bySrc[s].length) return;
            push(s, fnOf(s), { startOffset: 0, endOffset: S.text.length, count: r.count });
            for (const [a, b] of absent[s]) push(s, fnOf(s), { startOffset: a, endOffset: b, count: 0 });
          });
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
          // what the transformer made (`ns || (ns = {})` of a namespace merged into one before it)
          // ran not, but says nothing of the source the map puts it on
          if (made(r.startOffset, r.endOffset)) return;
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
