// Cause lines of a flaky test, from its coverage: the lines its failing attempts ran that its
// passing attempts ran less. Spectrum-based fault localization, over the attempts of one test
// rather than over many tests. Each line scores Ochiai's
//   ochiai(l) = ef / sqrt(F * (ef + ep))
// over the test's recorded attempts: ef and ep the failing and passing attempts that ran l, F the
// failing ones. A line every attempt ran scores sqrt(F / (F + P)) (P the passing ones), and a line
// run as often by the failing attempts as by the passing ones at most that: a cause line is above
// it. A branch only the failing attempts take (a stale cache, a lost update) scores 1; a failure of
// timing, which runs the same lines either way (a deadline, an element that shows late), has none.
//
// Lines are keyed by their file, block (src/blocks.ts) and text, not their numbers: a key outlives
// an edit that moves its line, and the attempts of many runs on changing code add up. Coverage per
// test only (a test's own attempts): a unit's coverage as a whole mixes other tests' lines in, and a
// retry runs fewer of them than the first attempt did. Nor the lines of the other test files the
// attempt's process loaded as test files (it ran one of their test declarations): they run at
// import, so a first attempt that shares its process with them runs them and a retry, alone, does
// not. A unit that is code as well (Rust's src/lib.rs, which a test of another crate runs) stays.
//
// The attempts compared are those on code that both passed and failed (the attempt's sources
// digest, src/resultdb.ts), as flakiness is: code a test only failed on is a break (its failures
// would make the break's lines causes), code it only passed on a fix (whose new lines its passing
// attempts ran, and the failing ones could not).
//
// Where the coverage tells the pieces of a line apart and says of each whether it ran (bisect's
// points: each branch of an `if c then a else b`), a line of two pieces or more is keyed by its
// pieces as well, each that ran: a piece the failing attempts ran and the passing ones did not is
// a cause the line as a whole cannot be. Pieces that ran, not those that did not: a failing attempt
// that stops short skips pieces, and would make them look like causes.
//
// Every failing attempt runs where it fails (a throw, a raise, a panic), so the line it fails at
// scores as high as the branch that led there: Ochiai cannot tell the cause from the symptom. The
// failure's stack can: it names where the attempt failed and the calls on the way there, not the
// code that ran to its end before (the branch that took the wrong value). Of the lines of one score,
// those the stack names come last; the score itself stays as it is.

import { createHash } from 'node:crypto';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { isBlockFile, ownerOf, titledBlocks } from './blocks.ts';
import type { Piece } from './coverage.ts';
import { decodeMappings, mapBeside, mapOfText } from './sourcemap.ts';

/** a line of a file, as cause lines key it */
export interface LineKey {
  file: string;
  /** the innermost block that holds it (src/blocks.ts), '' in a file that has none */
  block: string;
  /** its text, trimmed */
  text: string;
  /** a piece of the line, from this offset in text to the next piece's: the attempt ran it (Coverage.pieces) */
  at?: number;
}

export const keyId = (k: LineKey) =>
  createHash('sha256')
    .update(`${k.file}\0${k.block}\0${k.text}${k.at !== undefined ? `\0${k.at}` : ''}`)
    .digest('hex')
    .slice(0, 16);

/** a line key's text, a piece marked where it begins */
export const keyText = (k: LineKey) => (k.at === undefined ? k.text : `${k.text.slice(0, k.at)}▸${k.text.slice(k.at)}`);

/**
 * an attempt's lines run, by file (relative to the root), as line keys; text: a file's text as the
 * attempt ran it; pieces: where the pieces of its lines begin and whether they ran (Coverage.pieces);
 * others: the other test files of its batch, left out when it ran one of their test declarations
 * (its process loaded them as test files, and their lines ran at import)
 */
export function lineKeysOf(lines: Map<string, Set<number>>, text: (file: string) => string | undefined, pieces?: Map<string, Piece[]>, others: string[] = []): LineKey[] {
  const out = new Map<string, LineKey>();
  for (const [file, ls] of lines) {
    const t = text(file);
    if (t === undefined || (others.includes(file) && loadedAsTests(t, file, ls))) continue;
    const rows = t.split('\n');
    const owner = isBlockFile(file) ? ownerOf(t, file) : () => undefined;
    const onLine = piecesByLine(rows, pieces?.get(file));
    for (const l of ls) {
      const s = rows[l - 1]?.trim();
      // a closing bracket says nothing a line before it did not
      if (!s || /^[)\]}]+[;,]?$/.test(s)) continue;
      const k = { file, block: owner(l) ?? '', text: s };
      out.set(keyId(k), k);
      const row = rows[l - 1];
      const lead = row.length - row.trimStart().length;
      // a piece's text: to the next one's start on the line, or its end; one with no word in it is no piece
      const on = (onLine.get(l) ?? []).map(([at, ran], i, xs) => ({ at, ran, text: row.slice(at, xs[i + 1]?.[0] ?? row.length) })).filter((p) => /[\w'"`]/.test(p.text));
      if (on.length < 2) continue;
      for (const p of on)
        if (p.ran) {
          const pk = { ...k, at: Math.min(Math.max(p.at - lead, 0), s.length) };
          out.set(keyId(pk), pk);
        }
    }
  }
  return [...out.values()];
}

