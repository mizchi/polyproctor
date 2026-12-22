// Coverage without a language: what each test ran, as lines of source files, read from the formats
// tools already write, so that suites in different runners (a unit suite in node:test, an e2e suite
// in Playwright driving a browser) can be compared line for line.
//
//   v8        a directory of V8 ScriptCoverage JSON: NODE_V8_COVERAGE (one file per process, so per
//             test file under node --test), or Chromium's page.coverage written per test
//             (fixtures/shop/e2e/cov.ts). Block counts become lines below. A script that names a
//             source map (node's source-map-cache in the file, or its text's sourceMappingURL)
//             counts on its sources, its ranges moved onto them (src/sourcemap.ts); one with no
//             map whose text is not the file's (a dev server's TS: by its length, and where its
//             functions' names are) counts the file whole
//   lcov      LCOV tracefiles (c8, nyc, coverage.py `coverage lcov`, node --test-reporter=lcov,
//             gcov via lcov, ...): DA lines; a TN names the test when the tool records one per test,
//             with its unit when it starts with one (TN:tests/test_shop.py::TestCart::test_adds, as
//             src/pytest_proctor.py writes it)
//   go        go test -coverprofile: blocks of statements, one profile per package, or a directory
//             of them, one per test (src/go-tap.mjs)
//   istanbul  coverage-final.json (vitest/jest with the istanbul or v8 provider): statements
//   coveralls a directory of coveralls JSON (moon coverage report -f coveralls):
//             source_files[].coverage, a count or null per line; `test: { file, name }` names the
//             test, as src/moon-tap.mjs writes it. A line counts as run when its count is above 0:
//             moon's is above 0 when any point on it ran (bisect-ppx-report's is 0 when one did not:
//             read its .coverage files instead, bisect)
//   bisect    bisect_ppx's .coverage files (OCaml): each point's offset and count, so a line runs
//             when a point on it ran; a directory of them, or of directories of them, each with a
//             test.json that names its test (fixtures/flaky/ocaml/test/tap.ml); a directory
//             without one is not a test's (the harness's own process)
//   llvm      a directory of LLVM .profraw (Rust's -C instrument-coverage, clang's
//             -fprofile-instr-generate): each profile's binary found among the objects by its build
//             id (ELF), merged and exported as LCOV with llvm-profdata and llvm-cov (rustup's
//             llvm-tools first: their LLVM is rustc's); the unit is the one among the binary's
//             sources, a library's last (a test binary of tests/x.rs runs src/lib.rs too)
//
// A line counts as run when the innermost V8 range that holds all of its code ran: `if (x) {` runs
// with the if, though the block it opens does not; a line inside a block runs with the block. A
// line that declares a function (nothing before the function but export, async, `const f =`,
// `this.f =` or an object's `f:`) runs when the function is called; a ; or a , that ends a line is
// of what holds it, not of the line (§90). Lines that hold no code (blank, comment, brackets,
// imports) are not counted.
//
// On top: the overlap of suites and tests, the lines only one test reaches, a minimal set of tests
// that keeps every line (greedy weighted set cover, weight = the test's time), and what that says
// for a unit suite beside an e2e suite (coverage(): which unit tests the e2e run over, which e2e
// tests reach logic no unit test does, which tests add no line at all).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, globSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { commentsOf, lexOf } from './comments.ts';
import { type Mapper, type SourceMapEntry, lineLengthsOf, mapOfText, mapperOf } from './sourcemap.ts';

export type CoverageFormat = 'v8' | 'lcov' | 'go' | 'istanbul' | 'coveralls' | 'bisect' | 'llvm';
export const COVERAGE_FORMATS: CoverageFormat[] = ['v8', 'lcov', 'go', 'istanbul', 'coveralls', 'bisect', 'llvm'];
/** llvm: where the cargo adapter builds with -C instrument-coverage (relative to the suite's cwd), apart from the plain build */
export const LLVM_TARGET_DIR = 'target/llvm-cov';
/**
 * llvm: the binaries a profile may belong to, by default (globs relative to cwd): deps/, and
 * build/<package>/<hash>/out/ as cargo lays a build out since 1.100 (less its build scripts)
 */
export const LLVM_OBJECTS = [`${LLVM_TARGET_DIR}/debug/deps/*`, `${LLVM_TARGET_DIR}/debug/build/*/*/out/*`];

/** What one test ran (or one unit, when the tool measures a whole process). */
export interface Coverage {
  suite: string;
  /** the unit (test file, package) it belongs to */
  unit?: string;
  /** the test's names; empty when the coverage is the unit's as a whole */
  name: string[];
  /** lines run, by source file (relative to the project root) */
  lines: Map<string, Set<number>>;
  /** lines that hold code, by source file, as far as the format says */
  executable: Map<string, Set<number>>;
  /** what it costs to run, ms, when known */
  ms?: number;
  /** whether its cases passed, when known */
  ok?: boolean;
  /**
   * V8 only: the characters of code run, as [start, end) offsets by file: finer than lines, so that
   * `if (!c) return x` runs its return only when the test takes it
   */
  spans?: Map<string, Span[]>;
  /**
   * bisect, and V8 when asked (ReadOptions.pieces): where the pieces of code on a line begin, as
   * character offsets by file, sorted, and whether each ran: finer than lines, so that the branches of
   * `if c then a else b` tell apart. A piece runs from its start to the next one's on its line, or
   * the line's end (src/causes.ts).
   */
  pieces?: Map<string, Piece[]>;
  /**
   * Files it read that are not code it ran (data, fixtures, a config), relative to the project root:
   * the V8 files' reads (src/node-each-hook.mjs), LCOV's RD: lines (src/pytest_proctor.py). A change to
   * one touches the test as a whole (src/affected.ts).
   */
  reads?: Set<string>;
  /**
   * V8 only: the files of which it ran code that loading them does not run: a function of theirs (a
   * file with no function: any of it). A file of its lines that is not here it only loaded (its top
   * level ran, as it does for every test that imports it): --scope (src/affected.ts) tells the two apart.
   */
  called?: Set<string>;
}

/** an absolute path read, relative to the root: undefined outside it */
function readOf(root: string, cwd: string, p: string): string | undefined {
  const r = relative(root, resolve(cwd, p));
  return r && !r.startsWith('..') && !isAbsolute(r) ? r : undefined;
}
const addRead = (cov: Coverage, f: string | undefined) => {
  if (f !== undefined) (cov.reads ??= new Set()).add(f);
};
const realOr = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** V8 and reporters can emit canonical absolute paths when the suite runs through a symlink. */
export function suiteRelative(cwd: string): (path: string) => string {
  const real = realOr(cwd);
  return (p) => {
    if (!isAbsolute(p)) return p;
    // With --preserve-symlinks a path can be under both cwd and its target.
    const local = relative(cwd, p);
    if (real === cwd || !(local === '..' || local.startsWith('..' + sep) || isAbsolute(local))) return local;
    return readOf(real, cwd, p) ?? local;
  };
}
/** reads (absolute paths, real ones too: the kernel's) as the coverages' reads, from the root (its real path too) */
function readsInto(root: string, cwd: string): (cs: Coverage[], reads?: string[]) => Coverage[] {
  let real: string | undefined;
  const fromRoot = (p: string) => readOf(root, cwd, p) ?? readOf((real ??= realOr(root)), cwd, p);
  return (cs, reads) => {
    for (const c of cs) for (const p of reads ?? []) addRead(c, fromRoot(p));
    return cs;
  };
}

/** [start, end) character offsets, sorted and disjoint */
export type Span = [number, number];
/** [start, ran]: a piece of code, as Coverage.pieces has it */
export type Piece = [number, boolean];

/** a file's byte offsets as character (UTF-16) offsets */
function charOffsets(b: Buffer): (byte: number) => number {
  if (b.every((x) => x < 128)) return (x) => x;
  const m = new Int32Array(b.length + 1);
  let c = 0;
  for (let i = 0; i < b.length; i++) {
    m[i] = c;
    if ((b[i] & 0xc0) !== 0x80) c += b[i] >= 0xf0 ? 2 : 1;
  }
  m[b.length] = c;
  return (x) => m[Math.min(Math.max(x, 0), b.length)];
}

/** a file's line starts as byte offsets, and its byte offsets as characters (undefined: not there) */
function byteStarts(p: string): { lines: number[]; chars: (byte: number) => number } | undefined {
  const b = existsSync(p) ? readFileSync(p) : undefined;
  if (!b) return undefined;
  const lines = [0];
  for (let i = 0; i < b.length; i++) if (b[i] === 10) lines.push(i + 1);
  return { lines, chars: charOffsets(b) };
}

export const coverageId = (c: Coverage) => `${c.suite}:${c.unit ?? ''}${c.name.length ? ` > ${c.name.join(' > ')}` : ''}`;

export interface ReadOptions {
  suite: string;
  /** the project root: files are named relative to it */
  root: string;
  /** where the runner ran: relative paths in the coverage are relative to it (default root) */
  cwd?: string;
  /** v8 from a browser: the directory the page's URLs are served from, relative to cwd */
  webRoot?: string;
  /** source files to count, globs relative to cwd; default every file but node_modules */
  include?: string[];
  /** the units the coverage can belong to: a V8 process belongs to the unit among its scripts */
  units?: string[];
  /** unit and name when the input says nothing (a file per test, named by the caller) */
  unit?: string;
  name?: string[];
  /** go: the module path (from go.mod in cwd when not given) */
  goModule?: string;
  /** llvm: the binaries the profiles may belong to, globs relative to cwd (default LLVM_OBJECTS) */
  objects?: string[];
  /** v8: the pieces of each line too (Coverage.pieces), from the JS/TS source's syntax (jsPieceStarts) */
  pieces?: boolean;
}

// ---- globs -----------------------------------------------------------------------------------

