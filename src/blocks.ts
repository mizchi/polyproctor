// The blocks of a JS/TS source file, for a sources digest by line (src/sources.ts): the code a test
// can reach in a file, not the whole file.
//
// A block is a statement at the top of the file: a line of code that starts at column 0 begins one
// (not a comment, not a closing bracket or a continuation such as `.then(`), and it runs to the next.
// Decorators (`@x` lines) go with the block after them. A block's id is its first line up to the
// first of ( = { : < ; (`export function total`, `class Cart extends Base`, `test`), with #2, #3 for
// the second and third block of the same id. Its text is its lines without comments, blank lines and
// the space around them: a comment or a re-indent changes no block.
//
// A test ran a block when its coverage ran one of its lines (src/coverage.ts: a function's lines run
// when it is called). A block with no code coverage can count (imports, re-exports, types, brackets
// only) is in every test's digest of the file: what a module loads, or declares, nothing says who uses.
//
// Blocks, not lines: a flaky test takes another branch from run to run, and its covered lines with
// it; the blocks it enters stay the same unless it calls another function on some runs only.

import { createHash } from 'node:crypto';
import { codeLines } from './coverage.ts';

/** files whose blocks are read (JS and TS); other files count whole */
export const BLOCK_FILES = /\.(?:[cm]?[jt]sx?)$/;

export interface Block {
  /** its first line up to ( = { : < ; and #n for the n-th block of that id */
  id: string;
  /** its lines, from 1, [from, to] */
  from: number;
  to: number;
  /** its lines without comments and blank lines, trimmed */
  text: string;
  /** whether coverage counts any of its lines as code (src/coverage.ts, codeLines) */
  code: boolean;
}

const CLOSES = /^[}\])]/;
const GOES_ON = /^(?:\.|\?\.|\?|:|,|\+|-|\*|\/(?![/*])|&&|\|\||\?\?|=>)/;

/** each line without comments (block comments across lines too), trimmed; and whether it begins at column 0 */
function strip(src: string): { text: string; top: boolean }[] {
  const out: { text: string; top: boolean }[] = [];
  let inBlock = false;
  for (const line of src.split('\n')) {
    let rest = line;
    let code = '';
    let top = !inBlock && /^\S/.test(line);
    while (rest.length) {
      if (inBlock) {
        const close = rest.indexOf('*/');
        if (close < 0) {
          rest = '';
          break;
        }
        inBlock = false;
        rest = rest.slice(close + 2);
        continue;
      }
      // a line comment: all of what is left (a line that starts with one is a comment, quotes or not)
      if (rest.trimStart().startsWith('//')) {
        rest = '';
        break;
      }
      const open = rest.indexOf('/*');
      // a // comment after code ends the line's code, when no quote follows it (as src/coverage.ts reads it)
      const line = rest.search(/\/\/[^'"`]*$/);
      if (line >= 0 && (open < 0 || line < open)) {
        code += rest.slice(0, line);
        rest = '';
        break;
      }
      if (open < 0 || /['"`]/.test(rest.slice(0, open))) {
        code += rest;
        rest = '';
        break;
      }
      code += rest.slice(0, open);
      inBlock = true;
      rest = rest.slice(open + 2);
    }
    const text = code.trim();
    // a line that starts in a comment begins no block, even when its code after the comment does
    if (top && /^\s*\/[*/]/.test(line)) top = false;
    out.push({ text, top });
  }
  return out;
}

/** the blocks of a JS/TS source (see the top of this file) */
export function blocksOf(src: string): Block[] {
  const lines = strip(src);
  const code = codeLines(src);
  const raw: { from: number; to: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const { text, top } = lines[i];
    if (!text) continue;
    const starts = top && !CLOSES.test(text) && !GOES_ON.test(text);
    if (starts || !raw.length) raw.push({ from: i + 1, to: i + 1 });
    else raw[raw.length - 1].to = i + 1;
  }
  // a block of decorators only goes with the block after it
  for (let k = raw.length - 2; k >= 0; k--) {
    const texts = lines.slice(raw[k].from - 1, raw[k].to).map((l) => l.text).filter(Boolean);
    if (texts.every((t) => t.startsWith('@'))) {
      raw[k + 1].from = raw[k].from;
      raw.splice(k, 1);
    }
  }
  const seen = new Map<string, number>();
  return raw.map(({ from, to }) => {
    const texts = lines.slice(from - 1, to).map((l) => l.text).filter(Boolean);
    const head = texts.find((t) => !t.startsWith('@')) ?? texts[0];
    const base = head.split(/[(={:<;]/)[0].replace(/\s+/g, ' ').trim() || head.slice(0, 1);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    let hasCode = false;
    for (let l = from; l <= to && !hasCode; l++) hasCode = code.has(l);
    return { id: n > 1 ? `${base}#${n}` : base, from, to, text: texts.join('\n'), code: hasCode };
  });
}

/** the ids of the blocks a test ran, by the lines its coverage ran (from 1) */
export function ranBlocks(src: string, ran: Iterable<number>): string[] {
  const bs = blocksOf(src);
  const out = new Set<string>();
  for (const l of ran) {
    const b = bs.find((x) => x.from <= l && l <= x.to);
    if (b) out.add(b.id);
  }
  return bs.filter((b) => out.has(b.id)).map((b) => b.id);
}

/**
 * The digest of what a test can reach in a file: the blocks it ran (ids, from its coverage) and
 * those no coverage can say anything of; every block without ran (a file whose coverage is not
 * known: its code without comments).
 */
export function codeDigest(src: string, ran?: Iterable<string>): string {
  const has = ran ? new Set(ran) : undefined;
  const parts = blocksOf(src)
    .filter((b) => !has || !b.code || has.has(b.id))
    .map((b) => `${b.id}\n${b.text}`);
  return createHash('sha256').update(parts.join('\n\u0000\n')).digest('hex').slice(0, 16);
}