/**
 * whether the lines run in a test file hold one of its test declarations (a test, a describe, a test
 * class: a titled block, src/blocks.ts) or one of its top-level imports (IMPORT), so the process
 * loaded it as a test file; not when it ran only code in it (a test of another crate runs src/lib.rs,
 * not its tests). A file whose declarations cannot be told (no blocks, no titles) counts as loaded.
 */
function loadedAsTests(text: string, file: string, ls: Set<number>): boolean {
  if (!isBlockFile(file)) return true;
  const titled = titledBlocks(text, file);
  if (!titled.size) return true;
  const owner = ownerOf(text, file);
  const rows = text.split('\n');
  for (const l of ls) if (titled.has(owner(l) ?? '') || IMPORT.test(rows[l - 1] ?? '')) return true;
  return false;
}

/**
 * a line that runs only when its file is loaded: a top-level import (Python, JS). pytest_proctor gives
 * every test the lines that ran on import but the def lines, so of a file of test functions only its
 * imports are left
 */
const IMPORT = /^(?:import\s|from\s+[\w.]+\s+import\s)/;

/** a place a failure's text names: a file (relative to the root), a line (from 1), a column (from 1) when it says one */
export interface Frame {
  file: string;
  line: number;
  column?: number;
}

/**
 * The places a failure's text (its message and stack) names in the project's files: `File "x", line
 * N` (Python, OCaml), `x:N` and `x:N:C` (V8, pytest, Go, Rust, MoonBit), as paths or file:// URLs.
 * resolve makes a path relative to the root (undefined: not a file of the project). Not the test's
 * own location, which a reporter adds to every case (`location:`).
 *
 * A path may hold spaces where the frame's form bounds it: V8's `at f (PATH:N:C)` and `at PATH:N:C`,
 * Go's panic frames (a tab, PATH:N), pytest's `PATH:N: ` at the start of a line, Rust's `panicked at
 * PATH:N:C`; elsewhere, words before a path are tried as part of it, the longest a file of the
 * project. Windows paths (`C:\x\y.js:3:9`, backslashes) are paths too. With read (a file's text) and
 * root (the project's directory), a place in generated code (a build, a bundle, run without
 * --enable-source-maps) is moved onto its source through the file's source map, where it has one.
 */