/** a glob (*, **, ?) as a regex over '/'-separated relative paths */
export function globRe(g: string): RegExp {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === '*' && g[i + 1] === '*') {
      re += g[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += g[i + 2] === '/' ? 2 : 1;
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function includer(o: ReadOptions): (fileFromCwd: string) => boolean {
  const res = (o.include ?? []).map(globRe);
  return (f) => !f.startsWith('..') && !/(^|\/)node_modules\//.test(f) && (res.length === 0 || res.some((r) => r.test(f)));
}

// ---- source lines ----------------------------------------------------------------------------

/** Start offset of each line (0-based index = line - 1). */
function lineStarts(src: string): number[] {
  const out = [0];
  for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) out.push(i + 1);
  return out;
}

/** a line's code: its first and last characters, and end, its last one that is not a ; or a , (what holds the line has them) */
type CodeLines = Map<number, { first: number; last: number; end: number }>;
// per extension, by the text itself (the coverage of each test reads the same files again)
const codeMemo = new Map<string, Map<string, CodeLines>>();

/**
 * Lines of JS/TS that hold code, with the offsets of their first and last character of code: not
 * blank, not comments (a comment a tool reads, #! or #__PURE__, is code, as src/comments.ts takes
 * it), not closing brackets alone, not an import or a re-export from a module (all the lines of
 * one), and in TS not what type stripping erases (an interface, a type alias, an annotation,
 * declare, an overload), which V8 never runs, nor a const enum, which tsc erases (a change to one
 * touches every test that loaded the file: src/affected.ts, moduleLines). All by src/comments.ts, exactly: a // in a string or a
 * regex is code, and a line that starts inside a template literal is code whatever it holds. A
 * source that does not parse is read by the lines.
 */
export function codeLines(src: string, file = 'x.js'): CodeLines {
  const ext = /\.[cm]?[jt]sx?$/.test(file) ? file.slice(file.lastIndexOf('.')) : '.js';
  let m = codeMemo.get(ext);
  if (!m) codeMemo.set(ext, (m = new Map()));
  let r = m.get(src);
  if (!r) {
    if (m.size >= 256) m.clear();
    r = codeLinesOf(src, `x${ext}`);
    m.set(src, r);
  }
  return r;
}

function codeLinesOf(src: string, file: string): CodeLines {
  const lex = lexOf(file, src);
  if (!lex) return codeLinesByLines(src);
  // out: comments, imports and re-exports, what TS's type stripping erases, and const enums (V8 runs none of it)
  const cs: [number, number][] = [];
  for (const [a, b] of [...lex.comments.filter((_, i) => !lex.kept[i]), ...(lex.modules ?? []), ...(lex.types ?? []), ...(lex.constEnums ?? [])].sort((x, y) => x[0] - y[0]))
    if (cs.length && a <= cs[cs.length - 1][1]) cs[cs.length - 1][1] = Math.max(cs[cs.length - 1][1], b);
    else cs.push([a, b]);
  const ss = lex.strings;
  const starts = lineStarts(src);
  const out: CodeLines = new Map();
  let [ci, si] = [0, 0];
  for (let i = 0; i < starts.length; i++) {
    const s = starts[i];
    const e = i + 1 < starts.length ? starts[i + 1] - 1 : src.length;
    while (ci < cs.length && cs[ci][1] <= s) ci++;
    while (si < ss.length && ss[si][1] <= s) si++;
    // the line's code: its characters outside comments, the blanks around them out
    let code = '';
    let first = -1;
    let last = -1;
    let end = -1;
    let at = s;
    for (let k = ci; at < e; k++) {
      const [cA, cB] = k < cs.length && cs[k][0] < e ? cs[k] : [e, e];
      for (let j = at; j < Math.min(cA, e); j++)
        if (!/\s/.test(src[j])) {
          if (first < 0) first = j;
          last = j;
          if (src[j] !== ';' && src[j] !== ',') end = j;
        }
      code += `${src.slice(at, Math.min(cA, e))} `;
      at = Math.max(at, cB);
    }
    if (first < 0) continue;
    // a line that goes on in a string (a template literal's, with its ${}): code, whatever it holds
    const inString = si < ss.length && ss[si][0] < s && first < ss[si][1];
    if (!inString && /^[})\]\s;,]*$/.test(code)) continue;
    out.set(i + 1, { first, last, end: end < 0 ? last : end });
  }
  return out;
}

/** codeLines by the lines: a // after code ends it when no quote follows it */
function codeLinesByLines(src: string): CodeLines {
  const starts = lineStarts(src);
  const out: CodeLines = new Map();
  let inBlock = false;
  for (let i = 0; i < starts.length; i++) {
    const end = i + 1 < starts.length ? starts[i + 1] - 1 : src.length;
    const text = src.slice(starts[i], end);
    let from = 0;
    if (inBlock) {
      const close = text.indexOf('*/');
      if (close < 0) continue;
      inBlock = false;
      from = close + 2;
    }
    let t = text.slice(from).trim();
    if (t.startsWith('/*')) {
      const close = text.indexOf('*/', text.indexOf('/*') + 2);
      if (close < 0) {
        inBlock = true;
        continue;
      }
      from = close + 2;
      t = text.slice(from).trim();
    }
    if (!t || t.startsWith('//') || /^[})\]\s;,]*$/.test(t) || /^(import|export)\s.*\bfrom\s/.test(t) || /^import\s+['"]/.test(t)) continue;
    // code ends before a trailing // comment
    const code = text.replace(/\s*\/\/[^'"`]*$/, '').replace(/\s+$/, '');
    const first = from + text.slice(from).search(/\S/);
    const stop = Math.max(first, code.replace(/[\s;,]+$/, '').length - 1);
    out.set(i + 1, { first: starts[i] + first, last: starts[i] + code.length - 1, end: starts[i] + stop });
  }
  return out;
}

interface V8Range {
  startOffset: number;
  endOffset: number;
  count: number;
}
interface V8Script {
  url: string;
  /** the script's text, when the file keeps it (Playwright's coverage does) */
  source?: string;
  functions: { functionName?: string; ranges: V8Range[]; isBlockCoverage?: boolean }[];
}

// (§90: also a TS const's type, `const f: Scorer =`, and what binds it to a name, `this.f =`, `o.f =`,
// `f =`, an object's `f:`; §91: a class's field, `static f =`, `#f =`, `private readonly f: Fn<T> =`, and
// a type with = in its type parameters, `const f: <T = string>(x: T) => T =`)
const TS_TYPE = String.raw`(?::(?:[^=<]|=>|<(?:[^<>]|<[^<>]*>)*>)*)?`;
const FIELD_MODS = String.raw`(?:(?:static|readonly|private|public|protected|override|declare|accessor)\s+)*`;
const DECLARING = String.raw`^(?:export\s+(?:default\s+)?)?(?:(?:const|let|var)\s+[\w$]+\s*${TS_TYPE}=\s*|${FIELD_MODS}(?:this\.)?#?[\w$]+(?:\.#?[\w$]+)*\s*[?!]?\s*${TS_TYPE}=\s*|(?:[\w$]+|'[^']*'|"[^"]*")\s*:\s*)?(?:async\s+)?(?:static\s+)?`;
const DECLARES = new RegExp(`${DECLARING}$`);
/**
 * the same, with the head of the function's value after it (`async`, `function f`, `<T>`, `(`): a source
 * map puts a function's start where the output's lands in the source, which may be in that head (dist's
 * `(k) =>` back onto `(k: LineKey) =>` starts at the k: §92)
 */
const DECLARES_HEAD = new RegExp(String.raw`${DECLARING}(?:function\b\s*\*?\s*[\w$]*\s*)?(?:<[^<>]*>\s*)?\(?`);

// each text's count of its characters that are not blank (/\s/) before each offset, across reads
// (v8Lines reads it for each test that ran the file)
const NON_BLANK = new Map<string, Int32Array>();
function nonBlank(src: string): Int32Array {
  let nb = NON_BLANK.get(src);
  if (nb) return nb;
  const blank = new Uint8Array(src.length);
  for (const m of src.matchAll(/\s+/g)) blank.fill(1, m.index, m.index + m[0].length);
  nb = new Int32Array(src.length + 1);
  for (let i = 0; i < src.length; i++) nb[i + 1] = nb[i] + 1 - blank[i];
  if (NON_BLANK.size >= 256) NON_BLANK.clear();
  NON_BLANK.set(src, nb);
  return nb;
}

/** Lines run in one script, by the innermost range that holds each line's code. */
export function v8Lines(src: string, fns: V8Script['functions'], file = 'x.js', lines = codeLines(src, file)): { run: Set<number>; code: Set<number>; spans: Span[]; called: boolean } {
  const { run, spans, called } = v8Run(src, fns, lines);
  return { run, code: new Set(lines.keys()), spans, called };
}

/** v8Lines but the code lines (the lines' keys) */
function v8Run(src: string, fns: V8Script['functions'], lines: CodeLines): { run: Set<number>; spans: Span[]; called: boolean } {
  const rs = fns.flatMap((f) => f.ranges.map((r, i) => ({ ...r, fn: i === 0 })));
  // parents before children: by start, the wider first; V8's ranges nest
  const order = rs.map((_, i) => i).sort((a, b) => rs[a].startOffset - rs[b].startOffset || rs[b].endOffset - rs[a].endOffset);
  const parent = new Int32Array(rs.length).fill(-1);
  const depth = new Int32Array(rs.length);
  const stack: number[] = [];
  for (const i of order) {
    while (stack.length && rs[stack[stack.length - 1]].endOffset <= rs[i].startOffset) stack.pop();
    if (stack.length) {
      parent[i] = stack[stack.length - 1];
      depth[i] = depth[parent[i]] + 1;
    }
    stack.push(i);
  }
  const at = new Int32Array(src.length + 1).fill(-1);
  // and whether it ran, by the innermost range
  const ran = new Uint8Array(src.length + 1);
  for (const i of order) {
    at.fill(i, Math.max(0, rs[i].startOffset), Math.min(src.length, rs[i].endOffset));
    ran.fill(rs[i].count <= 0 ? 0 : 1, Math.max(0, rs[i].startOffset), Math.min(src.length, rs[i].endOffset));
  }
  const common = (a: number, b: number) => {
    while (a !== b && a >= 0 && b >= 0) {
      if (depth[a] >= depth[b]) a = parent[a];
      else b = parent[b];
    }
    return a === b ? a : -1;
  };
  const run = new Set<number>();
  const spans: Span[] = [];
  // a character runs with its innermost range; blanks join their neighbours: what runs of a line in a
  // row, from its first character not blank to its last, and on to the next such if only blanks are between
  const nb = nonBlank(src);
  // ran's first v at or after from (-1: none), from where the last search for it looked on (the lines
  // come in order: a stretch of the same is searched once)
  const seen = [
    [Infinity, -1],
    [Infinity, -1],
  ];
  const next = (v: 0 | 1, from: number) => {
    const k = seen[v];
    if (!(from >= k[0] && (k[1] < 0 || from <= k[1]))) {
      k[0] = from;
      k[1] = ran.indexOf(v, from);
    }
    return k[1];
  };
  for (const { first, last } of lines.values())
    for (let p = first; p <= last; ) {
      const a = next(1, p);
      if (a < 0 || a > last) break;
      let b = next(0, a);
      if (b < 0 || b > last + 1) b = last + 1;
      p = b;
      if (nb[b] === nb[a]) continue;
      let f = a;
      while (nb[f + 1] === nb[f]) f++;
      let l = b - 1;
      while (nb[l + 1] === nb[l]) l--;
      const top = spans[spans.length - 1];
      if (top && (top[1] >= f || nb[f] === nb[top[1]])) top[1] = l + 1;
      else spans.push([f, l + 1]);
    }
  for (const [line, { first, end }] of lines) {
    // a statement's ; and a list's , at the end of the line are of what holds them, as are TS's types
    // after the code (span.ms!): the line is its code before them (§90: `.slice(0, 16);`, the last line
    // of `const f = (k) =>`, runs when f is called)
    const inner = at[end];
    // a line that declares a function: the function's count
    const start = inner >= 0 && rs[inner].fn ? rs[inner].startOffset : -1;
    const declares = start >= first && (DECLARES.test(src.slice(first, start)) || start <= first + DECLARES_HEAD.exec(src.slice(first, end + 1))![0].length);
    const r = declares ? inner : common(at[first], at[end]);
    if (r >= 0 && rs[r].count > 0) run.add(line);
  }
  // a function but the file's own range (the outermost, around all its code): its code runs when called,
  // not on load. A take after the first leaves out what did not run since the last (V8 reports a function
  // when it, its parent or a block of it ran): the file's range, once the module has loaded, and with it
  // the parent of the functions called (§88)
  let lo = Infinity;
  let hi = -1;
  for (const { first, last } of lines.values()) [lo, hi] = [Math.min(lo, first), Math.max(hi, last)];
  const own = (i: number) => parent[i] < 0 && rs[i].startOffset <= lo && rs[i].endOffset > hi;
  const inner = rs.map((r, i) => r.fn && !own(i));
  const called = inner.some((x, i) => x && rs[i].count > 0) || (!inner.includes(true) && run.size > 0);
  return { run, spans, called };
}

// ---- pieces of JS/TS lines ------------------------------------------------------------------------

type Node = { type?: string; start?: number; [k: string]: unknown };
let parseJs: ((file: string, src: string) => { program: Node; errors: unknown[] }) | undefined;

/** statements after which V8 counts what follows apart (its continuation counters) */
const JUMPS = /^(If|For|ForIn|ForOf|While|DoWhile|Try|Switch|Labeled)Statement$/;

/**
 * Where V8 can count code apart on a line of a JS/TS source, by its syntax (oxc-parser, loaded when
 * first asked): the branches and bodies it gives a range of their own (the then and else of `?:` and
 * `if`, the right of `&&` `||` `??` and their assignments, a case's statements, a function's body, a
 * catch, a finally, a loop's body, a default value, what follows an `if` or a loop), and the first
 * code character of each line that holds one of those, so that what leads up to it is a piece too.
 * Character offsets, sorted; undefined when the source does not parse. With each range's count exact
 * at its innermost character (V8 drops only the nested ranges whose count equals their parent's), a
 * piece ran when its first character did (v8Lines' spans).
 */
export function jsPieceStarts(src: string, file: string): number[] | undefined {
  parseJs ??= (createRequire(import.meta.url)('oxc-parser') as { parseSync: typeof parseJs }).parseSync;
  const r = parseJs!(file, src);
  if (r.errors.length) return undefined;
  const starts = new Set<number>();
  const add = (n: unknown) => {
    if (n && typeof (n as Node).start === 'number') starts.add((n as Node).start!);
  };
  const list = (xs: unknown) => {
    if (Array.isArray(xs)) xs.forEach((x, i) => i > 0 && JUMPS.test((xs[i - 1] as Node)?.type ?? '') && add(x));
  };
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== 'object') return;
    const o = n as Node;
    switch (o.type) {
      case 'ConditionalExpression':
      case 'IfStatement':
        add(o.consequent);
        add(o.alternate);
        break;
      case 'LogicalExpression':
        add(o.right);
        break;
      case 'AssignmentExpression':
        if (/^(&&|\|\||\?\?)=$/.test(String(o.operator))) add(o.right);
        break;
      case 'SwitchCase':
        add((o.consequent as unknown[])[0]);
        list(o.consequent);
        break;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
      case 'CatchClause':
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
      case 'WhileStatement':
      case 'DoWhileStatement':
        add(o.body);
        break;
      case 'TryStatement':
        add(o.finalizer);
        break;
      case 'AssignmentPattern':
        add(o.right);
        break;
      case 'Program':
      case 'BlockStatement':
      case 'StaticBlock':
        list(o.body);
        break;
    }
    for (const k in o) if (k !== 'type' && k !== 'start' && k !== 'end' && o[k] && typeof o[k] === 'object') walk(o[k]);
  };
  walk(r.program);
  // the lead of each line that holds one (a lead added is its own lead)
  for (const at of starts) {
    let i = src.lastIndexOf('\n', at - 1) + 1;
    while (i < at && /\s/.test(src[i])) i++;
    starts.add(i);
  }
  return [...starts].sort((a, b) => a - b);
}

