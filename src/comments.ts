// The comments of a source file, exactly: a // or # in a string is no comment, nor a quote in a
// comment a string. JS/TS by its parser (oxc-parser, loaded when first asked); Python, Go, Rust,
// MoonBit and OCaml by a scanner of their strings and comments (SCANS). For a change that edits only
// comments, a trailing one included (src/affected.ts: codeHunks): what a comment says runs nothing.
//
// A comment that a tool reads is code here, not a comment: a doc comment where doc tests run from
// them (Rust's /// and //!, MoonBit's ///, OCaml's (** *)), a directive (Go's //go:, //line, //export,
// // +build; Python's #! and coding line; TS's /// <reference>, a //# sourceMappingURL), a pragma (a
// Jest or Vitest environment, a bundler's #__PURE__, webpack's magic comments), a hashbang. A Go test file with
// examples (their // Output: is compared) and a cgo file (its preamble is C) have no comments here:
// every change counts. So does a file that does not parse, or whose strings do not close.

import { createRequire } from 'node:module';

/** [start, end) offsets, UTF-16 as JS strings index */
export type CommentSpan = [number, number];

interface Scan {
  /** a line comment's opening */
  line?: string;
  /** a block comment's open and close */
  block?: [string, string];
  /** block comments nest (Rust, OCaml) */
  nested?: boolean;
  /** a string, a char literal or a raw text opening at i: the index after it; i: none opens there; undefined: it does not close */
  string: (s: string, i: number) => number | undefined;
  /** strings are read inside block comments too (OCaml: a "*)" in one does not close it) */
  stringsInComments?: boolean;
  /** a comment that a tool reads: code */
  kept?: (text: string, s: string, start: number) => boolean;
  /** the file has no comments here (every change counts) */
  opaque?: (s: string) => boolean;
}

const IDENT = /[\w$]/;
const isIdent = (c: string | undefined) => c !== undefined && IDENT.test(c);

/** a quoted string from i, its opening of open.length chars and its close: escapes by a backslash (raw: none), on one line or more */
function quoted(s: string, i: number, open: number, close: string, o: { esc: boolean; multiline: boolean; interp?: (s: string, j: number) => number | undefined }): number | undefined {
  let j = i + open;
  while (j < s.length) {
    if (s.startsWith(close, j)) return j + close.length;
    if (o.interp) {
      const k = o.interp(s, j);
      if (k === undefined) return undefined;
      if (k > j) {
        j = k;
        continue;
      }
    }
    const c = s[j];
    if (c === '\\' && o.esc) j += 2;
    else if (c === '\n' && !o.multiline) return undefined;
    else j++;
  }
  return undefined;
}

/** an expression inside a string (an f-string's {x}, MoonBit's \{x}) from j, after its opening brace: the index after its closing brace */
function expression(s: string, j: number, str: (s: string, i: number) => number | undefined): number | undefined {
  let depth = 0;
  while (j < s.length) {
    const k = str(s, j);
    if (k === undefined) return undefined;
    if (k > j) {
      j = k;
      continue;
    }
    const c = s[j];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return c === '}' ? j + 1 : undefined;
      depth--;
    }
    j++;
  }
  return undefined;
}

/** a char literal from i ('x', '\n', '\u{..}'), or i for a quote that opens none (a lifetime, a type variable, a prime) */
function charLit(s: string, i: number): number {
  if (s[i + 1] === '\\') {
    let j = i + 3;
    while (j < s.length && s[j] !== "'" && s[j] !== '\n') j++;
    return s[j] === "'" ? j + 1 : i;
  }
  const cp = s.codePointAt(i + 1);
  if (cp === undefined || s[i + 1] === '\n' || s[i + 1] === "'") return i;
  const n = cp > 0xffff ? 2 : 1;
  return s[i + 1 + n] === "'" ? i + 2 + n : i;
}

