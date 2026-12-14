// The comments and strings of a source file, exactly: a // or # in a string is no comment, nor a
// quote in a comment a string. JS/TS by its parser (oxc-parser, loaded when first asked); Python, Go,
// Rust, MoonBit and OCaml by a scanner of their strings and comments (SCANS). For a change that edits
// only comments, a trailing one included (src/affected.ts: codeHunks), and for the blocks of a file
// and their text (src/blocks.ts): what a comment says runs nothing. So with TS's types (lexOf's types,
// from the AST): type stripping erases them, so a change to one alone runs nothing either, but where
// emitDecoratorMetadata may emit them (TYPE_META).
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

/** a span of TS that type stripping erases: [start, end, flags] (TYPE_PRE, TYPE_META) */
export type TypeSpan = [number, number, number];
/** a word before what it qualifies (private, readonly, abstract, `<T>` in `<T>x`): the blanks after it go with it, not those before */
export const TYPE_PRE = 1;
/**
 * in a class with decorators: tsc and swc with emitDecoratorMetadata emit the types of its members
 * (design:type, design:paramtypes), so a change to one changes what runs; V8 still runs none of it
 */
export const TYPE_META = 2;
const MODIFIER = /\b(?:public|private|protected|readonly|override)\b/g;
const decorated = (n: TsNode) => !!(n.decorators as unknown[] | undefined)?.length;

/**
 * TS: what type stripping erases (node --experimental-strip-types, a bundler), as spans: interfaces,
 * type aliases, annotations (with the `?` or `!` before one), type arguments and parameters,
 * declare, overloads, abstract members and classes, a member's accessibility, readonly and
 * override, `implements` and its list, `as` and `satisfies` with their type, `<T>x`, `!`,
 * type-only imports and exports, a namespace of types only. An enum, a parameter property, a
 * namespace with values: code.
 */
function tsTypes(program: unknown, text: string): TypeSpan[] {
  const out: TypeSpan[] = [];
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
  // the words between from and to that match re
  const words = (from: number, to: number, re: RegExp, flags: number) => {
    for (const m of text.slice(from, to).matchAll(re)) out.push([from + m.index, from + m.index + m[0].length, flags]);
  };
  // after its decorators: where a class or a member starts
  const after = (n: TsNode) => Math.max(n.start!, ...((n.decorators as TsNode[] | undefined) ?? []).map((d) => d.end!));
  const walk = (n: unknown, meta: number): void => {
    if (Array.isArray(n)) {
      for (const x of n) walk(x, meta);
      return;
    }
    if (!n || typeof n !== 'object') return;
    const o = n as TsNode;
    if (typeof o.start !== 'number') {
      for (const k in o) if (k !== 'parent') walk(o[k], meta);
      return;
    }
    if (typeOnly(o)) {
      // a type annotation with its `?` or `!` (x?: T, y!: T), which go with it
      let s = o.start;
      if (o.type === 'TSTypeAnnotation') for (let j = s - 1; j >= 0 && /[\s?!]/.test(text[j]); j--) if (text[j] === '?' || text[j] === '!') s = j;
      out.push([s, o.end!, o.type === 'TSTypeAnnotation' ? meta : 0]);
      return;
    }
    const e = o.expression as TsNode | undefined;
    if ((o.type === 'TSAsExpression' || o.type === 'TSSatisfiesExpression' || o.type === 'TSNonNullExpression') && e) out.push([e.end!, o.end!, 0]);
    else if (o.type === 'TSTypeAssertion' && e) out.push([o.start, e.start!, TYPE_PRE]);
    else if (o.type === 'ClassDeclaration' || o.type === 'ClassExpression') {
      const body = o.body as { body: TsNode[]; start: number };
      // decorators on the class, a member or a parameter: its types may be emitted (TYPE_META)
      const params = (m: TsNode) => ((m.value as TsNode | undefined)?.params as TsNode[] | undefined) ?? [];
      if (decorated(o) || body.body.some((m) => decorated(m) || params(m).some(decorated))) meta = TYPE_META;
      if (o.abstract === true) words(after(o), (o.id as TsNode | undefined)?.start ?? body.start!, /\babstract\b/g, TYPE_PRE);
      // implements and its list
      const imp = (o.implements as TsNode[] | undefined) ?? [];
      if (imp.length) {
        const k = text.lastIndexOf('implements', imp[0].start!);
        out.push([k >= o.start ? k : imp[0].start!, imp[imp.length - 1].end!, 0]);
      }
    } else if ((o.type === 'PropertyDefinition' || o.type === 'MethodDefinition' || o.type === 'AccessorProperty') && (o.accessibility || o.readonly || o.override))
      words(after(o), (o.key as TsNode).start!, MODIFIER, TYPE_PRE);
    // a function's body: what it declares is no member of the class around it
    else if (o.type === 'BlockStatement') meta = 0;
    for (const k in o) if (k !== 'parent') walk(o[k], meta);
  };
  walk(program, 0);
  return out.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
}