/** the pieces of a JS/TS file, and whether each ran: its first code character in the spans */
function v8Pieces(src: string, starts: number[], spans: Span[]): Piece[] {
  return starts.map((at) => {
    let i = at;
    while (i < src.length && /\s/.test(src[i])) i++;
    let lo = 0;
    let hi = spans.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (spans[mid][1] <= i) lo = mid + 1;
      else hi = mid;
    }
    return [at, lo < spans.length && spans[lo][0] <= i];
  });
}

// ---- readers ---------------------------------------------------------------------------------

const addAll = (m: Map<string, Set<number>>, f: string, ls: Iterable<number>) => {
  const s = m.get(f) ?? new Set<number>();
  for (const l of ls) s.add(l);
  m.set(f, s);
};

let stripTs: ((code: string, o: object) => string) | null | undefined;
// each text's transform, across reads (a run reads each batch's coverage, the same files in each)
const TRANSFORMED = new Map<string, string | undefined>();
// each script's mapper, by (a digest of) what it was made of: its map, its generated text; and its sources' texts as they were
const MAPPERS = new Map<string, { texts: Map<string, string | undefined>; m: Mapper | undefined }>();
function mapperOnce(of: string[], source: (f: string) => string | undefined, make: (source: (f: string) => string | undefined) => Mapper | undefined): Mapper | undefined {
  const key = createHash('sha256').update(of.join('\0')).digest('base64');
  const hit = MAPPERS.get(key);
  if (hit && [...hit.texts].every(([f, t]) => source(f) === t)) return hit.m;
  const texts = new Map<string, string | undefined>();
  const m = make((f) => {
    const t = source(f);
    texts.set(f, t);
    return t;
  });
  if (MAPPERS.size >= 256) MAPPERS.clear();
  MAPPERS.set(key, { texts, m });
  return m;
}
/**
 * A TS file as node transformed it (--experimental-transform-types: node:module's stripTypeScriptTypes),
 * for the generated text its source-map-cache entry does not keep, where no text of the run's
 * (src/node-texts-hook.cjs) is; undefined when its lines are not the ones node counted (another node).
 * Its last line is the map's URL: only its length counts.
 */
function transformedTs(text: string, url: string, lineLengths: number[]): string | undefined {
  stripTs ??= (createRequire(import.meta.url)('node:module') as { stripTypeScriptTypes?: (code: string, o: object) => string }).stripTypeScriptTypes ?? null;
  if (!stripTs) return undefined;
  const key = `${url}\0${text}`;
  let out = TRANSFORMED.get(key);
  if (!TRANSFORMED.has(key)) {
    const warn = process.emitWarning;
    // node warns, once, that it is experimental: not ppr's to say
    process.emitWarning = () => {};
    try {
      out = stripTs(text, { mode: 'transform', sourceMap: true, sourceUrl: url });
    } catch {
      out = undefined;
    } finally {
      process.emitWarning = warn;
    }
    if (TRANSFORMED.size >= 256) TRANSFORMED.clear();
    TRANSFORMED.set(key, out);
  }
  return out === undefined ? undefined : fitted(out, lineLengths);
}

/** a generated text in the lines node counted, else undefined; its last line, the map's URL, as blanks (only its length counts) */
function fitted(out: string, lineLengths: number[]): string | undefined {
  const ls = lineLengthsOf(out);
  if (ls.length !== lineLengths.length || ls.some((n, i) => i < ls.length - 1 && n !== lineLengths[i])) return undefined;
  return out.slice(0, out.length - ls.at(-1)!) + ' '.repeat(lineLengths.at(-1)!);
}

/** src/node-texts-hook.cjs: preloaded where NODE_V8_COVERAGE is set (src/executor.ts), for the texts node runs of the TS files it transforms */
export const TEXTS_HOOK = new URL('../src/node-texts-hook.cjs', import.meta.url).href;

/** The texts src/node-texts-hook.cjs wrote in these directories (`<digest>-<i>.texts`: { url, text }), by URL. */
function textsIn(dirs: string[]): Map<string, Set<string>> {
  const r = new Map<string, Set<string>>();
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d).filter((x) => x.endsWith('.texts')).sort()) {
      try {
        const { url, text } = JSON.parse(readFileSync(join(d, f), 'utf8')) as { url?: unknown; text?: unknown };
        if (typeof url === 'string' && typeof text === 'string') r.set(url, (r.get(url) ?? new Set()).add(text));
      } catch {
        // not whole: another's
      }
    }
  }
  return r;
}

/**
 * Of the texts for a script's URL, the one its record's map is of: in the lines node counted, with the
 * record's map inline (its mappings); undefined unless just one is (texts of runs before, of the file as it was),
 * texts the same but for the map's URL counted as one.
 */
function ranText(texts: Set<string> | undefined, entry: SourceMapEntry): string | undefined {
  let got: string | undefined;
  for (const t of texts ?? []) {
    const f = fitted(t, entry.lineLengths);
    if (f === undefined || inlineMappings(t) !== entry.data?.mappings) continue;
    // the same but for the map's URL (node's texts of a file by its path and URL, a .ts of no package type)
    if (got !== undefined && got !== f) return undefined;
    got = f;
  }
  return got;
}

/** the mappings of a text's inline map, at its end (as node's transform puts it) */
function inlineMappings(text: string): string | undefined {
  const m = /\/\/# sourceMappingURL=data:application\/json(?:;charset=utf-8)?;base64,([A-Za-z0-9+/=]+)\s*$/.exec(text.slice(text.lastIndexOf('\n') + 1));
  if (!m) return undefined;
  try {
    return (JSON.parse(Buffer.from(m[1]!, 'base64').toString('utf8')) as { mappings?: string }).mappings;
  } catch {
    return undefined;
  }
}

/**
 * A directory of V8 coverage JSON: one Coverage per file, or per test where the file says which
 * (`test: { file, name, ms }`, as fixtures/shop/e2e/cov.ts writes), else the unit among its
 * scripts (node --test runs each test file in a process of its own). A script with a source map
 * (transformed TS, a build's output, a bundle) counts on its sources, and the unit is among them.
 */
