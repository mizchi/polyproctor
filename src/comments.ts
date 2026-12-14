// The comments and strings of a source file, exactly: a // or # in a string is no comment, nor a
// quote in a comment a string. JS/TS by its parser (oxc-parser, loaded when first asked); Python, Go,
// Rust, MoonBit and OCaml by a scanner of their strings and comments (SCANS). For a change that edits
// only comments, a trailing one included (src/affected.ts: codeHunks), and for the blocks of a file
// and their text (src/blocks.ts): what a comment says runs nothing.
//
// A comment that a tool reads (kept) is code to a change, not a comment: a directive (Go's //go:,
// //line, //export, // +build; Python's #! and coding line; TS's /// <reference>, a //# sourceMappingURL),
// a pragma (a Jest or Vitest environment, a bundler's #__PURE__, webpack's magic comments), a
// hashbang. Doc comments are comments: ppr runs no doc tests (cargo test --lib/--bin/--test, moon test
// a test at a time). A Go example's comments are no comments at all: its // Output: is what the test
// compares. A cgo file (its preamble is C) has no comments here: every change counts. So does a file
// that does not parse, or whose strings do not close.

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
  /** spans of the file where comments are code (Go's examples) */
  code?: (s: string) => CommentSpan[];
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
      opaque: (s) => /^\s*(?:import\s+)?"C"\s*$/m.test(s),
      // an example's body, to its closing brace at the start of a line: its // Output: is compared
      code: (s) => [...s.matchAll(/^func\s+Example\w*\s*\(/gm)].map((m): CommentSpan => {
        const close = /^\}/m.exec(s.slice(m.index));
        return [m.index, close ? m.index + close.index + 1 : s.length];
      }),
    },
  },
  {
    ext: /\.rs$/,
    scan: {
      line: '//',
      block: ['/*', '*/'],
      nested: true,
      string: rustString,
    },
  },
  {
    ext: /\.mbt$/,
    scan: { line: '//', string: mbtString },
  },
  {
    ext: /\.mli?$/,
    scan: { block: ['(*', '*)'], nested: true, string: mlString, stringsInComments: true },
  },
];

