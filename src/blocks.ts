// The blocks of a source file, for a sources digest by line (src/sources.ts): the code a test can
// reach in a file, not the whole file. JS/TS, Python, Rust, MoonBit and OCaml (LANGS); other files
// count whole.
//
// A block is a statement at the top of the file: a line of code that starts at column 0 begins one
// (not a comment, not a closing bracket or a continuation such as `.then(`, Python's `else:`, Rust's
// `where`, OCaml's `and`), and it runs to the next. Decorators and attributes (`@x`, `#[test]`) go
// with the block after them. A block's id is its first line up to the first of ( = { : < ;
// (`export function total`, `pub fn restock`, `def lookup`), with the title of a test it declares
// (`test 'reserves stock'`, `let () = test 'adds the fee'`) or, in JS, of a call whose first
// argument is a literal (`app.get '/cart'`), and #2, #3 for the second and third block of the same
// id. Its text is its lines without comments (Python's docstrings too) and blank lines, trimmed
// (Python keeps its indentation, which is code): a comment or a re-indent changes no block. A digest
// takes the texts of the blocks; the ids only say which.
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
  /** the name of something coverage cannot measure the block declares (a const, a type) */
  declares?: RegExp;
  /** its id's base, when its first line up to ( = { : < ; is not (OCaml: let f, without the parameters) */
  id?: (head: string) => string | undefined;
}