export function readV8(dir: string | string[], o: ReadOptions): Coverage[] {
  const cwd = o.cwd ?? o.root;
  const local = suiteRelative(cwd);
  const urlPath = (url: string) => {
    if (url.startsWith('file://')) return local(fileURLToPath(url));
    if (/^https?:\/\//.test(url) && o.webRoot !== undefined) return relative(cwd, join(resolve(cwd, o.webRoot), decodeURIComponent(new URL(url).pathname)));
    if (isAbsolute(url)) return local(url);
    return undefined;
  };
  const realRoot = realOr(o.root);
  const keep = includer(o);
  const sources = new Map<string, string | undefined>();
  const source = (f: string) => {
    if (!sources.has(f)) sources.set(f, existsSync(join(cwd, f)) && statSync(join(cwd, f)).isFile() ? readFileSync(join(cwd, f), 'utf8') : undefined);
    return sources.get(f);
  };
  // each file's code lines once, for all the tests that loaded it (codeLines' own memo holds 256 texts)
  const linesByFile = new Map<string, CodeLines>();
  const linesOf = (f: string, src: string) => {
    let ls = linesByFile.get(f);
    if (!ls) linesByFile.set(f, (ls = codeLines(src, f)));
    return ls;
  };
  // each script's map, once per URL (src/sourcemap.ts): node's source-map-cache in the file, else the
  // generated text's own (its source in the file, or on disk), a map beside it or inline. Its sources
  // by URL, relative to the map's (or the script's) URL, as paths from cwd.
  // By URL and what this record has of it: the same file another process ran transformed (Playwright's
  // loader) and maps, a test's process ran as it is (§90)
  const mappers = new Map<string, Mapper | undefined>();
  // the run's texts of the TS files node transformed: read where a record needs one
  let ran: Map<string, Set<string>> | undefined;
  const mapperFor = (s: V8Script, p: string | undefined, cache: Record<string, SourceMapEntry> | undefined): Mapper | undefined => {
    const entry = cache?.[s.url];
    const mp = entry?.data?.mappings ?? '';
    const key = `${s.url}\0${entry?.data ? `m${entry.lineLengths?.length}:${(entry.data.sources ?? []).join(',')}:${mp.length}:${mp.slice(0, 64)}:${mp.slice(-64)}` : s.source !== undefined ? `s${s.source.length}` : '-'}`;
    if (mappers.has(key)) return mappers.get(key);
    let m: Mapper | undefined;
    const sourcePath = (base: string) => (src: string) => {
      if (isAbsolute(src) && existsSync(src)) return local(src);
      try {
        return urlPath(new URL(src, base).href);
      } catch {
        return undefined;
      }
    };
    // with the generated text where it is known, the segments go down to its tokens
    const opts = (generated: string | undefined) => ({ generated, comments: commentsOf, routines: (f: string, t: string) => lexOf(f, t)?.routines, statements: (f: string, t: string) => lexOf(f, t)?.statements });
    if (entry?.data) {
      // the generated text: the entry's own; of a TS file node transformed (mapped onto itself), the run's
      // (src/node-texts-hook.cjs, beside the records), else the file transformed again
      let generated = s.source;
      if (generated === undefined && p !== undefined && /\.[cm]?ts$/.test(p) && (entry.data.sources ?? []).includes(s.url)) {
        ran ??= textsIn(Array.isArray(dir) ? [...new Set(dir.map((f) => dirname(f)))] : [dir]);
        generated = ranText(ran.get(s.url), entry);
        const t = generated === undefined ? source(p) : undefined;
        if (t !== undefined) generated = transformedTs(t, s.url, entry.lineLengths);
      }
      m = mapperOnce([cwd, o.webRoot ?? '', s.url, JSON.stringify(entry), generated ?? ''], source, (read) => mapperOf({ lineLengths: entry.lineLengths, data: entry.data! }, sourcePath(entry.url ?? s.url), read, opts(generated)));
    } else {
      const text = s.source ?? (p !== undefined && !/(^|\/)node_modules\//.test(p) ? source(p) : undefined);
      const got = text === undefined ? undefined : mapOfText(text, p === undefined ? undefined : join(cwd, p));
      if (got) {
        m = mapperOnce([cwd, o.webRoot ?? '', s.url, JSON.stringify(got), text!], source, (read) => mapperOf({ lineLengths: lineLengthsOf(text!), data: got.data }, sourcePath(got.at ? pathToFileURL(got.at).href : s.url), read, opts(text)));
      }
    }
    mappers.set(key, m);
    return m;
  };
  // a script with no map whose text is not the file's (a dev server's TS without its map, a file
  // changed since it ran): its offsets fit nothing here, so the file counts whole, as its module ran.
  // A text of the same length fits only where its named functions start at their names.
  const fits = new Map<string, number | undefined>(); // url and V8's text's length -> the offset it starts at in the file's
  const named = (s: V8Script, text: string, shift: number) => {
    const fns = s.functions.filter((f) => f.functionName && !f.functionName.startsWith('<') && f.ranges[0]);
    const near = fns.filter((f) => {
      const n = f.functionName!.split(/[ .]/).at(-1)!;
      const at = f.ranges[0].startOffset + shift;
      const w = text.slice(Math.max(0, at - n.length - 40), at + n.length + 40);
      // a constructor runs under its class's name
      return w.includes(n) || w.includes('constructor');
    });
    return near.length >= 0.8 * fns.length;
  };
  const fitted = (s: V8Script, p: string): V8Script['functions'] => {
    const src = source(p);
    if (src === undefined) return s.functions;
    const r = s.functions[0]?.ranges[0];
    const key = `${s.url}\0${s.source !== undefined ? `s${s.source.length}` : `r${r?.endOffset}`}`;
    if (!fits.has(key) && (s.source !== undefined || r?.startOffset === 0)) {
      // a BOM: CommonJS runs it, ESM and node's type stripping drop it
      const bom = src.startsWith('\uFEFF') ? 1 : 0;
      const bare = src.slice(bom);
      // the length V8 ran: the file's; with node's type stripping, and "\n\n//# sourceURL=<url>" after it
      const shift =
        s.source !== undefined ? (s.source === src ? 0 : s.source === bare ? bom : undefined)
        : r!.endOffset === src.length ? 0
        : r!.endOffset === bare.length || r!.endOffset === bare.length + 16 + s.url.length ? bom
        : undefined;
      fits.set(key, shift !== undefined && (s.source !== undefined || named(s, src, shift)) ? shift : undefined);
    }
    if (!fits.has(key)) return s.functions;
    const shift = fits.get(key);
    if (shift === undefined) return [{ ranges: [{ startOffset: 0, endOffset: src.length, count: 1 }] }];
    return shift === 0 ? s.functions : s.functions.map((f) => ({ ...f, ranges: f.ranges.map((x) => ({ ...x, startOffset: x.startOffset + shift, endOffset: x.endOffset + shift })) }));
  };
  const byTest = new Map<string, Coverage>();
  const texts = new Map<string, string>();
  const files = Array.isArray(dir) ? dir : existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => join(dir, f)) : [];
  for (const f of files) {
    const j = JSON.parse(readFileSync(f, 'utf8')) as { result: V8Script[]; reads?: string[]; test?: { file?: string; name?: string[]; ms?: number }; 'source-map-cache'?: Record<string, SourceMapEntry> };
    // the hook's own script (src/node-texts-hook.cjs): ppr's, not the run's
    j.result = j.result.filter((s) => s.url !== TEXTS_HOOK);
    const paths = j.result.map((s) => urlPath(s.url));
    const maps = j.result.map((s, i) => mapperFor(s, paths[i], j['source-map-cache']));
    // a script's files: itself, and its sources where its map maps it (a test file built to dist/ is the unit, or its source)
    const filesOf = (i: number) => [...(paths[i] === undefined ? [] : [paths[i]!]), ...(maps[i]?.sources ?? [])];
    const unit = j.test?.file ?? o.unit ?? (o.units ? j.result.flatMap((_, i) => filesOf(i)).find((p) => o.units!.includes(p)) : undefined);
    if (o.units && unit === undefined) continue; // the runner's own process: no test file in it
    const name = j.test?.name ?? o.name ?? [];
    const key = `${unit}\0${name.join('\0')}`;
    const cov: Coverage = byTest.get(key) ?? { suite: o.suite, ...(unit !== undefined ? { unit } : {}), name, lines: new Map(), executable: new Map(), ...(j.test?.ms !== undefined ? { ms: j.test.ms } : {}) };
    byTest.set(key, cov);
    for (const r of j.reads ?? []) addRead(cov, readOf(o.root, cwd, r) ?? readOf(realRoot, cwd, r));
    j.result.forEach((s, i) => {
      const [m, p0] = [maps[i], paths[i]];
      // a unit's script, and the sources it was built from: the test's own code
      if (p0 !== undefined && (o.units?.includes(p0) ?? false)) return;
      if (m && !m.sources.some((p) => keep(p) && !(o.units?.includes(p) ?? false))) return;
      for (const [p, fns] of m ? m.map(s.functions) : p0 === undefined ? [] : [[p0, fitted(s, p0)] as const]) {
        if (!keep(p) || (o.units?.includes(p) ?? false)) continue;
        const src = source(p);
        if (src === undefined) continue;
        const ls = linesOf(p, src);
        const { run, spans, called } = v8Run(src, fns, ls);
        const file = relative(o.root, join(cwd, p));
        texts.set(file, src);
        if (called) (cov.called ??= new Set()).add(file);
        addAll(cov.lines, file, run);
        addAll(cov.executable, file, ls.keys());
        cov.spans ??= new Map();
        cov.spans.set(file, spanUnion(cov.spans.get(file) ?? [], spans));
      }
    });
  }
  if (o.pieces) {
    const starts = new Map<string, number[] | undefined>();
    for (const cov of byTest.values())
      for (const [file, spans] of cov.spans ?? []) {
        const src = texts.get(file);
        if (src === undefined || !/\.[cm]?[jt]sx?$/.test(file)) continue;
        if (!starts.has(file)) starts.set(file, jsPieceStarts(src, file));
        const at = starts.get(file);
        if (!at?.length) continue;
        cov.pieces ??= new Map();
        cov.pieces.set(file, v8Pieces(src, at, spans));
      }
  }
  return [...byTest.values()];
}

/** LCOV: a Coverage per test name (TN), or one for the file. */
export function readLcov(text: string, o: ReadOptions): Coverage[] {
  const cwd = o.cwd ?? o.root;
  const keep = includer(o);
  const byTest = new Map<string, Coverage>();
  let tn = '';
  let file: string | undefined;
  // a TN that starts with a unit: the unit and the test's names (pytest's node id)
  const testOf = (t: string): { unit?: string; name: string[] } => {
    if (!t) return { ...(o.unit !== undefined ? { unit: o.unit } : {}), name: o.name ?? [] };
    const parts = t.split('::');
    if (parts.length > 1 && o.units?.includes(parts[0])) return { unit: parts[0], name: parts.slice(1) };
    return { ...(o.unit !== undefined ? { unit: o.unit } : {}), name: [t] };
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('TN:')) tn = line.slice(3);
    else if (line.startsWith('RD:')) {
      // a proctor extension: a file the test read (src/pytest_proctor.py)
      const t = testOf(tn);
      const key = `${t.unit}\0${t.name.join('\0')}`;
      const cov = byTest.get(key) ?? { suite: o.suite, ...t, lines: new Map(), executable: new Map() };
      byTest.set(key, cov);
      addRead(cov, readOf(o.root, cwd, line.slice(3)));
    } else if (line.startsWith('SF:')) {
      const p = line.slice(3);
      const fromCwd = isAbsolute(p) ? relative(cwd, p) : p;
      file = keep(fromCwd) ? relative(o.root, join(cwd, fromCwd)) : undefined;
    } else if (line.startsWith('DA:') && file !== undefined) {
      const [l, n] = line.slice(3).split(',');
      const t = testOf(tn);
      const key = `${t.unit}\0${t.name.join('\0')}`;
      const cov = byTest.get(key) ?? { suite: o.suite, ...t, lines: new Map(), executable: new Map() };
      byTest.set(key, cov);
      addAll(cov.executable, file, [Number(l)]);
      if (Number(n) > 0) addAll(cov.lines, file, [Number(l)]);
    } else if (line === 'end_of_record') file = undefined;
  }
  return [...byTest.values()];
}

/**
 * go test -coverprofile: one Coverage (a package's, or the whole run's). With o.pieces, its blocks
 * as the pieces of the lines (Coverage.pieces): each block (file:line.col,line.col, col a byte and
 * 1-based; go's blocks do not overlap) begins a piece at its start, which ran when its count is not
 * 0, so that `if c { return 1 } else { return 2 }` and a func literal on one line tell apart.
 */
export function readGoProfile(text: string, o: ReadOptions): Coverage[] {
  const cwd = o.cwd ?? o.root;
  const keep = includer(o);
  const mod = o.goModule ?? (existsSync(join(cwd, 'go.mod')) ? /^module\s+(\S+)/m.exec(readFileSync(join(cwd, 'go.mod'), 'utf8'))?.[1] : undefined);
  const cov: Coverage = { suite: o.suite, ...(o.unit !== undefined ? { unit: o.unit } : {}), name: o.name ?? [], lines: new Map(), executable: new Map() };
  const starts = new Map<string, { lines: number[]; chars: (byte: number) => number } | undefined>();
  const points = new Map<string, Map<number, boolean>>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^(.+):(\d+)\.(\d+),(\d+)\.\d+ (\d+) (\d+)$/.exec(line.trim());
    if (!m) continue;
    const fromCwd = mod && m[1].startsWith(`${mod}/`) ? m[1].slice(mod.length + 1) : m[1];
    if (!keep(fromCwd)) continue;
    const file = relative(o.root, join(cwd, fromCwd));
    const ran = Number(m[6]) > 0;
    const ls = [];
    for (let l = Number(m[2]); l <= Number(m[4]); l++) ls.push(l);
    addAll(cov.executable, file, ls);
    if (ran) addAll(cov.lines, file, ls);
    if (!o.pieces) continue;
    if (!starts.has(fromCwd)) starts.set(fromCwd, byteStarts(join(cwd, fromCwd)));
    const st = starts.get(fromCwd);
    const l = Number(m[2]);
    if (!st || l < 1 || l > st.lines.length) continue;
    const at = points.get(file) ?? new Map<number, boolean>();
    points.set(file, at);
    const off = st.chars(st.lines[l - 1] + Number(m[3]) - 1);
    at.set(off, ran || (at.get(off) ?? false));
  }
  if (points.size) cov.pieces = new Map([...points].map(([f, at]) => [f, [...at].sort((a, b) => a[0] - b[0])]));
  return [cov];
}