/**
 * TS: the const enums (an export of one whole), but declare's (a type): tsc erases one, its values
 * inlined where they are used, so V8 counts no code there; node's --experimental-transform-types,
 * esbuild and swc emit it as an enum, which runs on load. Either way a change to one changes what
 * runs where it is used: code to a change (src/affected.ts: moduleLines), not a type.
 */
function constEnumSpans(program: unknown): CommentSpan[] {
  const out: CommentSpan[] = [];
  const isOne = (n: TsNode | undefined) => n?.type === 'TSEnumDeclaration' && n.const === true && n.declare !== true;
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) {
      for (const x of n) walk(x);
      return;
    }
    if (!n || typeof n !== 'object') return;
    const o = n as TsNode;
    if (isOne(o) || (o.type === 'ExportNamedDeclaration' && isOne(o.declaration as TsNode))) {
      out.push([o.start!, o.end!]);
      return;
    }
    for (const k in o) if (k !== 'parent') walk(o[k]);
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

/**
 * JS/TS: the code of the top-level functions and classes that runs only when called (src/sourcemap.ts:
 * a bundle that left one out ran none of it): a function declaration whole; a function's own span in
 * `const f = () =>` (the binding is made on load); a class's methods, constructor, accessors and
 * instance fields (its head, static fields and blocks and decorators run on load). A value (a
 * constant, an enum) is out: a bundle may fold it into its uses, and a change can give it effects.
 */
function routineSpans(program: unknown): CommentSpan[] {
  const out: CommentSpan[] = [];
  const FN = /^(ArrowFunction|Function)Expression$/;
  const members = (c: TsNode) => {
    for (const m of (((c.body as TsNode | undefined)?.body ?? []) as TsNode[])) {
      if (((m.decorators as unknown[] | undefined) ?? []).length || m.declare === true) continue;
      const isMethod = m.type === 'MethodDefinition' || m.type === 'TSAbstractMethodDefinition';
      // a method (static too: it runs when called), an instance field (it runs when one is made)
      if ((isMethod && (m.value as TsNode | undefined)?.body) || (/^(PropertyDefinition|AccessorProperty)$/.test(m.type ?? '') && m.static !== true && m.value)) out.push([m.start!, m.end!]);
    }
  };
  // n, and the export statement around it (a function's span is the statement's)
  const one = (n: TsNode | undefined | null, outer: TsNode) => {
    if (!n || n.declare === true) return;
    if (n.type === 'FunctionDeclaration' && n.body) out.push([outer.start!, outer.end!]);
    else if (n.type === 'ClassDeclaration') members(n);
    else if (n.type === 'VariableDeclaration')
      for (const d of (n.declarations ?? []) as TsNode[]) {
        const init = d.init as TsNode | null;
        if (init && FN.test(init.type ?? '')) out.push([init.start!, init.end!]);
        else if (init?.type === 'ClassExpression') members(init);
      }
  };
  for (const n of ((program as { body?: TsNode[] }).body ?? []) as TsNode[]) one(/^Export(Named|Default)Declaration$/.test(n.type ?? '') ? (n.declaration as TsNode) : n, n);
  return out.sort((x, y) => x[0] - y[0]);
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
  /** TS: what type stripping erases (tsTypes), sorted by start, the longest first: one may hold another */
  types?: TypeSpan[];
  /** JS/TS: the import and re-export statements (moduleSpans) */
  modules?: CommentSpan[];
  /** TS: the const enums (constEnumSpans) */
  constEnums?: CommentSpan[];
  /** JS/TS: the top-level functions and classes (routineSpans) */
  routines?: CommentSpan[];
  /** JS/TS: the top-level statements */
  statements?: CommentSpan[];
}
const memo = new Map<string, Map<string, Lexed | undefined>>();

