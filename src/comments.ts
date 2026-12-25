// The comments and strings of a source file, exactly: a // or # in a string is no comment, nor a
// quote in a comment a string. JS/TS by its parser (oxc-parser, loaded when first asked); Python, Go,
// Rust, MoonBit and OCaml by a scanner of their strings and comments (SCANS); so CSS (SCSS and Less
// with // too), HTML and XML (<!-- -->, a tag's attributes, a <script> or <style> whole, CDATA as
// strings), YAML (a # after a space or at a line's start; quoted scalars where a scalar starts, block
// scalars, | and >, as strings), TOML and shell (a # where a word starts; quotes, $'', backquotes and
// here-documents as strings), SQL (a -- before a blank, /* */; quotes, [names], dollar quotes, the
// body of a plpgsql or sql function read as SQL), C and C++ (a // a backslash continues; raw strings),
// make (a # out of a recipe's line, a define, a $(...)), a Dockerfile (a # at a line's start, out of a
// here-document), INI (a # or ; at a line's start) and .env (a # at a line's start or after a blank,
// out of a quoted value); Java (text blocks; a \u escape that javac reads as a line break, a quote or a
// comment's mark leaves the file unknown), Kotlin, Scala and Swift (their templates and raw strings,
// nested block comments), C# (verbatim, interpolated, raw), R (raw strings) and Ruby (#{...}, %
// literals, here-documents, =begin, a regex where an expression starts). A quote that one dialect
// closes and another escapes (SQL's, .env's '\''), or a Ruby / or % that is a literal or an operator
// as a name is a method or a variable, leaves the file's comments unknown. For a change that edits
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
// that does not parse, or whose strings do not close, or with a comment that a reader of its language
// rejects (a NUL, a control character, a bidi control, a byte that is no UTF-8: rejects), so a change
// that makes the file unreadable counts.

import { createRequire } from 'node:module';

/** [start, end) offsets, UTF-16 as JS strings index */
export type CommentSpan = [number, number];

interface Scan {
  /** a line comment's opening (or its openings: INI's # and ;) */
  line?: string | string[];
  /** where a line comment can open (YAML, shell: where a word starts); anywhere when absent */
  lineAt?: (s: string, i: number) => boolean;
  /**
   * where a line comment from i ends, as the language's reader ends its line (C's and make's go on over a line that ends
   * with a backslash): -1 for the text's end; undefined where it is not known (readers differ on a line break in it, or
   * reject it); its \n when absent
   */
  lineEnd?: (s: string, i: number) => number | undefined;
  /** a block comment's open and close */
  block?: [string, string];
  /** where a block comment can open (C#: not on a directive's line); anywhere when absent */
  blockAt?: (s: string, i: number) => boolean;
  /** where a block comment from i ends, as the language's reader ends it (HTML's): the index after it; undefined where it does not close; its first close's when absent */
  blockEnd?: (s: string, i: number) => number | undefined;
  /** block comments nest (Rust, OCaml) */
  nested?: boolean;
  /** a string, a char literal or a raw text opening at i: the index after it; i: none opens there; undefined: it does not close */
  string: (s: string, i: number) => number | undefined;
  /** strings are read inside block comments too (OCaml: a "*)" in one does not close it) */
  stringsInComments?: boolean;
  /** a comment that a tool reads: code */
  kept?: (text: string, s: string, start: number) => boolean;
  /**
   * a comment that a reader of the language rejects (§122): the file's comments are not known, so a change that makes it
   * unreadable counts (a U+FFFD there may be a byte that is no UTF-8, which the file's text has one for)
   */
  rejects?: (text: string, s: string, start: number) => boolean;
  /** the file has no comments here (every change counts) */
  opaque?: (s: string) => boolean;
  /** spans of the file where comments are code (Go's examples) */
  code?: (s: string) => CommentSpan[];
  /** the spans in its comments (cs: all of them) that are code, by comment, and spans of the text whose blanks are code (C's doc comments, §124, §125) */
  pieces?: (s: string, cs: CommentSpan[]) => { by: Map<number, CommentSpan[]>; keep: CommentSpan[] };
  /** the blanks between its tokens are no code but where two tokens would meet (Squeeze), as its tokens meet */
  squeeze?: Tokens;
  /** a text's scan begins: string's state back to its start (YAML's flow depth) */
  start?: () => void;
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
    // {id|...|id}, an extension's too: {%ext|...|}, {%%ext id|...|id}
    const m = /\{(?:%%?[A-Za-z_][\w']*(?:\.[A-Za-z_][\w']*)*(?:[ \t\f]+(?=[a-z_]*\|))?)?([a-z_]*)\|/y;
    m.lastIndex = i;
    const r = m.exec(s);
    if (r) return quoted(s, i, r[0].length, `|${r[1]}}`, { esc: false, multiline: true });
    return i;
  }
  // a prime of a name (x'), not a char
  if (c === "'") return isIdent(s[i - 1]) ? i : charLit(s, i);
  return i;
}

/** CSS: "..." and '...' (a newline ends one left open, as CSS reads it), url( ) unquoted (a // or /* in it is no comment) */
function cssString(s: string, i: number): number | undefined {
  const c = s[i];
  if (c === '"' || c === "'") {
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === c) return j + 1;
      else if (s[j] === '\n') return j;
    }
    return undefined;
  }
  if ((c === 'u' || c === 'U') && /^url\(/i.test(s.slice(i, i + 4)) && !/[\w-]/.test(s[i - 1] ?? '')) {
    let j = i + 4;
    while (/\s/.test(s[j] ?? '')) j++;
    if (s[j] === '"' || s[j] === "'") return i;
    const e = s.indexOf(')', j);
    return e < 0 ? undefined : e + 1;
  }
  return i;
}

const RAW_TEXT = /^<(script|style|textarea|title)\b/i;
/** HTML, XML: a tag to its > (its attributes' quotes read), an element of raw text (a script, a style) to its closing tag, CDATA */
function htmlString(s: string, i: number): number | undefined {
  if (s[i] !== '<') return i;
  if (s.startsWith('<![CDATA[', i)) {
    const e = s.indexOf(']]>', i);
    return e < 0 ? undefined : e + 3;
  }
  if (!/[A-Za-z!?/]/.test(s[i + 1] ?? '')) return i;
  // in a tag, a quote opens a value after its = (one in a value without quotes, <a title=it's>, is
  // the value's); in <!DOCTYPE ...> and <?...?>, anywhere
  const decl = s[i + 1] === '!' || s[i + 1] === '?';
  let j = i + 1;
  let eq = false;
  for (; j < s.length && s[j] !== '>'; j++) {
    const c = s[j];
    if ((c === '"' || c === "'") && (decl || eq)) {
      const e = s.indexOf(c, j + 1);
      if (e < 0) return undefined;
      j = e;
      eq = false;
    } else if (c === '=') eq = true;
    else if (!/\s/.test(c)) eq = false;
  }
  if (j >= s.length) return undefined;
  const raw = RAW_TEXT.exec(s.slice(i, i + 12));
  if (!raw) return j + 1;
  const close = new RegExp(`</${raw[1]}\\s*>`, 'ig');
  close.lastIndex = j + 1;
  const m = close.exec(s);
  return m ? m.index + m[0].length : undefined;
}

/** the start of s's line that i is on, and its indent */
function lineOf(s: string, i: number): { start: number; indent: number } {
  const start = s.lastIndexOf('\n', i - 1) + 1;
  let k = start;
  while (s[k] === ' ') k++;
  return { start, indent: k - start };
}

/**
 * YAML: a quoted scalar where a scalar starts (a line's start, after [ { , or : - ? and a blank, right
 * after the : of a JSON-like key, or after a tag or an anchor; not the ' of it's, nor of -'a'), to its
 * close ('' in a single-quoted one, \ in a double-quoted one, over lines); a block scalar (| or >, with
 * its indicators, as a node's value) with its lines, those more indented than its own line and the
 * blank ones
 */
/** how deep in flow collections ([...], {...}) a YAML text's scan is, at the code it has come to */
let yamlFlow = 0;