/**
 * a directory of go profiles (*.out): those in it the unit's, and a Coverage per subdirectory with
 * its test.json (src/go-tap.mjs), and the files the test read (reads.txt: from its test log)
 */
export function readGoDir(dir: string, o: ReadOptions): Coverage[] {
  const out: Coverage[] = [];
  const withReads = readsInto(o.root, o.cwd ?? o.root);
  const groups = [dir, ...readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(dir, d.name)).sort()];
  for (const g of groups) {
    const sidecar = join(g, 'test.json');
    const profiles = readdirSync(g).filter((f) => f.endsWith('.out')).sort();
    if (!profiles.length || (g !== dir && !existsSync(sidecar))) continue;
    const test = existsSync(sidecar) ? (JSON.parse(readFileSync(sidecar, 'utf8')) as { file?: string; name?: string[] }) : undefined;
    const unit = test?.file ?? o.unit;
    const text = profiles.map((f) => readFileSync(join(g, f), 'utf8')).join('\n');
    const reads = existsSync(join(g, 'reads.txt')) ? readFileSync(join(g, 'reads.txt'), 'utf8').split('\n').filter(Boolean) : undefined;
    out.push(...withReads(readGoProfile(text, { ...o, ...(unit !== undefined ? { unit } : {}), ...(test?.name ? { name: test.name } : {}) }), reads));
  }
  return out;
}

/** istanbul's coverage-final.json: statements by their first line. */
export function readIstanbul(text: string, o: ReadOptions): Coverage[] {
  const cwd = o.cwd ?? o.root;
  const keep = includer(o);
  const j = JSON.parse(text) as Record<string, { path?: string; statementMap: Record<string, { start: { line: number } }>; s: Record<string, number> }>;
  const cov: Coverage = { suite: o.suite, ...(o.unit !== undefined ? { unit: o.unit } : {}), name: o.name ?? [], lines: new Map(), executable: new Map() };
  for (const [k, fc] of Object.entries(j)) {
    const p = fc.path ?? k;
    const fromCwd = isAbsolute(p) ? relative(cwd, p) : p;
    if (!keep(fromCwd)) continue;
    const file = relative(o.root, join(cwd, fromCwd));
    for (const [id, st] of Object.entries(fc.statementMap)) {
      addAll(cov.executable, file, [st.start.line]);
      if ((fc.s[id] ?? 0) > 0) addAll(cov.lines, file, [st.start.line]);
    }
  }
  return [cov];
}

/** coveralls JSON, a file or a directory of them: a Coverage per file's test (`test: { file, name }`), else the unit's. */
export function readCoveralls(path: string, o: ReadOptions): Coverage[] {
  const cwd = o.cwd ?? o.root;
  const keep = includer(o);
  const files = statSync(path).isDirectory() ? readdirSync(path).filter((f) => f.endsWith('.json')).sort().map((f) => join(path, f)) : [path];
  const byTest = new Map<string, Coverage>();
  for (const f of files) {
    const j = JSON.parse(readFileSync(f, 'utf8')) as { source_files?: { name: string; coverage: (number | null)[] }[]; test?: { file?: string; name?: string[] } };
    const unit = j.test?.file ?? o.unit;
    const name = j.test?.name ?? o.name ?? [];
    const key = `${unit}\0${name.join('\0')}`;
    const cov: Coverage = byTest.get(key) ?? { suite: o.suite, ...(unit !== undefined ? { unit } : {}), name, lines: new Map(), executable: new Map() };
    byTest.set(key, cov);
    for (const sf of j.source_files ?? []) {
      const fromCwd = isAbsolute(sf.name) ? relative(cwd, sf.name) : sf.name;
      if (!keep(fromCwd)) continue;
      const file = relative(o.root, join(cwd, fromCwd));
      sf.coverage.forEach((n, i) => {
        if (n === null) return;
        addAll(cov.executable, file, [i + 1]);
        if (n > 0) addAll(cov.lines, file, [i + 1]);
      });
    }
  }
  return [...byTest.values()];
}

/** bisect_ppx's .coverage (BISECT-COVERAGE-4): per file, its points' byte offsets and their counts */
export function parseBisect(text: string): { file: string; points: number[]; counts: number[] }[] {
  if (!text.startsWith('BISECT-COVERAGE-4')) throw new Error('bisect: not a BISECT-COVERAGE-4 file');
  let p = 'BISECT-COVERAGE-4'.length;
  const int = () => {
    while (/\s/.test(text[p])) p++;
    const m = /^-?\d+/.exec(text.slice(p, p + 24));
    if (!m) throw new Error(`bisect: a number expected at ${p}`);
    p += m[0].length;
    return Number(m[0]);
  };
  const ints = () => Array.from({ length: int() }, int);
  const out = [];
  for (let n = int(); n > 0; n--) {
    const len = int();
    const file = text.slice(p + 1, p + 1 + len);
    p += 1 + len;
    out.push({ file, points: ints(), counts: ints() });
  }
  return out;
}

/** bisect_ppx's .coverage files: a Coverage per directory with a test.json (`{ file, name }`), and one for those at the top */
export function readBisect(dir: string, o: ReadOptions): Coverage[] {
  const cwd = o.cwd ?? o.root;
  const keep = includer(o);
  const starts = new Map<string, { lines: number[]; chars: (byte: number) => number } | undefined>();
  // a file's line starts, as byte offsets, and its byte offsets as characters
  const lineStarts = (f: string) => {
    if (!starts.has(f)) starts.set(f, byteStarts(join(cwd, f)));
    return starts.get(f);
  };
  const lineOf = (s: number[], off: number) => {
    let lo = 0;
    let hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s[mid] <= off) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const out: Coverage[] = [];
  const groups = [dir, ...(existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(dir, d.name)).sort() : [])];
  for (const g of groups) {
    const files = existsSync(g) ? readdirSync(g).filter((f) => f.endsWith('.coverage')).sort() : [];
    const sidecar = join(g, 'test.json');
    if (!files.length || (g !== dir && !existsSync(sidecar))) continue;
    const test = existsSync(sidecar) ? (JSON.parse(readFileSync(sidecar, 'utf8')) as { file?: string; name?: string[] }) : undefined;
    const unit = test?.file ?? o.unit;
    const cov: Coverage = { suite: o.suite, ...(unit !== undefined ? { unit } : {}), name: test?.name ?? o.name ?? [], lines: new Map(), executable: new Map() };
    // each file's points, by character offset: whether one of the group's processes ran it
    const points = new Map<string, Map<number, boolean>>();
    for (const f of files)
      for (const x of parseBisect(readFileSync(join(g, f), 'utf8'))) {
        const fromCwd = isAbsolute(x.file) ? relative(cwd, x.file) : x.file;
        const s = keep(fromCwd) ? lineStarts(fromCwd) : undefined;
        if (!s) continue;
        const file = relative(o.root, join(cwd, fromCwd));
        const ps = points.get(file) ?? new Map<number, boolean>();
        points.set(file, ps);
        x.points.forEach((off, i) => {
          const l = lineOf(s.lines, off);
          const ran = (x.counts[i] ?? 0) > 0;
          addAll(cov.executable, file, [l]);
          if (ran) addAll(cov.lines, file, [l]);
          const at = s.chars(off);
          ps.set(at, ran || (ps.get(at) ?? false));
        });
      }
    if (points.size) cov.pieces = new Map([...points].map(([f, ps]) => [f, [...ps].sort((a, b) => a[0] - b[0])]));
    out.push(cov);
  }
  return out;
}

