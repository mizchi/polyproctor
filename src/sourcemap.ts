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
import { basename, dirname, resolve } from 'node:path';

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
  let line: [number, number, number, number][] = [];
  const out = [line];
  let src = 0;
  let sl = 0;
  let sc = 0;
  let genCol = 0;
  // the fields of the segment being read, and how many
  const v = [0, 0, 0, 0, 0];
  let f = 0;
  const end = () => {
    if (f === 0) return;
    // a segment of one field maps to no source; of 4, to one; of 5, with a name
    if (f === 2 || f === 3) throw new Error('bad mappings');
    genCol += v[0];
    if (f >= 4) {
      src += v[1];
      sl += v[2];
      sc += v[3];
      line.push([genCol, src, sl, sc]);
    }
    f = 0;
  };
  const n = mappings.length;
  for (let i = 0; i < n; ) {
    const c = mappings.charCodeAt(i);
    if (c === 59 || c === 44) {
      // ';' a new line, ',' the next segment
      end();
      if (c === 59) {
        out.push((line = []));
        genCol = 0;
      }
      i++;
      continue;
    }
    let r = 0;
    let shift = 0;
    for (;;) {
      const d = i < n ? (B64[mappings.charCodeAt(i++)] ?? -1) : -1;
      if (d < 0) throw new Error('bad mappings');
      r |= (d & 31) << shift;
      if (!(d & 32)) break;
      shift += 5;
    }
    v[f++] = r & 1 ? -(r >>> 1) : r >>> 1;
    // a name ends the segment: what follows starts the next one
    if (f === 5) end();
  }
  end();
  for (const l of out) if (l.some((x, k) => k > 0 && l[k - 1][0] > x[0])) l.sort((a, b) => a[0] - b[0]);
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

/**
 * The map beside a generated file that names none (webpack's hidden-source-map, esbuild's
 * sourcemap: 'external', a map a tool keeps to itself): <path>.map, if its file is this one (when
 * it says) and its mappings stay within the text's lines.
 */