const JS = /\.[cm]?[jt]sx?$/;
/** JS/TS comments a tool reads: /// <reference>, //# sourceMappingURL, a test environment, a bundler's annotations */
const jsKept = (t: string) => /^(?:\/\/[/#]|#!)/.test(t) || /@(?:jest|vitest)-environment\b|^\/\*\s*[#@]__[A-Z_]+__\s*\*\/$|webpack[A-Z]\w*\s*:|@vite-ignore/.test(t);

type Parse = (file: string, src: string) => { program: unknown; comments: { start: number; end: number }[]; errors: unknown[] };
let parseJs: Parse | undefined;

/**
 * JS/TS: the strings that can run over a line: a template literal whole, with what is inside its
 * ${} (a line that starts in one goes on with the statement), and a string with a line continuation
 */
function jsStrings(program: unknown, text: string): CommentSpan[] {
  const out: CommentSpan[] = [];
  if (!/`|\\\r?\n/.test(text)) return out;
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    if (!n || typeof n !== 'object') return;
    const o = n as { type?: string; start?: number; end?: number; value?: unknown };
    if ((o.type === 'TemplateLiteral' || (o.type === 'Literal' && typeof o.value === 'string')) && typeof o.start === 'number') out.push([o.start, o.end!]);
    for (const k in o) {
      const v = (o as Record<string, unknown>)[k];
      if (k !== 'parent' && v && typeof v === 'object') walk(v);
    }
  };
  walk(program);
  return out.sort((a, b) => a[0] - b[0]);
}

type TsNode = { type?: string; start?: number; end?: number; declare?: boolean; exportKind?: string; importKind?: string; [k: string]: unknown };
/** TS nodes that are types and nothing else, whole: no code runs from them */
const TS_TYPE = /^TS(?:TypeAnnotation|TypeParameterDeclaration|TypeParameterInstantiation|InterfaceDeclaration|TypeAliasDeclaration|DeclareFunction|IndexSignature|Abstract\w+|ClassImplements)$/;

/**
 * TS: what type stripping erases (node --experimental-strip-types, a bundler), as spans: interfaces,
 * type aliases, annotations, type arguments and parameters, declare, overloads, abstract members,
 * `as` and `satisfies` with their type, `<T>x`, `!`, type-only imports and exports, a namespace of
 * types only. An enum, a parameter property, a namespace with values: code.
 */
function tsTypes(program: unknown): CommentSpan[] {
  const out: CommentSpan[] = [];
  const typeOnly = (n: TsNode | undefined | null): boolean => {
    if (!n || typeof n.type !== 'string') return false;
    if (TS_TYPE.test(n.type) || n.declare === true) return true;
    if (n.type === 'ExportNamedDeclaration' || n.type === 'ExportDefaultDeclaration') return n.exportKind === 'type' || typeOnly(n.declaration as TsNode);
    if (n.type === 'ImportDeclaration' || n.type === 'ExportSpecifier' || n.type === 'ImportSpecifier') return n.importKind === 'type' || n.exportKind === 'type';
    if (n.type === 'MethodDefinition' || n.type === 'Property') return (n.value as TsNode | undefined)?.type === 'TSEmptyBodyFunctionExpression';
    // a namespace of types only emits nothing
    if (n.type === 'TSModuleDeclaration') {
      const body = n.body as TsNode | undefined;
      return !body || (body.type === 'TSModuleBlock' ? (body.body as TsNode[]).every(typeOnly) : typeOnly(body));
    }
    return false;
  };
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    if (!n || typeof n !== 'object') return;
    const o = n as TsNode;
    if (typeof o.start === 'number' && typeOnly(o)) {
      out.push([o.start, o.end!]);
      return;
    }
    const e = o.expression as TsNode | undefined;
    if ((o.type === 'TSAsExpression' || o.type === 'TSSatisfiesExpression' || o.type === 'TSNonNullExpression') && e) out.push([e.end!, o.end!]);
    else if (o.type === 'TSTypeAssertion' && e) out.push([o.start!, e.start!]);
    for (const k in o) {
      const v = o[k];
      if (k !== 'parent' && v && typeof v === 'object') walk(v);
    }
  };
  walk(program);
  return out.sort((a, b) => a[0] - b[0]);
}

/** JS/TS: the import and re-export statements (`export … from`), which V8 counts no code in */
function moduleSpans(program: unknown): CommentSpan[] {
  const body = ((program as { body?: TsNode[] }).body ?? []) as TsNode[];
  return body
    .filter((n) => n.type === 'ImportDeclaration' || n.type === 'ExportAllDeclaration' || (n.type === 'ExportNamedDeclaration' && n.source))
    .map((n): CommentSpan => [n.start!, n.end!]);
}

function scan(s: string, L: Scan, strings: CommentSpan[]): CommentSpan[] | undefined {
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
    if (k > i) strings.push([i, k]);
    i = k > i ? k : i + 1;
  }
  const code = L.code?.(s) ?? [];
  return code.length ? out.filter(([a, b]) => !code.some(([x, y]) => x <= a && b <= y)) : out;
}

/** a source's comments, which a tool reads, and its strings (char literals too), each sorted */
export interface Lexed {
  comments: CommentSpan[];
  kept: boolean[];
  strings: CommentSpan[];
  /** TS: what type stripping erases (tsTypes) */
  types?: CommentSpan[];
  /** JS/TS: the import and re-export statements (moduleSpans) */
  modules?: CommentSpan[];
}
const memo = new Map<string, Map<string, Lexed | undefined>>();

/** the comments and strings of a source (see the top of this file); undefined as commentSpans */
export function lexOf(file: string, text: string): Lexed | undefined {
  const js = JS.test(file);
  const L = js ? undefined : SCANS.find((x) => x.ext.test(file))?.scan;
  if (!js && !L) return undefined;
  const key = js ? file.slice(file.lastIndexOf('.')) : L!.line ?? L!.block![0];
  let m = memo.get(key);
  if (!m) memo.set(key, (m = new Map()));
  if (m.has(text)) return m.get(text);
  if (m.size >= 256) m.clear();
  let r: Lexed | undefined;
  if (js) {
    parseJs ??= (createRequire(import.meta.url)('oxc-parser') as { parseSync: Parse }).parseSync;
    const p = parseJs(file, text);
    if (!p.errors.length) {
      const comments = p.comments.map((c): CommentSpan => [c.start, c.end]);
      r = { comments, kept: comments.map(([a, b]) => jsKept(text.slice(a, b))), strings: jsStrings(p.program, text), modules: moduleSpans(p.program), ...(/\.[cm]?tsx?$/.test(file) ? { types: tsTypes(p.program) } : {}) };
    }
  } else if (!L!.opaque?.(text)) {
    const strings: CommentSpan[] = [];
    const comments = scan(text, L!, strings);
    if (comments) r = { comments, kept: comments.map(([a, b]) => !!L!.kept?.(text.slice(a, b), text, a)), strings };
  }
  m.set(text, r);
  return r;
}

/**
 * The comments of a source that run nothing (see the top of this file), sorted; all of them, the ones
 * a tool reads too; undefined for a language not here, or a source that does not parse (its comments
 * are not known: every change counts).
 */
export function commentSpans(file: string, text: string, all = false): CommentSpan[] | undefined {
  const r = lexOf(file, text);
  return r && (all ? r.comments : r.comments.filter((_, i) => !r.kept[i]));
}

/**
 * Each line of a source with its comments out (each, with the blanks around it, one space; its line
 * breaks kept) and no trailing blanks; all: the ones a tool reads too; undefined where its comments
 * are not known (commentSpans).
 */
export function codeByLine(file: string, text: string, all = false): string[] | undefined {
  const cs = commentSpans(file, text, all);
  return cs && blankOut(text, cs).split('\n').map((l) => l.trimEnd());
}

/** a text with these spans out, each with the blanks around it one space, its line breaks kept */
export function blankOut(text: string, cs: CommentSpan[]): string {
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
  return out + text.slice(at);
}