/** an ELF file's GNU build id, hex (what llvm-profdata show --binary-ids says of a profile's binary) */
export function elfBuildId(file: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const at = (pos: number, n: number) => {
      const b = Buffer.alloc(n);
      readSync(fd!, b, 0, n, pos);
      return b;
    };
    const h = at(0, 64);
    if (h.readUInt32BE(0) !== 0x7f454c46) return undefined;
    const is64 = h[4] === 2;
    const le = h[5] === 1;
    const u16 = (b: Buffer, x: number) => (le ? b.readUInt16LE(x) : b.readUInt16BE(x));
    const u32 = (b: Buffer, x: number) => (le ? b.readUInt32LE(x) : b.readUInt32BE(x));
    const word = (b: Buffer, x: number) => (is64 ? Number(le ? b.readBigUInt64LE(x) : b.readBigUInt64BE(x)) : u32(b, x));
    const shoff = word(h, is64 ? 0x28 : 0x20);
    const size = u16(h, is64 ? 0x3a : 0x2e);
    const count = u16(h, is64 ? 0x3c : 0x30);
    const sh = at(shoff, size * count);
    for (let i = 0; i < count; i++) {
      const e = i * size;
      if (u32(sh, e + 4) !== 7) continue; // SHT_NOTE
      const off = word(sh, e + (is64 ? 0x18 : 0x10));
      const len = word(sh, e + (is64 ? 0x20 : 0x14));
      const notes = at(off, len);
      for (let p = 0; p + 12 <= len; ) {
        const namesz = u32(notes, p);
        const descsz = u32(notes, p + 4);
        const type = u32(notes, p + 8);
        const name = notes.subarray(p + 12, p + 12 + namesz).toString('latin1').replace(/\0+$/, '');
        const desc = p + 12 + ((namesz + 3) & ~3);
        if (type === 3 && name === 'GNU') return notes.subarray(desc, desc + descsz).toString('hex');
        p = desc + ((descsz + 3) & ~3);
      }
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** the sysroot of the rustc that builds in cwd ($RUSTC, else rustup's for cwd: rust-toolchain.toml, RUSTUP_TOOLCHAIN), once per cwd */
const sysroots = new Map<string, string | undefined>();
export function rustSysroot(cwd: string): string | undefined {
  if (!sysroots.has(cwd)) {
    let root: string | undefined;
    try {
      root = execFileSync(process.env.RUSTC || 'rustc', ['--print', 'sysroot'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined;
    } catch {}
    sysroots.set(cwd, root);
  }
  return sysroots.get(cwd);
}

/**
 * llvm-profdata and llvm-cov: the llvm-tools of the toolchain that builds in cwd (its LLVM wrote the
 * profiles: another's may not read their version), else rustup's of any toolchain, else those on PATH
 */
export function llvmTool(name: string, cwd = process.cwd()): string {
  const env = process.env[`PROCTOR_${name.toUpperCase().replace(/-/g, '_')}`];
  if (env) return env;
  const root = rustSysroot(cwd);
  if (root) for (const b of globSync('lib/rustlib/*/bin', { cwd: root })) if (existsSync(join(root, b, name))) return join(root, b, name);
  for (const tc of globSync('toolchains/*/lib/rustlib/*/bin', { cwd: join(process.env.RUSTUP_HOME ?? join(homedir(), '.rustup')) })) {
    const p = join(process.env.RUSTUP_HOME ?? join(homedir(), '.rustup'), tc, name);
    if (existsSync(p)) return p;
  }
  return name;
}

/**
 * A directory of LLVM profiles: a Coverage per binary that wrote some (a test binary: its unit), the
 * binary found among o.objects by its build id; and a Coverage per subdirectory with a test.json,
 * the test it names (one process per test, src/cargo-each.mjs).
 */
export function readLlvm(dir: string, o: ReadOptions): Coverage[] {
  const cwd = o.cwd ?? o.root;
  if (!existsSync(dir)) return [];
  const profdata = llvmTool('llvm-profdata', cwd);
  let objects: Map<string, string> | undefined;
  // the binaries by build id, found once
  const objectOf = (id: string) => {
    if (!objects) {
      objects = new Map();
      // and the doc tests' binaries, which rustdoc does not keep (src/cargo-each.mjs keeps them here)
      const kept = existsSync(join(dir, 'objects')) ? readdirSync(join(dir, 'objects')).map((f) => join(dir, 'objects', f)) : [];
      for (const p of [...(o.objects ?? LLVM_OBJECTS).flatMap((g) => globSync(g, { cwd }).map((f) => join(cwd, f))), ...kept]) {
        if (!statSync(p).isFile() || /\.(?:d|rlib|rmeta|so|o|a|dylib)$/.test(p) || /[\\/]build[-_]script[-_][^\\/]*$/.test(p)) continue;
        const b = elfBuildId(p);
        if (b && !objects.has(b)) objects.set(b, p);
      }
    }
    return objects.get(id);
  };
  // per group (the directory, or a test's subdirectory): its profiles by the binary that wrote them
  const ids = new Map<string, string>();
  const idOf = (f: string) => {
    if (!ids.has(f)) {
      // the header's build id; llvm-profdata's when the header is of a version this does not read; none
      // for a profile it cannot read either (empty: a process killed while it wrote it records nothing)
      // and for the profiles src/cargo-each.mjs merged, the name's
      const merged = /^([0-9a-f]+)\.raws\.profdata$/.exec(basename(f))?.[1];
      let id = merged ?? profrawBinaryIds(f)?.find((x) => objectOf(x));
      if (id === undefined && statSync(f).size > 0)
        try {
          id = /Binary IDs:\s*\n\s*([0-9a-f]+)/i.exec(execFileSync(profdata, ['show', '--binary-ids', f], { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }))?.[1];
        } catch {
          // not a profile llvm-profdata reads
        }
      ids.set(f, id ?? '');
    }
    return ids.get(f) || undefined;
  };
  const jobs: { files: string[]; merged: string; bin: string; out: string; json?: string; test?: { file?: string; name?: string[] }; reads?: string[] }[] = [];
  const groups = [dir, ...readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(dir, d.name)).sort()];
  for (const g of groups) {
    const sidecar = join(g, 'test.json');
    if (g !== dir && !existsSync(sidecar)) continue;
    const test = g === dir ? undefined : (JSON.parse(readFileSync(sidecar, 'utf8')) as { file?: string; name?: string[] });
    // the files its binaries read (src/cargo-exit.c: reads-<pid>.txt, the binary's path first), by the binary's build id
    const reads = new Map<string, string[]>();
    for (const f of readdirSync(g).filter((x) => /^reads-\d+\.txt$/.test(x))) {
      const [exe, ...paths] = readFileSync(join(g, f), 'utf8').split('\n').filter(Boolean);
      const id = (exe && existsSync(exe) ? elfBuildId(exe) : undefined) ?? '';
      reads.set(id, [...(reads.get(id) ?? []), ...paths]);
    }
    const byId = new Map<string, string[]>();
    for (const f of readdirSync(g).filter((x) => x.endsWith('.profraw') || x.endsWith('.raws.profdata')).sort()) {
      const id = idOf(join(g, f));
      if (id) byId.set(id, [...(byId.get(id) ?? []), join(g, f)]);
    }
    for (const [id, files] of byId) {
      const bin = objectOf(id);
      if (!bin) continue; // a build script's, a proc macro's
      // (a test's: all its process read)
      const read = test ? [...reads.values()].flat() : reads.get(id);
      jobs.push({ files, merged: join(g, `${id}.profdata`), bin, out: join(g, `${id}.lcov`), ...(o.pieces ? { json: join(g, `${id}.json`) } : {}), ...(test ? { test } : {}), ...(read?.length ? { reads: read } : {}) });
    }
  }
  // merged and exported several at once (src/llvm-export.mjs)
  if (jobs.length)
    execFileSync(process.execPath, [fileURLToPath(new URL('../src/llvm-export.mjs', import.meta.url))], {
      input: JSON.stringify({ profdata, cov: llvmTool('llvm-cov', cwd), ignore: '/(\\.cargo/registry|\\.rustup|rustc)/', jobs: jobs.map((j) => ({ files: j.files, merged: j.merged, bin: j.bin, out: j.out, ...(j.json ? { json: j.json } : {}) })) }),
      stdio: ['pipe', 'ignore', 'pipe'],
      maxBuffer: 64 << 20,
    });
  const out: Coverage[] = [];
  const withReads = readsInto(o.root, cwd);
  const keep = includer(o);
  const starts = new Map<string, ReturnType<typeof byteStarts>>();
  // with o.pieces, LLVM's regions (llvm-cov export's JSON: its segments) as the pieces of the lines
  const withPieces = (cs: Coverage[], json?: string) => {
    if (!json || !existsSync(json)) return cs;
    const ps = llvmPieces(readFileSync(json, 'utf8'), (f) => {
      const fromCwd = isAbsolute(f) ? relative(cwd, f) : f;
      if (!keep(fromCwd)) return undefined;
      if (!starts.has(fromCwd)) starts.set(fromCwd, byteStarts(join(cwd, fromCwd)));
      const s = starts.get(fromCwd);
      return s ? { file: relative(o.root, join(cwd, fromCwd)), ...s } : undefined;
    });
    if (ps.size) for (const c of cs) c.pieces = ps;
    return cs;
  };
  // a test's binaries (its test binary, the project's binary it starts) are one test's coverage: each
  // read alone, the last read stood for the test (the map's record of a newvcs test had its test file
  // and none of nv's sources, §87)
  const tests = new Map<string, Coverage>();
  for (const j of jobs) {
    const lcov = readFileSync(j.out, 'utf8');
    if (j.test) {
      for (const c of withPieces(withReads(readLcov(lcov, { ...o, ...(j.test.file !== undefined ? { unit: j.test.file } : {}), name: j.test.name ?? [], units: undefined }), j.reads), j.json)) {
        const k = `${c.unit}\0${c.name.join('\0')}`;
        const was = tests.get(k);
        if (was) unionInto(was, c);
        else {
          tests.set(k, c);
          out.push(c);
        }
      }
      continue;
    }
    // its unit: the one among its sources, a library's last (a test binary of tests/x.rs runs src/lib.rs too)
    const sources = [...lcov.matchAll(/^SF:(.*)$/gm)].map((m) => (isAbsolute(m[1]) ? relative(cwd, m[1]) : m[1]));
    const units = (o.units ?? []).filter((u) => sources.includes(u)).sort((a, b) => Number(/(^|\/)lib\.rs$/.test(a)) - Number(/(^|\/)lib\.rs$/.test(b)));
    const unit = units[0] ?? o.unit;
    if (o.units && unit === undefined) continue;
    out.push(...withPieces(withReads(readLcov(lcov, { ...o, ...(unit !== undefined ? { unit } : {}), units: undefined }), j.reads), j.json));
  }
  return out;
}

/** b's lines, code, spans, pieces, reads and called files into a: what either ran */
export function unionInto(a: Coverage, b: Coverage): Coverage {
  const sets = (x: Map<string, Set<number>>, y: Map<string, Set<number>>) => {
    for (const [f, ls] of y) {
      const s = x.get(f);
      if (s) for (const l of ls) s.add(l);
      else x.set(f, new Set(ls));
    }
  };
  sets(a.lines, b.lines);
  sets(a.executable, b.executable);
  if (b.spans) for (const [f, sp] of b.spans) (a.spans ??= new Map()).set(f, [...(a.spans.get(f) ?? []), ...sp].sort((x, y) => x[0] - y[0] || x[1] - y[1]));
  if (b.pieces)
    for (const [f, ps] of b.pieces) {
      const at = new Map(a.pieces?.get(f) ?? []);
      for (const [off, ran] of ps) at.set(off, ran || (at.get(off) ?? false));
      (a.pieces ??= new Map()).set(f, [...at].sort((x, y) => x[0] - y[0]));
    }
  if (b.reads) for (const f of b.reads) (a.reads ??= new Set()).add(f);
  if (b.called) for (const f of b.called) (a.called ??= new Set()).add(f);
  return a;
}

/**
 * The pieces of the lines (Coverage.pieces) from llvm-cov export's JSON: each segment with a count
 * that is not a gap begins a piece, at its line and byte column (1-based), and ran when its count
 * is not 0 (one that resumes a region after a region within it ends too); a segment without a count
 * ends one. file: a source's path as the root has it, its line starts as bytes and its characters,
 * or undefined for one not kept.
 */
export function llvmPieces(text: string, file: (path: string) => { file: string; lines: number[]; chars: (byte: number) => number } | undefined): Map<string, Piece[]> {
  const out = new Map<string, Piece[]>();
  let j: { data?: { files?: { filename: string; segments?: [number, number, number, boolean, boolean, boolean][] }[] }[] };
  try {
    j = JSON.parse(text);
  } catch {
    return out;
  }
  for (const d of j.data ?? [])
    for (const f of d.files ?? []) {
      const s = file(f.filename);
      if (!s) continue;
      const at = new Map<number, boolean>();
      for (const [line, col, count, hasCount, , gap] of f.segments ?? []) {
        if (!hasCount || gap || line < 1 || line > s.lines.length) continue;
        const off = s.chars(s.lines[line - 1] + col - 1);
        at.set(off, count > 0 || (at.get(off) ?? false));
      }
      if (!at.size) continue;
      const was = out.get(s.file);
      if (was) for (const [off, ran] of was) at.set(off, ran || (at.get(off) ?? false));
      out.set(s.file, [...at].sort((a, b) => a[0] - b[0]));
    }
  return out;
}


/**
 * The binary ids in a raw LLVM profile's header (versions 8 to 10: the header's fields, then the
 * ids, each a length and its bytes padded to 8), hex; undefined for another version or a file that
 * is not one.
 */
export function profrawBinaryIds(file: string): string[] | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const h = Buffer.alloc(24);
    if (readSync(fd, h, 0, 24, 0) < 24 || h.readBigUInt64LE(0) !== 0xff6c70726f667281n) return undefined;
    const fields = ({ 8: 11, 9: 14, 10: 16 } as Record<number, number>)[Number(h.readBigUInt64LE(8) & 0xffffffffn)];
    if (!fields) return undefined;
    const size = Number(h.readBigUInt64LE(16));
    if (size > 1 << 16) return undefined;
    const b = Buffer.alloc(size);
    if (readSync(fd, b, 0, size, fields * 8) < size) return undefined;
    const out: string[] = [];
    for (let p = 0; p + 8 <= size; ) {
      const n = Number(b.readBigUInt64LE(p));
      if (n <= 0 || p + 8 + n > size) return undefined;
      out.push(b.subarray(p + 8, p + 8 + n).toString('hex'));
      p += 8 + ((n + 7) & ~7);
    }
    return out;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function readCoverage(format: CoverageFormat, path: string, o: ReadOptions): Coverage[] {
  if (format === 'v8') return readV8(statSync(path).isDirectory() ? path : [path], o);
  if (format === 'coveralls') return readCoveralls(path, o);
  if (format === 'bisect') return readBisect(path, o);
  if (format === 'llvm') return readLlvm(path, o);
  if (format === 'go' && statSync(path).isDirectory()) return readGoDir(path, o);
  const text = readFileSync(path, 'utf8');
  if (format === 'lcov') return readLcov(text, o);
  if (format === 'go') return readGoProfile(text, o);
  return readIstanbul(text, o);
}

/**
 * The code lines of the source files the globs name, relative to the root, so that a file no test
 * loads still counts (JS and TS only: other languages' tools list their files themselves).
 */
export function sourceCode(root: string, cwd: string, include: string[]): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const f of new Set(include.flatMap((g) => globSync(g, { cwd })))) {
    if (!/\.[cm]?[jt]sx?$/.test(f) || /(^|\/)node_modules\//.test(f)) continue;
    out.set(relative(root, join(cwd, f)), new Set(codeLines(readFileSync(join(cwd, f), 'utf8'), f).keys()));
  }
  return out;
}

// ---- spans ---------------------------------------------------------------------------------

export function spanUnion(a: Span[], b: Span[]): Span[] {
  const all = [...a, ...b].sort((x, y) => x[0] - y[0]);
  const out: Span[] = [];
  for (const [s, e] of all) {
    const top = out[out.length - 1];
    if (top && s <= top[1]) top[1] = Math.max(top[1], e);
    else out.push([s, e]);
  }
  return out;
}

export function spanMinus(a: Span[], b: Span[]): Span[] {
  const out: Span[] = [];
  let j = 0;
  for (const [s0, e] of a) {
    let s = s0;
    while (j < b.length && b[j][1] <= s) j++;
    let k = j;
    while (k < b.length && b[k][0] < e) {
      if (b[k][0] > s) out.push([s, b[k][0]]);
      s = Math.max(s, b[k][1]);
      k++;
    }
    if (s < e) out.push([s, e]);
  }
  return out;
}

export const spanSize = (a: Span[]) => a.reduce((n, [s, e]) => n + e - s, 0);

/** The source of each span with its line, for a report: `12: return { total, error: 'unknown code' }` */
export function spanText(src: string, spans: Span[]): { line: number; text: string }[] {
  const starts = lineStarts(src);
  const lineOf = (off: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= off) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  return spans.map(([s, e]) => ({ line: lineOf(s), text: src.slice(s, e).replace(/\s+/g, ' ').trim() })).filter((x) => /[\w'"`]/.test(x.text));
}

// ---- line sets -------------------------------------------------------------------------------

/** "file:line" keys: what set operations work on */
export function keys(m: Map<string, Set<number>>): Set<string> {
  const out = new Set<string>();
  for (const [f, ls] of m) for (const l of ls) out.add(`${f}:${l}`);
  return out;
}
const union = (sets: Iterable<Set<string>>) => {
  const out = new Set<string>();
  for (const s of sets) for (const k of s) out.add(k);
  return out;
};
const minus = (a: Set<string>, b: Set<string>) => new Set([...a].filter((k) => !b.has(k)));
const inter = (a: Set<string>, b: Set<string>) => new Set([...a].filter((k) => b.has(k)));
const fileOfKey = (k: string) => k.slice(0, k.lastIndexOf(':'));

/** Coverages merged into one LCOV tracefile (a record per file); code: files no coverage names (sourceCode). */
export function toLcov(covs: Coverage[], testName = '', code: Map<string, Set<number>> = new Map()): string {
  const lines = new Map<string, Set<number>>();
  const exec = new Map<string, Set<number>>();
  for (const [f, ls] of code) addAll(exec, f, ls);
  for (const c of covs) {
    for (const [f, ls] of c.lines) addAll(lines, f, ls);
    for (const [f, ls] of c.executable) addAll(exec, f, ls);
  }
  const out: string[] = [];
  for (const f of [...exec.keys()].sort()) {
    const ex = [...exec.get(f)!].sort((a, b) => a - b);
    const run = lines.get(f) ?? new Set();
    out.push(`TN:${testName}`, `SF:${f}`, ...ex.map((l) => `DA:${l},${run.has(l) ? 1 : 0}`), `LH:${ex.filter((l) => run.has(l)).length}`, `LF:${ex.length}`, 'end_of_record');
  }
  return out.join('\n') + '\n';
}

/**
 * The finest pieces of code the coverages can be compared on, per coverage: where every coverage
 * of a file has V8 spans, the segments between all their boundaries (`file@start-end`); elsewhere
 * its lines (`file:line`). Set cover and redundancy work on these.
 */
export function atoms(covs: Coverage[]): Set<string>[] {
  const files = new Map<string, { spans: boolean; cuts: Set<number> }>();
  for (const c of covs)
    for (const f of new Set([...c.lines.keys(), ...c.executable.keys()])) {
      const e = files.get(f) ?? { spans: true, cuts: new Set<number>() };
      const sp = c.spans?.get(f);
      if (!sp) e.spans = false;
      else for (const [a, b] of sp) e.cuts.add(a).add(b);
      files.set(f, e);
    }
  const cutsOf = new Map([...files].filter(([, e]) => e.spans).map(([f, e]) => [f, [...e.cuts].sort((a, b) => a - b)]));
  return covs.map((c) => {
    const out = new Set<string>();
    for (const [f, ls] of c.lines) if (!cutsOf.has(f)) for (const l of ls) out.add(`${f}:${l}`);
    for (const [f, sp] of c.spans ?? []) {
      const cuts = cutsOf.get(f);
      if (!cuts) continue;
      let i = 0;
      for (const [a, b] of sp) {
        while (cuts[i] < a) i++;
        for (let j = i; cuts[j] < b; j++) out.add(`${f}@${cuts[j]}-${cuts[j + 1]}`);
      }
    }
    return out;
  });
}

// ---- overlap ---------------------------------------------------------------------------------

export interface TestOverlap {
  id: string;
  suite: string;
  unit?: string;
  name: string[];
  ms?: number;
  lines: number;
  /** lines no other test (of any suite) runs */
  unique: number;
  /** lines no other test of its own suite runs */
  uniqueInSuite: number;
  /** share of its lines each other suite runs too */
  coveredBy: Record<string, number>;
}

export interface SuitePair {
  a: string;
  b: string;
  aLines: number;
  bLines: number;
  both: number;
  /** share of a's lines b runs too */
  aInB: number;
  /** share of b's lines a runs too */
  bInA: number;
}

export interface CoverCut {
  /** suites whose tests are all kept */
  keep: string[];
  kept: string[];
  dropped: { id: string; ms?: number }[];
  savedMs: number;
  keptMs: number;
}

export interface CoverageReport {
  files: { file: string; code: number; run: number; bySuite: Record<string, number> }[];
  suites: { suite: string; tests: number; lines: number; ms: number }[];
  total: { code: number; run: number };
  pairs: SuitePair[];
  tests: TestOverlap[];
  /** lines no test runs */
  unrun: Record<string, number[]>;
  cuts: CoverCut[];
}

/**
 * The smallest-cost set of tests that keeps every line the given tests run, greedily: the test with
 * the least cost per line not yet kept, until none adds a line (Chvatal's greedy set cover, within
 * H(n) of the optimum). Tests of the suites in keep are kept first, whatever they cost.
 */
export function minimalCover(tests: { id: string; suite: string; set: Set<string>; ms?: number }[], keep: string[] = []): CoverCut {
  const need = union(tests.map((t) => t.set));
  const covered = new Set<string>();
  const kept: string[] = [];
  const take = (t: (typeof tests)[number]) => {
    kept.push(t.id);
    for (const k of t.set) covered.add(k);
  };
  for (const t of tests) if (keep.includes(t.suite)) take(t);
  let rest = tests.filter((t) => !keep.includes(t.suite));
  // a test with no time costs as much as the slowest known (a cost of 0 would always win)
  const known = tests.map((t) => t.ms).filter((x): x is number => x !== undefined);
  const dflt = known.length ? Math.max(...known) : 1;
  const cost = (t: (typeof tests)[number]) => Math.max(t.ms ?? dflt, 1e-3);
  while (covered.size < need.size) {
    let best: (typeof tests)[number] | undefined;
    let bestRatio = Infinity;
    for (const t of rest) {
      let gain = 0;
      for (const k of t.set) if (!covered.has(k)) gain++;
      if (gain === 0) continue;
      const r = cost(t) / gain;
      if (r < bestRatio || (r === bestRatio && best && t.id < best.id)) [best, bestRatio] = [t, r];
    }
    if (!best) break;
    take(best);
    rest = rest.filter((t) => t !== best);
  }
  const keptSet = new Set(kept);
  const dropped = tests.filter((t) => !keptSet.has(t.id)).map((t) => ({ id: t.id, ...(t.ms !== undefined ? { ms: t.ms } : {}) }));
  return {
    keep,
    kept,
    dropped,
    savedMs: dropped.reduce((a, t) => a + (t.ms ?? 0), 0),
    keptMs: tests.filter((t) => keptSet.has(t.id)).reduce((a, t) => a + (t.ms ?? 0), 0),
  };
}

/** code: more code lines (sourceCode), for the files no coverage names */
export function overlap(covs: Coverage[], code0: Map<string, Set<number>> = new Map()): CoverageReport {
  const tests = covs.map((c) => ({ c, id: coverageId(c), suite: c.suite, set: keys(c.lines), ms: c.ms }));
  const suites = [...new Set(covs.map((c) => c.suite))];
  const bySuite = new Map(suites.map((s) => [s, union(tests.filter((t) => t.suite === s).map((t) => t.set))]));
  const exec = new Map<string, Set<number>>();
  for (const [f, ls] of code0) addAll(exec, f, ls);
  for (const c of covs) for (const [f, ls] of c.executable) addAll(exec, f, ls);
  const code = keys(exec);
  const run = union(bySuite.values());

  const files = [...exec.keys()].sort().map((file) => {
    const ex = exec.get(file)!;
    const ofSuite = (s: string) => [...bySuite.get(s)!].filter((k) => fileOfKey(k) === file).length;
    return { file, code: ex.size, run: [...run].filter((k) => fileOfKey(k) === file).length, bySuite: Object.fromEntries(suites.map((s) => [s, ofSuite(s)])) };
  });

  const pairs: SuitePair[] = [];
  for (let i = 0; i < suites.length; i++)
    for (let j = i + 1; j < suites.length; j++) {
      const a = bySuite.get(suites[i])!;
      const b = bySuite.get(suites[j])!;
      const both = inter(a, b).size;
      pairs.push({ a: suites[i], b: suites[j], aLines: a.size, bLines: b.size, both, aInB: a.size ? both / a.size : 1, bInA: b.size ? both / b.size : 1 });
    }

  const counts = new Map<string, number>();
  const countsIn = new Map<string, Map<string, number>>();
  for (const t of tests)
    for (const k of t.set) {
      counts.set(k, (counts.get(k) ?? 0) + 1);
      const m = countsIn.get(t.suite) ?? new Map<string, number>();
      m.set(k, (m.get(k) ?? 0) + 1);
      countsIn.set(t.suite, m);
    }
  const overlaps: TestOverlap[] = tests.map((t) => {
    const coveredBy: Record<string, number> = {};
    for (const s of suites) if (s !== t.suite) coveredBy[s] = t.set.size ? inter(t.set, bySuite.get(s)!).size / t.set.size : 1;
    return {
      id: t.id,
      suite: t.suite,
      ...(t.c.unit !== undefined ? { unit: t.c.unit } : {}),
      name: t.c.name,
      ...(t.ms !== undefined ? { ms: t.ms } : {}),
      lines: t.set.size,
      unique: [...t.set].filter((k) => counts.get(k) === 1).length,
      uniqueInSuite: [...t.set].filter((k) => countsIn.get(t.suite)!.get(k) === 1).length,
      coveredBy,
    };
  });

  const unrun: Record<string, number[]> = {};
  for (const k of minus(code, run)) {
    const f = fileOfKey(k);
    (unrun[f] ??= []).push(Number(k.slice(f.length + 1)));
  }
  for (const f in unrun) unrun[f].sort((a, b) => a - b);

  // on the finest pieces of code: a test that runs a branch no other runs is not redundant
  const fine = atoms(covs);
  const fineTests = tests.map((t, i) => ({ ...t, set: fine[i] }));
  const cuts = [minimalCover(fineTests), ...suites.map((s) => minimalCover(fineTests, [s]))];
  return {
    files,
    suites: suites.map((s) => ({ suite: s, tests: tests.filter((t) => t.suite === s).length, lines: bySuite.get(s)!.size, ms: tests.filter((t) => t.suite === s).reduce((a, t) => a + (t.ms ?? 0), 0) })),
    total: { code: code.size, run: run.size },
    pairs,
    tests: overlaps,
    unrun,
    cuts,
  };
}

// ---- unit beside e2e -------------------------------------------------------------------------

/** code a test runs that another suite does not, as source: from V8's spans, finer than lines */
export interface Excerpt {
  file: string;
  line: number;
  text: string;
}

export interface UnitVsE2e {
  unit: string;
  e2e: string;
  /** files only the e2e suite runs (the page's own code, typically): no unit test can reach them as they are */
  e2eOnlyFiles: string[];
  /**
   * unit tests whose every line the e2e suite runs too; notInE2e: code within those lines that only
   * the unit test runs (a branch on a shared line), when both suites have V8 spans
   */
  unitCoveredByE2e: { id: string; ms?: number; notInE2e: Excerpt[] }[];
  /** e2e tests that run code of shared files (logic both suites load) no unit test runs: unit tests to write */
  logicOnlyE2e: { id: string; ms?: number; lines: Record<string, number[]>; code: Excerpt[] }[];
  /** e2e tests that each add no line beyond the unit suite and all the other e2e tests */
  e2eAddsNothing: { id: string; ms?: number }[];
  /** unit tests that each add no line beyond all the other unit tests */
  unitAddsNothing: { id: string; ms?: number }[];
}

/**
 * What a unit suite and an e2e suite say about each other, line for line (and character for
 * character where V8 says). Coverage says which code ran, not what was checked: a test that runs a
 * line another runs may still be the only one that asserts on it. These are candidates to look at,
 * with what each costs. root: where the files are, for the excerpts.
 */
export function unitVsE2e(covs: Coverage[], unit: string, e2e: string, root?: string): UnitVsE2e {
  const fine = atoms(covs);
  const tests = covs.map((c, i) => ({ c, id: coverageId(c), set: keys(c.lines), fine: fine[i] }));
  const U = tests.filter((t) => t.c.suite === unit);
  const E = tests.filter((t) => t.c.suite === e2e);
  const uAll = union(U.map((t) => t.set));
  const eAll = union(E.map((t) => t.set));
  const uFiles = new Set(covs.filter((c) => c.suite === unit).flatMap((c) => [...c.executable.keys()]));
  const eFiles = new Set(covs.filter((c) => c.suite === e2e).flatMap((c) => [...c.executable.keys()]));
  const spansOf = (ts: typeof tests) => {
    const m = new Map<string, Span[]>();
    for (const t of ts) for (const [f, sp] of t.c.spans ?? []) m.set(f, spanUnion(m.get(f) ?? [], sp));
    return m;
  };
  const uSpans = spansOf(U);
  const eSpans = spansOf(E);
  const sources = new Map<string, string | undefined>();
  const source = (f: string) => {
    if (!sources.has(f)) sources.set(f, root && existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : undefined);
    return sources.get(f);
  };
  /** t's code in these files that the other suite's spans do not hold */
  const excerpts = (t: (typeof tests)[number], other: Map<string, Span[]>, files: Set<string>): Excerpt[] =>
    [...(t.c.spans ?? [])].flatMap(([f, sp]) => {
      const src = source(f);
      if (!files.has(f) || !other.has(f) || src === undefined) return [];
      return spanText(src, spanMinus(sp, other.get(f)!)).map((x) => ({ file: f, ...x }));
    });
  const ms = (t: (typeof tests)[number]) => (t.c.ms !== undefined ? { ms: t.c.ms } : {});
  const grouped = (ks: Set<string>) => {
    const out: Record<string, number[]> = {};
    for (const k of ks) (out[fileOfKey(k)] ??= []).push(Number(k.slice(fileOfKey(k).length + 1)));
    for (const f in out) out[f].sort((a, b) => a - b);
    return out;
  };
  // redundancy on the finest pieces: a test that alone takes a branch adds something
  const without = (ts: typeof tests, t: (typeof tests)[number]) => union(ts.filter((x) => x !== t).map((x) => x.fine));
  const uFine = union(U.map((t) => t.fine));
  return {
    unit,
    e2e,
    e2eOnlyFiles: [...eFiles].filter((f) => !uFiles.has(f)).sort(),
    unitCoveredByE2e: U.filter((t) => t.set.size > 0 && [...t.set].every((k) => eAll.has(k))).map((t) => ({ id: t.id, ...ms(t), notInE2e: excerpts(t, eSpans, eFiles) })),
    logicOnlyE2e: E.flatMap((t) => {
      const ks = new Set([...t.set].filter((k) => uFiles.has(fileOfKey(k)) && !uAll.has(k)));
      const code = excerpts(t, uSpans, uFiles);
      return ks.size || code.length ? [{ id: t.id, ...ms(t), lines: grouped(ks), code }] : [];
    }),
    e2eAddsNothing: E.filter((t) => {
      const rest = union([uFine, without(E, t)]);
      return [...t.fine].every((k) => rest.has(k));
    }).map((t) => ({ id: t.id, ...ms(t) })),
    unitAddsNothing: U.filter((t) => {
      const rest = without(U, t);
      return [...t.fine].every((k) => rest.has(k));
    }).map((t) => ({ id: t.id, ...ms(t) })),
  };
}

// ---- text ------------------------------------------------------------------------------------

const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
const msText = (x?: number) => (x === undefined ? '?' : x >= 1000 ? `${(x / 1000).toFixed(1)}s` : `${x.toFixed(0)}ms`);
const ranges = (ls: number[]) => {
  const out: string[] = [];
  for (let i = 0; i < ls.length; i++) {
    let j = i;
    while (j + 1 < ls.length && ls[j + 1] === ls[j] + 1) j++;
    out.push(i === j ? `${ls[i]}` : `${ls[i]}-${ls[j]}`);
    i = j;
  }
  return out.join(',');
};

export function coverageText(r: CoverageReport, pairs: UnitVsE2e[] = []): string {
  const out: string[] = [];
  const suites = r.suites.map((s) => s.suite);
  out.push(`lines run: ${r.total.run} of ${r.total.code} (${pct(r.total.code ? r.total.run / r.total.code : 1)})`, '');
  out.push(['file'.padEnd(28), 'code', 'run ', ...suites.map((s) => s.padStart(10))].join('  '));
  for (const f of r.files) out.push([f.file.padEnd(28), String(f.code).padStart(4), String(f.run).padStart(4), ...suites.map((s) => String(f.bySuite[s]).padStart(10))].join('  '));
  out.push('');
  for (const s of r.suites) out.push(`${s.suite}: ${s.tests} tests, ${s.lines} lines, ${msText(s.ms)}`);
  for (const p of r.pairs) out.push(`${p.a} and ${p.b}: ${p.both} lines in both; ${pct(p.aInB)} of ${p.a}'s lines run in ${p.b}, ${pct(p.bInA)} of ${p.b}'s in ${p.a}`);
  out.push('', 'tests: lines, run by no other test, by no other test of its suite, share run by each other suite');
  for (const t of [...r.tests].sort((a, b) => a.suite.localeCompare(b.suite) || a.id.localeCompare(b.id)))
    out.push(`  ${t.id.padEnd(64)} ${String(t.lines).padStart(4)} ${String(t.unique).padStart(4)} ${String(t.uniqueInSuite).padStart(4)}  ${Object.entries(t.coveredBy).map(([s, x]) => `${s} ${pct(x)}`).join(', ')}  ${msText(t.ms)}`);
  const unrun = Object.entries(r.unrun);
  out.push('', `lines no test runs: ${unrun.length ? unrun.map(([f, ls]) => `${f}:${ranges(ls)}`).join('; ') : 'none'}`);
  out.push('', 'smallest-cost set of tests that keeps all the code run (V8: every piece of code, else every line; greedy set cover, cost = time):');
  for (const c of r.cuts)
    out.push(`  ${c.keep.length ? `keeping all of ${c.keep.join(', ')}` : 'any test'}: drop ${c.dropped.length} (${msText(c.savedMs)}): ${c.dropped.map((d) => d.id).join(', ') || '-'}`);
  for (const p of pairs) {
    out.push('', `${p.unit} beside ${p.e2e}:`);
    out.push(`  files only ${p.e2e} runs: ${p.e2eOnlyFiles.join(', ') || '-'}`);
    const ex = (xs: Excerpt[]) => xs.map((x) => `${x.file}:${x.line} ${JSON.stringify(x.text.length > 50 ? `${x.text.slice(0, 47)}...` : x.text)}`).join('; ');
    out.push(`  ${p.unit} tests whose every line ${p.e2e} runs too (delete, or keep as the cheap check):`);
    for (const t of p.unitCoveredByE2e) out.push(`    ${t.id} (${msText(t.ms)})${t.notInE2e.length ? `, but within those lines only it runs ${ex(t.notInE2e)}` : ''}`);
    if (!p.unitCoveredByE2e.length) out.push('    -');
    out.push(`  ${p.e2e} tests that reach logic no ${p.unit} test runs (move it into unit tests, then thin the e2e):`);
    for (const t of p.logicOnlyE2e) {
      const ls = Object.entries(t.lines).map(([f, xs]) => `${f}:${ranges(xs)}`).join('; ');
      out.push(`    ${t.id} (${msText(t.ms)}): ${[ls && `lines ${ls}`, t.code.length && `code ${ex(t.code)}`].filter(Boolean).join('; ')}`);
    }
    if (!p.logicOnlyE2e.length) out.push('    -');
    out.push(`  ${p.e2e} tests that each run nothing ${p.unit} and all the other ${p.e2e} tests do not (one at a time: the set cover above drops them together): ${p.e2eAddsNothing.map((t) => `${t.id} (${msText(t.ms)})`).join(', ') || '-'}`);
    out.push(`  ${p.unit} tests that each run nothing all the other ${p.unit} tests do not: ${p.unitAddsNothing.map((t) => `${t.id} (${msText(t.ms)})`).join(', ') || '-'}`);
  }
  return out.join('\n');
}