export function stackFrames(text: string, resolve: (path: string) => string | undefined, o: { read?: (file: string) => string | undefined; root?: string } = {}): Frame[] {
  const out = new Map<string, Frame>();
  const maps = new Map<string, ((line: number, column: number) => Frame | undefined) | undefined>();
  const mapped = (f: Frame): Frame => {
    if (!o.read || !o.root || f.column === undefined) return f;
    if (!maps.has(f.file)) maps.set(f.file, originOf(f.file, o.read, o.root, resolve));
    return maps.get(f.file)?.(f.line, f.column) ?? f;
  };
  const add = (path: string, line: string, column?: string) => {
    const file = resolve(path.replace(/\\/g, '/'));
    if (file === undefined) return false;
    const f = mapped({ file, line: Number(line), ...(column !== undefined ? { column: Number(column) } : {}) });
    out.set(`${f.file}:${f.line}:${f.column ?? ''}`, f);
    return true;
  };
  for (const row of text.split('\n')) {
    if (/^\s*location:/.test(row)) continue;
    // the forms that bound a path (it may hold spaces), and the parts of the row they took
    const taken: [number, number][] = [];
    const bound = (re: RegExp) => {
      const m = re.exec(row);
      if (m && add(m[1], m[2], m[3])) taken.push([m.index, m.index + m[0].length]);
    };
    for (const m of row.matchAll(/File "([^"]+)", line (\d+)/g)) if (add(m[1], m[2])) taken.push([m.index, m.index + m[0].length]);
    bound(/\bat (?:.*?) \((.+):(\d+):(\d+)\)\s*$/);
    if (!/\)\s*$/.test(row)) bound(/^\s*at (?:async )?(.+?):(\d+):(\d+)\s*$/);
    bound(/^\t(.+\.go):(\d+)(?: \+0x[0-9a-f]+)?\s*$/);
    bound(/^(.+?\.py):(\d+): /);
    bound(/panicked at (?:'.*', )?(.+?):(\d+):(\d+)/);
    for (const m of row.matchAll(/((?:file:\/\/)?(?:[A-Za-z]:[\\/])?[\w./\\@+%~-]*\.[A-Za-z]\w{0,5}):(\d+)(?::(\d+))?/g)) {
      const at = m.index;
      if (taken.some(([a, b]) => at < b && a < at + m[0].length)) continue;
      // words just before it, as part of its path (a directory with spaces): the longest that is a file of the project
      const before = row.slice(0, at);
      let done = false;
      if (before.endsWith(' ') && !/^(?:file:|[A-Za-z]:)/.test(m[1])) {
        const parts = before.split(' ');
        for (let k = Math.max(0, parts.length - 7); k < parts.length - 1 && !done; k++) {
          const lead = parts.slice(k).join(' ').replace(/^.*[(['"]/, '');
          if (lead.trim() && !/^\s/.test(lead)) done = add(`${lead}${m[1]}`, m[2], m[3]);
        }
      }
      if (!done) add(m[1], m[2], m[3]);
    }
  }
  return [...out.values()];
}

/**
 * A generated file's places back on their sources: by the source map it names at its end (inline,
 * or a file beside it), else by <file>.map beside it (a hidden map); its sources relative to the
 * map's place; undefined where it has none.
 */
function originOf(file: string, read: (file: string) => string | undefined, root: string, resolve: (path: string) => string | undefined): ((line: number, column: number) => Frame | undefined) | undefined {
  const t = read(file);
  const m = t === undefined ? undefined : (mapOfText(t, join(root, file)) ?? mapBeside(join(root, file), t));
  if (!m) return undefined;
  const sections = m.data.sections ?? [{ offset: { line: 0, column: 0 }, map: m.data }];
  const at = m.at ?? join(root, file);
  const decoded = sections.map((s) => ({ ...s, lines: decodeMappings(s.map.mappings ?? '') }));
  return (line, column) => {
    const l = line - 1;
    const c = column - 1;
    // the last section that starts at or before the place
    const s = decoded.filter((x) => x.offset.line < l || (x.offset.line === l && x.offset.column <= c)).at(-1);
    if (!s) return undefined;
    const sl = l - s.offset.line;
    const sc = sl === 0 ? c - s.offset.column : c;
    const segs = s.lines[sl] ?? [];
    let seg: [number, number, number, number] | undefined;
    for (const x of segs) if (x[0] <= sc) seg = x;
    if (!seg) return undefined;
    const src = s.map.sources?.[seg[1]];
    if (src == null) return undefined;
    const path = src.startsWith('file:') ? src : resolvePath(dirname(at), s.map.sourceRoot ?? '', src);
    const f = resolve(path);
    return f === undefined ? undefined : { file: f, line: seg[2] + 1, column: seg[3] + 1 };
  };
}

/**
 * Of an attempt's line keys (lineKeysOf's), those its failure's stack names: a frame's line, and of
 * that line's pieces the one its column is in (all of them when it gives no column).
 */
export function stackKeys(keys: LineKey[], frames: Frame[], text: (file: string) => string | undefined): string[] {
  const out = new Set<string>();
  const owners = new Map<string, (line: number) => string | undefined>();
  for (const fr of frames) {
    const t = text(fr.file);
    if (t === undefined) continue;
    const row = t.split('\n')[fr.line - 1];
    if (row === undefined) continue;
    if (!owners.has(fr.file)) owners.set(fr.file, isBlockFile(fr.file) ? ownerOf(t, fr.file) : () => undefined);
    const block = owners.get(fr.file)!(fr.line) ?? '';
    const s = row.trim();
    const mine = keys.filter((k) => k.file === fr.file && k.block === block && k.text === s);
    const pieces = mine.filter((k) => k.at !== undefined);
    // the column in the trimmed text: the last piece that starts at or before it
    const at = fr.column === undefined ? undefined : fr.column - 1 - (row.length - row.trimStart().length);
    const inIt = at === undefined ? pieces : pieces.filter((k) => k.at! <= at).sort((a, b) => b.at! - a.at!).slice(0, 1);
    for (const k of [...mine.filter((k) => k.at === undefined), ...inIt]) out.add(keyId(k));
  }
  return [...out];
}

/** pieces by line (from 1), their starts as offsets in the line */
function piecesByLine(rows: string[], ps: Piece[] | undefined): Map<number, Piece[]> {
  const out = new Map<number, Piece[]>();
  if (!ps?.length) return out;
  let l = 0;
  let start = 0;
  for (const [at, ran] of ps) {
    while (l < rows.length - 1 && at >= start + rows[l].length + 1) start += rows[l++].length + 1;
    out.set(l + 1, [...(out.get(l + 1) ?? []), [at - start, ran]]);
  }
  return out;
}

export interface Spectrum {
  ok: boolean;
  /** keyIds of the lines it ran */
  keys: string[];
  /** a failing attempt's: the keyIds of those its failure's stack names (stackKeys) */
  stack?: string[] | null;
  /** the code it ran on (its sources digest), when known: attempts are compared on code that both passed and failed */
  code?: string | null;
}

export interface CauseLine extends LineKey {
  ef: number;
  ep: number;
  score: number;
  /** the failing attempts whose failure's stack names it (where they failed, or a call on the way) */
  stack: number;
}

export interface Causes {
  /** the attempts compared: on code that both passed and failed */
  failing: number;
  passing: number;
  /** the attempts left out: on code that only passed, or only failed */
  apart: number;
  /** what a line every attempt ran scores */
  floor: number;
  /** above the floor, highest first */
  lines: CauseLine[];
}

/** a test's cause lines from its attempts' spectra (keys: a keyId's line), at most n */
export function causesOf(all: Spectrum[], keys: Map<string, LineKey>, n = 5): Causes {
  // on code that both passed and failed
  const outcomes = new Map<string, Set<boolean>>();
  for (const s of all) outcomes.set(s.code ?? '', (outcomes.get(s.code ?? '') ?? new Set()).add(s.ok));
  const spectra = all.filter((s) => outcomes.get(s.code ?? '')!.size === 2);
  const F = spectra.filter((s) => !s.ok).length;
  const P = spectra.length - F;
  const floor = F + P ? Math.sqrt(F / (F + P)) : 0;
  const ef = new Map<string, number>();
  const ep = new Map<string, number>();
  const st = new Map<string, number>();
  for (const s of spectra) for (const k of new Set(s.keys)) (s.ok ? ep : ef).set(k, ((s.ok ? ep : ef).get(k) ?? 0) + 1);
  for (const s of spectra) if (!s.ok) for (const k of new Set(s.stack ?? [])) st.set(k, (st.get(k) ?? 0) + 1);
  const lines: CauseLine[] = [];
  if (F && P)
    for (const [k, f] of ef) {
      const p = ep.get(k) ?? 0;
      const score = f / Math.sqrt(F * (f + p));
      const key = keys.get(k);
      if (!key || score <= floor + 1e-9) continue;
      // a piece that ran whenever its line did says nothing its line does not
      if (key.at !== undefined) {
        const line = keyId({ file: key.file, block: key.block, text: key.text });
        if ((ef.get(line) ?? 0) === f && (ep.get(line) ?? 0) === p) continue;
      }
      lines.push({ ...key, ef: f, ep: p, score, stack: Math.min(st.get(k) ?? 0, f) });
    }
  lines.sort((a, b) => byRank(a, b) || b.ef - a.ef || a.file.localeCompare(b.file));
  return { failing: F, passing: P, apart: all.length - spectra.length, floor, lines: lines.slice(0, n) };
}

/**
 * The order of cause lines: by score, and of one score the symptom (the lines where the failing
 * attempts' stacks say they failed, by the share of them) after what led there. 0: they share a rank.
 */
export function byRank(a: CauseLine, b: CauseLine): number {
  if (Math.abs(b.score - a.score) > 1e-9) return b.score - a.score;
  const d = a.stack / a.ef - b.stack / b.ef;
  return Math.abs(d) > 1e-9 ? d : 0;
}

/** where a cause line is in a file's text now (from 1): the first line of its block with its text */
export function lineNow(k: LineKey, text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const owner = isBlockFile(k.file) ? ownerOf(text, k.file) : () => undefined;
  const rows = text.split('\n');
  for (let i = 0; i < rows.length; i++) if (rows[i].trim() === k.text && (owner(i + 1) ?? '') === k.block) return i + 1;
  return undefined;
}

export function causesText(testId: string, c: Causes, where: (k: LineKey) => string): string {
  const head = `${testId}: ${c.failing} failing, ${c.passing} passing attempts with coverage${c.apart ? ` (and ${c.apart} on code it did not both pass and fail on)` : ''}`;
  if (!c.failing || !c.passing) return `${head}: needs both`;
  if (!c.lines.length) return `${head}: no line the failing ones ran more (a matter of timing, or of state the coverage does not see)`;
  return [head, ...c.lines.map((l) => `  ${l.score.toFixed(2)} ${where(l)}  ${keyText(l)}  (failing ${l.ef}/${c.failing}, passing ${l.ep}/${c.passing}${l.stack ? `; where ${l.stack} of the failing failed, by their stack` : ''})`)].join('\n');
}