// each text's comments alone, by file kind
const commentMemo = new Map<string, CommentSpan[] | undefined>();
/** A JS or TS text's comments: its parse without its tree (oxc builds that lazily), or lexOf's if it has the text. */
export function commentsOf(file: string, text: string): CommentSpan[] | undefined {
  if (!JS.test(file)) return lexOf(file, text)?.comments;
  const key = `${file.slice(file.lastIndexOf('.'))}\0${text}`;
  const lexed = memo.get(file.slice(file.lastIndexOf('.')));
  if (lexed?.has(text)) return lexed.get(text)?.comments;
  if (commentMemo.has(key)) return commentMemo.get(key);
  parseJs ??= (createRequire(import.meta.url)('oxc-parser') as { parseSync: Parse }).parseSync;
  const p = parseJs(file, text);
  const cs = p.errors.length ? undefined : p.comments.map((c): CommentSpan => [c.start, c.end]);
  if (commentMemo.size >= 256) commentMemo.clear();
  commentMemo.set(key, cs);
  return cs;
}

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
      r = { comments, kept: comments.map(([a, b]) => jsKept(text.slice(a, b))), strings: jsStrings(p.program, text), modules: moduleSpans(p.program), routines: routineSpans(p.program), statements: (p.program as unknown as { body: TsNode[] }).body.map((n): CommentSpan => [n.start!, n.end!]), ...(/\.[cm]?tsx?$/.test(file) ? { types: tsTypes(p.program, text), constEnums: constEnumSpans(p.program) } : {}) };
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
 * breaks kept) and no trailing blanks; all: the ones a tool reads too; types: and in TS what type
 * stripping erases (cutOut), but the types decorators may emit (TYPE_META); undefined where its
 * comments are not known (commentSpans).
 */
export function codeByLine(file: string, text: string, all = false, types = false): string[] | undefined {
  const cs = commentSpans(file, text, all);
  if (!cs) return undefined;
  const ts = types ? (lexOf(file, text)?.types ?? []).filter((t) => !(t[2] & TYPE_META)) : [];
  return cutOut(text, cs, ts).split('\n').map((l) => l.trimEnd());
}

/** a text with these spans out, each with the blanks around it one space, its line breaks kept */
export const blankOut = (text: string, cs: CommentSpan[]): string => cutOut(text, cs);

const word = (c: string | undefined) => c !== undefined && /[\w$]/.test(c);

/**
 * A text with its comments out (blankOut) and these types: each with the blanks on one side of it,
 * after a word that comes first (TYPE_PRE: `private x`, `<T>x`), else before (`a: T`, `x as T`, `f<T>`),
 * nothing in its place but a blank between two words, its line breaks kept. So `f(a)` and
 * `f(a: string)`, `f() {` and `f(): void {`, `x = 1` and `private x = 1` are the same code. A span
 * in one before it is in it. Spans as lexOf gives them, sorted by start.
 */
export function cutOut(text: string, cs: CommentSpan[], ts: TypeSpan[] = []): string {
  const spans: TypeSpan[] = ts.length ? [...cs.map(([a, b]): TypeSpan => [a, b, -1]), ...ts].sort((x, y) => x[0] - y[0] || y[1] - x[1]) : cs.map(([a, b]): TypeSpan => [a, b, -1]);
  const blank = (i: number) => text[i] === ' ' || text[i] === '\t';
  let out = '';
  let at = 0;
  for (const [a0, b0, f] of spans) {
    if (b0 <= at) continue;
    let [a, b] = [Math.max(a0, at), b0];
    const nl = '\n'.repeat(text.slice(a, b).split('\n').length - 1);
    if (f < 0) {
      // a comment: the blanks around it too, as one: a comment put between two tokens, or taken out, is the same code
      while (a > at && blank(a - 1)) a--;
      while (b < text.length && blank(b)) b++;
      out += `${text.slice(at, a)} ${nl}`;
    } else {
      if (f & TYPE_PRE) while (b < text.length && blank(b)) b++;
      else while (a > at && blank(a - 1)) a--;
      out += text.slice(at, a);
      out += nl || (word(out[out.length - 1]) && word(text[b]) ? ' ' : '');
    }
    at = b;
  }
  return out + text.slice(at);
}