function yamlString(s: string, i: number): number | undefined {
  const c = s[i];
  if (c === ']' || c === '}') {
    if (yamlFlow > 0) yamlFlow--;
    return i;
  }
  if (c !== '"' && c !== "'" && c !== '|' && c !== '>' && c !== '[' && c !== '{') return i;
  const { start } = lineOf(s, i);
  let k = i - 1;
  while (k >= start && (s[k] === ' ' || s[k] === '\t')) k--;
  const before = k < start ? '' : s[k];
  // the token before (a tag, an anchor) when the scalar follows one
  let w = k;
  while (w >= start && !/\s/.test(s[w])) w--;
  const token = s.slice(w + 1, k + 1);
  const spaced = k < i - 1;
  // - ? : are indicators before a blank (-'a' is a plain scalar); a scalar right after : is the value of a
  // JSON-like key ("a":'b', in a flow collection; a block scalar wants the blank all the same, below)
  const node = before === '' || ((before === '-' || before === '?' || before === ':') && spaced) || (spaced && /^[!&]/.test(token)) || (spaced && token === '---');
  // a [ or { that starts a node opens a flow collection (in one, every one does; in a plain scalar, none)
  if (c === '[' || c === '{') {
    if (node || yamlFlow > 0) yamlFlow++;
    return i;
  }
  // a JSON-like key's value without a blank after its : is a flow collection's; in a block one, an error
  const adjacent = before === ':' && !spaced && /["'\]}]/.test(s[k - 1] ?? '');
  if (adjacent && !yamlFlow) return undefined;
  // (after a [ { or , out of one, a quote is in a plain scalar: `k: a, "b # c"` has a comment)
  if (!node && !adjacent && !(yamlFlow && '[{,'.includes(before))) return i;
  if (c === '"') return quoted(s, i, 1, '"', { esc: true, multiline: true });
  if (c === "'") {
    for (let j = i + 1; j < s.length; j++) if (s[j] === "'") {
      if (s[j + 1] === "'") j++;
      else return j + 1;
    }
    return undefined;
  }
  // | or >: its indicators, then (a comment and) the line's end
  const m = /[|>][-+1-9]*([ \t]*)(#[^\n]*)?(?=\n|$)/y;
  m.lastIndex = i;
  const r = m.exec(s);
  if (!r || !(spaced || before === '')) return i;
  // a comment after the indicators (after a space) is a comment, not the scalar's
  if (r[2] && r[1]) {
    const at = r.index + r[0].length - r[2].length;
    if (yamlLineEnd(s, at) === undefined) return undefined;
    inner.push([at, r.index + r[0].length]);
  }
  const { indent } = lineOf(s, i);
  let e = s.indexOf('\n', i);
  if (e < 0) return s.length;
  // its lines: blank, or more indented than the line it is on
  for (;;) {
    const next = s.indexOf('\n', e + 1);
    const line = s.slice(e + 1, next < 0 ? s.length : next);
    const lead = line.length - line.trimStart().length;
    if (line.trim() && !(lead > indent && /^ +$/.test(line.slice(0, lead)))) return e;
    if (next < 0) return s.length;
    e = next;
  }
}

/** TOML: basic and literal strings, on a line or (tripled) over lines */
function tomlString(s: string, i: number): number | undefined {
  if (s.startsWith('"""', i)) return quoted(s, i, 3, '"""', { esc: true, multiline: true });
  if (s.startsWith("'''", i)) return quoted(s, i, 3, "'''", { esc: false, multiline: true });
  if (s[i] === '"') return quoted(s, i, 1, '"', { esc: true, multiline: false });
  if (s[i] === "'") return quoted(s, i, 1, "'", { esc: false, multiline: false });
  return i;
}

/** shell: '...', "..." and backquotes (a backslash escapes), $'...', a backslash's char, a here-document with its lines (from <<; a comment after it on its line is one) */
function shString(s: string, i: number): number | undefined {
  const c = s[i];
  if (c === '\\') return i + 2;
  if (c === "'") {
    const e = s.indexOf("'", i + 1);
    return e < 0 ? undefined : e + 1;
  }
  if (c === '$' && s[i + 1] === "'") return quoted(s, i, 2, "'", { esc: true, multiline: true });
  if (c === '"') return quoted(s, i, 1, c, { esc: true, multiline: true, interp: shInQuotes });
  if (c === '`') return quoted(s, i, 1, c, { esc: true, multiline: true });
  return hereDoc(s, i, shComment);
}
const shComment = (s: string, j: number) => s[j] === '#' && wordStart(';&|()')(s, j);

const HERE = /(?<!<)<<(?!<)(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+))/g;

/**
 * the comment on a here-document's line after its first <<WORD (a string there, its other <<WORDs
 * skipped) into inner; false where a string there runs past the line (not known)
 */
function restOfLine(s: string, from: number, e: number, skip: CommentSpan[], comment: (s: string, j: number) => boolean, str: (s: string, i: number) => number | undefined): boolean {
  for (let j = from; j < e; ) {
    const t = skip.find(([a]) => a === j);
    if (t) {
      j = t[1];
      continue;
    }
    if (comment(s, j)) {
      inner.push([j, e]);
      return true;
    }
    const k = str(s, j);
    if (k === undefined || k > e) return false;
    j = k > j ? k : j + 1;
  }
  return true;
}

/**
 * a here-document from its << (shell's, a Dockerfile's): the rest of its line (its comment, where the
 * language has one there, into inner) and the lines of its body; with more than one on the line
 * (cat <<A <<B), the bodies in turn, each to its word's line
 */
function hereDoc(s: string, i: number, comment?: (s: string, j: number) => boolean): number | undefined {
  if (s[i] !== '<' || s[i + 1] !== '<' || s[i + 2] === '<' || s[i - 1] === '<') return i;
  HERE.lastIndex = i;
  const r = HERE.exec(s);
  if (!r || r.index !== i) return i;
  let e = s.indexOf('\n', i);
  if (e < 0) return undefined;
  // (a << the line has after it that is none, in a string or a comment, takes more lines as strings: the safe side)
  const found = [r];
  for (let x = HERE.exec(s); x && x.index < e; x = HERE.exec(s)) found.push(x);
  if (comment && !restOfLine(s, i + r[0].length, e, found.slice(1).map((x) => [x.index, x.index + x[0].length]), comment, shString)) return undefined;
  for (const { tabs, word } of found.map((x) => ({ tabs: !!x[1], word: x[2] ?? x[3] ?? x[4] }))) {
    for (;;) {
      const next = s.indexOf('\n', e + 1);
      const line = s.slice(e + 1, next < 0 ? s.length : next);
      if ((tabs ? line.replace(/^\t+/, '') : line) === word) {
        e = next < 0 ? s.length : next;
        break;
      }
      if (next < 0) return undefined;
      e = next;
    }
  }
  return e;
}

/** in a "..." string: a $(...), ${...} or `...`, whose quotes are their own ("$(echo "a # b")"), to its end; else j */
function shInQuotes(s: string, j: number): number | undefined {
  if (s[j] === '`') {
    for (let k = j + 1; k < s.length; ) {
      if (s[k] === '\\') k += 2;
      else if (s[k] === '`') return k + 1;
      else {
        const e = s[k] === '"' || s[k] === "'" ? shString(s, k) : k;
        if (e === undefined) return undefined;
        k = e > k ? e : k + 1;
      }
    }
    return undefined;
  }
  if (s[j] !== '$' || (s[j + 1] !== '(' && s[j + 1] !== '{')) return j;
  const [open, close] = s[j + 1] === '(' ? ['(', ')'] : ['{', '}'];
  let depth = 0;
  let cases = 0;
  let k = j + 2;
  while (k < s.length) {
    const c = s[k];
    // a case's patterns end with a ) that does not close the $( (case $x in a) ...;; esac)
    if (open === '(' && commandAt(s, k, j + 2)) {
      const w = CASE.exec(s.slice(k, k + 200));
      if (w?.[1]) {
        cases++;
        k += w[0].length;
        continue;
      }
      if (w?.[2] && cases) {
        cases--;
        k += 4;
        continue;
      }
    }
    if (c === close && !depth) {
      if (!cases) return k + 1;
      k++;
      continue;
    }
    if (c === open || c === close) {
      depth += c === open ? 1 : -1;
      k++;
      continue;
    }
    // a comment in a command's text runs to the line's end (not in ${...}: ${x#y})
    if (c === '#' && open === '(' && wordStart(';&|()')(s, k)) {
      const e = s.indexOf('\n', k);
      if (e < 0) return undefined;
      inner.push([k, e]);
      k = e;
      continue;
    }
    const e = shString(s, k);
    if (e === undefined) return undefined;
    k = e > k ? e : k + 1;
  }
  return undefined;
}

/** case WORD in, or esac, as a command's first word */
const CASE = /^(?:(case[ \t]+[^\s;&|()]+[ \t\n]+in)(?=[\s;])|(esac)(?=[\s;&|)]|$))/;
/** whether k is where a command starts in a $(...) from `from`: after ( ; & | a newline, or a keyword, and spaces */
function commandAt(s: string, k: number, from: number): boolean {
  if (k > from && !/\s|[;&|(]/.test(s[k - 1])) return false;
  let b = k - 1;
  while (b >= from && (s[b] === ' ' || s[b] === '\t')) b--;
  if (b < from || /[;&|(\n]/.test(s[b])) return true;
  const word = /(?:^|[\s;&|(])(then|do|else|elif|if|while|until|!|\{)$/.exec(s.slice(Math.max(from, b - 6), b + 1));
  return !!word;
}

/** a parenthesized expression inside a string (Swift's \(x)) from j, after its opening paren: the index after its closing one */
function parenExpression(s: string, j: number, str: (s: string, i: number) => number | undefined): number | undefined {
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
      if (depth === 0) return c === ')' ? j + 1 : undefined;
      depth--;
    }
    j++;
  }
  return undefined;
}

/** Java: text blocks ("""), "...", 'x' (a backslash escapes) */
function javaString(s: string, i: number): number | undefined {
  if (s.startsWith('"""', i)) return quoted(s, i, 3, '"""', { esc: true, multiline: true });
  if (s[i] === '"') return quoted(s, i, 1, '"', { esc: true, multiline: false });
  if (s[i] === "'") return quoted(s, i, 1, "'", { esc: true, multiline: false });
  return i;
}

/** Kotlin: raw """...""" and "..." with ${...} templates (a template's strings its own), 'x', a `name` (a test's: `adds (two) items`) */
function ktString(s: string, i: number): number | undefined {
  const interp = (t: string, j: number) => (t[j] === '$' && t[j + 1] === '{' ? expression(t, j + 2, ktString) : j);
  if (s.startsWith('"""', i)) return quoted(s, i, 3, '"""', { esc: false, multiline: true, interp });
  if (s[i] === '"') return quoted(s, i, 1, '"', { esc: true, multiline: false, interp });
  if (s[i] === "'") return quoted(s, i, 1, "'", { esc: true, multiline: false });
  if (s[i] === '`') return quoted(s, i, 1, '`', { esc: false, multiline: false });
  return i;
}

/** Scala: """...""", "...", an interpolator's (s"...", f"""...""", with ${...}; $$ a $), 'x' (not a symbol's 'name) */
function scalaString(s: string, i: number): number | undefined {
  const c = s[i];
  if (c === "'") return charLit(s, i);
  if (c !== '"') return i;
  const interpolated = isIdent(s[i - 1]);
  const interp = interpolated ? (t: string, j: number) => (t[j] === '$' ? (t[j + 1] === '{' ? expression(t, j + 2, scalaString) : j + 2) : j) : undefined;
  if (s.startsWith('"""', i)) {
    // a raw string closes at its last quote of a run ("""\" ends one with a quote)
    const e = quoted(s, i, 3, '"""', { esc: false, multiline: true, interp });
    if (e === undefined) return undefined;
    let k = e;
    while (s[k] === '"') k++;
    return k;
  }
  return quoted(s, i, 1, '"', { esc: true, multiline: false, interp });
}

/** Swift: "..." and """...""" with \(...), raw #"..."# (its # count; \#(...)) */
function swiftString(s: string, i: number): number | undefined {
  const m = /(#*)("""|")/y;
  m.lastIndex = i;
  const r = m.exec(s);
  if (!r || (r[1] && isIdent(s[i - 1]))) return i;
  const hashes = r[1];
  const esc = `\\${hashes}`;
  const close = `${r[2]}${hashes}`;
  const multi = r[2].length === 3;
  for (let j = i + r[0].length; j < s.length; j++) {
    if (s.startsWith(close, j)) return j + close.length;
    if (s.startsWith(esc, j)) {
      j += esc.length;
      if (s[j] === '(') {
        const k = parenExpression(s, j + 1, swiftString);
        if (k === undefined) return undefined;
        j = k - 1;
      }
      continue;
    }
    if (s[j] === '\n' && !multi) return undefined;
  }
  return undefined;
}

/** C#: "...", @"..." (verbatim, "" a quote), $"..." with {...} ({{ a brace), raw """...""" (as many quotes; $$"""...""" holes open with as many braces), 'x' */
function csString(s: string, i: number): number | undefined {
  const m = /(\$+@?|@\$+|@)?("{3,}|")/y;
  m.lastIndex = i;
  const r = m.exec(s);
  if (!r) return s[i] === "'" ? quoted(s, i, 1, "'", { esc: true, multiline: false }) : i;
  if (r[1] && isIdent(s[i - 1])) return i;
  const pre = r[1] ?? '';
  const q = r[2];
  const from = i + r[0].length;
  if (q.length >= 3) {
    // raw: to as many quotes again; with n $, a run of n or more braces opens a hole (its last n), fewer are text
    const n = pre.length - (pre.includes('@') ? 1 : 0);
    let j = from;
    while (j < s.length) {
      if (s.startsWith(q, j)) {
        let k = j + q.length;
        while (s[k] === '"') k++;
        return k;
      }
      if (n && s[j] === '{') {
        let k = j;
        while (s[k] === '{') k++;
        if (k - j >= n) {
          const e = expression(s, k, csString);
          if (e === undefined) return undefined;
          j = e;
        } else j = k;
        continue;
      }
      j++;
    }
    return undefined;
  }
  const verbatim = pre.includes('@');
  const interp = pre.includes('$') ? (t: string, j: number) => (t[j] === '{' ? (t[j + 1] === '{' ? j + 2 : expression(t, j + 1, csString)) : j) : undefined;
  if (!verbatim) return quoted(s, i, r[0].length, '"', { esc: true, multiline: false, interp });
  for (let j = from; j < s.length; j++) {
    if (s[j] === '"') {
      if (s[j + 1] !== '"') return j + 1;
      j++;
    } else if (interp) {
      const k = interp(s, j);
      if (k === undefined) return undefined;
      if (k > j) j = k - 1;
    }
  }
  return undefined;
}

/**
 * R: "..." and '...' (over lines; a backslash escapes), `names`, raw r"(...)" (R'[...]', r"-{...}-"),
 * and an operator %...% (to the next % on its line; a # in it is no comment, a blank in it is code;
 * with no % after it on its line, not known, as an unclosed string: R's parser takes none)
 */
function rString(s: string, i: number): number | undefined {
  const c = s[i];
  if (c === '%') {
    const e = s.indexOf('%', i + 1);
    const nl = s.indexOf('\n', i + 1);
    return e < 0 || (nl >= 0 && nl < e) ? undefined : e + 1;
  }
  if ((c === 'r' || c === 'R') && !isIdent(s[i - 1])) {
    const m = /[rR](["'])(-*)([([{])/y;
    m.lastIndex = i;
    const r = m.exec(s);
    if (r) {
      const e = s.indexOf(`${{ '(': ')', '[': ']', '{': '}' }[r[3]]}${r[2]}${r[1]}`, m.lastIndex);
      return e < 0 ? undefined : e + r[2].length + 2;
    }
  }
  if (c === '"' || c === "'" || c === '`') return quoted(s, i, 1, c, { esc: true, multiline: true });
  return i;
}

const RUBY_PAIR: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>' };
/** keywords after which a / or % opens a literal, not a division or a remainder */
const RUBY_KEYWORD = /(?:^|[^\w$@])(?:if|unless|while|until|when|and|or|not|return|then|do|else|elsif|case|in|yield|puts|print|p|raise)$/;

/**
 * Ruby: "..." and `...` with #{...}, '...', %q() %Q[] %w{} %i<> %r|| %x() %() (a pair nests),
 * /.../ where an expression starts, ?x and ?\ with its escape, here-documents (<<~ID, <<-ID, <<ID,
 * quoted; a comment after them on their line is one), =begin...=end and __END__'s data. undefined where
 * a / is division or a literal as the parser decides by what a name is (a /b), or a here-document or a
 * literal does not close.
 */
function rubyString(s: string, i: number): number | undefined {
  const c = s[i];
  const lineStart = i === 0 || s[i - 1] === '\n';
  if (lineStart && s.startsWith('=begin', i) && /^=begin(?:\s|$)/.test(s.slice(i, i + 7))) {
    const e = /^=end(?:\s|$)/m.exec(s.slice(i + 6));
    if (!e) return undefined;
    let k = s.indexOf('\n', i + 6 + e.index);
    if (k < 0) k = s.length;
    // a comment: the outer scan takes the span out of the strings
    inner.push([i, k]);
    return k;
  }
  if (lineStart && /^__END__\r?$/.test(s.slice(i, s.indexOf('\n', i) < 0 ? s.length : s.indexOf('\n', i)))) return s.length;
  const interp = (t: string, j: number) => (t[j] === '#' && t[j + 1] === '{' ? expression(t, j + 2, rubyString) : j);
  if (c === '"' || c === '`') return quoted(s, i, 1, c, { esc: true, multiline: true, interp });
  if (c === "'") return quoted(s, i, 1, c, { esc: true, multiline: true });
  // $' $" $` (globals), ?x (a char)
  if (c === '$' && /['"`]/.test(s[i + 1] ?? '')) return i + 2;
  if (c !== '?' && c !== '<' && c !== '%' && c !== '/') return i;
  // what comes before: a value (a name, a number, a closing bracket) or not, and whether a blank is between
  let b = i - 1;
  while (b >= 0 && (s[b] === ' ' || s[b] === '\t')) b--;
  const spaced = b < i - 1;
  const before = s.slice(Math.max(0, b - 15), b + 1);
  const value = b >= 0 && /[\w)\]}]/.test(s[b]) && !RUBY_KEYWORD.test(before) && !(s[b] === '?' || s[b] === '!');
  if (c === '?' && !value && /[^\s\\]/.test(s[i + 1] ?? '') && !/\w/.test(s[i + 2] ?? '')) return i + 2;
  // ?\ and its escape, as Ruby takes them: \C-x, \M-x, \cx (a meta and a control once each: \M-\C-x;
  // x an ASCII character that is no control but a blank's, or an escape but \u), \u{...} (one code
  // point, or none), \uXXXX (no surrogate), \xH or \xHH, \NNN, or one character but C M c u x (a line
  // break too); another (\C at the end, \u without its digits, \M-é), or one the text ends in, is an error
  if (c === '?' && !value && s[i + 1] === '\\') {
    const m = /\?\\(?:(?:M-(?:\\(?:C-|c))?|(?:C-|c)(?:\\M-)?)(?:\\(?:x[0-9a-fA-F]{1,2}|[0-7]{1,3}|[^CMcux\x80-\uffff])|[\t\n\v\f\r\x20-\x5b\x5d-\x7e])|u\{[ \t]*(?:([0-9a-fA-F]{1,6})[ \t]*)?\}|u([0-9a-fA-F]{4})|x[0-9a-fA-F]{1,2}|[0-7]{1,3}|[^CMcux])/y;
    m.lastIndex = i;
    const r = m.exec(s);
    const cp = parseInt(r?.[1] ?? r?.[2] ?? '0', 16);
    return r && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? m.lastIndex : undefined;
  }
  if (c === '<' && s[i + 1] === '<') {
    const m = /<<([~-]?)(?:(['"`])([^'"`\n]+)\2|([A-Za-z_]\w*))/y;
    m.lastIndex = i;
    const r = m.exec(s);
    if (!r || (value && !(spaced && s[i + 2] !== ' ' && (r[1] || /^[A-Z_]+$/.test(r[4] ?? r[3]))))) return i;
    // its line's other here-documents, their bodies in turn
    let e = s.indexOf('\n', i);
    if (e < 0) return undefined;
    const rest = [...s.slice(m.lastIndex, e).matchAll(/<<([~-]?)(?:(['"`])([^'"`\n]+)\2|([A-Z_]\w*))/g)];
    const skip = rest.map((x): CommentSpan => [m.lastIndex + x.index, m.lastIndex + x.index + x[0].length]);
    if (!restOfLine(s, m.lastIndex, e, skip, (t, j) => t[j] === '#', rubyString)) return undefined;
    const all = [r, ...rest];
    for (const x of all) {
      const word = x[3] ?? x[4];
      for (;;) {
        const next = s.indexOf('\n', e + 1);
        const line = s.slice(e + 1, next < 0 ? s.length : next).replace(/\r$/, '');
        if ((x[1] ? line.trim() : line) === word) {
          e = next < 0 ? s.length : next;
          break;
        }
        if (next < 0) return undefined;
        e = next;
      }
    }
    return e;
  }
  if (c === '%') {
    const m = /%([qQwWiIsrx]?)([^\w\s=])/y;
    m.lastIndex = i;
    const r = m.exec(s);
    // a remainder after a value (x % y, x%(y)); after a value and a blank but none after it, not known
    if (!r || (value && (!spaced || s[i + 1] === ' '))) return i;
    if (value && !r[1] && !'([{<'.includes(r[2])) return undefined;
    // x %(y): a remainder or a call's literal argument, as x is a variable or a method; known where both read alike
    const either = value && !r[1];
    const open = r[2];
    const close = RUBY_PAIR[open] ?? open;
    const withInterp = !/[qwis]/.test(r[1]);
    let depth = 0;
    for (let j = m.lastIndex; j < s.length; j++) {
      const d = s[j];
      if (d === '\\') j++;
      else if (withInterp && d === '#' && s[j + 1] === '{') {
        const k = expression(s, j + 2, rubyString);
        if (k === undefined) return undefined;
        j = k - 1;
      } else if (d === close && open !== close && depth > 0) depth--;
      else if (d === close) return either && /[#'"`/?%<\n\\]/.test(s.slice(m.lastIndex, j)) ? undefined : j + 1;
      else if (d === open && open !== close) depth++;
    }
    return undefined;
  }
  if (c === '/') {
    if (value && (!spaced || s[i + 1] === ' ' || s[i + 1] === '=')) return i;
    // a name, a blank and /x: a call's argument or a division, as the name is a method or a variable
    if (value) return undefined;
    return quoted(s, i, 1, '/', { esc: true, multiline: true, interp });
  }
  return i;
}

/** whether only blanks come before i on its line */
/** whether the line a /* at i is on starts with a # (after blanks): a directive's (C#); the / at i is no blank */
function directiveLine(s: string, i: number): boolean {
  let k = i;
  while (k > 0 && !CS_EOL.includes(s[k - 1])) k--;
  while (/\s/.test(s[k])) k++;
  return s[k] === '#';
}
/** where a line ends to Roslyn: \r too (a CRLF's, a CR's), U+0085, U+2028, U+2029 */
const CS_EOL = '\n\r\u0085\u2028\u2029';
/** where a C# line comment from i ends: where Roslyn's line does (CS_EOL) */
const csLineEnd = endAt(/[\n\u0085\u2028\u2029]|\r(?!\n)/g);

/** where a line comment from i ends: at the first of breaks (a /g pattern), -1 if none; a CRLF's \r stays in it, as its \n's line's end */
function endAt(breaks: RegExp): (s: string, i: number) => number {
  return (s, i) => {
    breaks.lastIndex = i;
    return breaks.exec(s)?.index ?? -1;
  };
}
/** a \n, or a \r no \n follows: a line's end to CPython, javac, kotlinc, scalac, swiftc, clang and gcc, less (§121) */
const CR = /\n|\r(?!\n)/g;
/**
 * where a line comment from i ends where its readers differ on these breaks, or reject them (§121): at its \n, or
 * undefined (not known) where one of them comes first
 */
function unknownAt(breaks: RegExp): (s: string, i: number) => number | undefined {
  return (s, i) => {
    const e = s.indexOf('\n', i);
    breaks.lastIndex = i;
    const b = breaks.exec(s);
    return b && (e < 0 || b.index < e) ? undefined : e;
  };
}
/** YAML: libyaml, go-yaml and PyYAML end a comment's line at a \r, U+0085, U+2028 and U+2029, js-yaml at a \r, the yaml package at none */
const yamlLineEnd = unknownAt(/[\u0085\u2028\u2029]|\r(?!\n)/g);
/** a \r no \n follows: PostgreSQL ends a -- comment there, SQLite not; configparser's read() an INI line, git not; TOML rejects one */
const loneCr = unknownAt(/\r(?!\n)/g);
/** .env: python-dotenv ends a line at a \r, dotenv at a \r, U+2028 and U+2029, godotenv and util.parseEnv at none; moonc rejects all three */
const crOrSeparators = unknownAt(/[\u2028\u2029]|\r(?!\n)/g);

/** a comment that holds one of these, which a reader of its language rejects (§122); U+FFFD: a byte that is no UTF-8 */
const holds = (re: RegExp) => (t: string) => re.test(t);
// Rust's doc comments: ///, //!, /** and /*! (not ////, /*** nor an empty /**/)
const RS_DOC = /^\/(?:\/(?:\/(?!\/)|!)|\*(?:\*(?![*/])|!))/;
/** rustc rejects a byte that is no UTF-8, a bidi control (a lint that denies by default: a crate may allow it), and a \r no \n follows in a doc comment */
const rsRejects = (t: string, s: string, at: number) => /[\u202A-\u202E\u2066-\u2069\uFFFD]/.test(t) || (RS_DOC.test(t) && /\r(?!\n)/.test(t + (s[at + t.length] ?? '')));
/** XML (xmllint, expat): a character it is not made of (a control but a tab or a break, U+FFFE, U+FFFF), a -- in a comment, a - before its --> */
// oxlint-disable-next-line no-control-regex
const xmlRejects = (t: string) => /[\0-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF\uFFFD]/.test(t) || /--|-$/.test(t.slice(4, -3));
const HTML_COMMENT = /<!--(?:-?>|[\s\S]*?--!?>)/y;
/** HTML: where a comment from i ends, as a browser ends it: at --> or --!>, an empty one at <!--> or <!---> (XML's goes on to a -->) */
function htmlCommentEnd(s: string, i: number): number | undefined {
  HTML_COMMENT.lastIndex = i;
  const m = HTML_COMMENT.exec(s);
  return m ? i + m[0].length : undefined;
}
const htmlKept = (t: string) => /^<!--(?:\[|#|\?|\s*\/?ko\b)/.test(t);

function atLineStart(s: string, i: number): boolean {
  for (let k = i - 1; k >= 0 && s[k] !== '\n'; k--) if (s[k] !== ' ' && s[k] !== '\t' && s[k] !== '\r') return false;
  return true;
}

/** the number of backslashes just before i */
function backslashes(s: string, i: number): number {
  let n = 0;
  while (s[i - 1 - n] === '\\') n++;
  return n;
}

/** the end of the line from i, over the lines that end as continued does (a backslash before the line break) */
const continuedEnd = (continued: (s: string, e: number) => boolean, breaks = /\n/g) => (s: string, i: number): number => {
  const next = endAt(breaks);
  let e = next(s, i);
  // a CRLF's break is at its \r
  while (e >= 0 && continued(s, s[e] === '\n' && s[e - 1] === '\r' ? e - 1 : e)) e = next(s, e + 1);
  return e < 0 ? s.length : e;
};

/** a C or C++ line goes on over its break where a backslash ends it, blanks after it too: gcc and clang splice both (§123) */
function cContinued(s: string, e: number): boolean {
  while (' \t\f\v'.includes(s[e - 1])) e--;
  return s[e - 1] === '\\';
}
/**
 * C and C++ (§123): where gcc and clang read a comment's marks or a string's end apart, or by the language mode: a ??/ or
 * ??' (a trigraph, a backslash and a ^ to ISO C and C++14, none to GNU C and C++17), a NUL between a backslash and a line
 * break (gcc splices the lines, clang not), a / or a * spliced to the / or * of a comment's open or close
 */
const C_APART = /\?\?[/']|\\[ \t\f\v\0]*\0[ \t\f\v\0]*[\r\n]|\/(?:\\[ \t\f\v]*(?:\r\n?|\n))+[/*]|\*(?:\\[ \t\f\v]*(?:\r\n?|\n))+\//;
/**
 * a C or C++ comment that gcc or clang warns about, an error under -Werror (§123): a bidi control or mark (gcc's
 * -Wbidi-chars: an unpaired one by default, any of them with =any), a U+FFFD (a byte that is no UTF-8: clang's
 * -Winvalid-utf8, in -Wpedantic), a /* in a block comment (-Wcomment: clang's by default, gcc's in -Wall), a line comment
 * over a backslash's break (gcc's -Wcomment in -Wall; clang's -Wbackslash-newline-escape where blanks come between)
 */
function cWarned(t: string): boolean {
  return /[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFFFD]/.test(t) || (t[1] === '*' ? t.slice(2, -2).includes('/*') : /\\[ \t\f\v]*[\r\n]/.test(t));
}

/**
 * clang's -Wdocumentation (§124), a warning that is an error under -Werror: clang reads a doc comment (///, //!, /**, /*!,
 * a < after them for a trailing one) that a declaration takes, with its commands (\ or @ and a name), their arguments,
 * its HTML tags and its paragraphs, as clang 18's comment lexer and parser do (CommentLexer.cpp, CommentParser.cpp).
 * DOC_CMDS: its commands, by kind: i inline (n its arguments), b block (n its arguments; empty: its paragraph may be
 * empty), p \param, t \tparam, v a verbatim block's open (end its close), e a verbatim block's close, l a verbatim line
 */
interface DocCmd {
  k: string;
  n?: number;
  end?: string;
  empty?: boolean;
}
const DOC_CMDS = new Map<string, DocCmd>();
{
  const add = (k: string, names: string, x: Partial<DocCmd> = {}) => {
    for (const n of names.split(' ')) DOC_CMDS.set(n, { k, ...x });
  };
  add('i', 'b c p a e em emoji anchor ref refitem cite copybrief copydetails copydoc extends implements memberof', { n: 1 });
  add('i', 'n callgraph hidecallgraph callergraph hidecallergraph showinitializer hideinitializer showrefby hiderefby showrefs hiderefs private protected public pure static nosubgrouping privatesection protectedsection publicsection');
  add('b', 'brief short details returns return result throws throw exception headerfile arg attention author authors bug copyright date invariant li note par post pre remark remarks sa see since test todo version warning abstract classdesign coclass dependency discussion helper helperclass helps instancesize ownership performance security seealso superclass');
  add('b', 'retval', { n: 1 });
  add('b', 'xrefitem', { n: 3 });
  add('b', 'deprecated', { empty: true });
  add('p', 'param');
  add('t', 'tparam templatefield');
  const vs = 'code endcode verbatim endverbatim docbookonly enddocbookonly htmlonly endhtmlonly latexonly endlatexonly xmlonly endxmlonly manonly endmanonly rtfonly endrtfonly dot enddot msc endmsc startuml enduml internal endinternal parblock endparblock secreflist endsecreflist f$ f$ f( f) f[ f] f{ f} textblock /textblock link /link'.split(' ');
  // (f$ closes itself: its v, set after its e, stays)
  for (let k = 0; k < vs.length; k += 2) {
    add('e', vs[k + 1]);
    add('v', vs[k], { end: vs[k + 1] });
  }
  add('l', 'defgroup ingroup addtogroup weakgroup name dir file section subsection subsubsection paragraph tableofcontents page mainpage subpage relates related relatesalso relatedalso addindex docbookinclude dontinclude example htmlinclude include maninclude latexinclude rtfinclude snippet verbinclude xmlinclude image dotfile mscfile diafile line skip skipline until noop if ifnot else elseif endif cond endcond concept def fn idlexcept namespace overload property typedef var class interface protocol struct union category template function functiongroup method methodgroup callback const constant enum');
}
/** the HTML tags clang reads in a doc comment (CommentHTMLTags.td) */
const DOC_TAGS = new Set('em strong tt i b big small strike s u font a hr div span h1 h2 h3 h4 h5 h6 code blockquote sub sup img p br pre ins del ul ol li dl dt dd table caption thead tfoot tbody colgroup col tr th td'.split(' '));
/**
 * an unknown command's name clang corrects: to the one command one edit from it, when one only is (clang corrects no
 * name of one letter: each is one edit from b, c and more)
 */
function docTypo(name: string): DocCmd | undefined {
  let found: DocCmd | undefined;
  let n = 0;
  for (const [m, c] of DOC_CMDS) if (oneEdit(name, m)) [found, n] = [c, n + 1];
  return n === 1 ? found : undefined;
}
/** a and b (not alike) one insertion, deletion or replacement apart: past where they first differ, the rest alike */
function oneEdit(a: string, b: string): boolean {
  const d = a.length - b.length;
  let i = 0;
  while (a[i] === b[i]) i++;
  return a.slice(d >= 0 ? i + 1 : i) === b.slice(d <= 0 ? i + 1 : i);
}
const docBlank = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v';
const docHBlank = (c: string | undefined) => c === ' ' || c === '\t' || c === '\f' || c === '\v';
const docLetter = (c: string | undefined) => c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'));
const docDigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9';
const docHex = (c: string | undefined) => docDigit(c) || (c !== undefined && ((c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')));
const docAlnum = (c: string | undefined) => docLetter(c) || docDigit(c);
const docBlankText = (t: string) => /^[ \t\n\r\f\v]*$/.test(t);

/**
 * a token of a doc comment: x text (t its text, plain where that is the source's), n a line break, c a command (its
 * kind), u an unknown command, vb vl ve a verbatim block's open, line and close, vn vt a verbatim line's command and
 * text, tg id eq q gt sg an HTML start tag's open, attribute name, =, quoted value, > and />, et an end tag (its > too),
 * eof
 */
interface DocTok {
  k: string;
  a: number;
  b: number;
  t?: string;
  plain?: boolean;
  c?: DocCmd;
}

/**
 * clang's comment lexer over the doc comments s[start, end) merge (the blanks between them too). Where a comment's text
 * ends (ce), s has a line break, the * that closes a /* one (its / after) or nothing (the text's end): a test of s[p]
 * that none of those passes needs no p < ce
 */
function docLex(s: string, start: number, end: number): DocTok[] {
  const out: DocTok[] = [];
  let i = start;
  // the comment's text's end; where the lexer is: 0 before a comment, 1 in a // one, 2 in a /* one, 3 after one
  let ce = start;
  let at = 0;
  // its state: v in a verbatim block, l before a verbatim line's text, h in an HTML start tag
  let st = '';
  let close = '';
  const tok = (k: string, b: number, x?: Partial<DocTok>) => {
    out.push({ k, a: i, b, ...x });
    i = b;
  };
  const text = (b: number) => tok('x', b, { t: s.slice(i, b), plain: true });
  const blanks = (p: number) => {
    while (p < ce && docBlank(s[p])) p++;
    return p;
  };
  const lineEnd = (p: number) => {
    while (p < ce && s[p] !== '\n' && s[p] !== '\r') p++;
    return p;
  };
  const pastBreak = (p: number, e: number) => (p === e ? p : s[p] === '\r' && s[p + 1] === '\n' ? p + 2 : p + 1);
  // a /* comment's line: its blanks and a * at its start
  const decoration = () => {
    let p = i;
    while (docHBlank(s[p])) p++;
    if (p < ce && s[p] === '*') i = p + 1;
  };
  // a // comment's end: its first line break after no backslash (blanks between)
  const lineCommentEnd = (p: number) => {
    for (;;) {
      while (p < end && s[p] !== '\n' && s[p] !== '\r') p++;
      let q = p - 1;
      while (docHBlank(s[q])) q--;
      if (p === end || s[q] !== '\\') return p;
      p = pastBreak(p, end);
    }
  };
  // a text token's end: at a line break, a \, @, &, < or a " (but a "..." on one line is text)
  const textEnd = (p: number) => {
    for (;;) {
      while (p < ce && !'\n\r\\@"&<'.includes(s[p])) p++;
      if (s[p] !== '"') return p;
      let q = ++p;
      while (q < ce && s[q] !== '\n' && s[q] !== '\r' && s[q] !== '"') q++;
      if (s[q] === '"') p = q + 1;
    }
  };
  // a verbatim block's line, to its close or over its line break; its close (a /* one's decoration is so a line's text:
  // no line is marked)
  const verbatimLine = () => {
    const n = lineEnd(i);
    const p = i + s.slice(i, n).indexOf(close);
    if (p === i) {
      tok('ve', i + close.length);
      st = '';
    } else tok('vl', p < i ? pastBreak(n, ce) : p);
  };
  const command = (c: string) => {
    let p = i + 1;
    const d = s[p];
    if ('\\@&$#<>%".:'.includes(d)) {
      p += d === ':' && s[p + 1] === ':' ? 2 : 1;
      return tok('x', p, { t: s.slice(i + 1, p) });
    }
    if (!docLetter(d)) return text(p);
    while (docAlnum(s[p])) p++;
    if (p === i + 2 && d === 'f' && '$()[]{}'.includes(s[p])) p++;
    const name = s.slice(i + 1, p);
    const cmd = DOC_CMDS.get(name) ?? docTypo(name);
    if (!cmd) return tok('u', p);
    if (cmd.k === 'v') {
      close = c + cmd.end;
      tok('vb', p);
      st = 'v';
    } else if (cmd.k === 'l') {
      tok('vn', p);
      st = 'l';
    } else tok('c', p, { c: cmd });
  };
  // &name; &#digits; &#xdigits;: text, a blank where the code point is one (a code point wraps at 2^32, as clang's does)
  const reference = () => {
    let p = i + 1;
    let base = 0;
    if (s[p] === '#') {
      base = s[++p] === 'x' || s[p] === 'X' ? 16 : 10;
      if (base === 16) p++;
    }
    const from = p;
    while (base === 16 ? docHex(s[p]) : base ? docDigit(s[p]) : docLetter(s[p])) p++;
    if (p === from || s[p] !== ';') return text(p);
    let cp = 0;
    for (let k = from; k < p; k++) cp = (cp * base + parseInt(s[k], 16)) % 4294967296;
    // (all that tells is whether it is a blank: a named one is none)
    tok('x', p + 1, { t: base && [9, 10, 11, 12, 13, 32].includes(cp) ? ' ' : '&' });
  };
  const tag = () => {
    const end = s[i + 1] === '/';
    const from = end ? blanks(i + 2) : i + 1;
    let p = from;
    while (docAlnum(s[p])) p++;
    if (!DOC_TAGS.has(s.slice(from, p))) return text(p);
    if (end) {
      const q = blanks(p);
      return tok('et', s[q] === '>' ? q + 1 : q);
    }
    tok('tg', p);
    i = blanks(i);
    if (s[i] === '>' || s[i] === '/' || docLetter(s[i])) st = 'h';
  };
  const attribute = () => {
    const c = s[i];
    if (docAlnum(c)) {
      let p = i;
      while (docAlnum(s[p])) p++;
      tok('id', p);
    } else if (c === '=') tok('eq', i + 1);
    else if (c === '"' || c === "'") {
      let p = i + 1;
      while (p < ce && (s[p] !== c || s[p - 1] === '\\')) p++;
      tok('q', p < ce ? p + 1 : p);
    } else {
      if (c === '>') tok('gt', i + 1);
      else if (s[i + 1] === '>') tok('sg', i + 2);
      else text(i + 1);
      st = '';
      return;
    }
    i = blanks(i);
    const d = s[i];
    if (!(docLetter(d) || d === '=' || d === '"' || d === "'" || d === '>' || d === '/')) st = '';
  };
  for (;;) {
    if (at === 0) {
      if (i === end) {
        tok('eof', i);
        return out;
      }
      const line = s[i + 1] === '/';
      i += 2;
      // a doc comment's third character (/ or ! of a //, * or ! of a /*), but the * of a /**/
      if (s[i] === '!' || (line ? s[i] === '/' : s[i] === '*' && s[i + 1] !== '/')) i++;
      if (s[i] === '<') i++;
      if (line) {
        at = 1;
        if (st !== 'v') st = '';
        ce = lineCommentEnd(i);
      } else {
        at = 2;
        st = '';
        ce = s.indexOf('*/', i);
      }
    } else if (at === 3) {
      let e = i;
      while (e < end && s[e] !== '/') e++;
      tok('n', e);
      at = 0;
    } else if (i === ce) {
      if (at === 2) tok('n', i + 2);
      at = 3;
    } else if (st === 'v') verbatimLine();
    else if (st === 'l') {
      tok('vt', lineEnd(i));
      st = '';
    } else if (st === 'h') attribute();
    else if (s[i] === '\\' || s[i] === '@') command(s[i]);
    else if (s[i] === '&') reference();
    else if (s[i] === '<') tag();
    else if (s[i] === '\n' || s[i] === '\r') {
      tok('n', pastBreak(i, ce));
      if (at === 2) decoration();
    } else text(textEnd(i));
  }
}

/**
 * clang's comment parser over a doc comment's tokens (docLex): mark each span that is code, each command, its
 * arguments as clang's TextTokenRetokenizer reads them (a word, \param's [dir] first: over one line break to the text
 * after it, that break lost), each HTML tag, and a block command's paragraph's first character that is no blank (where
 * it is a reference or an escape, all of it): its paragraph empty or not. Where that first content is a command or a
 * tag on a later line (marked itself), a character of that line that is no blank, before it (a decoration, the //)
 * or else after it: a blank line put between empties the paragraph, which no span marked changes but this one
 */
function docParse(s: string, ts: DocTok[], mark: (a: number, b: number) => void): void {
  let ti = 1;
  let tok = ts[0];
  const more: DocTok[] = [];
  const next = () => {
    // (never past the eof: each loop stops there)
    tok = more.pop() ?? ts[ti++];
  };
  // (a call: tok changes under it)
  const kind = (): string => tok.k;
  const back = (t: DocTok) => {
    more.push(tok);
    tok = t;
  };
  const isBlock = () => kind() === 'c' && (tok.c!.k === 'b' || tok.c!.k === 'p' || tok.c!.k === 't');
  const take = () => {
    mark(tok.a, tok.b);
    const c = tok.c!;
    next();
    return c;
  };
  // the text tokens from tok on, a character at a time
  const retok = () => {
    const rt: DocTok[] = [];
    let cur = 0;
    let off = 0;
    // (once it adds none, it adds none again)
    const add = () => {
      if (kind() === 'n') {
        const nl = tok;
        next();
        if (kind() !== 'x') back(nl);
      }
      if (kind() === 'x') {
        rt.push(tok);
        next();
      }
    };
    const eat = () => {
      if (++off < rt[cur].t!.length) return;
      cur++;
      off = 0;
      if (cur === rt.length) add();
    };
    const here = () => {
      const t = rt[cur];
      return t.plain ? [t.a + off, t.a + off + 1] : [t.a, t.b];
    };
    const blank = () => docBlank(rt[cur].t![off]);
    // a word (open: a [...] one), marked: its end; 0 for none
    const word = (open?: string): number => {
      const [c0, o0] = [cur, off];
      while (cur < rt.length && blank()) eat();
      // (none: what it passed is blank text, which no paragraph reads, so nothing to put back)
      if (cur === rt.length || (open && rt[cur].t![off] !== open)) return 0;
      const a = here()[0];
      let b = a;
      let c = '';
      while (cur < rt.length && (open ? c !== ']' : !blank())) {
        c = rt[cur].t![off];
        b = here()[1];
        eat();
      }
      if (open && c !== ']') {
        [cur, off] = [c0, o0];
        return 0;
      }
      mark(a, b);
      return b;
    };
    add();
    return {
      word,
      // what the words leave: the rest of the token they stop in (no word stops in an escape or a reference: none has a
      // blank or a ]), the tokens after it
      rest: () => {
        const t = rt[cur];
        if (!t) return;
        more.push(tok, ...rt.slice(cur + 1).reverse());
        tok = { ...t, a: t.a + off, t: t.t!.slice(off) };
      },
    };
  };
  const startTag = () => {
    const a = tok.a;
    let b = tok.b;
    const eat = () => {
      b = tok.b;
      next();
    };
    // its attributes, malformed or not, and its > or />: clang's recovery takes them all
    next();
    while (kind() === 'id' || kind() === 'eq' || kind() === 'q') eat();
    if (kind() === 'gt' || kind() === 'sg') eat();
    mark(a, b);
  };
  // a paragraph, to a blank line (its second break left), a block command, a verbatim block or line or the end: its
  // first content that is no blank text
  const paragraph = (): DocTok | undefined => {
    let first: DocTok | undefined;
    for (;;) {
      const k = kind();
      if (k === 'vb' || k === 'vn' || k === 'eof' || isBlock()) return first;
      if (k === 'n') {
        next();
        // (blank text: read by none)
        if (kind() === 'x' && docBlankText(tok.t!)) next();
        if (kind() === 'n') return first;
        continue;
      }
      if (k === 'c' && tok.c!.k === 'e') {
        take();
        continue;
      }
      if (k === 'x') {
        if (!docBlankText(tok.t!)) first ??= tok;
        next();
        continue;
      }
      first ??= tok;
      if (k === 'tg') startTag();
      else if (k === 'c') {
        // (what its words leave is text: no mark, and first is this command)
        const c = take();
        const r = retok();
        for (let m = 0; m < (c.n ?? 0) && r.word(); m++);
      } else {
        // an unknown command, an end tag, a verbatim block's close
        mark(tok.a, tok.b);
        next();
      }
    }
  };
  const block = () => {
    let end = tok.b;
    const c = take();
    if (c.k !== 'b' || c.n) {
      const r = retok();
      if (c.k === 'p') end = r.word('[') || end;
      for (let m = 0, w = 0; m < (c.k === 'b' ? c.n! : 1) && (w = r.word()); m++) end = w;
      r.rest();
    }
    // (empty where a block command comes first)
    const f = paragraph();
    if (!f || c.empty) return;
    if (f.k === 'x') {
      const p = f.plain ? f.a + f.t!.search(/[^ \t\n\r\f\v]/) : f.a;
      mark(p, f.plain ? p + 1 : f.b);
    } else if (/[\n\r]/.test(s.slice(end, f.a))) {
      // a command or a tag, marked, on a line after it: a character on its line too (a decoration, a //; else one after
      // it), as a blank line between (no code) makes the paragraph empty
      let q = f.a - 1;
      while (docHBlank(s[q])) q--;
      if (s[q] === '\n' || s[q] === '\r') {
        q = f.b;
        while (docHBlank(s[q])) q++;
      }
      if (s[q] !== '\n' && s[q] !== '\r') mark(q, q + 1);
    }
  };
  // (a verbatim block's close, as any token no paragraph reads, is marked in the paragraph after it)
  for (;;) {
    const k = kind();
    if (k === 'eof') return;
    if (k === 'vb') {
      take();
      while (kind() === 'vl' || kind() === 'n') next();
    } else if (k === 'vn') {
      // and its text, or else the break there (a break at the top is nothing), as clang's parser takes either
      take();
      next();
    } else if (isBlock()) block();
    else paragraph();
  }
}

// C and C++ words by what they are in a declaration (§126): a type's, another specifier's (struct and the like name a
// type after them), one that only a function's has, one a ( group follows (a type's: decltype), one that no
// declaration holds (a statement's, an expression's: its words are no declaration's), a function's after its )
const C_TYPE = new Set('void char short int long float double signed unsigned bool _Bool wchar_t char8_t char16_t char32_t _Complex _Imaginary auto __int128 __int64 __int32 __int16 __int8 __signed __signed__'.split(' '));
const C_SPEC = new Set('const volatile static extern inline constexpr constinit mutable register thread_local _Thread_local __thread __restrict __restrict__ restrict __inline __inline__ __forceinline __extension__ __cdecl __stdcall __fastcall __vectorcall __thiscall __unaligned __const __volatile __volatile__ _Noreturn _Atomic typename struct union class enum'.split(' '));
const C_FN = new Set('virtual explicit friend consteval'.split(' '));
const C_GROUP = new Set('__attribute__ __attribute __declspec alignas _Alignas decltype __decltype typeof __typeof __typeof__ _Atomic explicit'.split(' '));
const C_TYPE_GROUP = new Set('decltype __decltype typeof __typeof __typeof__ _Atomic'.split(' '));
const C_STOP = new Set('return if else while for do switch case default goto break continue new delete sizeof alignof _Alignof __alignof __alignof__ typeid this true false nullptr throw noexcept co_await co_yield co_return static_assert _Static_assert namespace try catch concept requires asm __asm __asm__ const_cast static_cast dynamic_cast reinterpret_cast and or not xor bitand bitor compl and_eq or_eq not_eq xor_eq export import module public private protected operator template typedef using'.split(' '));
const C_TAIL = new Set('const volatile noexcept throw override final __attribute__ __attribute'.split(' '));
const C_AFTER = new Set('noexcept throw asm __asm __asm__'.split(' '));
const C_REC = new Set('struct class union'.split(' '));
const C_LABEL = new Set('public private protected signals slots Q_SIGNALS Q_SLOTS'.split(' '));
// (a #define's or an #undef's name after it, and the ( a function-like macro's has right after it: §127)
const C_DEF = /[ \t]+([A-Za-z_$][\w$]*)(\()?/y;
const cWord = (v: string | undefined) => v !== undefined && (docLetter(v[0]) || v[0] === '_' || v[0] === '$' || v[0] >= '\x80');
const cIdent = (c: string | undefined) => c !== undefined && (docAlnum(c) || c === '_' || c === '$' || c >= '\x80');

/**
 * What a C or C++ statement declares (§126), its tokens tv at ta, ended by term (;, {, } or none) in the body of a
 * class named cls or not (undefined), after the } of a typedef's tag at td or not: k 0 where it is, a declaration that takes a trailing comment may be
 * (a variable, a field, an enumerator: clang's own, from its first token to its last), 1 none, 2 its name (a function
 * that may be a variable directly initialized: T t(a *b)); at, where its declaration is (one after it is in no other:
 * a function's name, a template's template, a typedef's typedef); whether a { after it opens a class's body, and after
 * its } the typedef it continues. A function's: specifiers (words, *, &, ::, <...> after a name,
 * attributes, macros' ( groups) with a type before its name (or the class's own name: a constructor), then its parameters, then words after them (a macro's
 * with a ( group), &, ->, = 0 / default / delete. It may be a variable (in C++, out of a class's body) unless a
 * specifier, the void just before its name, a word after its ), its { or a parameter only a declaration is (a type's
 * word, two names side by side, a * or & last, a first word its specifiers have too: if that is no type's, the
 * statement declares nothing, ...) says it is a function (an expression in one: a variable). §127: a macro's ( group
 * among the specifiers may hold its type; a statement of one alone, M(...);, declares nothing that takes a comment
 * where M is a function-like macro defined before it (in defs) or its ( ) holds no declarator (T(x); declares x): clang
 * takes none for a declaration whose name a macro gives. ws: a function's words of its specifiers and of its
 * parameters, types'; one that may be a variable, its parameters' first words, none where one is an expression (one a
 * type's makes it a function); nm its name, not its class's own
 */
function cDecl(tv: string[], ta: number[], term: string | undefined, cls: string | undefined, td: number, defs: Set<string>): { k: number; at: number; body: boolean; td: number; ws?: string[]; nm?: string } {
  const m = tv.length;
  let rec = false;
  let en = false;
  const bad = () => ({ k: 0, at: 0, body: rec && !en, td: -1 });
  // the index after the group that opens at i: ( [ (both counted) or < (in no ( or [); -1: it does not close
  const close = (i: number) => {
    for (let k = i, d = 0, g = 0; k < m; k++) {
      const v = tv[k];
      if (v === '(' || v === '[') d++;
      else if (v === ')' || v === ']') {
        if (--d < 0) return -1;
        if (!d && tv[i] !== '<') return k + 1;
      } else if (!d && v === '<') g++;
      else if (!d && v === '>' && !--g) return k + 1;
    }
    return -1;
  };
  if (td >= 0) return { k: term === ';' ? 1 : 0, at: td, body: false, td: -1 };
  const ends = term === ';' || term === '{';
  // a statement that declares nothing
  if (/^(?:return|break|continue|goto|co_return|throw|static_assert|_Static_assert)$/.test(tv[0])) return { k: ends ? 1 : 0, at: ta[0], body: false, td: -1 };
  let p = 0;
  let at = -1;
  // template heads (template<> specializes one: its declaration is by its name; template alone instantiates one)
  while (tv[p] === 'template') {
    if (tv[p + 1] !== '<') {
      p++;
      continue;
    }
    const q = close(p + 1);
    if (q < 0) return bad();
    if (at < 0 && q > p + 3) at = ta[p];
    p = q;
  }
  if (at >= 0 && C_REC.has(tv[p])) return { k: ends ? 1 : 0, at, body: true, td: -1 };
  if (tv[p] === 'using') return { k: term === ';' ? 1 : 0, at: ta[tv[p + 2] === '=' ? p + 1 : m - 1], body: false, td: -1 };
  // the specifiers to the name: u its last word (-1: none pending, the one before a type's), ut a type before it, uk
  // an operator's or a destructor's, on: the next word goes on with it (after :: or ~), vd: void just before it
  // (ut, uk and vd are set with u, before any reads them)
  let typed = false;
  let u = -1;
  let ut: boolean | undefined;
  let uk: boolean | undefined;
  let on = false;
  let vd: boolean | undefined;
  let cue = false;
  // (a macro's ( group before: a type may be in it; um, the name's type is in one only)
  let mg = false;
  let um = false;
  let prev: string | undefined;
  // (its names: a class's or an enum's head with one at most, or a : after them, is one; two may be a variable's, as
  // struct S s{1} is. A macro's with a ( group after it, final last, none)
  let names = 0;
  const head = () => ({ k: 1, at: ta[u] ?? Infinity, body: !en, td: -1 });
  // (the words of its specifiers a type's may be: one with no :: before it. A template's, T<int>, is one too: T alone in its
  // parameters is that template's type)
  const sw = new Set<string>();
  const type = () => {
    if (u >= 0) {
      typed = true;
      if (tv[u - 1] !== '::') sw.add(tv[u]);
    }
    u = -1;
  };
  for (;;) {
    if (p >= m) return (rec || en) && term === '{' && names < 2 ? head() : bad();
    const v = tv[p];
    if (v === 'typedef') {
      for (let k = p; k < m; k++) {
        if (tv[k] === 'enum') en = true;
        if (C_REC.has(tv[k])) rec = true;
      }
      return { k: ends ? 1 : 0, at: term === ';' ? ta[p] : Infinity, body: rec && !en, td: ta[p] };
    }
    if (v === 'operator') {
      let q = p + 1;
      if (tv[q] === '(' && tv[q + 1] === ')') q += 2;
      else while (q < m && tv[q] !== '(') q++;
      if (q === p + 1 || tv[q] !== '(') return bad();
      u = p;
      uk = true;
      p = q;
      break;
    }
    if (v === '(') {
      const q = close(p);
      // (a name whose type a macro's group alone gives: one where its group ends the statement or a function's tail
      // follows it, else another macro's, as RBIMPL_ATTR_COLD() RBIMPL_ATTR_NORETURN() void f(void); is)
      if (u >= 0 && (ut || uk) && !(um && q < m && !C_TAIL.has(tv[q]) && !C_AFTER.has(tv[q]) && !/^(?:=|&|->|\[)$/.test(tv[q]))) break;
      if (u < 0) return bad();
      if (q < 0) return bad();
      if (u === 0 && q === m && term === ';' && (defs.has(tv[0]) || !cDeclarator(tv, p + 1, q - 1))) return { k: 1, at: ta[0], body: false, td: -1 };
      u = -1;
      names--;
      mg = true;
      p = q;
      continue;
    }
    p++;
    if (C_GROUP.has(v) && tv[p] === '(') {
      const q = close(p);
      if (q < 0) return bad();
      type();
      if (C_TYPE_GROUP.has(v)) typed = true;
      if (v === 'explicit') cue = true;
      p = q;
    } else if (C_TYPE.has(v)) {
      type();
      typed = true;
    } else if (C_SPEC.has(v) || C_FN.has(v)) {
      type();
      if (C_FN.has(v)) cue = true;
      if (v === 'enum') en = true;
      else if (C_REC.has(v)) rec = true;
      if (v === 'extern' && tv[p] === '"') p++;
    } else if (cWord(v) && !C_STOP.has(v) && !C_GROUP.has(v)) {
      if (u >= 0 && on) on = false;
      else {
        if (v !== 'final' || p < m) names++;
        type();
        ut = typed || cue || mg || (v === cls && tv[p] === '(');
        um = !typed && !cue && mg;
        uk = false;
        vd = prev === 'void';
      }
      u = p - 1;
      if (tv[p] === '<') {
        const q = close(p);
        if (q < 0) return bad();
        p = q;
      }
    } else if (v === '::' && u >= 0) on = true;
    else if (v === '::' || v === '~') {
      if (u < 0 || !on) {
        type();
        u = p - 1;
        ut = typed;
        uk = v === '~';
        vd = prev === 'void';
      } else uk = true;
      on = true;
    } else if (v === '*' || v === '&') {
      type();
      if (!typed && !mg) return bad();
    } else if (v === '[' && tv[p] === '[') {
      const q = close(p - 1);
      if (q < 0) return bad();
      p = q;
    } else {
      if (v === ':' && (rec || en) && term === '{') return head();
      if (v === '=') rec = false;
      return bad();
    }
    prev = v;
  }
  const name = ta[u];
  // the parameters: any, one only a declaration is, one an expression is; a part's tokens before any =, a name in it (or
  // ::), two names side by side, a specifier's word, a ... first, its last ('' none or ::, u a name, t its <...>, p * or
  // &, g a declarator's or an array's group)
  let parts = false;
  let decl = false;
  let expr = false;
  let n = 0;
  let unit = false;
  let side = false;
  let kw = false;
  let dots = false;
  let last = '';
  let dflt = false;
  let ex = false;
  // (a part's first word, a type's or not, and those of all parts but one an expression is)
  let w0 = '';
  const ws: string[] = [];
  for (p++; ; ) {
    if (p >= m) return bad();
    const v = tv[p];
    if (v === ',' || v === ')') {
      if (n || dflt || v === ',' || parts) {
        parts = true;
        if (ex || !n) expr = true;
        else {
          if (kw || side || (last === 'p' && unit) || (dots && n === 1) || sw.has(w0)) decl = true;
          if (w0) ws.push(w0);
        }
      }
      n = 0;
      unit = false;
      side = kw = dots = dflt = ex = false;
      last = '';
      w0 = '';
      p++;
      if (v === ')') break;
      continue;
    }
    if (v === '(' || v === '[') {
      const q = close(p);
      if (q < 0) return bad();
      // (a declarator's ( group: after a type's word, its <...>, a * or & (T *(*f)(int): §127) or another group)
      if (!dflt) {
        if (v === '[') {
          if (tv[p + 1] !== '[') last = 'g';
        } else if (last === 'g' || (last && '*&^'.includes(tv[p + 1]))) last = 'g';
        else ex = true;
        n++;
      }
      p = q;
      continue;
    }
    p++;
    if (dflt) continue;
    if (v === '=') {
      dflt = true;
      continue;
    }
    n++;
    if (C_TYPE.has(v) || C_SPEC.has(v)) {
      kw = true;
      last = 'u';
    } else if (cWord(v) && !C_STOP.has(v)) {
      if (last === 'u') side = true;
      if (n === 1 && tv[p] !== '::' && !C_GROUP.has(v)) w0 = v;
      unit = true;
      last = 'u';
      if (tv[p] === '<') {
        const q = close(p);
        if (q < 0) return bad();
        p = q;
        last = 't';
      }
    } else if (v === '::') {
      unit = true;
      last = '';
    } else if (v === '*' || v === '&') {
      if (n === 1) ex = true;
      last = 'p';
    } else if (v === '...') {
      if (n === 1) dots = true;
    } else ex = true;
  }
  // after them: words (a macro's with a ( group), &, ->, a type after it, = 0 / default / delete
  let tail = false;
  let arrow = false;
  while (p < m) {
    const v = tv[p];
    if (v === '=') {
      if (p + 2 !== m || !/^(?:0|default|delete)$/.test(tv[p + 1])) return bad();
      tail = true;
      break;
    }
    p++;
    if (v === '&' || v === '->') {
      tail = true;
      if (v === '->') arrow = true;
    } else if (v === '[' && tv[p] === '[') {
      const q = close(p - 1);
      if (q < 0) return bad();
      p = q;
    } else if (arrow && (v === '::' || v === '*')) {
      // (the type after ->)
    } else {
      if (!cWord(v) || (C_STOP.has(v) && !C_AFTER.has(v)) || (C_TYPE.has(v) && !arrow)) return bad();
      if (C_TAIL.has(v)) tail = true;
      if (tv[p] === '(' || (arrow && tv[p] === '<')) {
        const q = close(p);
        if (q < 0) return bad();
        p = q;
      }
    }
  }
  if (!ends) return bad();
  if (at >= 0) return { k: 1, at, body: false, td: -1 };
  const k = cue || vd || uk || tail || cls !== undefined || term === '{' || !parts || (decl && !expr) ? 1 : 2;
  // (a function's: the words of its specifiers and of its parameters are types'; else those of its parameters may be,
  // none where one is an expression. Its name, not its class's own)
  return { k, at: name, body: false, td: -1, ws: k === 1 ? [...sw, ...ws] : expr ? undefined : ws, nm: uk || tv[u] === cls ? undefined : tv[u] };
}

/**
 * Whether tokens tv from i to j (a ( group's, its parentheses out) may be a declarator (§127): words, specifiers' (const,
 * struct, ...), *, &, ::, ~, [ ] groups and ( ) groups (a declarator's, as T((x)) is, or a function's parameters), a word
 * that is no type's, a specifier's or a keyword's one, in a ( group or not
 */
function cDeclarator(tv: string[], i: number, j: number) {
  let w = false;
  for (let d = 0, b = 0; i < j; i++) {
    const v = tv[i];
    if (v === '[') b++;
    else if (v === ']') b--;
    else if (b) continue;
    else if (v === '(') d++;
    else if (v === ')') d--;
    else if (C_SPEC.has(v)) continue;
    else if (cWord(v) && !C_STOP.has(v) && !C_TYPE.has(v)) w = true;
    else if (!d && !/^(?:\*|&|::|~)$/.test(v)) return false;
  }
  return w;
}

/**
 * The names a C or C++ statement's tokens tv (a typedef's or not) declare as types (§127): a tag's, a typedef's (a word
 * of its declarator before ; , [ ( ) or its end), an alias's (using X = ..., nothing else of it); and those it has as
 * anything else (others): a word before ; , = [ : or its end, one in a group after a word, * or & before , ) = [ (a
 * parameter's name)
 */
function cNames(tv: string[], typedef: boolean, types: Set<string>, others: Set<string>) {
  // (an alias's: using X = ...; a using N::x; declares x as what N::x is)
  if (tv[0] === 'using' && tv[2] === '=') {
    types.add(tv[1]);
    return;
  }
  for (let k = 0, d = 0, g = 0; k < tv.length; k++) {
    const v = tv[k];
    if (v === '(' || v === '[') {
      d++;
      if (v === '(' && g === d - 1 && '*&^'.includes(tv[k + 1])) g = d;
      continue;
    }
    if (v === ')' || v === ']') {
      if (g === d) g--;
      d--;
      continue;
    }
    // (any token: only a parameter's first word, a plain word, is asked of the sets)
    const a = tv[k - 1];
    const b = tv[k + 1] ?? ';';
    if (C_REC.has(a) || a === 'enum') types.add(v);
    else if (typedef) {
      if (g === d && /^[;,[()]$/.test(b)) types.add(v);
    } else if (!d ? /^[;,=[:]$/.test(b) : /^[,)=[]$/.test(b) && (a === '*' || a === '&' || (cWord(a) && !C_STOP.has(a)))) others.add(v);
  }
}

/**
 * Of each comment of a C or C++ text (cs, ls its lines' starts), as its declarations are (§126): quiet, no declaration
 * that may take a trailing comment is on its line before it; within, it is in a declaration after where that is, as
 * no other is to its end (a function's parameters, what follows them, a template's head, a typedef); after, where the
 * ;, { or } that ends the statement before it is, no token after it (-1: none, or a statement goes on). A statement: the tokens to
 * a ;, { or }; a directive, a line a \ continues or a ( group that does not close in it makes it one that may take
 * any. A } after a typedef's tag goes on with its typedef; a { after a struct's, a class's or a union's specifiers
 * opens a class's body, where none is a variable directly initialized and its name (the last word in its head before a
 * : there, no ( after it) and a ( make a constructor. §127: one that may be a variable is a function where a first word
 * of its parameters is a name the text declares as a type and as nothing else (cNames)
 */
function cDecls(s: string, cs: CommentSpan[], ls: number[]): { quiet: boolean[]; within: boolean[]; after: number[] } {
  const within = cs.map(() => false);
  const after = cs.map(() => -1);
  // where a declaration that takes a trailing comment may be: [first, last] in order
  let spans: number[] = [];
  const stack: [number, string | undefined][] = [];
  let tv: string[] = [];
  let ta: number[] = [];
  let pend: number[] = [];
  let td = -1;
  let tainted = false;
  let end = -1;
  // (§127: the names the text declares as types and as anything else, the function-like macros defined to here, and
  // the declarations that may be a variable with the words that make one a function: a type's in a parameter first)
  const types = new Set<string>();
  const others = new Set<string>();
  const defs = new Set<string>();
  const amb: [number, string[]][] = [];
  const resolve = (term?: string) => {
    let body = false;
    let t = -1;
    if (tv.length) {
      const top = stack[stack.length - 1];
      const r = tainted ? undefined : cDecl(tv, ta, term, top?.[1], td, defs);
      if (!r?.k) spans.push(ta[0], ta[ta.length - 1]);
      else if (r.k === 2) {
        if (r.ws?.length) amb.push([spans.length, r.ws]);
        spans.push(r.at, r.at);
      }
      if (r?.k) for (const i of pend) if (cs[i][0] > r.at) within[i] = true;
      cNames(tv, td >= 0 || tv.includes('typedef'), tainted ? new Set() : types, others);
      if (r) {
        body = r.body;
        t = r.td;
        if (r.nm) others.add(r.nm);
        if (r.k === 1 && r.ws) for (const w of r.ws) types.add(w);
      }
    }
    if (term === '{') {
      // (a class's name: its head's last word with no ( after it, in no group, before a : there)
      let nm = '';
      for (let k = 0, d = 0; k < tv.length && (d || tv[k] !== ':'); k++) {
        const v = tv[k];
        if ('([<'.includes(v)) d++;
        else if (')]>'.includes(v)) d--;
        else if (!d && cWord(v) && tv[k + 1] !== '(' && !C_SPEC.has(v) && !C_STOP.has(v) && v !== 'final') nm = v;
      }
      stack.push([t, body ? nm : undefined]);
    }
    tv = [];
    ta = [];
    pend = [];
    tainted = false;
    td = -1;
  };
  let ci = 0;
  let bol = true;
  for (let p = 0; p < s.length; ) {
    if (ci < cs.length && p >= cs[ci][0]) {
      if (tv.length) pend.push(ci);
      else after[ci] = end;
      p = Math.max(p, cs[ci++][1]);
      bol = false;
      continue;
    }
    const c = s[p];
    if (c === '\n' || c === '\r') {
      bol = true;
      p++;
      continue;
    }
    if (docHBlank(c)) {
      while (docHBlank(s[++p]));
      continue;
    }
    if (bol && c === '#') {
      // a directive: to the line's end that no \ continues (its comments in it). One that may take tokens out or put
      // some in (#if, #include, ...) makes the statement one that may take any; #define and the like leave its tokens
      let q = p + 1;
      while (docHBlank(s[q])) q++;
      const w = /^[A-Za-z_]*/.exec(s.slice(q, q + 8))![0];
      if (tv.length && !(/^(?:define|undef|pragma|error|warning|line|ident|)$/.test(w) && !cIdent(s[q + w.length]) && (w || !/[/\\]/.test(s[q])))) tainted = true;
      if (w === 'define' || w === 'undef') {
        C_DEF.lastIndex = q + w.length;
        const d = C_DEF.exec(s);
        if (d?.[2] && w === 'define') defs.add(d[1]);
        else if (d) defs.delete(d[1]);
      }
      for (; p < s.length; p++) {
        if (ci < cs.length && p >= cs[ci][0]) p = cs[ci++][1];
        if ((s[p] === '\n' || s[p] === '\r') && s[p - 1] !== '\\' && !(s[p] === '\n' && s[p - 1] === '\r' && s[p - 2] === '\\')) break;
      }
      continue;
    }
    bol = false;
    if (c === '\\' && (s[p + 1] === '\n' || s[p + 1] === '\r')) {
      if (tv.length) tainted = true;
      p += s[p + 1] === '\r' && s[p + 2] === '\n' ? 3 : 2;
      continue;
    }
    let q = p + 1;
    let v = c;
    if (cIdent(c) && !docDigit(c)) {
      while (cIdent(s[q])) q++;
      v = s.slice(p, q);
      // (a raw string: cString reads one from its prefix's R, as the lexer did, and leaves any other word; one that
      // does not close leaves the lexer no text)
      const e = cString(s, q - 1) ?? q;
      if (e > q) {
        q = e;
        v = '"';
      }
    } else if (docDigit(c)) {
      while (cIdent(s[q]) || s[q] === '.' || (s[q] === "'" && cIdent(s[q + 1])) || ((s[q] === '+' || s[q] === '-') && /[eEpP]/.test(s[q - 1]))) q++;
      v = s.slice(p, q);
    } else if (c === '"' || c === "'") {
      const e = cString(s, p);
      const lim = ci < cs.length ? cs[ci][0] : s.length;
      // (none that the lexer read runs past a comment)
      if (e === undefined || e <= p) {
        tainted = true;
        const nl = s.indexOf('\n', p);
        q = Math.min(lim, nl < 0 ? s.length : nl);
      } else q = e;
      v = '"';
    } else if (c === '.' && s[p + 1] === '.' && s[p + 2] === '.') {
      q = p + 3;
      v = '...';
    } else if ((c === ':' || c === '-') && s[p + 1] === (c === '-' ? '>' : c)) {
      q = p + 2;
      v = s.slice(p, q);
    }
    if (v === ';' || v === '{' || v === '}') {
      resolve(v);
      if (v === '}') td = stack.pop()?.[0] ?? -1;
      end = p;
    } else if (v === ':' && C_LABEL.has(tv[tv.length - 1])) {
      // a label (public:), the statement before it ends there (what is before the label in it may be a macro's)
      if (!tv.every((w) => C_LABEL.has(w))) spans.push(ta[0], ta[ta.length - 1]);
      tv = [];
      ta = [];
      pend = [];
      tainted = false;
    } else {
      tv.push(v);
      ta.push(p);
    }
    p = q;
  }
  resolve();
  // (a declaration of those that a type's word makes a function: none takes a trailing comment)
  const dead = new Set(amb.filter(([, ws]) => ws.some((w) => types.has(w) && !others.has(w))).map(([i]) => i));
  spans = spans.filter((_, j) => !dead.has(j - (j % 2)));
  // (past the spans: undefined, before no comment)
  let k = 0;
  const quiet = cs.map(([a], i) => {
    while (spans[k + 1] < ls[i]) k += 2;
    return !(spans[k] < a);
  });
  return { quiet, within, after };
}

/**
 * The spans of a C or C++ text's comments (cs: all of them, sorted) that are code to clang's -Wdocumentation (§124), by
 * comment, as clang reads them and as it does with -fparse-all-comments (§125: a build may pass it or not, so both are
 * code); and spans of the text whose blanks are code (keep). clang lists the doc comments (with -fparse-all-comments,
 * all of them) and merges a listed one into the group before it with blanks only between (one line break at most) where
 * both are trailing or not, or the group is and the comment is an ordinary one that starts at the column the group
 * does. A doc comment is trailing by its < (///<); with -fparse-all-comments, an ordinary one by any character before
 * it on its line, and a group by its first comment's (its text of an ordinary kind) or its fourth character, <. A
 * declaration takes the last group before it but where a ;, {, }, # or @ comes between (in a comment not listed too),
 * or a trailing one on its line after it (a field, a variable, an enumerator) that no listed comment comes before; none
 * takes one on a directive's line. In a group a declaration may take (code follows it before any of those, or a
 * trailing one has code before it on its line), what docParse marks; and where it has any: the < of each comment of it,
 * the opening of the group after it where none of ;{}#@ comes between (to its line's start, a trailing one: it may take
 * the declaration, or have been one with it), of each listed comment before it on its line (a trailing one), each ;{}#@
 * in a comment after it to one in code or the next listed comment (clang no longer attaches it). Where clang merges by
 * the column alone and the comments with blanks only between around hold any of \, @, < or & (all that docParse marks
 * starts with one), the columns: the group's first comment's line before it as it is (its comments whole), its mark and
 * the comment's. And the < of a //< or /*< anywhere: clang warns it is no trailing doc comment. Each comment with any
 * span marked has its // or /* marked too: a / put before a line of it that is all marked (/// <em) uncomments it,
 * which no other span marked shows.
 */
function cDocPieces(s: string, cs: CommentSpan[]): { by: Map<number, CommentSpan[]>; keep: CommentSpan[] } {
  const by = new Map<number, CommentSpan[]>();
  const keep: CommentSpan[] = [];
  const put = (i: number, a: number, b: number) => {
    const l = by.get(i);
    if (l) l.push([a, b]);
    else by.set(i, [[a, b]]);
  };
  const breaks = (x: number, y: number) => /[;{}#@]/.test(s.slice(x, y));
  // each comment: a doc comment (a comment of 2 or 3 characters, // or ///, has a line break or the end after it), one
  // whose marker a < ends (///<), where its line starts, whether a character but a blank is before it there
  const doc = cs.map(([a]) => s[a + 2] === '!' || s[a + 2] === s[a + 1]);
  const lt = cs.map(([a], i) => doc[i] && s[a + 3] === '<');
  // (once through the text: a line may hold many comments)
  const ls: number[] = [];
  for (let i = 0, q = 0, p = 0; i < cs.length; i++) {
    for (; q < cs[i][0]; q++) if (s[q] === '\n' || s[q] === '\r') p = q + 1;
    ls.push(p);
  }
  // (a comment before it on its line is a character; the first comment has none before it, ls[-1])
  const on = (i: number) => ls[i - 1] === ls[i];
  // what the text declares (§126), once, where a trailing group needs it
  let dl: ReturnType<typeof cDecls> | undefined;
  const decls = () => (dl ??= cDecls(s, cs, ls));
  const before = cs.map(([a], i) => on(i) || !docBlankText(s.slice(ls[i], a)));
  // whether its line is a directive's (# first on it, its start in no comment): no declaration is on it (a comment
  // after another on its line: as that one). A # after a \ that ends the line before is one's too, as clang starts the
  // # at that \: a directive's, or the # of one's macro (anywhere else it is an error)
  const hash: boolean[] = [];
  cs.forEach((_, i) => {
    if (on(i)) return hash.push(hash[i - 1]);
    let p = ls[i];
    if (i > 0 && cs[i - 1][1] > p) return hash.push(false);
    while (docHBlank(s[p])) p++;
    hash.push(s[p] === '#');
  });
  // its opening: the character after it that makes it a doc comment or not, a doc comment's < too (no further than its end: // is one)
  const open = (i: number) => put(i, cs[i][0], Math.min(cs[i][1], cs[i][0] + (lt[i] ? 4 : 3)));
  // the runs of comments with blanks only between them (one line break at most): whether one holds a \, @, < or &
  const run: number[] = [];
  const hold: boolean[] = [];
  cs.forEach(([a, b], i) => {
    if (i === 0 || !oneBreak(s, cs[i - 1][1], a)) hold.push(false);
    run.push(hold.length - 1);
    if (/[\\@<&]/.test(s.slice(a, b))) hold[hold.length - 1] = true;
    if (s[a + 2] === '<') open(i);
  });
  const parsed = new Map<number, CommentSpan[]>();
  for (const all of [false, true]) {
    // the comments clang lists; each one's own trailing (a doc one's <; with -fparse-all-comments, an ordinary one's
    // code before it)
    const listed = all ? cs.map(() => true) : doc;
    const own = cs.map((_, i) => lt[i] || (all && !doc[i] && before[i]));
    // the groups, [first, last, trailing]; where clang merged or not by the column alone, [first, comment]
    const gs: [number, number, boolean][] = [];
    const cols: [number, number][] = [];
    cs.forEach(([a, b], i) => {
      if (!listed[i]) return;
      const g = gs[gs.length - 1];
      if (g && oneBreak(s, cs[g[1]][1], a)) {
        const col = g[2] && !own[i] && !doc[i];
        if (col) cols.push([g[0], i]);
        if (g[2] === own[i] || (col && a - ls[i] === cs[g[0]][0] - ls[g[0]])) {
          // (a /* first comment's text of an ordinary kind ends with */)
          const a0 = cs[g[0]][0];
          const ordinary = !doc[g[0]] && (s[a0 + 1] === '/' || s.startsWith('*/', b - 2));
          g[1] = i;
          g[2] = (all && ordinary && before[g[0]]) || s[a0 + 3] === '<';
          return;
        }
      }
      gs.push([i, i, own[i]]);
    });
    // each group: whether a declaration may take it (code follows it before any of ;{}#@, or a trailing one has code
    // before it on its line), where the code after it starts and the comment after that, the comment not listed with a
    // ;{}#@ that stops it (0: none, as it is after the group), what it would have (read or not: a reading that reads it
    // may keep those where this one does not, so what decides whether this one reads it is code where it would have any)
    const rs = gs.map(([g0, g1, trailing]) => {
      const [a, b] = [cs[g0][0], cs[g1][1]];
      // (where the code after it starts, the comment after that, whether that code is no ;{}#, the comment not listed
      // with one of ;{}#@ that stops it)
      const follow = (): [number, number, boolean, number] => {
        for (let p = b, k = g1 + 1; ; ) {
          const stop = k < cs.length ? cs[k][0] : s.length;
          while (docBlank(s[p])) p++;
          if (p < stop) return [p, k, !';{}#'.includes(s[p]), 0];
          if (k === cs.length || listed[k]) return [p, k, false, 0];
          if (breaks(cs[k][0], cs[k][1])) return [p, k, false, k];
          p = cs[k++][1];
        }
      };
      // (a trailing group's p and k are not read; follows is read with quiet only)
      let [p, k, may, stopped] = [0, 0, false, 0];
      let quiet = false;
      let follows: boolean | undefined;
      if (trailing) {
        // (after a listed comment there; not on a directive's line. Quiet: none on its line before it takes a trailing
        // comment, as on a function's line; follows: one after it would take it, not trailing)
        for (let hi = a, j = g0 - 1; !hash[g0]; hi = cs[j--][0]) {
          const lo = j >= 0 ? Math.max(cs[j][1], ls[g0]) : ls[g0];
          for (let q = lo; q < hi && !may; q++) may = !docBlank(s[q]);
          if (may || lo === ls[g0] || listed[j]) break;
        }
        if (may && decls().quiet[g0]) [may, quiet, follows] = [false, true, follow()[2]];
      } else [p, k, may, stopped] = follow();
      // (a group both read the same is parsed once)
      let ms = parsed.get(a * s.length + b);
      if (!ms) {
        const m: CommentSpan[] = [];
        if (/[\\@<&]/.test(s.slice(a, b))) docParse(s, docLex(s, a, b), (x, y) => m.push([x, y]));
        parsed.set(a * s.length + b, (ms = m));
      }
      return { p, k, may, stopped, ms, quiet, follows };
    });
    // a comment whole: whether it is an empty // (it shows no more so than its opening; a doc comment or a /* has a
    // character but a blank after its first two)
    const whole = (i: number) => {
      const [x, y] = cs[i];
      put(i, x, y);
      return docBlankText(s.slice(x + 2, y));
    };
    const marks = (k: number) => {
      let hit = false;
      for (let q = cs[k][0]; q < cs[k][1]; q++)
        if (';{}#@'.includes(s[q])) {
          put(k, q, q + 1);
          hit = true;
        }
      return hit;
    };
    let opened = 0;
    gs.forEach(([g0, g1, trailing], n) => {
      const [a, b] = [cs[g0][0], cs[g1][1]];
      let { p, k } = rs[n];
      const { stopped, ms, quiet, follows } = rs[n];
      // (in a declaration after where that is, nothing takes it, whatever it is; a trailing one quiet too: §126)
      let ins: boolean | undefined;
      const inside = () => (ins ??= decls().within[g0] && (!trailing || decls().quiet[g0]));
      const may = rs[n].may && !(ms.length && inside());
      // the opening where the group before would have any and none of ;{}#@ comes between (to its line's start, a
      // trailing one); with -fparse-all-comments, a group it takes that clang would merge with the one before but for
      // a line break (blanks only between): its first comment whole (one it merged would show none but its spans).
      // None where the group before is a trailing one nothing takes, this one is inside, or quiet after a ;, { or }
      // after that group: what it is makes nothing take that group or not (§126)
      const pg = gs[n - 1];
      if (
        pg &&
        rs[n - 1].ms.length &&
        !(trailing && hash[g0]) &&
        !breaks(cs[pg[1]][1], trailing ? ls[g0] : a) &&
        !(pg[2] && !rs[n - 1].may) &&
        !(quiet && decls().after[g0] >= cs[pg[1]][1]) &&
        !inside()
      ) {
        if (all && may && (pg[2] === trailing || (pg[2] && !doc[g0])) && docBlankText(s.slice(cs[pg[1]][1], a))) {
          // (and while that is an empty //, the comment after it; all of them empty, the group before's last ones so: one
          // of it is not, as it has spans)
          let i = g0;
          while (i <= g1 && whole(i)) i++;
          if (i > g1) for (let j = pg[1]; whole(j); j--);
        } else open(g0);
      }
      if (!ms.length) return;
      if (stopped && !inside()) marks(stopped);
      // (a group of more with an ordinary first comment: its fourth character, < makes it trailing (a doc comment's
      // opening has its <); a /* one with code before it, the last one's last two: its text ends with */ or is of no kind)
      if (all && g1 > g0 && !doc[g0] && !inside()) {
        put(g0, a + 3, Math.min(a + 4, cs[g0][1]));
        if (s[a + 1] === '*' && before[g0]) put(g1, b - 2, b);
      }
      // (but those a group after another on its line opened)
      if (trailing) {
        if (!quiet) for (let j = g0 - 1; j >= opened && cs[j][0] >= ls[g0]; j--) if (listed[j]) open(j);
        opened = g0;
      }
      if (!may) {
        // (a quiet one: its comments' openings, as a declaration after it would take it, made one not trailing)
        if (quiet && follows && !inside()) for (let i = g0; i <= g1; i++) open(i);
        return;
      }
      // by comment: the spans merged and in order, swept once (a group may hold many comments, docParse many spans);
      // each comment's opening (one of another kind is none of the group)
      const us = union(ms);
      for (let i = g0, j = 0; i <= g1; i++) {
        const [x, y] = cs[i];
        while (j < us.length && us[j][1] <= x) j++;
        for (let q = j; q < us.length && us[q][0] < y; q++) put(i, Math.max(us[q][0], x), Math.min(us[q][1], y));
        if (!doc[i] || lt[i]) open(i);
      }
      if (trailing) return;
      for (;;) {
        const stop = k < cs.length ? cs[k][0] : s.length;
        if (breaks(p, stop) || k === cs.length || listed[k] || marks(k)) break;
        p = cs[k++][1];
      }
    });
    // (a group's first comment once: it may merge many by the column)
    let last = -1;
    for (const [t, c] of cols) {
      if (!hold[run[t]] || (decls().quiet[t] && decls().within[t])) continue;
      if (t !== last && before[t]) {
        keep.push([ls[t], cs[t][0]]);
        for (let j = t - 1; j >= 0 && cs[j][0] >= ls[t]; j--) put(j, cs[j][0], cs[j][1]);
      }
      if (t !== last) put(t, cs[t][0], cs[t][0] + 2);
      last = t;
      put(c, cs[c][0], cs[c][0] + 2);
    }
  }
  // a comment with any: its opening too (no code is //, /*: its line is no line of code; one reading may read it and the
  // other not by the character after it)
  for (const i of by.keys()) open(i);
  return { by, keep };
}

/** blanks only from x to y, with one line break at most (\r\n and \n\r one), as clang merges doc comments */
function oneBreak(s: string, x: number, y: number): boolean {
  let n = 0;
  for (let k = x; k < y; k++) {
    const c = s[k];
    if (c === '\n' || c === '\r') {
      if (++n > 1) return false;
      if ((s[k + 1] === '\n' || s[k + 1] === '\r') && s[k + 1] !== c) k++;
    } else if (!docHBlank(c)) return false;
  }
  return true;
}

/**
 * SQL: '...' and "..." ('' and "" in them), `...` (MySQL's names), [...] on its line (SQL Server's), E'...' (a backslash
 * escapes), $tag$...$tag$ (PostgreSQL's; the body of a function or DO block in plpgsql or sql read as SQL, its
 * comments comments). undefined for a quote after an odd run of backslashes: a close in PostgreSQL, an escape in
 * MySQL (which it is is not known here)
 */
function sqlString(s: string, i: number): number | undefined {
  const c = s[i];
  if ((c === 'E' || c === 'e') && s[i + 1] === "'" && !isIdent(s[i - 1])) return sqlQuoted(s, i + 1, "'", true);
  if (c === "'" || c === '"') return sqlQuoted(s, i, c, false);
  if (c === '`') return sqlQuoted(s, i, c, false, false);
  if (c === '[') {
    for (let j = i + 1; j < s.length && s[j] !== '\n'; j++) if (s[j] === ']') {
      if (s[j + 1] !== ']') return j + 1;
      j++;
    }
    return i;
  }
  if (c !== '$' || isIdent(s[i - 1])) return i;
  const m = /\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/y;
  m.lastIndex = i;
  const r = m.exec(s);
  if (!r) return i;
  const from = i + r[0].length;
  const at = s.indexOf(r[0], from);
  if (at < 0) return undefined;
  const k = at + r[0].length;
  if (sqlBody(s, i, k)) {
    // its comments, as the outer scan splits the string around them
    const saved = inner;
    const strings: CommentSpan[] = [];
    const cs = scan(s.slice(from, at), SQL, strings);
    inner = saved;
    if (!cs) return undefined;
    for (const [a, b] of cs) inner.push([from + a, from + b]);
  }
  return k;
}

/** a quoted SQL string or name from i, its quote doubled in it; esc: a backslash escapes, else (strict) a quote after an odd run of them is not known */
function sqlQuoted(s: string, i: number, q: string, esc: boolean, strict = true): number | undefined {
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (c === '\\' && esc) j++;
    else if (c === q) {
      if (!esc && strict && backslashes(s, j) % 2) return undefined;
      if (s[j + 1] !== q) return j + 1;
      j++;
    }
  }
  return undefined;
}

/** whether the $...$ string from i to k is the body of a function or a DO block in plpgsql or sql (its statement's head and tail, from the ; before it to the one after) */
function sqlBody(s: string, i: number, k: number): boolean {
  const head = s.slice(s.lastIndexOf(';', i - 1) + 1, i);
  const end = s.indexOf(';', k);
  const tail = s.slice(k, end < 0 ? s.length : end);
  const fn = /\b(?:FUNCTION|PROCEDURE)\b[\s\S]*\bAS\s*$/i.test(head);
  const block = /\bDO(?:\s+LANGUAGE\s+'?\w+'?)?\s*$/i.test(head);
  const lang = /\bLANGUAGE\s+'?(\w+)/i.exec(head)?.[1] ?? /\bLANGUAGE\s+'?(\w+)/i.exec(tail)?.[1] ?? (block ? 'plpgsql' : undefined);
  return (fn || block) && /^(?:plpgsql|sql)$/i.test(lang ?? '');
}

/** a -- comment: before a blank or the line's end (MySQL's rule; in PostgreSQL --x is one too, which counts here as code) */
function sqlLineAt(s: string, i: number): boolean {
  let j = i + 2;
  while (s[j] === '-') j++;
  return j >= s.length || /\s/.test(s[j]);
}

/**
 * C and C++: "..." and '...' (escapes by a backslash; not the ' of a number's digits, 1'000), R"d(...)d" (with a
 * u8, L, u or U before it)
 */
function cString(s: string, i: number): number | undefined {
  const c = s[i];
  if (c === '"') return quoted(s, i, 1, '"', { esc: true, multiline: false });
  if (c === "'") {
    let w = i;
    while (w > 0 && /[\w']/.test(s[w - 1])) w--;
    if (/^\d/.test(s.slice(w, i))) return i;
    for (let j = i + 1; j < s.length && s[j] !== '\n'; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === "'") return j + 1;
    }
    return i;
  }
  if (c === 'R' && s[i + 1] === '"') {
    let w = i;
    while (w > 0 && isIdent(s[w - 1])) w--;
    if (!/^(?:u8|[LuU])?$/.test(s.slice(w, i))) return i;
    const m = /R"([^()\\\s]{0,16})\(/y;
    m.lastIndex = i;
    const r = m.exec(s);
    if (!r) return i;
    const e = s.indexOf(`)${r[1]}"`, m.lastIndex);
    return e < 0 ? undefined : e + r[1].length + 2;
  }
  return i;
}

/**
 * make: a recipe's line (a tab first) with the lines it continues, a define's body to its endef (each its own text:
 * a # in them is the shell's, or the variable's), a $(...) or ${...} (a # in one is no comment), $$ and a one-char
 * name ($#), a backslash's char (\# is no comment, \\# is one), as GNU make's find_char_unquote reads them
 */
function makeString(s: string, i: number): number | undefined {
  const c = s[i];
  if (i === 0 || s[i - 1] === '\n') {
    if (c === '\t') return continuedEnd((t, e) => backslashes(t, e) % 2 === 1)(s, i);
    const d = /[ \t]*(?:(?:override|export|private|unexport)[ \t]+)*define\b/y;
    d.lastIndex = i;
    if (d.test(s)) {
      let depth = 1;
      const re = /^[ \t]*(?:(?:override|export|private|unexport)[ \t]+)*(define|endef)\b/gm;
      const nl = s.indexOf('\n', i);
      if (nl < 0) return undefined;
      re.lastIndex = nl + 1;
      for (let r = re.exec(s); r; r = re.exec(s)) {
        if (r[1] === 'define') depth++;
        else if (--depth === 0) return r.index + r[0].length;
      }
      return undefined;
    }
  }
  if (c === '\\') return i + 2;
  if (c !== '$') return i;
  const open = s[i + 1];
  // $$, a one-char name ($# too)
  if (open !== '(' && open !== '{') return open === undefined || open === '\n' ? i : i + 2;
  const close = open === '(' ? ')' : '}';
  let depth = 0;
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === open) depth++;
    else if (s[j] === close && --depth === 0) return j + 1;
  }
  return undefined;
}

/** .env: a value's quotes (where it starts, after its KEY=), over lines; in '...' a quote after an odd run of backslashes is not known (an escape in some readers, not in others) */
function envString(s: string, i: number): number | undefined {
  const c = s[i];
  if (c !== '"' && c !== "'" && c !== '`') return i;
  const start = s.lastIndexOf('\n', i - 1) + 1;
  if (!/^[ \t]*(?:export[ \t]+)?[\w.-]+[ \t]*=[ \t]*$/.test(s.slice(start, i))) return i;
  if (c === "'") return sqlQuoted(s, i, "'", false);
  return quoted(s, i, 1, c, { esc: true, multiline: true });
}

/** a Dockerfile: a quoted string on its line (a << in it is no here-document), a here-document */
function dockerString(s: string, i: number): number | undefined {
  const c = s[i];
  if (c === '"' || c === "'") {
    for (let j = i + 1; j < s.length && s[j] !== '\n'; j++) {
      if (s[j] === '\\' && c === '"') j++;
      else if (s[j] === c) return j + 1;
    }
    return i;
  }
  return hereDoc(s, i);
}

/** a # that opens a comment where a word starts: a line's start, after a space (one no backslash escapes), and in shell after ; & | ( ) */
const wordStart = (ops: string) => (s: string, i: number) => i === 0 || s[i - 1] === '\n' || ((s[i - 1] === ' ' || s[i - 1] === '\t') && s[i - 2] !== '\\') || ops.includes(s[i - 1]);

/** SQL (see sqlString), its directives as code: MySQL's /*! and hints, a migration tool's (goose, sql-migrate, dbmate, Liquibase), sqlc's and HugSQL's query names */
/**
 * How a language's tokens meet, for the blanks between them (Squeeze). pairs: two marks side by
 * side in a token of its of two or more marks, or in a comment's opening (`--`, `=>`, `/*`): a
 * blank between them is code (`a - -b`, `a / *p`); marks: any two of which make one token (OCaml's
 * operators: `=-` is one, its `$` one of them; R's `$`: no name's); word: marks that make one
 * token with a word or a quote next to them (Rust's `r#x`, OCaml's `~x:`, C#'s `@x`); name: marks
 * that a name has (R's `.`: `is.na`, `...`); stay: marks a blank next to which is code (Kotlin's
 * `a ?.b`, `return @l`); quote: a word and a quote next to it are two tokens but where the word is
 * one of these (a string's prefix: Python's `r "x"` is no `r"x"`, C#'s `$ "x"` no `$"x"`; absent:
 * they may be one, as Rust's `r"x"`, C++'s `L"x"` and `"x"_s`, OCaml's `x'a'`), or the word after a
 * string's close starts with suffix (C#'s `"x" u8` is no `"x"u8`, `"x"u8x` is `"x"u8 x`); cpp: a preprocessor's lines as
 * they are (`#define f (x)` is no `#define f(x)`), asIs: and those that start with one of these
 * (C#'s `#:package` and `#!`, a tool's); bare: a quote may open or close no string (Rust's
 * lifetime, OCaml's type variable), and a blank next to such a quote is code (a char's quote an
 * edit broke: `'>'` with a comment in it is no `'>'`), but for a name's (OCaml's `x'`).
 */
export interface Tokens {
  pairs: Set<string>;
  marks: string;
  word: string;
  name: string;
  stay: string;
  quote?: RegExp;
  suffix?: RegExp;
  cpp?: boolean;
  asIs?: RegExp;
  bare?: boolean;
}

/** a language's Tokens: its tokens of two or more marks (space apart), and the rest */
function tokens(glue: string, o: Partial<Omit<Tokens, 'pairs'>> = {}): Tokens {
  const pairs = new Set<string>();
  for (const t of glue.split(' ')) for (let i = 1; i < t.length; i++) pairs.add(t.slice(i - 1, i + 1));
  return { pairs, marks: '', word: '', name: '', stay: '', ...o };
}

const C_OPS = '++ -- && || == != <= >= += -= *= /= %= &= |= ^= <<= >>= << >> -> ... // /* */';
/** JS and TS (an HTML-like comment's <!-- and -->, a private name's #, a decorator's @) */
export const JS_TOKENS = tokens(`${C_OPS} ** **= === !== >>> >>>= ?? ??= &&= ||= ?. => <!-- --> #!`, { word: '#@', quote: /$^/ });
const PY_TOKENS = tokens('** // -> := == != <> <= >= << >> += -= *= /= //= %= &= |= ^= >>= <<= **= @= ...', { quote: /^[rRbBuUfFtT]{1,2}$/ });
const GO_TOKENS = tokens(`${C_OPS} &^ &^= <- :=`, { quote: /$^/ });
const RS_TOKENS = tokens(`${C_OPS} :: => ..= #! #[ <-`, { word: '#', bare: true });
const ML_TOKENS = tokens('[| |] {| |} (* *) [@ [@@ [% [%% {< >} [< [> .( .[ .{ ;; ::', { marks: '!$%&*+-./:<=>?@^|~#', word: '~?:#', bare: true });
const JAVA_TOKENS = tokens(`${C_OPS} >>> >>>= ::`, { quote: /$^/ });
const KT_TOKENS = tokens(`${C_OPS} === !== :: .. ..< ?. ?: !!`, { stay: '?!@', quote: /$^/ });
/** C#: as Roslyn reads it (`a? .b` is `a?.b`), a directive's line too (`# if X` is `#if X`), but #: and #! */
const CS_TOKENS = tokens(`${C_OPS} >>> >>>= => :: ?? ??= ..`, { word: '@', quote: /\$$/, suffix: /^[uU]8/, asIs: /^#[!:]$/ });
const C_TOKENS = tokens(`${C_OPS} ->* .* :: <=> ## <: :> <% %> %: %:%: [[ ]]`, { cpp: true });
/** R: as its parser reads it (`a[[1] ]` is `a[[1]]`, `a $ b` is `a$b`, but `a[ [1]]` no `a[[1]]`) */
const R_TOKENS = tokens('** <= >= == != && || <- <<- -> ->> := |> :: => [[', { name: '.', marks: '$', quote: /^[rR]$/ });

const SQL: Scan = {
  line: '--',
  lineAt: sqlLineAt,
  lineEnd: loneCr,
  block: ['/*', '*/'],
  string: sqlString,
  // PostgreSQL rejects a NUL (libpg-query too), its server a byte that is no UTF-8 (psql -f drops a -- comment before it sends)
  rejects: holds(/[\0\uFFFD]/),
  kept: (t) => /^\/\*[!+]|^--\s*(?:\+|name:|:name\b|migrate:|liquibase\b|changeset\b|rollback\b|precondition|validCheckSum\b|ignoreLines\b|comment:)/i.test(t),
};

const SCANS: { ext: RegExp; scan: Scan }[] = [
  {
    ext: /\.pyi?$/,
    scan: {
      line: '#',
      lineEnd: endAt(CR),
      string: pyString,
      squeeze: PY_TOKENS,
      // CPython rejects a NUL; python a.py a byte that is no UTF-8 (an import reads it)
      rejects: holds(/[\0\uFFFD]/),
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
      squeeze: GO_TOKENS,
      kept: (t) => /^\/\/(?:go:|line |export |extern |\s*\+build)|^\/\*line /.test(t),
      // gc and gofmt reject a NUL, a BOM but the file's first, a byte that is no UTF-8
      rejects: holds(/[\0\uFEFF\uFFFD]/),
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
      squeeze: RS_TOKENS,
      rejects: rsRejects,
    },
  },
  {
    ext: /\.mbt$/,
    // moonc reads no file with a byte that is no UTF-8
    scan: { line: '//', lineEnd: crOrSeparators, string: mbtString, rejects: holds(/\uFFFD/) },
  },
  {
    ext: /\.mli?$/,
    scan: { block: ['(*', '*)'], nested: true, string: mlString, stringsInComments: true, squeeze: ML_TOKENS },
  },
  {
    ext: /\.css$/i,
    // a comment minifiers keep (/*! a licence), a source map's; dart-sass rejects a U+FFFD (a byte that is no UTF-8 is one to it), postcss, lightningcss and less read it
    scan: { block: ['/*', '*/'], string: cssString, kept: (t) => /^\/\*[!#]/.test(t), rejects: holds(/\uFFFD/) },
  },
  {
    ext: /\.scss$/i,
    // dart-sass ends a // comment at a form feed too
    scan: { line: '//', lineEnd: endAt(/[\n\f]|\r(?!\n)/g), block: ['/*', '*/'], string: cssString, kept: (t) => /^\/\*[!#]/.test(t), rejects: holds(/\uFFFD/) },
  },
  {
    ext: /\.less$/i,
    scan: { line: '//', lineEnd: endAt(CR), block: ['/*', '*/'], string: cssString, kept: (t) => /^\/\*[!#]/.test(t) },
  },
  {
    ext: /\.html?$/i,
    // a conditional comment, a server-side include, a template's (Knockout's), a marker one writes
    scan: { block: ['<!--', '-->'], blockEnd: htmlCommentEnd, string: htmlString, kept: htmlKept },
  },
  { ext: /\.(?:xml|svg)$/i, scan: { block: ['<!--', '-->'], string: htmlString, kept: htmlKept, rejects: xmlRejects } },
  {
    ext: /\.ya?ml$/i,
    // a schema a tool reads, cloud-init's first line
    // libyaml (PyYAML, Psych) and go-yaml reject what YAML does not print, js-yaml a NUL, the yaml package none
    // oxlint-disable-next-line no-control-regex
    scan: { line: '#', lineAt: wordStart(''), lineEnd: yamlLineEnd, string: yamlString, rejects: holds(/[\0-\x08\x0B\x0C\x0E-\x1F\x7F-\x84\x86-\x9F\uFFFE\uFFFF\uFFFD]/), start: () => (yamlFlow = 0), kept: (t, _, at) => /^#\s*yaml-language-server:/.test(t) || (at === 0 && /^#cloud-config\b/.test(t)) },
  },
  {
    ext: /\.toml$/i,
    // taplo's schema; tomllib and cargo reject a control character but a tab
    // oxlint-disable-next-line no-control-regex
    scan: { line: '#', lineEnd: loneCr, string: tomlString, kept: (t) => t.startsWith('#:schema'), rejects: holds(/[\0-\x08\x0B\x0C\x0E-\x1F\x7F\uFFFD]/) },
  },
  {
    ext: /\.(?:sh|bash)$/i,
    // a hashbang, shellcheck's directives; bash reads a file with a NUL on its first line as no script (dash reads it)
    scan: { line: '#', lineAt: wordStart(';&|()'), string: shString, kept: (t, _, at) => (at === 0 && t.startsWith('#!')) || /^#\s*shellcheck\s/.test(t), rejects: holds(/\0/) },
  },
  { ext: /\.sql$/i, scan: SQL },
  {
    ext: /\.java$/,
    // jbang's //DEPS and the like; a file with a \u escape of a line break, a quote, a / or * or a backslash has no comments here (javac reads them first);
    // javac rejects a byte that is no UTF-8, and a \u that an even run of backslashes is before without four hex digits (C:\users)
    scan: {
      line: '//',
      lineEnd: endAt(CR),
      block: ['/*', '*/'],
      string: javaString,
      squeeze: JAVA_TOKENS,
      kept: (t) => /^\/\/[A-Z_]{3,}\b/.test(t),
      opaque: (t) => /\\u+00(?:0[ad]|2[27af]|5c)/i.test(t),
      rejects: holds(/\uFFFD|(?<!\\)(?:\\\\)*\\u+(?!u|[\dA-Fa-f]{4})/),
    },
  },
  { ext: /\.kts?$/, scan: { line: '//', lineEnd: endAt(CR), block: ['/*', '*/'], nested: true, string: ktString, squeeze: KT_TOKENS } },
  // scala-cli's //> using; scalac ends the file at U+001A, 2.13's rejects a bidi control and a byte that is no UTF-8
  // oxlint-disable-next-line no-control-regex
  { ext: /\.(?:scala|sc)$/, scan: { line: '//', lineEnd: endAt(CR), block: ['/*', '*/'], nested: true, string: scalaString, kept: (t) => /^\/\/>\s*using\b/.test(t), rejects: holds(/[\x1A\u202A-\u202E\u2066-\u2069\uFFFD]/) } },
  // SwiftPM's swift-tools-version line; swiftc rejects a byte that is no UTF-8
  { ext: /\.swift$/, scan: { line: '//', lineEnd: endAt(CR), block: ['/*', '*/'], nested: true, string: swiftString, kept: (t) => /^\/\/\s*swift-tools-version\s*:/.test(t), rejects: holds(/\uFFFD/) } },
  // a /* on a directive's line opens no comment (Roslyn reads no delimited comment there)
  { ext: /\.cs$/, scan: { line: '//', lineEnd: csLineEnd, block: ['/*', '*/'], blockAt: (s, i) => !directiveLine(s, i), string: csString, squeeze: CS_TOKENS } },
  {
    ext: /\.[rR]$/,
    // a hashbang, roxygen's tags that write the NAMESPACE
    scan: { line: '#', string: rString, squeeze: R_TOKENS, kept: (t, _, at) => (at === 0 && t.startsWith('#!')) || /^#'\s*@(?:export|import|importFrom|useDynLib|include|exportS3Method|rawNamespace)\b/.test(t) },
  },
  {
    ext: /\.(?:rb|rake|gemspec|ru)$|(?:^|\/)(?:Rakefile|Gemfile|Guardfile|Vagrantfile)$/,
    // a hashbang, the magic comments (frozen_string_literal and the like change what runs)
    scan: { line: '#', string: rubyString, kept: (t, _, at) => (at === 0 && t.startsWith('#!')) || /^#\s*(?:-\*-.*)?(?:frozen[_-]string[_-]literal|(?:en)?coding|warn[_-]indent|shareable[_-]constant[_-]value)\s*:/i.test(t) },
  },
  {
    ext: /\.(?:c|h|cc|cpp|cxx|c\+\+|hh|hpp|hxx|h\+\+|ino|cu|cuh)$/i,
    // a // comment goes on over a line that ends with a backslash (a \r ends one too); a fallthrough comment GCC reads, one gcc or clang warns about
    scan: { line: '//', lineEnd: continuedEnd(cContinued, CR), block: ['/*', '*/'], string: cString, squeeze: C_TOKENS, kept: (t) => /\bfall(?:s|ing)?[ \t-]*thr(?:ough|u)\b/i.test(t) || cWarned(t), opaque: (s) => C_APART.test(s), pieces: cDocPieces },
  },
  {
    ext: /(?:^|\/)(?:GNU)?[Mm]akefile$|\.(?:mk|make)$/,
    scan: {
      line: '#',
      lineEnd: continuedEnd((s, e) => backslashes(s, e) % 2 === 1),
      string: makeString,
      // a comment after a blank in an assignment's line: the blank before it is the value's (X = a # b is "a ")
      kept: (_, s, at) => (s[at - 1] === ' ' || s[at - 1] === '\t') && makeLine(s, at).includes('='),
      // another recipe prefix: its lines are not known
      opaque: (s) => /^[ \t]*\.RECIPEPREFIX\b/m.test(s),
      // GNU make rejects a NUL in a comment
      rejects: holds(/\0/),
    },
  },
  {
    ext: /(?:^|\/)(?:[\w.-]+\.)?(?:Dockerfile|Containerfile)(?:\.[\w.-]+)?$|\.dockerfile$/i,
    // a # at a line's start (in a continued instruction too), out of a here-document; the parser's directives
    scan: { line: '#', lineAt: atLineStart, string: dockerString, kept: (t) => /^#\s*(?:syntax|escape|check)\s*=/i.test(t) },
  },
  {
    ext: /\.(?:ini|cfg)$|(?:^|\/)\.(?:editorconfig|flake8|pylintrc|coveragerc|gitconfig|npmrc)$/i,
    // a # or ; at a line's start: one after a value is the value's (configparser's, by default); configparser's read() rejects a byte that is no UTF-8, git config not
    scan: { line: ['#', ';'], lineAt: atLineStart, lineEnd: loneCr, string: (_, i) => i, rejects: holds(/\uFFFD/) },
  },
  {
    ext: /(?:^|\/)\.env(?:\.[\w.-]+)?$|\.env$/i,
    // a # at a line's start or after a blank, out of a quoted value (KEY=a#b keeps its #: some readers do); python-dotenv rejects a byte that is no UTF-8
    scan: { line: '#', lineAt: (s, i) => atLineStart(s, i) || s[i - 1] === ' ' || s[i - 1] === '\t', lineEnd: crOrSeparators, string: envString, rejects: holds(/\uFFFD/) },
  },
];

/** a make line's text before at, from the start of the lines it continues */
function makeLine(s: string, at: number): string {
  let start = s.lastIndexOf('\n', at - 1) + 1;
  while (start > 0 && backslashes(s, s[start - 2] === '\r' ? start - 2 : start - 1) % 2 === 1) start = s.lastIndexOf('\n', start - 2) + 1;
  return s.slice(start, at);
}

const JS = /\.[cm]?[jt]sx?$/;
/**
 * JS/TS comments a tool reads: /// <reference> (TS's directives: /// then a tag; a /// of words is a
 * doc comment, §88), //# sourceMappingURL, a test environment, a bundler's annotations
 */
const jsKept = (t: string) => /^(?:\/\/\/\s*<|\/\/#|#!)/.test(t) || /@(?:jest|vitest)-environment\b|^\/\*\s*[#@]__[A-Z_]+__\s*\*\/$|webpack[A-Z]\w*\s*:|@vite-ignore/.test(t);

type Parse = (file: string, src: string) => { program: unknown; comments: { start: number; end: number }[]; errors: unknown[] };
let parseJs: Parse | undefined;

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
 * A JS/TS tree's spans, in one walk of it:
 * - strings: those that can run over a line: a template literal whole, with what is inside its ${}
 *   (a line that starts in one goes on with the statement), and a string with a line continuation;
 * - types (TS): what type stripping erases (node --experimental-strip-types, a bundler): interfaces,
 *   type aliases, annotations (with the `?` or `!` before one), type arguments and parameters,
 *   declare, overloads, abstract members and classes, a member's accessibility, readonly and
 *   override, `implements` and its list, `as` and `satisfies` with their type, `<T>x`, `!`,
 *   type-only imports and exports, a namespace of types only. An enum, a parameter property, a
 *   namespace with values: code;
 * - constEnums (TS): the const enums (an export of one whole), but declare's (a type): tsc erases one,
 *   its values inlined where they are used, so V8 counts no code there; node's
 *   --experimental-transform-types, esbuild and swc emit it as an enum, which runs on load. Either way
 *   a change to one changes what runs where it is used: code to a change (src/affected.ts:
 *   moduleLines), not a type.
 * Each sorted by start (types the longest first: one may hold another).
 */
function walkJs(program: unknown, text: string, ts: boolean): { strings: CommentSpan[]; types: TypeSpan[]; constEnums: CommentSpan[]; texts: CommentSpan[]; own: CommentSpan[] } {
  const strings: CommentSpan[] = [];
  // the strings' own text, which can hold a line's break: a template's but its ${}, a string's
  const own: CommentSpan[] = [];
  const types: TypeSpan[] = [];
  const constEnums: CommentSpan[] = [];
  // where blanks are text: strings, a template's (not its ${}, code), regular expressions, JSX text
  const texts: CommentSpan[] = [];
  const multi = /`|\\\r?\n/.test(text);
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
    for (const m of text.slice(from, to).matchAll(re)) types.push([from + m.index, from + m.index + m[0].length, flags]);
  };
  // after its decorators: where a class or a member starts
  const after = (n: TsNode) => Math.max(n.start!, ...((n.decorators as TsNode[] | undefined) ?? []).map((d) => d.end!));
  const constEnum = (n: TsNode | undefined) => n?.type === 'TSEnumDeclaration' && n.const === true && n.declare !== true;
  // typed: in a span of types (none in it is one of its own); inEnum: in a const enum
  const walk = (n: unknown, meta: number, typed: boolean, inEnum: boolean): void => {
    if (Array.isArray(n)) {
      for (const x of n) walk(x, meta, typed, inEnum);
      return;
    }
    if (!n || typeof n !== 'object') return;
    const o = n as TsNode;
    if (typeof o.start === 'number' && (o.type === 'TemplateLiteral' || o.type === 'TSTemplateLiteralType' || o.type === 'JSXText' || (o.type === 'Literal' && (typeof o.value === 'string' || !!o.regex)))) {
      if (o.type === 'TemplateLiteral' || o.type === 'TSTemplateLiteralType') for (const q of o.quasis as TsNode[]) texts.push([q.start!, q.end!]);
      else texts.push([o.start, o.end!]);
      if (multi && (o.type === 'TemplateLiteral' || (o.type === 'Literal' && typeof o.value === 'string'))) strings.push([o.start, o.end!]);
      if (multi && o.type === 'TemplateLiteral') for (const q of o.quasis as TsNode[]) own.push([q.start!, q.end!]);
      else if (multi && o.type === 'Literal' && typeof o.value === 'string') own.push([o.start, o.end!]);
    }
    if (ts && !inEnum && (constEnum(o) || (o.type === 'ExportNamedDeclaration' && constEnum(o.declaration as TsNode)))) {
      constEnums.push([o.start!, o.end!]);
      inEnum = true;
    }
    if (ts && !typed && typeof o.start === 'number') {
      if (typeOnly(o)) {
        // a type annotation with its `?` or `!` (x?: T, y!: T, a comment between them too), which go with it
        let s = o.start;
        if (o.type === 'TSTypeAnnotation')
          for (let j = s - 1; j >= 0; j--) {
            if (text.startsWith('*/', j - 1)) j = text.lastIndexOf('/*', j - 2);
            else if (!/[\s?!]/.test(text[j])) break;
            else if (text[j] === '?' || text[j] === '!') s = j;
          }
        types.push([s, o.end!, o.type === 'TSTypeAnnotation' ? meta : 0]);
        typed = true;
      } else {
        const e = o.expression as TsNode | undefined;
        if ((o.type === 'TSAsExpression' || o.type === 'TSSatisfiesExpression' || o.type === 'TSNonNullExpression') && e) types.push([e.end!, o.end!, 0]);
        else if (o.type === 'TSTypeAssertion' && e) types.push([o.start, e.start!, TYPE_PRE]);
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
            types.push([k >= o.start ? k : imp[0].start!, imp[imp.length - 1].end!, 0]);
          }
        } else if ((o.type === 'PropertyDefinition' || o.type === 'MethodDefinition' || o.type === 'AccessorProperty') && (o.accessibility || o.readonly || o.override))
          words(after(o), (o.key as TsNode).start!, MODIFIER, TYPE_PRE);
        // a function's body: what it declares is no member of the class around it
        else if (o.type === 'BlockStatement') meta = 0;
      }
    }
    for (const k in o) {
      const v = o[k];
      if (k !== 'parent' && v && typeof v === 'object') walk(v, meta, typed, inEnum);
    }
  };
  walk(program, 0, false, false);
  return { strings: strings.sort((a, b) => a[0] - b[0]), types: types.sort((a, b) => a[0] - b[0] || b[1] - a[1]), constEnums: constEnums.sort((a, b) => a[0] - b[0]), texts, own: own.sort((a, b) => a[0] - b[0]) };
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

/**
 * the comments a string's reader met inside it (shell: in a "$(...)"; YAML: on a block scalar's
 * own line), in their order: scan() takes them out of the string's span
 */
let inner: CommentSpan[] = [];

function scan(s: string, L: Scan, strings: CommentSpan[]): CommentSpan[] | undefined {
  L.start?.();
  const out: CommentSpan[] = [];
  const lines = L.line === undefined ? [] : [L.line].flat();
  let i = 0;
  while (i < s.length) {
    if (lines.some((x) => s.startsWith(x, i)) && (!L.lineAt || L.lineAt(s, i))) {
      let e = L.lineEnd ? L.lineEnd(s, i) : s.indexOf('\n', i);
      if (e === undefined) return undefined;
      if (e < 0) e = s.length;
      out.push([i, e]);
      i = e;
      continue;
    }
    if (L.block && s.startsWith(L.block[0], i) && (!L.blockAt || L.blockAt(s, i))) {
      if (L.blockEnd) {
        const e = L.blockEnd(s, i);
        if (e === undefined) return undefined;
        out.push([i, e]);
        i = e;
        continue;
      }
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
    inner = [];
    const k = L.string(s, i);
    if (k === undefined) return undefined;
    if (k > i) {
      // the string, without the comments in it
      let at = i;
      for (const c of inner) {
        if (c[0] < at || c[1] > k) continue;
        if (c[0] > at) strings.push([at, c[0]]);
        out.push(c);
        at = c[1];
      }
      if (k > at) strings.push([at, k]);
    }
    i = k > i ? k : i + 1;
  }
  inner = [];
  const code = L.code?.(s) ?? [];
  return code.length ? out.filter(([a, b]) => !code.some(([x, y]) => x <= a && b <= y)) : out;
}

/** a source's comments, which a tool reads, and its strings (char literals too), each sorted */
export interface Lexed {
  comments: CommentSpan[];
  kept: boolean[];
  strings: CommentSpan[];
  /** TS: what type stripping erases (walkJs), sorted by start, the longest first: one may hold another */
  types?: TypeSpan[];
  /** JS/TS: the import and re-export statements (moduleSpans) */
  modules?: CommentSpan[];
  /** TS: the const enums (walkJs) */
  constEnums?: CommentSpan[];
  /** JS/TS: the top-level functions and classes (routineSpans) */
  routines?: CommentSpan[];
  /** JS/TS: the top-level statements */
  statements?: CommentSpan[];
  /** where the blanks between tokens are no code (JS/TS, a language SCANS squeezes): its texts, which cutOut keeps */
  squeeze?: Squeeze;
  /** JS/TS: the strings' own text, where it differs from strings (a template's without its ${}): stringEdges */
  own?: CommentSpan[];
}
const memo = new Map<string, Map<string, Lexed | undefined>>();

// each text's comments alone, by file kind
const commentMemo = new Map<string, CommentSpan[] | undefined>();
/** whether its comments are known here (JS and TS, a language SCANS reads): a line in a string that starts as a comment does is no comment */
export const lexes = (file: string) => JS.test(file) || SCANS.some((x) => x.ext.test(file));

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
  const n = js ? -1 : SCANS.findIndex((x) => x.ext.test(file));
  const L = SCANS[n]?.scan;
  if (!js && !L) return undefined;
  // (by its scan: two languages of one comment mark lex a text apart)
  const key = js ? file.slice(file.lastIndexOf('.')) : `scan:${n}`;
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
      const ts = /\.[cm]?tsx?$/.test(file);
      const w = walkJs(p.program, text, ts);
      r = { comments, kept: comments.map(([a, b]) => jsKept(text.slice(a, b))), strings: w.strings, modules: moduleSpans(p.program), routines: routineSpans(p.program), statements: (p.program as unknown as { body: TsNode[] }).body.map((n): CommentSpan => [n.start!, n.end!]), squeeze: { keep: union(w.texts), tokens: JS_TOKENS }, own: w.own, ...(ts ? { types: w.types, constEnums: w.constEnums } : {}) };
    }
  } else if (!L!.opaque?.(text)) {
    const strings: CommentSpan[] = [];
    const comments = scan(text, L!, strings);
    // (none a reader rejects)
    if (comments && !comments.some(([a, b]) => L!.rejects?.(text.slice(a, b), text, a))) {
      r = { comments, kept: comments.map(([a, b]) => !!L!.kept?.(text.slice(a, b), text, a)), strings };
      // (C's doc comments: what clang reads in them, apart from their prose)
      const ps = L!.pieces?.(text, comments);
      if (ps?.by.size) Object.assign(r, apart(comments, r.kept, ps.by));
      // (Go's examples whole: their comments are code, and their // Output: lines compared)
      if (L!.squeeze) r.squeeze = { keep: union([...strings, ...(L!.code?.(text) ?? []), ...(ps?.keep ?? [])]), tokens: L!.squeeze };
    }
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
 * Each line of a source with its comments out (each, or a run of them, with the blanks around, one
 * space; its line breaks kept), the blanks between its tokens squeezed where they are no code
 * (Squeeze), and no trailing blanks; all: the ones a tool reads too; types: and in TS what type
 * stripping erases (cutOut), but the types decorators may emit (TYPE_META); undefined where its
 * comments are not known (commentSpans).
 */
export function codeByLine(file: string, text: string, all = false, types = false): string[] | undefined {
  const cs = commentSpans(file, text, all);
  if (!cs) return undefined;
  const lex = lexOf(file, text)!;
  const ts = types ? (lex.types ?? []).filter((t) => !(t[2] & TYPE_META)) : [];
  // (but a string's blanks at a line's end, and its blank lines: stringEdges)
  const tail = stringTails(lex, text, types);
  return cutOut(text, cs, ts, squeezeOf(lex, all))
    .split('\n')
    .map((l, i) => (!tail.has(i) ? l.trimEnd() : l.endsWith('\r') ? l.slice(0, -1) : l));
}

/** a source's lines (from 0) that a string's own text holds at their ends (stringEdges) */
export interface Edges {
  /** a line whose break is a string's with the blanks before it (a blank line in a string: all of it), to its break's offset (the text's length at its end) */
  tail: Map<number, number>;
  /** a line that starts in a string with blanks, the string's */
  head: Set<number>;
}
const edgeMemo = new WeakMap<Lexed, Edges>();

/**
 * Where a string's own text (a template's, a raw string's, a docstring's, a block scalar's, a
 * here-document's) holds a line's blanks: at its end, before a break in the string or the break (or
 * the text's end) the string ends at, as a line string does (MoonBit's #|, a block scalar's last line;
 * a blank line in one is all its blanks), or at its start, after a break in it. Those are the string's
 * value, no code's layout: a trailing blank, a blank line or an indent in an inline snapshot is a
 * change to what it holds. A line's \r is its break's (a template's value has none).
 */
export function stringEdges(lex: Lexed, text: string): Edges {
  const known = edgeMemo.get(lex);
  if (known) return known;
  const r: Edges = { tail: new Map(), head: new Set() };
  const blank = (c: string | undefined) => c !== undefined && c !== '\n' && /\s/.test(c);
  let line = 0;
  let at = 0;
  // the next break from i, the text's end when none comes (its last line, when it has one with no break)
  const last = text.endsWith('\n') ? -1 : text.length;
  const brk = (i: number) => {
    const n = text.indexOf('\n', i);
    return n >= 0 || i > text.length ? n : last;
  };
  for (const [a, b] of lex.own ?? lex.strings) {
    // its breaks, and the one (or the text's end) it ends at: a line string (MoonBit's #|) or a block scalar's last line runs to it
    for (let n = brk(Math.max(a, at)); n >= 0 && n <= b; n = brk(n + 1)) {
      for (let m = text.indexOf('\n', at); m >= 0 && m < n; m = text.indexOf('\n', m + 1)) line++;
      const s = text.lastIndexOf('\n', n - 1) + 1;
      let x = n > s && text[n - 1] === '\r' ? n - 1 : n;
      const end = x;
      while (x > s && blank(text[x - 1])) x--;
      if ((x < end || x === s) && a <= x) r.tail.set(line, n);
      let p = n + 1;
      while (p < b && blank(text[p]) && text[p] !== '\r') p++;
      if (p > n + 1) r.head.add(line + 1);
      at = n + 1;
      line++;
    }
  }
  edgeMemo.set(lex, r);
  return r;
}

/** stringEdges' tail lines, but with types those whose break is in what type stripping erases (a template literal type's) */
export function stringTails(lex: Lexed, text: string, types: boolean): Set<number> {
  const ts = types ? (lex.types ?? []).filter((t) => !(t[2] & TYPE_META)) : [];
  const out = new Set<number>();
  for (const [l, n] of stringEdges(lex, text).tail) if (!ts.some(([a, b]) => a <= n && n < b)) out.add(l);
  return out;
}

/** a source's Squeeze, its comments a tool reads kept as they are too (but all: then they go) */
export function squeezeOf(lex: Lexed, all = false): Squeeze | undefined {
  if (!lex.squeeze || all || !lex.kept.some(Boolean)) return lex.squeeze;
  return { ...lex.squeeze, keep: union([...lex.squeeze.keep, ...lex.comments.filter((_, i) => lex.kept[i])]) };
}

/** comments with the spans in them that are code (by comment) apart: those spans kept, the rest of the comment not (§124) */
function apart(cs: CommentSpan[], kept: boolean[], ps: Map<number, CommentSpan[]>): Pick<Lexed, 'comments' | 'kept'> {
  const r: Pick<Lexed, 'comments' | 'kept'> = { comments: [], kept: [] };
  const add = (a: number, b: number, k: boolean) => {
    r.comments.push([a, b]);
    r.kept.push(k);
  };
  cs.forEach(([a, b], i) => {
    const p = kept[i] ? undefined : ps.get(i);
    if (!p) return add(a, b, kept[i]);
    let at = a;
    for (const [x, y] of union(p)) {
      if (x > at) add(at, x, false);
      add(x, y, true);
      at = y;
    }
    if (at < b) add(at, b, false);
  });
  return r;
}

/** spans as one sorted list, those that overlap or meet merged */
export function union(spans: CommentSpan[]): CommentSpan[] {
  const out: CommentSpan[] = [];
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0]))
    if (out.length && a <= out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], b);
    else out.push([a, b]);
  return out;
}

/** a text with these spans out, each (or a run of them) with the blanks around one space, its line breaks kept */
export const blankOut = (text: string, cs: CommentSpan[]): string => cutOut(text, cs);

/**
 * Where cutOut squeezes the blanks between tokens: all but those in keep (strings, regular
 * expressions, JSX text, a comment a tool reads: spans of the text, sorted, apart), and those that
 * start a line; where two tokens of its language meet as tokens says (Tokens).
 */
export interface Squeeze {
  keep: CommentSpan[];
  tokens: Tokens;
}

const tokenChar = (c: string) => c > '\x7f' || /[\w$"'`]/.test(c);
const QUOTE = `"'\``;
/** a character of a word of t's language: tokenChar's or a name's (Tokens), but a mark's */
const wordChar = (c: string, t: Tokens) => (tokenChar(c) || t.name.includes(c)) && !t.marks.includes(c);
/** the word that ends at j (its characters as wordChar's, but a quote's) */
function wordBefore(out: string, j: number, t: Tokens): string {
  let i = j;
  while (i > 0 && wordChar(out[i - 1], t) && !QUOTE.includes(out[i - 1])) i--;
  return out.slice(i, j);
}
/** the word that starts at e (as wordBefore's) */
function wordAfter(out: string, e: number, t: Tokens): string {
  let i = e;
  while (i < out.length && wordChar(out[i], t) && !QUOTE.includes(out[i])) i++;
  return out.slice(e, i);
}
/**
 * Whether the blanks between two characters of code (out's at j - 1 and e) can go, as t's tokens
 * meet: between a bracket or a separator and a bracket, a separator, a word or a quote (`f (x)`,
 * `[ 1, 2 ]`, `"a" )`), but where they make one token (R's `[[`, C++'s attributes, OCaml's `;;`);
 * next to a mark but where the two make one token (`a - -b`, `( * )`, `a / *p`), or a number goes
 * on (number); between a word and a quote where they are two (`from 'a'`, not Python's `r "x"` nor
 * C#'s `"x" u8`); never between two words or two quotes (`"" "x"` is no `"""x"`), or next to a
 * backslash or a bare quote (Tokens).
 */
function meets(out: string, j: number, e: number, t: Tokens, bare: boolean): boolean {
  if (bare) return false;
  const l = out[j - 1];
  const r = out[e];
  const wl = wordChar(l, t);
  const wr = wordChar(r, t);
  if (wl && wr) {
    if (!t.quote || QUOTE.includes(l) === QUOTE.includes(r)) return false;
    return QUOTE.includes(r) ? !t.quote.test(wordBefore(out, j, t)) : !t.suffix?.test(wordAfter(out, e, t));
  }
  if (l === '\\' || r === '\\' || t.stay.includes(l) || t.stay.includes(r) || t.pairs.has(l + r)) return false;
  if (wl || wr) return !t.word.includes(wl ? r : l) && !number(out, j, l, r);
  return !(t.marks.includes(l) && t.marks.includes(r));
}

/**
 * Whether a blank between l and r (out's at j - 1 and j's run's end) is in a number's way: a number
 * goes on through a . (`1 .5`, `1 .x`: `1.x` is no member), a . before a digit (`a. 0`), a number's
 * . before a word (Rust's and C's `0. x` is the number `0.`, `0.x` no number), and through a sign
 * after its exponent (`1e +5`, `1e+ 5`; C's `0xe+1` is one).
 */
function number(out: string, j: number, l: string, r: string): boolean {
  if (l === '.') {
    let i = j - 1;
    while (i > 0 && /\w/.test(out[i - 1])) i--;
    return /\d/.test(r) || /^\d/.test(out.slice(i, j - 1));
  }
  const sign = l === '+' || l === '-';
  if (!sign && !'.+-'.includes(r)) return false;
  const end = sign ? j - 1 : j;
  let i = end;
  while (i > 0 && /[\w.]/.test(out[i - 1])) i--;
  const run = out.slice(i, end);
  return /(?:^|\.)\d/.test(run) && (r === '.' || /[eEpP]$/.test(run));
}

/**
 * A C/C++ macro can stringify its arguments, including through a wrapper or a header.
 * In a possible call keep one space between separated tokens, including the space a
 * comment left. Only the outer parentheses trim their argument's edges.
 */
function cppArgumentSpaces(out: string, keep: CommentSpan[]): Set<number> {
  const spaces = new Set<number>();
  let depth = 0;
  let open = -1;
  let end = 0;
  let k = 0;
  for (let i = 0; i < out.length; ) {
    while (k < keep.length && keep[k][1] <= i) k++;
    const c = out[i];
    if (c === '\\' && (out[i + 1] === '\n' || out.startsWith('\r\n', i + 1))) {
      i += out[i + 1] === '\n' ? 2 : 3;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (depth && end !== open && end < i && !(depth === 1 && c === ')')) spaces.add(end);
    if (k < keep.length && keep[k][0] <= i) {
      i = keep[k][1]; // parentheses in a string or retained comment
    } else {
      if (c === '(') {
        if (depth) depth++;
        // A previous call can itself expand to the macro name.
        else if (out[end - 1] === ')' || (end && tokenChar(out[end - 1]) && !/^(if|for|while|switch)$/.test(wordBefore(out, end, C_TOKENS)))) {
          depth = 1;
          open = i + 1;
        }
      } else if (c === ')' && depth) depth--;
      i++;
    }
    end = i;
  }
  return spaces;
}

/** out with its blanks squeezed (Squeeze): a run of them that can go goes, another one space; a line's indent and its trailing blanks stay */
function squeezed(out: string, keep: CommentSpan[], t: Tokens): string {
  const blank = (c: string | undefined) => c === ' ' || c === '\t';
  const argumentSpaces = t === C_TOKENS ? cppArgumentSpaces(out, keep) : undefined;
  let r = '';
  let k = 0;
  // where the last kept piece ends (a quote there closes a string)
  let ke = -1;
  let continued = false;
  for (let ls = 0; ; ) {
    let le = out.indexOf('\n', ls);
    if (le < 0) le = out.length;
    let j = ls;
    while (j < le && blank(out[j])) j++;
    while (k < keep.length && keep[k][1] <= j) k++;
    const kept = (i: number) => k < keep.length && keep[k][0] <= i;
    // a preprocessor's line (#, or %:), and the lines a backslash at its end goes on to: as they are; a line asIs says too
    if ((t.cpp && (continued || ((out[j] === '#' || out.startsWith('%:', j)) && !kept(j)))) || (t.asIs?.test(out.slice(j, j + 2)) && !kept(j))) {
      r += out.slice(ls, le);
      continued = !!t.cpp && /\\[ \t]*$/.test(out.slice(ls, le));
    } else {
      continued = false;
      r += out.slice(ls, j);
      while (j < le) {
        while (k < keep.length && keep[k][1] <= j) k++;
        if (kept(j)) {
          const e = Math.min(keep[k][1], le);
          r += out.slice(j, e);
          j = ke = e;
          continue;
        }
        let e = j;
        while (e < le && !blank(out[e]) && !kept(e)) e++;
        if (e > j) {
          r += out.slice(j, e);
          j = e;
          continue;
        }
        while (e < le && blank(out[e]) && !kept(e)) e++;
        if (e === le) r += out.slice(j, e);
        else r += !argumentSpaces?.has(j) && meets(out, j, e, t, !!t.bare && ((QUOTE.includes(out[j - 1]) && ke !== j && !/\w/.test(out[j - 2] ?? '')) || (QUOTE.includes(out[e]) && !kept(e)))) ? '' : ' ';
        j = e;
      }
    }
    if (le === out.length) return r;
    r += '\n';
    ls = le + 1;
  }
}

const word = (c: string | undefined) => c !== undefined && /[\w$]/.test(c);

/**
 * A text with its comments out (blankOut) and these types: each with the blanks on one side of it,
 * after a word that comes first (TYPE_PRE: `private x`, `<T>x`), else before (`a: T`, `x as T`, `f<T>`),
 * a comment there one of those blanks (`x`, a comment, `: T` as `x: T`), nothing in its place but a
 * blank between two words, its line breaks kept. So `f(a)` and `f(a: string)`, `f() {` and
 * `f(): void {`, `x = 1` and `private x = 1` are the same code. A span in one before it is in it.
 * Spans as lexOf gives them, sorted by start. A comment first on its line goes with the blanks after
 * it, its indent kept. sq: and the blanks between tokens squeezed where they are no code (Squeeze):
 * `let x;`, `let x ;` and `let x` with a comment before its `;` are the same code, as `a+b` and
 * `a + b` with a comment before its `+` are (but `a - -b` and `a --b` are not).
 */
export function cutOut(text: string, cs: CommentSpan[], ts: TypeSpan[] = [], sq?: Squeeze): string {
  const spans: TypeSpan[] = ts.length ? [...cs.map(([a, b]): TypeSpan => [a, b, -1]), ...ts].sort((x, y) => x[0] - y[0] || y[1] - x[1]) : cs.map(([a, b]): TypeSpan => [a, b, -1]);
  const blank = (i: number) => text[i] === ' ' || text[i] === '\t';
  let out = '';
  let at = 0;
  // the span before ends at at and has taken the blanks after it (a comment, a TYPE_PRE type)
  let took = false;
  // where the one blank a comment left ends (out's end, while nothing came after it)
  let pad = -1;
  // the text's pieces in out (from, to, where in out), for sq's spans
  const pieces: [number, number, number][] = [];
  const copy = (to: number) => {
    if (sq && to > at) pieces.push([at, to, out.length]);
    out += text.slice(at, to);
  };
  for (const [a0, b0, f] of spans) {
    if (b0 <= at) continue;
    let [a, b] = [Math.max(a0, at), b0];
    const nl = '\n'.repeat(text.slice(a, b).split('\n').length - 1);
    if (f < 0) {
      // a comment: the blanks around it too, as one: a comment put between two tokens, or taken out, is the same code
      let c = a;
      while (c > at && blank(c - 1)) c--;
      while (b < text.length && blank(b)) b++;
      if (c === 0 || text[c - 1] === '\n') {
        // first on its line: the indent stays, and the comment goes with the blanks after it
        copy(a);
        out += nl;
      } else {
        // right after a comment or a type that took the blanks, it is one of those blanks (two words do not
        // meet: a modifier follows a blank or a mark, a type assertion's span runs to its expression)
        copy(c);
        const one = took && c === at ? '' : ' ';
        out += `${one}${nl}`;
        if (one && !nl) pad = out.length;
      }
      took = true;
    } else {
      if (f & TYPE_PRE) while (b < text.length && blank(b)) b++;
      else {
        while (a > at && blank(a - 1)) a--;
        // a comment just before it is one of the blanks before it: `x /* c */: T` as `x : T`
        if (a === at && pad === out.length) out = out.slice(0, -1);
      }
      copy(a);
      out += nl || (word(out[out.length - 1]) && word(text[b]) ? ' ' : '');
      took = !!(f & TYPE_PRE);
    }
    at = b;
  }
  copy(text.length);
  if (!sq) return out;
  // sq's spans, in out
  const keep: CommentSpan[] = [];
  let p = 0;
  for (const [x, y] of sq.keep) {
    while (p < pieces.length && pieces[p][1] <= x) p++;
    for (let q = p; q < pieces.length && pieces[q][0] < y; q++) {
      const [u, v, o] = pieces[q];
      if (Math.max(x, u) < Math.min(y, v)) keep.push([o + Math.max(x, u) - u, o + Math.min(y, v) - u]);
    }
  }
  return squeezed(out, keep, sq.tokens);
}
