// The blocks of a source file, for a sources digest by line (src/sources.ts): the code a test can
// reach in a file, not the whole file. JS/TS, Python, Rust, MoonBit, OCaml and Go (LANGS); other
// files count whole.
//
// A block is a statement at the top of the file: a line of code that starts at column 0 begins one
// (not a comment, not a line that starts inside a string or comment begun on a line before, such as
// a template literal's or a raw string's, not a closing bracket or a continuation such as `.then(`,
// Python's `else:`, Rust's `where`, OCaml's `and`), and it runs to the next. A container (a JS
// class or describe, a Python class, a Rust mod, impl or trait, an OCaml struct module) has blocks
// of its own, its members: the statements at the column of its shallowest inner line, with ids
// `class Cart > total`, nested as deep as they go; the container's own text is then its header and
// closer. A line belongs to its innermost block. Decorators, attributes and directives (`@x`,
// `#[test]`, `//go:embed`) go with the block after them. A block's id is its first line up to the first of ( = { : < ;
// (`export function total`, `pub fn restock`, `def lookup`), with the title of a test it declares
// (`test 'reserves stock'`, `let () = test 'adds the fee'`) or, in JS, of a call whose first
// argument is a literal (`app.get '/cart'`), and #2, #3 for the second and third block of the same
// id. Its text is its lines without comments (Python's docstrings too) and blank lines, trimmed
// (Python keeps its indentation, which is code), and in TS without what type stripping erases (an
// annotation, `as T`, private, an interface whole; not a decorated class's member types, which
// emitDecoratorMetadata emits): a comment, a re-indent or a type changes no block. A digest
// takes the texts of the blocks; the ids only say which. Comments and strings are src/comments.ts's,
// exactly (oxc-parser for JS/TS, a scan of strings and comments for the others), and a comment a
// tool reads (#!, //go:embed, #__PURE__) is code; a source that does not parse is read by the lines.
//
// What a test reaches of a file it touches (src/sources.ts), by its coverage (src/affected.ts):
//   - the blocks it ran: its coverage ran one of their lines (V8: a function's lines run when it is
//     called; coverage.py: a function's lines without its header, which runs on import)
//   - not the blocks its coverage measured and it never ran (a function it does not call)
//   - the blocks its coverage does not measure (imports, Rust's use): what a module loads, or how
//     it names things, nothing says who uses; but a const, a static, a type, a struct (declares)
//     only when a block it reaches names it: coverage never measures them, and code that does not
//     name them cannot see them
//   - a block new since its coverage ran: it may run on load, which no coverage has seen; but a
//     function's declaration (fn), which runs nothing until a block that calls it changes
//
// Blocks, not lines: a flaky test takes another branch from run to run, and its covered lines with
// it; the blocks it enters stay the same unless it calls another function on some runs only.
//
// In a test's own test file, the blocks that declare the other tests (title: a test call or a
// test function at the top, by its name, that is none of the test's names) are not its: a change
// to another test's body is no new code to it. Coverage per process (node --test, a test binary)
// runs them all and cannot say so.

import { createHash } from 'node:crypto';
import { blankOut, type CommentSpan, cutOut, lexOf, squeezeOf, stringEdges, stringTails, TYPE_META, type TypeSpan } from './comments.ts';
import { codeLines } from './coverage.ts';

export interface Lang {
  name: string;
  /** a line comment, to the end of the line */
  line?: string;
  /** a block comment's open and close; nested ones (OCaml) count their depth */
  block?: [string, string];
  nested?: boolean;
  /** Python: triple-quoted strings; one that opens a line is a docstring (a comment) */
  triple?: boolean;
  /** Python: indentation is code, kept in a block's text */
  indent?: boolean;
  /** lines that go with the block after them: decorators, attributes */
  attr?: RegExp;
  /** lines at column 0 that go on with the block before: closing brackets, continuations */
  goesOn: RegExp;
  /** a block that runs nothing until something calls it: a function's declaration */
  fn?: (head: string, text: string) => boolean;
  /** the title of a test the block declares (a test call, a test function) */
  title?: (head: string, text: string) => string | undefined;
  /** the names of something coverage cannot measure the block declares (a const, a type): the regex's first group that matched, or the function's */
  declares?: RegExp | ((b: { head: string; text: string }) => string[] | undefined);
  /** its id's base, when its first line up to ( = { : < ; is not (OCaml: let f, without the parameters) */
  id?: (head: string) => string | undefined;
  /** a block whose members are blocks of their own: a class, a describe, an impl, a mod, a module */
  container?: (head: string, text: string) => boolean;
  /** the end of a container's header, after which its members begin (default: a line that ends with {) */
  opens?: RegExp;
  /** a member that runs nothing until something calls it, by its head and its container's (JS: a method) */
  method?: (head: string, container: string) => boolean;
  /** a block compiled only into its own crate's unit tests (Rust's #[cfg(test)]) */
  testOnly?: (text: string) => boolean;
  /** a statement inside a block's body that binds a function: a closure, a local function (innerFunctions) */
  inner?: RegExp;
  /**
   * the head of such a function runs when it is called, not where it is written: its lines start at its
   * head (JS/TS: V8 counts a line that declares a function with it, §90; its code may start there, as
   * in `const ok = (n) => (n.xs ?? []).every((x) => {`)
   */
  headRuns?: boolean;
  /**
   * a head that opens what goes on to the lines after it (JS/TS: a function's parameters, `const f = (`):
   * the statement's lines to the first back at the head's column, joined, are what `inner` sees (§91)
   */
  innerOpens?: RegExp;
  /** a statement's text (its head and the lines after it) that binds a function in parentheses (JS/TS: `f = ((x) => …) as T`; §93) */
  innerWrapped?: (statement: string) => boolean;
  /** a statement inside a function whose functions are named under it (JS/TS: a class, an object of members; §94) */
  innerHolds?: RegExp;
}

const GO_LITERAL = /^(?:-?\d[\w.]*|"(?:[^"\\]|\\.)*"|`[^`]*`|'(?:[^'\\]|\\.)*'|true|false|nil)$/;
/**
 * Go: the names a type, a const, or a var that is a literal or a zero value declares, one or a group
 * (const ( ... )); undefined for a var whose value is computed (it runs when the package loads)
 */