export function mapBeside(path: string, text: string): { data: RawSourceMap; at: string } | undefined {
  const at = `${path}.map`;
  if (!existsSync(at)) return undefined;
  try {
    const data = JSON.parse(readFileSync(at, 'utf8')) as RawSourceMap & { file?: string };
    if (data.file && basename(data.file) !== basename(path)) return undefined;
    // a map of another build (its lines past the text's end): not this file's
    const lines = (data.mappings ?? '').split(';').length;
    if (!data.sections && lines > text.split('\n').length + 1) return undefined;
    return { data, at };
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
  /** a text's comments, [start, end), sorted (no token in one counts); default none */
  comments?: (path: string, text: string) => [number, number][] | undefined;
  /** a source's top-level functions and classes, [start, end) */
  routines?: (path: string, text: string) => [number, number][] | undefined;
  /** a source's top-level statements, [start, end), sorted: the tokens of one segment stay in its statement */
  statements?: (path: string, text: string) => [number, number][] | undefined;
}

/**
 * A map's segments, flat (an index map's sections as one): per segment its generated line and
 * column, its source (index into sources, the names with their roots), the source's line and column
 */
function flatSegs(data: RawSourceMap): { sources: (string | null)[]; gl: number[]; gc: number[]; src: number[]; sl: number[]; sc: number[] } | undefined {
  const named = (m: RawSourceMap) => {
    const root = m.sourceRoot ?? '';
    return (m.sources ?? []).map((s) => (s === null ? null : root && !/^[a-z]+:|^\//i.test(s) ? `${root.replace(/\/?$/, '/')}${s}` : s));
  };
  const out = { sources: [] as (string | null)[], gl: [] as number[], gc: [] as number[], src: [] as number[], sl: [] as number[], sc: [] as number[] };
  try {
    if (!data.sections) {
      if (!data.mappings) return undefined;
      out.sources = named(data);
      decodeInto(data.mappings, 0, 0, 0, out);
      return out;
    }
    for (const { offset, map } of data.sections) {
      if (!map?.mappings || map.sections) continue;
      const base = out.sources.length;
      out.sources.push(...named(map));
      decodeInto(map.mappings, offset.line, offset.column, base, out);
    }
    return out;
  } catch {
    return undefined;
  }
}

/** decodeMappings' segments onto flat arrays, from a line (the first one's columns from a column), sources from base */
function decodeInto(mappings: string, line0: number, col0: number, base: number, out: { gl: number[]; gc: number[]; src: number[]; sl: number[]; sc: number[] }) {
  let line = line0;
  let src = 0;
  let sl = 0;
  let sc = 0;
  let genCol = 0;
  const v = [0, 0, 0, 0, 0];
  let f = 0;
  const end = () => {
    if (f === 0) return;
    if (f === 2 || f === 3) throw new Error('bad mappings');
    genCol += v[0];
    if (f >= 4) {
      src += v[1];
      sl += v[2];
      sc += v[3];
      out.gl.push(line);
      out.gc.push(genCol + (line === line0 ? col0 : 0));
      out.src.push(base + src);
      out.sl.push(sl);
      out.sc.push(sc);
    }
    f = 0;
  };
  const n = mappings.length;
  for (let i = 0; i < n; ) {
    const c = mappings.charCodeAt(i);
    if (c === 59 || c === 44) {
      end();
      if (c === 59) {
        line++;
        genCol = 0;
      }
      i++;
      continue;
    }
    let r = 0;
    let shift = 0;
    for (;;) {
      const d = i < n ? (B64[mappings.charCodeAt(i++)] ?? -1) : -1;
      if (d < 0) throw new Error('bad mappings');
      r |= (d & 31) << shift;
      if (!(d & 32)) break;
      shift += 5;
    }
    v[f++] = r & 1 ? -(r >>> 1) : r >>> 1;
    if (f === 5) end();
  }
  end();
}

// the tokens of a text: words, numbers, quoted strings, any other character
const TOKEN = /[A-Za-z_$À-￿][\w$À-￿]*|\d[\w.]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\S/g;
type Tokens = { at: number[]; t: string[] };
function tokens(text: string): Tokens {
  // (all at once, then where each is: what is between two is blank, so the next starts where its text is first)
  const t = text.match(TOKEN) ?? [];
  const at: number[] = [];
  for (let i = 0, p = 0; i < t.length; i++) {
    at.push(text.indexOf(t[i], p));
    p = at[i] + t[i].length;
  }
  return { at, t };
}

// a comment's characters, but its line breaks
const IN_COMMENT = /[^\n\u2028\u2029]/g;
// where the tokens of a text with its comments blanked are not those of the text out of them: a line
// separator (a word there), a backslash before one or before a carriage return (a quote's string goes
// on over the blank), at a comment or just after it
const NOT_THE_SAME = /[\u2028\u2029]|\\[\r\u2028\u2029]/;

/**
 * The tokens of a text but those in its comments (sorted, apart): those of the text with them blanked
 * (their line breaks kept), as they are those of the text out of them when no token runs into or out
 * of one, and none holds what NOT_THE_SAME finds; else from the text blanked
 */
function codeTokens(text: string, cs: [number, number][] | undefined): Tokens {
  const all = tokens(text);
  if (!cs?.length) return all;
  const at: number[] = [];
  const t: string[] = [];
  let c = 0;
  let same = true;
  const odd = NOT_THE_SAME.test(text);
  for (let i = 0; same && i < all.at.length; i++) {
    const a = all.at[i];
    const b = a + all.t[i].length;
    while (c < cs.length && cs[c][1] <= a) c++;
    if (c < cs.length && cs[c][0] < b) {
      // in a comment: out, if whole in it
      same = cs[c][0] <= a && b <= cs[c][1];
      continue;
    }
    at.push(a);
    t.push(all.t[i]);
  }
  if (same && odd) same = !cs.some(([a, b]) => NOT_THE_SAME.test(text.slice(a, b + 1)));
  if (same) return { at, t };
  let out = '';
  let p = 0;
  for (const [a, b] of cs) {
    out += text.slice(p, a) + text.slice(a, b).replace(IN_COMMENT, ' ');
    p = b;
  }
  return tokens(out + text.slice(p));
}

/** the pairs of equal elements a shortest edit keeps (Myers' diff), in order; undefined past maxD edits */
export function common(a: string[], b: string[], maxD = 1000): [number, number][] | undefined {
  const xs: number[] = [];
  const ys: number[] = [];
  if (!commonIn(a, 0, a.length, b, 0, b.length, maxD, xs, ys)) return undefined;
  return xs.map((x, i) => [x, ys[i]]);
}

/**
 * common() of a[a0, a0 + n) and b[b0, b0 + m): the pairs' indices (from a0 and b0) pushed onto xs
 * and ys, in order; false past maxD edits
 */
function commonIn(a: string[], a0: number, n: number, b: string[], b0: number, m: number, maxD: number, xs: number[], ys: number[]): boolean {
  // the snake from the start, as Myers' first step takes it: all of it when the two are equal
  let p = 0;
  while (p < n && p < m && a[a0 + p] === b[b0 + p]) p++;
  if (p === n && p === m) {
    for (let i = 0; i < p; i++) {
      xs.push(i);
      ys.push(i);
    }
    return true;
  }
  const trace: Int32Array[] = [];
  let v = new Int32Array(3);
  // v at step d: x for each diagonal k in [-d, d], at index k + d (+1 room each side)
  const get = (w: Int32Array, d: number, k: number) => (k < -d || k > d ? -1 : w[k + d + 1]);
  for (let d = 0; d <= Math.min(n + m, maxD); d++) {
    const w = new Int32Array(2 * d + 3);
    for (let k = -d; k <= d; k += 2) {
      let x = d === 0 ? p : k === -d || (k !== d && get(v, d - 1, k - 1) < get(v, d - 1, k + 1)) ? get(v, d - 1, k + 1) : get(v, d - 1, k - 1) + 1;
      let y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) {
        x++;
        y++;
      }
      w[k + d + 1] = x;
      if (x >= n && y >= m) {
        trace.push(w);
        // back from the end: each step's snake, then its edit
        const at = xs.length;
        let X = n;
        let Y = m;
        for (let e = d; e > 0; e--) {
          const K = X - Y;
          const q = trace[e - 1];
          const pk = K === -e || (K !== e && get(q, e - 1, K - 1) < get(q, e - 1, K + 1)) ? K + 1 : K - 1;
          const px = get(q, e - 1, pk);
          const sx = pk === K + 1 ? px : px + 1;
          while (X > sx && Y > sx - K) {
            X--;
            Y--;
            xs.push(X);
            ys.push(Y);
          }
          X = px;
          Y = px - pk;
        }
        while (X > 0 && Y > 0) {
          X--;
          Y--;
          xs.push(X);
          ys.push(Y);
        }
        // in order
        for (let i = at, j = xs.length - 1; i < j; i++, j--) {
          const [tx, ty] = [xs[i], ys[i]];
          xs[i] = xs[j];
          ys[i] = ys[j];
          xs[j] = tx;
          ys[j] = ty;
        }
        return true;
      }
    }
    trace.push(w);
    v = w;
  }
  return false;
}

/**
 * What moves a script's functions onto its sources: per source (an absolute path, by toPath), its
 * functions with their ranges at the source's offsets (see the top of this file). sourceText: a
 * source's text, undefined for one not on disk (left out). undefined: the map maps nothing here.
 */
export function mapperOf(entry: { lineLengths: number[]; data: RawSourceMap }, toPath: (source: string) => string | undefined, sourceText: (path: string) => string | undefined, o: MapperOptions = {}): Mapper | undefined {
  const flat = flatSegs(entry.data);
  if (!flat) return undefined;
  // the sources: each one's path and text, its line starts
  const srcs = flat.sources.map((name) => {
    const p = name === null ? undefined : toPath(name);
    const text = p === undefined ? undefined : sourceText(p);
    if (p === undefined || text === undefined) return undefined;
    const starts = [0];
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    return { path: p, text, starts };
  });
  const genStarts: number[] = [];
  let off = 0;
  for (const n of entry.lineLengths) {
    genStarts.push(off);
    off += n + 1;
  }
  const total = off - 1;
  // the segments, by generated offset, then source and source offset (each once): at sg[i] in the
  // generated text, source ss[i] at so[i]
  let sg: number[] = [];
  let ss: number[] = [];
  let so: number[] = [];
  for (let i = 0; i < flat.gl.length; i++) {
    const gl = flat.gl[i];
    const s = flat.src[i];
    const S = srcs[s];
    if (gl >= genStarts.length || !S || flat.sl[i] >= S.starts.length) continue;
    sg.push(genStarts[gl] + flat.gc[i]);
    ss.push(s);
    so.push(Math.min(S.starts[flat.sl[i]] + flat.sc[i], S.text.length));
  }
  if (!sg.length) return undefined;
  const cmp = (i: number, j: number) => sg[i] - sg[j] || ss[i] - ss[j] || so[i] - so[j];
  let sorted = true;
  for (let i = 1; sorted && i < sg.length; i++) sorted = cmp(i - 1, i) <= 0;
  if (!sorted) {
    const ix = sg.map((_, i) => i).sort(cmp);
    [sg, ss, so] = [ix.map((i) => sg[i]), ix.map((i) => ss[i]), ix.map((i) => so[i])];
  }
  // each once
  let k = 0;
  for (let i = 0; i < sg.length; i++) {
    if (k > 0 && sg[k - 1] === sg[i] && ss[k - 1] === ss[i] && so[k - 1] === so[i]) continue;
    sg[k] = sg[i];
    ss[k] = ss[i];
    so[k] = so[i];
    k++;
  }
  sg.length = ss.length = so.length = k;
  // each source's segment offsets, sorted, each once
  const offsetsOf = () => {
    const per = srcs.map(() => [] as number[]);
    for (let i = 0; i < ss.length; i++) per[ss[i]].push(so[i]);
    return per.map((xs) => {
      const a = Int32Array.from(xs).sort();
      let n = 0;
      for (let i = 0; i < a.length; i++) if (i === 0 || a[i] !== a[i - 1]) a[n++] = a[i];
      return a.subarray(0, n);
    });
  };
  let bySrc = offsetsOf();
  // the next segment of the source after o; else the source's end
  const next = (s: number, o: number) => {
    const xs = bySrc[s];
    let lo = 0;
    let hi = xs.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (xs[m] > o) hi = m;
      else lo = m + 1;
    }
    return lo < xs.length ? xs[lo] : srcs[s]!.text.length;
  };
  // down to the tokens: between two segments, the generated text's tokens and its source's from the
  // segment to the source's next, within the statement the segment is in (or up to the next one)
  const copied: number[] = [];
  const unaligned: [number, number][] = [];
  if (o.generated !== undefined && o.generated.length === total) {
    // (the statements first: the sources' parse, whose comments o.comments may take)
    const stmts = srcs.map((S) => (S && o.statements?.(S.path, S.text)) || undefined);
    const stmtEnd = (s: number, at: number) => {
      const xs = stmts[s];
      if (!xs) return srcs[s]!.text.length;
      let lo = 0;
      let hi = xs.length - 1;
      while (lo <= hi) {
        const m = (lo + hi) >> 1;
        if (xs[m][1] <= at) lo = m + 1;
        else hi = m - 1;
      }
      // the first statement that ends after at: at is in it, or before it
      return lo < xs.length ? (xs[lo][0] <= at ? xs[lo][1] : xs[lo][0]) : srcs[s]!.text.length;
    };
    // the tokens of each text once; those of a slice of it by offsets
    const G = codeTokens(o.generated, o.comments?.('generated.js', o.generated));
    const T = srcs.map((S): Tokens => (S ? codeTokens(S.text, o.comments?.(S.path, S.text)) : { at: [], t: [] }));
    // the first token at or after from (from lo on)
    const lower = (at: number[], from: number, lo: number) => {
      let hi = at.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (at[m] < from) lo = m + 1;
        else hi = m;
      }
      return lo;
    };
    // the generated text before the first segment maps nowhere: not aligned
    if (sg[0] > 0) unaligned.push([0, sg[0]]);
    // the equal tokens, in the generated text's order: its token's index, the source, the source token's index
    const eqX: number[] = [];
    const eqS: number[] = [];
    const eqY: number[] = [];
    const px: number[] = [];
    const py: number[] = [];
    // (the slices of the generated text follow one another: so do their first tokens)
    let ga = 0;
    for (let i = 0; i < sg.length; i++) {
      const g0 = sg[i];
      const g1 = i + 1 < sg.length ? sg[i + 1] : total;
      if (g1 <= g0) continue;
      const s = ss[i];
      const o0 = so[i];
      const o1 = Math.min(next(s, o0), stmtEnd(s, o0));
      while (ga < G.at.length && G.at[ga] < g0) ga++;
      let a1 = ga;
      while (a1 < G.at.length && G.at[a1] + G.t[a1].length <= g1) a1++;
      if (a1 === ga || o1 <= o0) continue;
      const S = T[s];
      const b0 = lower(S.at, o0, 0);
      let b1 = b0;
      while (b1 < S.at.length && S.at[b1] + S.t[b1].length <= o1) b1++;
      if (b1 === b0) continue;
      const na = a1 - ga;
      const nb = b1 - b0;
      // the same tokens (most slices): each with each
      let same = na === nb;
      for (let j = 0; same && j < na; j++) same = G.t[ga + j] === S.t[b0 + j];
      if (same) {
        for (let j = 0; j < na; j++) {
          eqX.push(ga + j);
          eqS.push(s);
          eqY.push(b0 + j);
        }
        continue;
      }
      px.length = 0;
      py.length = 0;
      if (na * nb > 4e6 || !commonIn(G.t, ga, na, S.t, b0, nb, 1000, px, py)) {
        unaligned.push([g0, g1]);
        continue;
      }
      for (let j = 0; j < px.length; j++) {
        eqX.push(ga + px[j]);
        eqS.push(s);
        eqY.push(b0 + py[j]);
      }
    }
    // what the transformer copied: 2 or more tokens in a row in the generated text, in order in the
    // source (types may be gone between them there); a token alone among generated ones matched by
    // chance. Each a segment, merged with the map's (both in order)
    const chained = (j: number) => j + 1 < eqX.length && eqX[j + 1] === eqX[j] + 1 && eqS[j + 1] === eqS[j] && eqY[j + 1] > eqY[j];
    const mg: number[] = [];
    const ms: number[] = [];
    const mo: number[] = [];
    let x = 0;
    const put = (g: number, s: number, at: number) => {
      const n = mg.length;
      if (n > 0 && mg[n - 1] === g && ms[n - 1] === s && mo[n - 1] === at) return;
      mg.push(g);
      ms.push(s);
      mo.push(at);
    };
    for (let j = 0; j < eqX.length; j++) {
      if (!chained(j) && !(j > 0 && chained(j - 1))) continue;
      const g = G.at[eqX[j]];
      const s = eqS[j];
      const at = T[s].at[eqY[j]];
      copied.push(g);
      while (x < sg.length && (sg[x] - g || ss[x] - s || so[x] - at) <= 0) {
        put(sg[x], ss[x], so[x]);
        x++;
      }
      put(g, s, at);
    }
    for (; x < sg.length; x++) put(sg[x], ss[x], so[x]);
    [sg, ss, so] = [mg, ms, mo];
    bySrc = offsetsOf();
  }
  const refined = o.generated !== undefined && o.generated.length === total;
  // a range of the generated text in which no token was copied from a source, all of it aligned: code the transformer made
  const made = (from: number, to: number) => {
    if (!refined || unaligned.some(([a, b]) => a < to && b > from)) return false;
    let lo = 0;
    let hi = copied.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (copied[m] < from) lo = m + 1;
      else hi = m - 1;
    }
    return !(lo < copied.length && copied[lo] < to);
  };
  // the last segment at or before g; -1 if none
  const glb = (g: number) => {
    let lo = 0;
    let hi = sg.length - 1;
    let r = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (sg[m] <= g) {
        r = m;
        lo = m + 1;
      } else hi = m - 1;
    }
    return r;
  };
  const lineEnd = (s: number, o: number) => {
    const S = srcs[s]!;
    let l = 0;
    let lo = 0;
    let hi = S.starts.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (S.starts[m] <= o) {
        l = m;
        lo = m + 1;
      } else hi = m - 1;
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
          if (sg[a] >= r.endOffset) return;
          const b = glb(r.endOffset - 1);
          const s = ss[a];
          const S = srcs[s]!;
          const end = ss[b] === s && so[b] >= so[a] ? Math.max(after(s, so[b]), Math.min(so[b] + r.endOffset - sg[b], S.text.length)) : S.text.length;
          push(s, fnOf(s), { startOffset: so[a], endOffset: Math.max(end, so[a] + 1), count: r.count });
        } else {
          // what the transformer made (`ns || (ns = {})` of a namespace merged into one before it)
          // ran not, but says nothing of the source the map puts it on
          if (made(r.startOffset, r.endOffset)) return;
          // narrow: from the first segment at or after its start, to its end as far after the last
          // segment in it as the generated text goes, not past the source's next segment
          let a = glb(r.startOffset);
          if (a < 0 || sg[a] < r.startOffset) a++;
          const b = glb(r.endOffset - 1);
          if (a >= sg.length || b < a || ss[a] !== ss[b] || so[b] < so[a]) return;
          const s = ss[a];
          const end = Math.min(so[b] + r.endOffset - sg[b], next(s, so[b]));
          push(s, fnOf(s), { startOffset: so[a], endOffset: Math.max(end, so[b] + 1), count: r.count });
        }
      });
    });
    const res = new Map<string, V8Fn[]>();
    for (const [s, fs] of out) res.set(srcs[s]!.path, fs);
    return res;
  };
  return sources.length ? { sources, map } : undefined;
}