export const LANGS: { ext: RegExp; lang: Lang }[] = [
  {
    ext: /\.(?:[cm]?[jt]sx?)$/,
    lang: {
      name: 'js',
      line: '//',
      block: ['/*', '*/'],
      attr: /^@/,
      goesOn: /^(?:[}\])]|\.|\?\.|\?|:|,|\+|-|\*|\/(?![/*])|&&|\|\||\?\?|=>)/,
      fn: (h) => /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\b/.test(h),
      title: (h) => {
        const m = /^(?:test|it|describe|suite|context)(?:\.\w+)*\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/.exec(h);
        return m && !(m[1] === '`' && m[2].includes('${')) ? m[2].replace(/\\(.)/g, '$1') : undefined;
      },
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
  /** its lines without comments and blank lines, trimmed (Python: indented) */
  text: string;
  /** its first line that is not a decorator or an attribute, trimmed */
  head: string;
  /** JS: whether src/coverage.ts (codeLines) counts any of its lines as code; elsewhere, true */
  code: boolean;
}

/** each line without comments, trimmed (or with its indent), and whether it begins a statement at column 0 */
function strip(src: string, L: Lang): { text: string; top: boolean }[] {
  const out: { text: string; top: boolean }[] = [];
  let depth = 0; // inside block comments
  let doc: string | undefined; // inside a Python docstring: its quote
  let str: string | undefined; // inside a Python multi-line string that is code: its quote
  let last: string | undefined; // the last line of code (Python: a docstring follows a header, or opens the module)
  const [open, close] = L.block ?? ['', ''];
  for (const line of src.split('\n')) {
    let top = depth === 0 && doc === undefined && str === undefined && /^\S/.test(line);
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
    // a line that starts in a comment begins no block, even when its code after the comment does
    if (top && !/^\S/.test(code)) top = false;
    if (text.trim()) last = text.trim();
    out.push({ text: text.trim() ? text : '', top });
  }
  return out;
}

const memo = new Map<string, Block[]>();
/** the blocks of a source (see the top of this file); file: its path, for its language (default JS) */
export function blocksOf(src: string, file = 'x.js'): Block[] {
  const L = langOf(file) ?? LANGS[0].lang;
  const k = `${L.name}\0${src}`;
  let bs = memo.get(k);
  if (!bs) {
    if (memo.size >= 256) memo.clear();
    bs = readBlocks(src, L);
    memo.set(k, bs);
  }
  return bs;
}

function readBlocks(src: string, L: Lang): Block[] {
  const lines = strip(src, L);
  const code = L.name === 'js' ? codeLines(src) : undefined;
  const raw: { from: number; to: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const { text, top } = lines[i];
    if (!text) continue;
    const t = text.trimStart();
    const starts = top && !L.goesOn.test(t);
    if (starts || !raw.length) raw.push({ from: i + 1, to: i + 1 });
    else raw[raw.length - 1].to = i + 1;
  }
  // a block of decorators or attributes only goes with the block after it
  const texts = (r: { from: number; to: number }) => lines.slice(r.from - 1, r.to).map((l) => l.text.trim()).filter(Boolean);
  if (L.attr)
    for (let k = raw.length - 2; k >= 0; k--)
      if (texts(raw[k]).every((t) => L.attr!.test(t))) {
        raw[k + 1].from = raw[k].from;
        raw.splice(k, 1);
      }
  const seen = new Map<string, number>();
  return raw.map((r) => {
    const all = lines.slice(r.from - 1, r.to).map((l) => l.text).filter((t) => t.trim());
    const text = (L.indent ? all : all.map((t) => t.trim())).join('\n');
    const trimmed = texts(r);
    const head = trimmed.find((t) => !L.attr?.test(t)) ?? trimmed[0];
    // up to ( = { : < ;, but a path's :: and a generic's <T> (Rust's impl<T> Foo for Bar<T>, MoonBit's fn Stock::take)
    let ungeneric = head;
    for (let k = 0; k < 4 && /<[^<>()=;]*>/.test(ungeneric); k++) ungeneric = ungeneric.replace(/<[^<>()=;]*>/g, '');
    let base = L.id?.(head) ?? (/^(?:[^(={:<;]|::)*/.exec(ungeneric)![0].replace(/\s+/g, ' ').trim() || head.slice(0, 1));
    // JS: a call whose first argument is a literal string, its callee and the literal (a test's title)
    const call = L.name === 'js' ? /^([\w$.]+)\s*\(\s*(['"`])((?:\\.|(?!\2)[^\\])*)\2/.exec(head) : null;
    const title = call ? undefined : L.title?.(head, trimmed.join('\n'));
    if (call) base = `${call[1]} ${call[2]}${call[3]}${call[2]}`;
    else if (title !== undefined && !base.includes(title)) base = `${base} '${title}'`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    let hasCode = !code;
    for (let l = r.from; l <= r.to && !hasCode; l++) hasCode = code!.has(l);
    return { id: n > 1 ? `${base}#${n}` : base, from: r.from, to: r.to, text, head, code: hasCode };
  });
}

/** the ids of the blocks that hold any of these lines (from 1): those a test ran, or its coverage measured */
export function ranBlocks(src: string, file: string, ran: Iterable<number>): string[] {
  const bs = blocksOf(src, file);
  const out = new Set<string>();
  for (const l of ran) {
    const b = bs.find((x) => x.from <= l && l <= x.to);
    if (b) out.add(b.id);
  }
  return bs.filter((b) => out.has(b.id)).map((b) => b.id);
}

/** The digest of the blocks of a file but those in skip (what a test does not reach): their texts, in order. */
export function codeDigest(src: string, file: string, skip?: Set<string>): string {
  const parts = blocksOf(src, file)
    .filter((b) => !skip?.has(b.id))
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
  return blocksOf(now, file)
    .filter((b) => !known.has(b.id) && L.fn!(b.head, b.text))
    .map((b) => b.id);
}

/** the name a block declares that no coverage measures (a const, a type), used by name only */
export function declaredName(b: Block, file: string): string | undefined {
  return langOf(file)?.declares?.exec(b.head)?.slice(1).find((x) => x !== undefined);
}

/** the words of a text: the names it may use */
export const wordsOf = (text: string) => new Set(text.match(/[A-Za-z_$][\w$']*/g) ?? []);

/**
 * In a test's own test file: the ids of the blocks that declare other tests (by a title none of
 * name's). None when no block declares this test by its title (a title computed, as in a loop):
 * then no block is known to be another test's.
 */
export function otherTests(src: string, file: string, name: string[]): Set<string> {
  const L = langOf(file);
  if (!L?.title) return new Set();
  const titled = blocksOf(src, file).flatMap((b) => {
    const t = L.title!(b.head, b.text.split('\n').map((x) => x.trim()).join('\n'));
    return t === undefined ? [] : [{ id: b.id, title: t }];
  });
  // a test's names, and their parts: a class or a module (TestCart, tests::adds), a case without its parameters (test_x[1])
  const names = new Set(name.flatMap((n) => [n, n.replace(/\[.*\]$/, ''), ...n.split('::')]));
  if (!titled.some((t) => names.has(t.title))) return new Set();
  return new Set(titled.filter((t) => !names.has(t.title)).map((t) => t.id));
}
