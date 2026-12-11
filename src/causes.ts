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
// retry runs fewer of them than the first attempt did.

import { createHash } from 'node:crypto';
import { isBlockFile, ownerOf } from './blocks.ts';

/** a line of a file, as cause lines key it */
export interface LineKey {
  file: string;
  /** the innermost block that holds it (src/blocks.ts), '' in a file that has none */
  block: string;
  /** its text, trimmed */
  text: string;
}

export const keyId = (k: LineKey) => createHash('sha256').update(`${k.file}\0${k.block}\0${k.text}`).digest('hex').slice(0, 16);

/** an attempt's lines run, by file (relative to the root), as line keys; text: a file's text as the attempt ran it */
export function lineKeysOf(lines: Map<string, Set<number>>, text: (file: string) => string | undefined): LineKey[] {
  const out = new Map<string, LineKey>();
  for (const [file, ls] of lines) {
    const t = text(file);
    if (t === undefined) continue;
    const rows = t.split('\n');
    const owner = isBlockFile(file) ? ownerOf(t, file) : () => undefined;
    for (const l of ls) {
      const s = rows[l - 1]?.trim();
      // a closing bracket says nothing a line before it did not
      if (!s || /^[)\]}]+[;,]?$/.test(s)) continue;
      const k = { file, block: owner(l) ?? '', text: s };
      out.set(keyId(k), k);
    }
  }
  return [...out.values()];
}

export interface Spectrum {
  ok: boolean;
  /** keyIds of the lines it ran */
  keys: string[];
}

export interface CauseLine extends LineKey {
  ef: number;
  ep: number;
  score: number;
}

export interface Causes {
  failing: number;
  passing: number;
  /** what a line every attempt ran scores */
  floor: number;
  /** above the floor, highest first */
  lines: CauseLine[];
}

/** a test's cause lines from its attempts' spectra (keys: a keyId's line), at most n */
export function causesOf(spectra: Spectrum[], keys: Map<string, LineKey>, n = 5): Causes {
  const F = spectra.filter((s) => !s.ok).length;
  const P = spectra.length - F;
  const floor = F + P ? Math.sqrt(F / (F + P)) : 0;
  const ef = new Map<string, number>();
  const ep = new Map<string, number>();
  for (const s of spectra) for (const k of new Set(s.keys)) (s.ok ? ep : ef).set(k, ((s.ok ? ep : ef).get(k) ?? 0) + 1);
  const lines: CauseLine[] = [];
  if (F && P)
    for (const [k, f] of ef) {
      const p = ep.get(k) ?? 0;
      const score = f / Math.sqrt(F * (f + p));
      const key = keys.get(k);
      if (key && score > floor + 1e-9) lines.push({ ...key, ef: f, ep: p, score });
    }
  lines.sort((a, b) => b.score - a.score || b.ef - a.ef || a.file.localeCompare(b.file));
  return { failing: F, passing: P, floor, lines: lines.slice(0, n) };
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
  const head = `${testId}: ${c.failing} failing, ${c.passing} passing attempts with coverage`;
  if (!c.failing || !c.passing) return `${head}: needs both`;
  if (!c.lines.length) return `${head}: no line the failing ones ran more (a matter of timing, or of state the coverage does not see)`;
  return [head, ...c.lines.map((l) => `  ${l.score.toFixed(2)} ${where(l)}  ${l.text}  (failing ${l.ef}/${c.failing}, passing ${l.ep}/${c.passing})`)].join('\n');
}