function pyString(s: string, i: number): number | undefined {
  const m = /[rRbBuUfFtT]{0,2}('''|"""|'|")/y;
  m.lastIndex = i;
  const r = m.exec(s);
  if (!r || (r[0].length > r[1].length && isIdent(s[i - 1]))) return i;
  const prefix = r[0].slice(0, r[0].length - r[1].length);
  const fmt = /[fFtT]/.test(prefix);
  const q = r[1];
  return quoted(s, i, r[0].length, q, {
    esc: true,
    multiline: q.length === 3,
    interp: fmt
      ? (t, j) => {
          if (t[j] !== '{') return j;
          if (t[j + 1] === '{') return j + 2;
          return expression(t, j + 1, pyString);
        }
      : undefined,
  });
}

function goString(s: string, i: number): number | undefined {
  const c = s[i];
  if (c === '"') return quoted(s, i, 1, '"', { esc: true, multiline: false });
  if (c === '`') return quoted(s, i, 1, '`', { esc: false, multiline: true });
  if (c === "'") return quoted(s, i, 1, "'", { esc: true, multiline: false });
  return i;
}

function rustString(s: string, i: number): number | undefined {
  const c = s[i];
  if ((c === 'r' || c === 'b' || c === 'c') && !isIdent(s[i - 1])) {
    const m = /[bc]?r(#*)"/y;
    m.lastIndex = i;
    const r = m.exec(s);
    if (r) return quoted(s, i, r[0].length, `"${r[1]}`, { esc: false, multiline: true });
  }
  if (c === '"') return quoted(s, i, 1, '"', { esc: true, multiline: true });
  if (c === "'") return charLit(s, i);
  return i;
}

function mbtString(s: string, i: number): number | undefined {
  const c = s[i];
  const interp = (t: string, j: number) => (t[j] === '\\' && t[j + 1] === '{' ? expression(t, j + 2, mbtString) : j);
  // a multi-line string's line: #| raw, $| with \{x}, to the end of the line
  if ((c === '#' || c === '$') && s[i + 1] === '|') {
    let e = s.indexOf('\n', i);
    if (e < 0) e = s.length;
    let j = i + 2;
    while (c === '$' && j < e) {
      const k = interp(s, j);
      if (k === undefined || k > e) return undefined;
      j = k > j ? k : j + 1;
    }
    return e;
  }
  if (c === '"') return quoted(s, i, 1, '"', { esc: true, multiline: false, interp });
  if (c === "'") return charLit(s, i);
  return i;
}

function mlString(s: string, i: number): number | undefined {
  const c = s[i];
  if (c === '"') return quoted(s, i, 1, '"', { esc: true, multiline: true });
  if (c === '{') {
    const m = /\{([a-z_]*)\|/y;
    m.lastIndex = i;
    const r = m.exec(s);
    if (r) return quoted(s, i, r[0].length, `|${r[1]}}`, { esc: false, multiline: true });
    return i;
  }
  // a prime of a name (x'), not a char
  if (c === "'") return isIdent(s[i - 1]) ? i : charLit(s, i);
  return i;
}

const SCANS: { ext: RegExp; scan: Scan }[] = [
  {
    ext: /\.pyi?$/,
    scan: {
      line: '#',
      string: pyString,
      // a shebang, the coding line (PEP 263)
      kept: (t, s, at) => (at === 0 && t.startsWith('#!')) || (/coding[=:]\s*[-\w.]+/.test(t) && (s.slice(0, at).match(/\n/g)?.length ?? 0) < 2),
    },
  },
  {
    ext: /\.go$/,
    scan: {
      line: '//',
      block: ['/*', '*/'],
      string: goString,
      kept: (t) => /^\/\/(?:go:|line |export |extern |\s*\+build)|^\/\*line /.test(t),
      opaque: (s) => /^func\s+Example/m.test(s) || /^\s*(?:import\s+)?"C"\s*$/m.test(s),
    },
  },
  {
    ext: /\.rs$/,
    scan: {
      line: '//',
      block: ['/*', '*/'],
      nested: true,
      string: rustString,
      // doc comments are attributes, and their code blocks doc tests
      kept: (t) => /^\/\/[/!]|^\/\*[*!](?!\/)/.test(t),
    },
  },
  {
    ext: /\.mbt$/,
    scan: { line: '//', string: mbtString, kept: (t) => t.startsWith('///') },
  },
  {
    ext: /\.mli?$/,
    scan: { block: ['(*', '*)'], nested: true, string: mlString, stringsInComments: true, kept: (t) => /^\(\*\*(?!\))/.test(t) },
  },
];

const JS = /\.[cm]?[jt]sx?$/;
/** JS/TS comments a tool reads: /// <reference>, //# sourceMappingURL, a test environment, a bundler's annotations */
const jsKept = (t: string) => /^(?:\/\/[/#]|#!)/.test(t) || /@(?:jest|vitest)-environment\b|^\/\*\s*[#@]__[A-Z_]+__\s*\*\/$|webpack[A-Z]\w*\s*:|@vite-ignore/.test(t);

type Parse = (file: string, src: string) => { comments: { start: number; end: number }[]; errors: unknown[] };
let parseJs: Parse | undefined;

function scan(s: string, L: Scan): CommentSpan[] | undefined {
  const out: CommentSpan[] = [];
  let i = 0;
  while (i < s.length) {
    if (L.line && s.startsWith(L.line, i)) {
      let e = s.indexOf('\n', i);
      if (e < 0) e = s.length;
      out.push([i, e]);
      i = e;
      continue;
    }
    if (L.block && s.startsWith(L.block[0], i)) {
      const [open, close] = L.block;
      let depth = 1;
      let j = i + open.length;
      while (j < s.length && depth > 0) {
        if (s.startsWith(close, j)) {
          depth--;
          j += close.length;
        } else if (L.nested && s.startsWith(open, j)) {
          depth++;
          j += open.length;
        } else if (L.stringsInComments) {
          const k = L.string(s, j);
          if (k === undefined) return undefined;
          j = k > j ? k : j + 1;
        } else j++;
      }
      if (depth > 0) return undefined;
      out.push([i, j]);
      i = j;
      continue;
    }
    const k = L.string(s, i);
    if (k === undefined) return undefined;
    i = k > i ? k : i + 1;
  }
  return out;
}

/** all of a source's comments, and which a tool reads */
const memo = new Map<string, Map<string, { spans: CommentSpan[]; kept: boolean[] } | undefined>>();

/**
 * The comments of a source that run nothing (see the top of this file), sorted; all of them, the ones
 * a tool reads too; undefined for a language not here, or a source that does not parse (its comments
 * are not known: every change counts).
 */
export function commentSpans(file: string, text: string, all = false): CommentSpan[] | undefined {
  const js = JS.test(file);
  const L = js ? undefined : SCANS.find((x) => x.ext.test(file))?.scan;
  if (!js && !L) return undefined;
  const key = js ? file.slice(file.lastIndexOf('.')) : L!.line ?? L!.block![0];
  let m = memo.get(key);
  if (!m) memo.set(key, (m = new Map()));
  let r = m.get(text);
  if (!m.has(text)) {
    if (m.size >= 256) m.clear();
    let spans: CommentSpan[] | undefined;
    if (js) {
      parseJs ??= (createRequire(import.meta.url)('oxc-parser') as { parseSync: Parse }).parseSync;
      const p = parseJs(file, text);
      spans = p.errors.length ? undefined : p.comments.map((c): CommentSpan => [c.start, c.end]);
    } else spans = L!.opaque?.(text) ? undefined : scan(text, L!);
    const kept = (t: string, at: number) => (js ? jsKept(t) : !!L!.kept?.(t, text, at));
    r = spans && { spans, kept: spans.map(([a, b]) => kept(text.slice(a, b), a)) };
    m.set(text, r);
  }
  return r && (all ? r.spans : r.spans.filter((_, i) => !r.kept[i]));
}

/**
 * Each line of a source with its comments out (each, with the blanks around it, one space; its line
 * breaks kept) and no trailing blanks; all: the ones a tool reads too; undefined where its comments
 * are not known (commentSpans).
 */
export function codeByLine(file: string, text: string, all = false): string[] | undefined {
  const cs = commentSpans(file, text, all);
  if (!cs) return undefined;
  let out = '';
  let at = 0;
  for (const [a0, b0] of cs) {
    // the blanks around it too: a comment put between two tokens, or taken out, is the same code
    let [a, b] = [a0, b0];
    while (a > at && (text[a - 1] === ' ' || text[a - 1] === '\t')) a--;
    while (b < text.length && (text[b] === ' ' || text[b] === '\t')) b++;
    out += `${text.slice(at, a)} ${'\n'.repeat(text.slice(a, b).split('\n').length - 1)}`;
    at = b;
  }
  out += text.slice(at);
  return out.split('\n').map((l) => l.trimEnd());
}