function goNames(text: string): string[] | undefined {
  const ls = text.split('\n').map((l) => l.trim());
  const g = /^(type|const|var)\s*\($/.exec(ls[0]);
  const kind = g?.[1] ?? /^(type|const|var)\s/.exec(ls[0])?.[1];
  if (!kind) return undefined;
  const items = g ? ls.slice(1).filter((l) => l !== ')') : [ls.slice(0).join(' ').replace(/^(?:type|const|var)\s+/, '')];
  const names: string[] = [];
  for (const it of items) {
    const m = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)(.*)$/.exec(it);
    if (!m) continue;
    if (kind === 'var') {
      const v = /=\s*(.*)$/.exec(m[2]);
      if (v && !v[1].split(',').every((x) => GO_LITERAL.test(x.trim()))) return undefined;
    }
    names.push(...m[1].split(',').map((x) => x.trim()));
    // a type group's struct: its fields are no names of the group
    if (kind === 'type' && g) break;
  }
  return names.length ? names : undefined;
}

const JS_CLASS = /^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\b/;
/** a function called where it is written, the whole file's code often in it: (function () {, (() => {, !function () { */
const JS_IIFE = /^(?:;?\(|[!+~]|void\s)\s*(?:async\s+)?(?:function\b\s*\*?\s*[\w$]*\s*\([^)]*\)|(?:\([^)]*\)|[\w$]+)\s*=>)\s*\{$/;
/** an AMD module's factory: define(['dep'], function (dep) {, require([...], (dep) => { */
const JS_AMD = /^(?:define|require)\s*\(.*(?:function\b\s*[\w$]*\s*\([^)]*\)|(?:\([^)]*\)|[\w$]+)\s*=>)\s*\{$/;
/** an object of members: X.prototype = {, Object.assign(X.prototype, {, module.exports = {, export default {, const api = { */
const JS_OBJECT = /^(?:(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*(?::[^=]*)?=\s*|(?:module\.)?exports\s*=\s*|[\w$.]+\.prototype\s*=\s*|export\s+default\s+|Object\.assign\(\s*[\w$.]+\s*,\s*)\{$/;
/** a function bound to a name: const f = (x) => ..., const f = async function ... */
/** what may be inside parentheses, with parentheses in it to depth d */
const nested = (d: number): string => (d === 0 ? '[^()]*' : String.raw`(?:[^()]|\(${nested(d - 1)}\))*`);
/** a parameter list, with calls in it to three levels (`(a, b = f())`, §92; `f(g(h()))`, §93) */
const JS_PARAMS = String.raw`\(${nested(3)}\)`;
/** a function's value: function (, (x) =>, x =>, async too (with TS's type parameters and return type) */
const JS_FN = String.raw`(?:async\s+)?(?:function\b|(?:<[^>]*>\s*)?(?:${JS_PARAMS}|[\w$]+)\s*(?::[^=]*)?=>)`;
/** a text's lines to the first after its head that closes what the head opened (`) => {`), joined */
function toClose(t: string): string {
  const ls = t.split('\n').map((x) => x.trim());
  const k = ls.findIndex((x, i) => i > 0 && x.startsWith(')'));
  return k > 0 ? ls.slice(0, k + 1).join(' ') : ls[0];
}
const JS_FN_VALUE = new RegExp(String.raw`^(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*(?::[^=]*)?=\s*${JS_FN}`);
/**
 * a method's head, in a class or an object (`async get(x) {`, `static #f<T>(x: T): T {`, `*gen() {`), not a
 * statement's (`if (x) {`, `catch (e) {`): V8 counts its line with the method's (§94)
 */
const JS_METHOD = String.raw`(?!(?:if|for|while|switch|catch|with|function|return|await|yield|typeof|new|do|else|super|void|delete|throw|case)\b)(?:(?:static|async|get|set|public|private|protected|readonly|override)\s+)*\*?\s*#?[\w$]+\s*(?:<[^>]*>\s*)?${JS_PARAMS}\s*(?::[^{=]*)?\{`;
/** what holds functions inside a function: a class (`class Foo {`, `const Foo = class {`), an object of members (§94) */
const JS_HOLDS = new RegExp(String.raw`^(?:(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+[\w$]+|(?:const|let|var)\s+[\w$]+\s*(?::[^=]*)?=\s*class\b)|${JS_OBJECT.source}`);
/** a head whose parameters go on to the next lines: a `(` it does not close (`const f = (`, `const f = (a,`; §91, §92) */
const JS_OPENS = new RegExp(String.raw`\(${nested(3)}$`);
/** a head that binds a name (not one that assigns: `globalThis.fetch = ((…) => {…}) as T` at the top runs as the file loads) */
const JS_BINDS = /^(?:export\s+)?(?:const|let|var)\s/;
/** a function in parentheses as a value: `f = ((x) => …) as T`, `const f = (async () => {`, its head to the ( (§93) */
const JS_WRAP_HEAD = new RegExp(String.raw`^((?:export\s+)?(?:(?:const|let|var)\s+[\w$]+\s*(?::[^=]*)?|(?:this\.)?[\w$]+(?:\.[\w$]+)*\s*)=\s*)\(\s*${JS_FN}`);
/**
 * A statement's text that binds a function in parentheses (`f = ((x) => …) as T`), not one called
 * where it is written (`(() => {…})()`: it runs as the statement does): the parenthesis after `=` closes
 * before the end, `;`, `,`, a closing bracket, `as` or `satisfies` (§93), or before `.bind(…)`, which
 * gives a function too (§94). Strings are skipped.
 */
function wrappedFn(t: string): boolean {
  const m = JS_WRAP_HEAD.exec(t);
  if (!m) return false;
  for (let i = closeOf(t, m[1].length); i >= 0; ) {
    const rest = t.slice(i + 1).trimStart();
    const bind = /^\.bind\s*(?=\()/.exec(rest);
    if (!bind) return rest === '' || /^(?:[;,)\]}]|(?:as|satisfies)\b)/.test(rest);
    i = closeOf(t, t.length - rest.length + bind[0].length);
  }
  return false;
}
/** the index of the ) that closes the ( at from, strings skipped; -1 when none does */
function closeOf(t: string, from: number): number {
  let depth = 0;
  for (let i = from; i < t.length; i++) {
    const c = t[i];
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < t.length && t[i] !== c; i++) if (t[i] === '\\') i++;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

export const LANGS: { ext: RegExp; lang: Lang }[] = [
  {
    ext: /\.(?:[cm]?[jt]sx?)$/,
    lang: {
      name: 'js',
      line: '//',
      block: ['/*', '*/'],
      attr: /^@/,
      // (a `*` goes on a product, not a generator method's head: `*gen() {`, `*[Symbol.iterator]() {`; §94)
      goesOn: /^(?:[}\])]|\.|\?\.|\?|:|,|\+|-|\*(?!\s*(?:#?[\w$]+|\[[^\]]*\])\s*(?:<[^>]*>\s*)?\(.*\)\s*(?::[^{]*)?\{\s*$)|\/(?![/*])|&&|\|\||\?\?|=>)/,
      // (§91: also one whose parameters start on the next line, `const f = (`, to the line that closes them)
      fn: (h, t) => /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\b/.test(h) || JS_FN_VALUE.test(h) || (JS_OPENS.test(h) && JS_FN_VALUE.test(toClose(t))) || (JS_BINDS.test(h) && wrappedFn(t)),
      title: (h) => {
        const m = /^(?:test|it|describe|suite|context)(?:\.\w+)*\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/.exec(h);
        return m && !(m[1] === '`' && m[2].includes('${')) ? m[2].replace(/\\(.)/g, '$1') : undefined;
      },
      container: (h) => JS_CLASS.test(h) || /^(?:test\.)?(?:describe|suite|context)(?:\.\w+)*\s*\(/.test(h) || JS_IIFE.test(h) || JS_AMD.test(h) || JS_OBJECT.test(h),
      // a class's method, an object's (total() {, total: function () {, total: (x) => {)
      method: (h, c) =>
        (JS_CLASS.test(c) && !/^static\s*\{/.test(h) && /^(?:(?:static|async|get|set|public|private|protected|readonly|override|abstract|declare|accessor)\s+)*\*?\s*(?:#?[\w$]+|\[[^\]]*\]|'[^']*'|"[^"]*")\s*\??\s*(?:<[^>]*>)?\s*\(/.test(h)) ||
        (JS_OBJECT.test(c) && (/^(?:(?:async|get|set)\s+)*\*?\s*(?:[\w$]+|\[[^\]]*\]|'[^']*'|"[^"]*")\s*(?:<[^>]*>)?\s*\(/.test(h) || /^(?:[\w$]+|'[^']*'|"[^"]*")\s*:\s*(?:async\s+)?(?:function\b|(?:\([^)]*\)|[\w$]+)\s*=>)/.test(h))),
      // function f(, const f = (x) => / function, f = / this.f = (x) =>, f: (x) => (an object's, in a function)
      inner: new RegExp(`^(?:(?:async\\s+)?function\\s*\\*?\\s*[\\w$]+\\s*[(<]|(?:(?:const|let|var)\\s+[\\w$]+\\s*(?::[^=]*)?|(?:this\\.)?[\\w$]+(?:\\.[\\w$]+)*\\s*)=\\s*${JS_FN}|[\\w$]+\\s*:\\s*${JS_FN}|${JS_METHOD})`),
      headRuns: true,
      innerOpens: JS_OPENS,
      innerWrapped: wrappedFn,
      innerHolds: JS_HOLDS,
    },
  },
  {
    ext: /\.py$/,
    lang: {
      name: 'python',
      line: '#',
      triple: true,
      indent: true,
      attr: /^@/,
      goesOn: /^(?:[}\])]|else\b|elif\b|except\b|finally\b)/,
      fn: (h, t) => /^(?:async\s+)?def\s/.test(h) && !t.startsWith('@'),
      title: (h) => /^(?:async\s+)?def\s+(test\w*)/.exec(h)?.[1] ?? /^class\s+(Test\w*)/.exec(h)?.[1],
      container: (h) => /^class\s/.test(h),
      opens: /:$/,
      inner: /^(?:async\s+)?def\s+\w|^[\w.]+\s*(?::[^=]+)?=\s*lambda\b/,
    },
  },
  {
    ext: /\.rs$/,
    lang: {
      name: 'rust',
      line: '//',
      block: ['/*', '*/'],
      nested: true,
      attr: /^#\[/,
      goesOn: /^(?:[}\])]|\{|where\b|->|\.)/,
      // a function, its attributes none or ones that run nothing (#[test] runs when the harness calls it)
      fn: (h, t) => /^(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s/.test(h) && t.split('\n').every((l) => !l.startsWith('#[') || /^#\[(?:test|inline|allow|must_use|cfg|doc)\b/.test(l)),
      title: (h, t) => {
        if (/^#\[(?:\w+::)*test\]/m.test(t)) return /\bfn\s+(\w+)/.exec(h)?.[1];
        if (/^#\[cfg\(test\)\]/m.test(t)) return /^(?:pub\s+)?mod\s+(\w+)/.exec(h)?.[1];
        return undefined;
      },
      declares: /^(?:pub(?:\([^)]*\))?\s+)?(?:const|static(?:\s+mut)?|struct|enum|union|type|trait|macro_rules!)\s+([A-Za-z_]\w*)/,
      container: (h) => /^(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?(?:mod|impl|trait)\b/.test(h),
      testOnly: (t) => /^#\[cfg\(test\)\]/m.test(t),
      inner: /^(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s+\w|^let\s+(?:mut\s+)?\w+\s*(?::[^=]+)?=\s*(?:async\s+)?(?:move\s+)?\|/,
    },
  },
  {
    ext: /\.mbt$/,
    lang: {
      name: 'moonbit',
      line: '//',
      attr: /^#[a-z]/,
      goesOn: /^(?:[}\])]|\|>|\.|#\|)/,
      fn: (h) => /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\b/.test(h),
      title: (h) => {
        const m = /^test\s+"((?:\\.|[^"\\])*)"/.exec(h);
        return m ? m[1].replace(/\\(.)/g, '$1') : undefined;
      },
      declares: /^(?:pub(?:\([^)]*\))?\s+|priv\s+)?(?:const|struct|enum|type|trait|typealias|traitalias|suberror)\s+([A-Za-z_]\w*)/,
      inner: /^(?:async\s+)?fn\s+\w|^let\s+(?:mut\s+)?\w+\s*(?::[^=]+)?=\s*(?:async\s+)?(?:fn\b|\([^)]*\)\s*=>)/,
    },
  },
  {
    ext: /\.ml$/,
    lang: {
      name: 'ocaml',
      block: ['(*', '*)'],
      nested: true,
      goesOn: /^(?:[}\])]|and\b|\||in\b|end\b|done\b|with\b|then\b|else\b|;;|->)/,
      // let f x = ..., let f = fun ...: no code runs until it is applied
      fn: (h) => /^let\s+(?:rec\s+)?[a-z_][\w']*(?:\s+[^=\s:][^=]*)=/.test(h) || /^let\s+(?:rec\s+)?[a-z_][\w']*\s*=\s*(?:fun|function)\b/.test(h),
      title: (h) => {
        const m = /^let\s+\(\)\s*=\s*(?:[A-Z][\w']*\.)*test\s+"((?:\\.|[^"\\])*)"/.exec(h);
        return m ? m[1].replace(/\\(.)/g, '$1') : undefined;
      },
      // a type, an exception, an external, a value that is a literal (one with an effect would be measured)
      declares: /^(?:(?:type(?:\s+nonrec)?\s+(?:'\w+\s+|\([^)]*\)\s*)?|exception\s+|external\s+)([A-Za-z_][\w']*)|let\s+([a-z_][\w']*)\s*(?::[^=]+)?=\s*(?:-?\d[\w.]*|"(?:[^"\\]|\\.)*"|'.'|true|false)\s*(?:;;)?$)/,
      id: (h) => /^(?:let|and)(?:\s+rec)?\s+(?:[a-z_][\w']*|\(\))/.exec(h)?.[0].replace(/\s+/g, ' '),
      container: (h) => /^module\s+(?:rec\s+)?[A-Z][\w']*[^=]*=\s*struct\b/.test(h),
      opens: /\bstruct$/,
      inner: /^let\s+(?:rec\s+)?[a-z_][\w']*(?:\s+[^=\s:][^=]*)=|^let\s+(?:rec\s+)?[a-z_][\w']*\s*=\s*(?:fun|function)\b/,
    },
  },
  {
    ext: /\.go$/,
    lang: {
      name: 'go',
      line: '//',
      block: ['/*', '*/'],
      // a directive (//go:embed, //go:noinline, //go:build) goes with the declaration after it
      attr: /^\/\/(?:go:|line |export |extern |\s*\+build)/,
      goesOn: /^(?:[}\])]|\.)/,
      // a function or a method, but init (it runs when the package loads)
      fn: (h) => /^func\b/.test(h) && !/^func\s+init\s*\(/.test(h),
      title: (h) => /^func\s+((?:Test|Benchmark|Example|Fuzz)\w*)\s*\(/.exec(h)?.[1],
      declares: (b) => goNames(b.text),
      // a method by its receiver's type: func (s *Stock) Take( -> func Stock.Take
      id: (h) => {
        const m = /^func\s*(?:\(\s*(?:\w+\s+)?\*?\s*([\w.]+)(?:\[[^\]]*\])?\s*\)\s*)?(\w+)/.exec(h);
        return m ? `func ${m[1] ? `${m[1]}.` : ''}${m[2]}` : undefined;
      },
      // f := func(, f = func(, var f = func(
      inner: /^\w+\s*:?=\s*func\s*\(|^var\s+\w+[^=]*=\s*func\s*\(/,
    },
  },
];

/** the language of a file whose blocks are read, by its extension; undefined: it counts whole */
export const langOf = (file: string): Lang | undefined => LANGS.find((l) => l.ext.test(file))?.lang;
export const isBlockFile = (file: string) => langOf(file) !== undefined;

export interface Block {
  /** its first line up to ( = { : < ;, a test's title, and #n for the n-th block of that id */
  id: string;
  /** its lines, from 1, [from, to] */
  from: number;
  to: number;
  /** its lines without comments and blank lines, trimmed (Python: indented); TS: without types (cutOut), empty for an interface */
  text: string;
  /** its first line that is not a decorator or an attribute, trimmed */
  head: string;
  /** JS: whether src/coverage.ts (codeLines) counts any of its lines as code; elsewhere, true */
  code: boolean;
  /** a member's: the id of its container (whose text is then its header and closer only) */
  parent?: string;
}

/** The scheme of the ids, for a map's unrun (src/affected.ts): 2, members of containers are blocks. */
export const BLOCKS_VERSION = 2;

/**
 * text: the line without comments; code: and without TS's types (but those decorators may emit), the
 * block's text; raw: code keeps a string's blanks at its ends, and the blank lines of the string after
 * it (stringEdges), untrimmed
 */
type Stripped = { text: string; indent?: number; code?: string; raw?: boolean }[];

/**
 * Each line without comments, trimmed (or with its indent), and the column its code starts at, when
 * the line starts in code: not in a comment, nor in a string that began on a line before (a template
 * literal's, a raw string's), nor with a Python docstring. Comments and strings by src/comments.ts,
 * exactly; where it does not know them (a source that does not parse), by the lines (stripByLines).
 */
function strip(src: string, L: Lang, file: string): Stripped {
  const lex = lexOf(file, src);
  if (!lex) return stripByLines(src, L);
  // a comment a tool reads (#!, //go:embed, #__PURE__) is code, as codeHunks takes it
  const cs = lex.comments.filter((_, i) => !lex.kept[i]);
  const ks = lex.comments.filter((_, i) => lex.kept[i]);
  const ss = lex.strings;
  // TS: what type stripping erases, out of a block's text: a change to a type only changes no block
  const ts = (lex.types ?? []).filter((t) => !(t[2] & TYPE_META));
  // and the blanks between tokens squeezed where they are no code (cutOut): a re-spaced line changes no block
  const sq = squeezeOf(lex);
  const qs = sq?.keep;
  // and a string's blanks at a line's ends, its blank lines, in (an inline snapshot's)
  const edge = stringEdges(lex, src);
  const tails = stringTails(lex, src, true);
  let li = 0;
  let anchor: number | undefined; // the last line of code: a blank line of a string goes with it
  const out: Stripped = [];
  const docs: CommentSpan[] = [];
  let last: string | undefined; // the last line of code (Python: a docstring follows a header, or opens the module)
  let [ci, si, di, ki, ti, qi] = [0, 0, 0, 0, 0, 0];
  let s = 0;
  for (const line of src.split('\n')) {
    const e = s + line.length;
    const t0 = line.length - line.trimStart().length;
    const p = s + t0;
    while (ci < cs.length && cs[ci][1] <= s) ci++;
    while (si < ss.length && ss[si][1] <= s) si++;
    while (di < docs.length && docs[di][1] <= s) di++;
    while (ki < ks.length && ks[ki][1] <= s) ki++;
    while (ti < ts.length && ts[ti][1] <= s) ti++;
    while (qs && qi < qs.length && qs[qi][1] <= s) qi++;
    const inComment = ci < cs.length && cs[ci][0] <= p && p < cs[ci][1];
    const inString = (si < ss.length && ss[si][0] < p && p < ss[si][1]) || (di < docs.length && docs[di][0] < p);
    // a docstring: a triple-quoted string that opens a statement
    let doc = false;
    if (L.triple && t0 < line.length && !inComment && !inString && ss[si]?.[0] === p && /^[rRbBuUfF]{0,2}("""|''')/.test(line.slice(t0)) && (last === undefined || last.endsWith(':'))) {
      docs.push(ss[si]);
      doc = true;
    }
    // the line without its comments and docstrings
    const cut: CommentSpan[] = [];
    for (let k = ci; k < cs.length && cs[k][0] < e; k++) cut.push([Math.max(cs[k][0], s) - s, Math.min(cs[k][1], e) - s]);
    for (let k = di; k < docs.length && docs[k][0] < e; k++) cut.push([Math.max(docs[k][0], s) - s, Math.min(docs[k][1], e) - s]);
    cut.sort((a, b) => a[0] - b[0]);
    const code = cut.length ? blankOut(line, cut) : line;
    const text = L.indent ? code.trimEnd() : code.trim();
    const tcut: TypeSpan[] = [];
    for (let k = ti; k < ts.length && ts[k][0] < e; k++) if (ts[k][1] > s) tcut.push([Math.max(ts[k][0], s) - s, Math.min(ts[k][1], e) - s, ts[k][2]]);
    const qcut: CommentSpan[] = [];
    for (let k = qi; qs && k < qs.length && qs[k][0] < e; k++) qcut.push([Math.max(qs[k][0], s) - s, Math.min(qs[k][1], e) - s]);
    const cut2 = tcut.length || qs ? cutOut(line, cut, tcut, sq && { ...sq, keep: qcut }) : undefined;
    const [tail, head] = [tails.has(li), edge.head.has(li)];
    const raw = (tail || head) && !!text.trim();
    const edged = (t: string) => {
      const v = !tail ? t.trimEnd() : t.endsWith('\r') ? t.slice(0, -1) : t;
      return head || L.indent ? v : v.trimStart();
    };
    const typed = raw ? edged(cut2 ?? code) : cut2 === undefined ? undefined : L.indent ? cut2.trimEnd() : cut2.trim();
    // a line that is a comment a tool reads only (#!, a coding line) is no code a docstring follows
    if (text.trim() && !(ki < ks.length && ks[ki][0] <= p && ks[ki][1] >= e)) last = text.trim();
    const lead = t0 < line.length && !inComment && !inString && !doc;
    if (tail && !line.trim() && anchor !== undefined) {
      // a blank line of a string: with the line it follows
      const o = out[anchor];
      o.code = `${o.code ?? o.text}\n${line.endsWith('\r') ? line.slice(0, -1) : line}`;
      o.raw = true;
    } else anchor = text.trim() ? out.length : undefined;
    out.push(text.trim() ? { text, ...(lead ? { indent: t0 } : {}), ...(typed !== undefined ? { code: typed } : {}), ...(raw ? { raw } : {}) } : { text: '' });
    s = e + 1;
    li++;
  }
  return out;
}

/** strip, by the lines: a comment after code ends the line's code when no quote follows it (as src/coverage.ts reads it) */
function stripByLines(src: string, L: Lang): Stripped {
  const out: { text: string; indent?: number }[] = [];
  let depth = 0; // inside block comments
  let doc: string | undefined; // inside a Python docstring: its quote
  let str: string | undefined; // inside a Python multi-line string that is code: its quote
  let last: string | undefined; // the last line of code (Python: a docstring follows a header, or opens the module)
  const [open, close] = L.block ?? ['', ''];
  for (const line of src.split('\n')) {
    // whether the line starts in code: not in a comment, nor with one (a docstring's too)
    const t0 = line.trimStart();
    const lead =
      depth === 0 &&
      doc === undefined &&
      str === undefined &&
      t0.length > 0 &&
      !(L.line && t0.startsWith(L.line)) &&
      !(open && t0.startsWith(open)) &&
      !(L.triple && /^[rRbBuUfF]{0,2}("""|''')/.test(t0) && (last === undefined || last.endsWith(':')));
    let rest = line;
    let code = '';
    while (rest.length) {
      if (doc !== undefined || str !== undefined) {
        const q = (doc ?? str)!;
        const end = rest.indexOf(q);
        if (str !== undefined) code += end < 0 ? rest : rest.slice(0, end + 3);
        if (end < 0) {
          rest = '';
          break;
        }
        rest = rest.slice(end + 3);
        doc = str = undefined;
        continue;
      }
      if (depth > 0) {
        const c = rest.indexOf(close);
        const o = L.nested ? rest.indexOf(open) : -1;
        if (o >= 0 && (c < 0 || o < c)) {
          depth++;
          rest = rest.slice(o + open.length);
          continue;
        }
        if (c < 0) {
          rest = '';
          break;
        }
        depth--;
        rest = rest.slice(c + close.length);
        continue;
      }
      const t = rest.trimStart();
      // a line comment: all of what is left (a line that starts with one is a comment, quotes or not)
      if (L.line && t.startsWith(L.line)) {
        rest = '';
        break;
      }
      // a docstring: a triple-quoted string that opens a statement
      const tq = L.triple ? /^[rRbBuUfF]{0,2}("""|''')/.exec(t) : null;
      if (tq && !code.trim() && (last === undefined || last.endsWith(':'))) {
        const after = t.slice(tq[0].length);
        const end = after.indexOf(tq[1]);
        if (end < 0) {
          doc = tq[1];
          rest = '';
        } else rest = after.slice(end + 3);
        continue;
      }
      const o = open ? rest.indexOf(open) : -1;
      // a line comment after code ends the line's code, when no quote follows it (as src/coverage.ts reads it)
      const lc = L.line ? rest.search(new RegExp(`${L.line.replace(/[/#]/g, '\\$&')}[^'"\`]*$`)) : -1;
      // a triple-quoted string that runs on to the next lines
      const ts = L.triple ? /("""|''')/.exec(rest) : null;
      const firsts = [lc, o, ts ? ts.index : -1].filter((x) => x >= 0);
      const first = firsts.length ? Math.min(...firsts) : -1;
      if (first < 0) {
        code += rest;
        rest = '';
        break;
      }
      if (first === lc) {
        code += rest.slice(0, lc);
        rest = '';
        break;
      }
      if (ts && first === ts.index) {
        const after = rest.slice(ts.index + 3);
        const end = after.indexOf(ts[1]);
        if (end < 0) {
          code += rest;
          str = ts[1];
          rest = '';
          break;
        }
        code += rest.slice(0, ts.index + 3 + end + 3);
        rest = after.slice(end + 3);
        continue;
      }
      // a block comment's open after a quote may be in a string: code
      if (/['"`]/.test(rest.slice(0, o))) {
        code += rest;
        rest = '';
        break;
      }
      code += rest.slice(0, o);
      depth = 1;
      rest = rest.slice(o + open.length);
    }
    const text = L.indent ? code.trimEnd() : code.trim();
    if (text.trim()) last = text.trim();
    // a line that starts in a comment begins no block, even when its code after the comment does
    out.push(text.trim() ? { text, ...(lead ? { indent: line.length - t0.length } : {}) } : { text: '' });
  }
  return out;
}

// per extension, by the text itself: a key made of the two would be a new string at each call, hashed
// and compared whole again (a text read once and passed around keeps its hash)
const memo = new Map<string, Map<string, Read>>();
type Read = { blocks: Block[]; owner: Int32Array; lines: Stripped; inner?: Inner[] };
function read(src: string, file: string) {
  const L = langOf(file) ?? LANGS[0].lang;
  // by the extension: it says how the source parses (TS, JSX)
  const key = langOf(file) ? file.slice(file.lastIndexOf('.')) : '.js';
  let m = memo.get(key);
  if (!m) memo.set(key, (m = new Map()));
  let r = m.get(src);
  if (!r) {
    if (m.size >= 256) m.clear();
    r = readBlocks(src, L, langOf(file) ? file : 'x.js');
    m.set(src, r);
  }
  return r;
}
/** the blocks of a source (see the top of this file); file: its path, for its language (default JS) */
export const blocksOf = (src: string, file = 'x.js'): Block[] => read(src, file).blocks;

const trimmedOf = (lines: Stripped, ls: number[]) => ls.map((l) => lines[l - 1].text.trim()).filter(Boolean);

/**
 * The statements among these lines of code (1-based, in order) that start at column at: each its
 * lines, a line that does not start one going on with the one before; decorators and attributes go
 * with the statement after them.
 */
function statementsOf(lines: Stripped, L: Lang, ls: number[], at: number): number[][] {
  const raw: number[][] = [];
  for (const l of ls) {
    const { text, indent } = lines[l - 1];
    if (!raw.length || (indent === at && !L.goesOn.test(text.trimStart()))) raw.push([l]);
    else raw[raw.length - 1].push(l);
  }
  if (L.attr)
    for (let k = raw.length - 2; k >= 0; k--)
      if (trimmedOf(lines, raw[k]).every((t) => L.attr!.test(t))) {
        raw[k + 1] = [...raw[k], ...raw[k + 1]];
        raw.splice(k, 1);
      }
  return raw;
}

/** a block's id before its title and #n: its first line up to ( = { : < ;, but a path's :: and a generic's <T> (Rust's impl<T> Foo for Bar<T>, MoonBit's fn Stock::take) */
function baseOf(L: Lang, head: string): string {
  let ungeneric = head;
  for (let k = 0; k < 4 && /<[^<>()=;]*>/.test(ungeneric); k++) ungeneric = ungeneric.replace(/<[^<>()=;]*>/g, '');
  return L.id?.(head) ?? (/^(?:[^(={:<;]|::)*/.exec(ungeneric)![0].replace(/\s+/g, ' ').trim() || head.slice(0, 1));
}

function readBlocks(src: string, L: Lang, file: string): Read {
  const lines = strip(src, L, file);
  const code = L.name === 'js' ? codeLines(src, file) : undefined;
  const blocks: Block[] = [];
  // each line's block: the innermost (a member's line is the member's, not its container's)
  const owner = new Int32Array(lines.length + 2).fill(-1);
  const trimmed = (ls: number[]) => trimmedOf(lines, ls);
  const statements = (ls: number[], at: number) => statementsOf(lines, L, ls, at);
  const add = (ls: number[], at: number, parent: Block | undefined, seen: Map<string, number>) => {
    const all = trimmed(ls);
    const headAt = ls.findIndex((l) => !L.attr?.test(lines[l - 1].text.trim()));
    const head = headAt >= 0 ? lines[ls[headAt] - 1].text.trim() : all[0];
    let base = baseOf(L, head);
    // JS: a call whose first argument is a literal string, its callee and the literal (a test's title)
    const call = L.name === 'js' ? /^([\w$.]+)\s*\(\s*(['"`])((?:\\.|(?!\2)[^\\])*)\2/.exec(head) : null;
    const title = call ? undefined : L.title?.(head, all.join('\n'));
    if (call) base = `${call[1]} ${call[2]}${call[3]}${call[2]}`;
    else if (title !== undefined && !base.includes(title)) base = `${base} '${title}'`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const local = n > 1 ? `${base}#${n}` : base;
    // a container: the lines after its header deeper than it are its members, at the column of the shallowest
    let members: number[][] = [];
    let memberAt = 0;
    if (headAt >= 0 && L.container?.(head, all.join('\n'))) {
      const opens = L.opens ?? /\{$/;
      const o = ls.findIndex((l, i) => i >= headAt && opens.test(lines[l - 1].text.trim()));
      const inner = o < 0 ? [] : ls.slice(o + 1).filter((l) => (lines[l - 1].indent ?? at + 1) > at);
      const cols = inner.flatMap((l) => (lines[l - 1].indent === undefined ? [] : [lines[l - 1].indent!]));
      if (cols.length) {
        memberAt = Math.min(...cols);
        members = statements(inner, memberAt);
      }
    }
    const inMember = new Set(members.flat());
    const own = ls.filter((l) => !inMember.has(l));
    const texts = own.flatMap((l) => {
      const x = lines[l - 1];
      const t = x.code ?? x.text;
      return !t.trim() ? [] : [L.indent || x.raw ? t : t.trim()];
    });
    const b: Block = {
      id: parent ? `${parent.id} > ${local}` : local,
      from: ls[0],
      to: ls[ls.length - 1],
      text: texts.join('\n'),
      head,
      code: !code || own.some((l) => code.has(l)),
      ...(parent ? { parent: parent.id } : {}),
    };
    const k = blocks.push(b) - 1;
    for (const l of own) owner[l] = k;
    const mine = new Map<string, number>();
    for (const m of members) add(m, memberAt, b, mine);
  };
  const withCode = lines.flatMap((l, i) => (l.text ? [i + 1] : []));
  const seen = new Map<string, number>();
  for (const st of statements(withCode, 0)) add(st, 0, undefined, seen);
  return { blocks, owner, lines };
}

/** a function inside a block: a closure, a local function (innerFunctions) */
export interface Inner {
  /** the id of what holds it, then its own: `export function outer > const helper`, `fn run > let step` */
  id: string;
  /** its lines, from 1, [from, to], its decorators and attributes the first */
  from: number;
  to: number;
  /** its first line that is not a decorator or an attribute */
  head: number;
  /**
   * the first of its lines that runs when it is called: the one after its head, when code follows it
   * (its head runs where it is written: Python's def, a closure's let f = |x| {); else, and in JS/TS
   * (Lang.headRuns), its head
   */
  body: number;
}

/**
 * The functions inside the blocks that hold no members (a function, a method, a test's body): the
 * statements anywhere in their bodies that bind a function (Lang.inner: function f(, const f = (x) =>,
 * def f(, f = lambda, let f = |x|, fn f(, f := func(, let f x = in OCaml), each with the lines of its
 * statement, as blocks are read (a statement starts at the column of the first line of the body that
 * holds it, the lines deeper go on with it, those shallower close what holds it). Inside one, its
 * own: `outer > helper > step`. Not blocks: no digest, no unrun takes them (§89, for --scope).
 */
export function innerFunctions(src: string, file: string): Inner[] {
  const L = langOf(file);
  if (!L?.inner) return [];
  const r = read(src, file);
  if (r.inner) return r.inner;
  const { blocks, lines } = r;
  const out: Inner[] = [];
  const walk = (ls: number[], parent: string, seen: Map<string, number>) => {
    const first = ls.find((l) => lines[l - 1].indent !== undefined);
    if (first === undefined) return;
    const at = lines[first - 1].indent!;
    const inside = ls.filter((l) => l >= first && (lines[l - 1].indent ?? at) >= at);
    for (const st of statementsOf(lines, L, inside, at)) {
      const headAt = st.findIndex((l) => !L.attr?.test(lines[l - 1].text.trim()));
      if (headAt < 0) continue;
      const { text, code } = lines[st[headAt] - 1];
      const head = text.trim();
      let joined = head;
      if (L.innerOpens?.test(head) && !L.inner!.test(head)) {
        const col = lines[st[headAt] - 1].indent;
        const close = st.findIndex((l, k) => k > headAt && lines[l - 1].indent === col);
        if (close > 0) joined = trimmedOf(lines, st.slice(headAt, close + 1)).join(' ');
      }
      // TS: a type's member (onClick: (e) => void) is no code
      if ((L.inner!.test(joined) || !!L.innerWrapped?.(trimmedOf(lines, st.slice(headAt)).join('\n'))) && (code === undefined || code.trim())) {
        const base = baseOf(L, head);
        const n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        const id = `${parent} > ${n > 1 ? `${base}#${n}` : base}`;
        const after = st.slice(headAt + 1).some((l) => !/^[\])}>;,]*$/.test(lines[l - 1].text.trim()));
        out.push({ id, from: st[0], to: st[st.length - 1], head: st[headAt], body: after && !L.headRuns ? st[headAt] + 1 : st[headAt] });
        walk(st.slice(headAt + 1), id, new Map());
      } else if (L.innerHolds?.test(head)) {
        // its functions under its name (outer > class Foo > method), as a container's members are blocks
        const base = baseOf(L, head);
        const n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        walk(st.slice(headAt + 1), `${parent} > ${n > 1 ? `${base}#${n}` : base}`, new Map());
      } else walk(st.slice(headAt + 1), parent, seen);
    }
  };
  const parents = new Set(blocks.flatMap((b) => (b.parent ? [b.parent] : [])));
  for (const b of blocks) {
    if (parents.has(b.id)) continue;
    const ls: number[] = [];
    for (let l = b.from; l <= b.to; l++) if (lines[l - 1].text) ls.push(l);
    const headAt = ls.findIndex((l) => !L.attr?.test(lines[l - 1].text.trim()));
    if (headAt >= 0) walk(ls.slice(headAt + 1), b.id, new Map());
  }
  r.inner = out;
  return out;
}

/** the ids of the blocks that hold any of these lines (from 1), the innermost: those a test ran, or its coverage measured */
export function ranBlocks(src: string, file: string, ran: Iterable<number>): string[] {
  const { blocks, owner } = read(src, file);
  const out = new Set<number>();
  for (const l of ran) if (l > 0 && l < owner.length && owner[l] >= 0) out.add(owner[l]);
  return blocks.filter((_, i) => out.has(i)).map((b) => b.id);
}

/** a line's (from 1) innermost block's id, undefined for a line no block holds */
export function ownerOf(src: string, file: string): (line: number) => string | undefined {
  const { blocks, owner } = read(src, file);
  return (l) => (l > 0 && l < owner.length && owner[l] >= 0 ? blocks[owner[l]].id : undefined);
}

/** each block's id to the id of the block at the top of the file it is in (itself, at the top) */
export function topIds(bs: Block[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const b of bs) out.set(b.id, b.parent === undefined ? b.id : out.get(b.parent)!);
  return out;
}

/** The digest of the blocks of a file but those in skip (what a test does not reach): their texts, in order. */
export function codeDigest(src: string, file: string, skip?: Set<string>): string {
  const parts = blocksOf(src, file)
    .filter((b) => !skip?.has(b.id) && b.text)
    .map((b) => b.text);
  return createHash('sha256').update(parts.join('\n\u0000\n')).digest('hex').slice(0, 16);
}

/**
 * The ids of the function declarations in now that were not in was (the file as its coverage ran):
 * new code that runs nothing until a block that calls it changes.
 */
export function newFunctions(was: string, now: string, file: string): string[] {
  const L = langOf(file);
  if (!L?.fn) return [];
  const known = new Set(blocksOf(was, file).map((b) => b.id));
  const bs = blocksOf(now, file);
  const byId = new Map(bs.map((b) => [b.id, b]));
  return bs
    .filter((b) => !known.has(b.id) && (L.fn!(b.head, b.text) || (b.parent !== undefined && !!L.method?.(b.head, byId.get(b.parent)!.head))))
    .map((b) => b.id);
}

/**
 * The lines of the functions `now` adds at the top of the file under names `was` never used: binding
 * one runs nothing a test could see (no decorator or attribute that runs code: L.fn), and the old
 * code could not have named it, so only its uses can change what runs, and those are edits of their
 * own. Not a method: a new one may override another, or make a type satisfy an interface (Go).
 */
export function freshFunctions(was: string, now: string, file: string): [number, number][] {
  const fresh = new Set(newFunctions(was, now, file));
  if (!fresh.size) return [];
  const used = wordsOf(was);
  const out: [number, number][] = [];
  for (const b of blocksOf(now, file)) {
    if (b.parent !== undefined || !fresh.has(b.id)) continue;
    const name = /^(?:export\s+(?:default\s+)?)?(?:pub(?:\([^)]*\))?\s+)?(?:const\s+|async\s+|unsafe\s+|extern\s+"[^"]*"\s+)*(?:function\*?\s*|def\s+|fn\s+|func\s+|let\s+(?:rec\s+)?|const\s+|var\s+)([A-Za-z_$][\w$']*)/.exec(b.head)?.[1];
    if (name !== undefined && !used.has(name)) out.push([b.from, b.to]);
  }
  return out;
}

/** the names a block declares that no coverage measures (a const, a type), used by name only */
export function declaredNames(b: Block, file: string): string[] | undefined {
  const d = langOf(file)?.declares;
  if (!d) return undefined;
  if (typeof d === 'function') return d(b);
  const n = d.exec(b.head)?.slice(1).find((x) => x !== undefined);
  return n === undefined ? undefined : [n];
}

/** the words of a text: the names it may use */
export const wordsOf = (text: string) => new Set(text.match(/[A-Za-z_$][\w$']*/g) ?? []);

/** a source's blocks, each one's title (a test's, a describe's, a class's, a mod's) and its titles from the top */
function titlePaths(src: string, file: string) {
  const L = langOf(file);
  if (!L?.title) return undefined;
  const bs = blocksOf(src, file);
  const titles = new Map(bs.map((b) => [b.id, L.title!(b.head, b.text.split('\n').map((x) => x.trim()).join('\n'))]));
  // a block's titles from the top: its describes', its class's, its mod's, then its own
  const paths = new Map<string, string[]>();
  for (const b of bs) {
    const up = b.parent === undefined ? [] : paths.get(b.parent)!;
    const t = titles.get(b.id);
    paths.set(b.id, t === undefined ? up : [...up, t]);
  }
  return { bs, titles, paths };
}

/** whether a block's titles from the top are a run of a test's names (as given, split at ::, a case without its parameters) */
function mineOf(name: string[]) {
  const bare = name.map((n) => n.replace(/\[.*\]$/, ''));
  const runs = [bare, bare.flatMap((n) => n.split('::'))];
  return (p: string[]) => runs.some((r) => r.some((_, i) => i + p.length <= r.length && p.every((x, j) => r[i + j] === x)));
}

/**
 * In a test's own test file: the ids of the blocks that declare other tests (by their titles: those
 * of a block and of the describes, classes or mods it is in, that are not a run of name's), and what
 * is in them. None when no block declares this test by its title (a title computed, as in a loop):
 * then no block is known to be another test's.
 */
export function otherTests(src: string, file: string, name: string[]): Set<string> {
  const t = titlePaths(src, file);
  if (!t) return new Set();
  const { bs, titles, paths } = t;
  // the test's own blocks, or those on the way to it: their titles are a run of its names
  const mine = mineOf(name);
  const titled = bs.filter((b) => titles.get(b.id) !== undefined);
  if (!titled.some((b) => mine(paths.get(b.id)!))) return new Set();
  // another test's, and what is in it (a describe, a class, a mod of other tests)
  const out = new Set<string>();
  for (const b of bs) if ((titles.get(b.id) !== undefined && !mine(paths.get(b.id)!)) || (b.parent !== undefined && out.has(b.parent))) out.add(b.id);
  return out;
}

/** the ids of the blocks that declare a test, a describe, a test class or mod (a title), with their titles from the top */
export function titledBlocks(src: string, file: string): Map<string, string[]> {
  const t = titlePaths(src, file);
  if (!t) return new Map();
  return new Map(t.bs.filter((b) => t.titles.get(b.id) !== undefined).map((b) => [b.id, t.paths.get(b.id)!]));
}

/** whether the source declares the test by its names (a block whose titles from the top are a run of them) */
export const declaresTest = (src: string, file: string, name: string[]) => {
  const mine = mineOf(name);
  return [...titledBlocks(src, file).values()].some(mine);
};

/**
 * Rust: the ids of the blocks compiled only into their crate's unit tests (#[cfg(test)], and what is
 * in them), which a test of another crate (an integration test, tests/*.rs) never compiles.
 */
export function testOnlyBlocks(src: string, file: string): Set<string> {
  const L = langOf(file);
  const out = new Set<string>();
  if (!L?.testOnly) return out;
  for (const b of blocksOf(src, file)) if (L.testOnly(b.text) || (b.parent !== undefined && out.has(b.parent))) out.add(b.id);
  return out;
}
