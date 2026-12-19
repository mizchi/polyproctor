// The documents against what is there: their relative links reach files, the flags they give ppr
// are ppr's, and every flag ppr takes is in docs/commands.md. A document that names what is not
// there sends its reader the wrong way.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const docs = [
  'README.md',
  'README.ja.md',
  'AGENTS.md',
  ...readdirSync(join(root, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`),
  ...readdirSync(join(root, 'examples'), { recursive: true, encoding: 'utf8' })
    .filter((f) => /(^|\/)README(\.ja)?\.md$/.test(f) && !f.includes('node_modules'))
    .map((f) => `examples/${f}`),
];
const text = (f: string) => readFileSync(join(root, f), 'utf8');
const lineOf = (s: string, i: number) => s.slice(0, i).split('\n').length;

/** the flags src/cli.ts parses (its parseArgs options) */
function pprFlags(): Set<string> {
  const cli = text('src/cli.ts');
  const from = cli.indexOf('function parseFlags()');
  const block = cli.slice(from, cli.indexOf('\n}\n', from));
  return new Set([...block.matchAll(/^\s+'?([a-z][a-z-]*)'?: \{ type:/gm)].map((m) => m[1]));
}

test('docs: every relative link reaches a file', () => {
  const broken: string[] = [];
  let n = 0;
  for (const f of docs) {
    const s = text(f);
    for (const m of s.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const target = m[1];
      if (/^[a-z]+:/.test(target) || target.startsWith('#')) continue;
      n++;
      const path = join(root, dirname(f), decodeURIComponent(target.split('#')[0]));
      if (!existsSync(path)) broken.push(`${f}:${lineOf(s, m.index)} ${target}`);
    }
  }
  assert.ok(n > 100, `the links were read (${n})`);
  assert.deepEqual(broken, []);
});

test('docs: the flags given to ppr are ppr\'s', () => {
  const flags = pprFlags();
  assert.ok(flags.has('bail') && flags.has('config'), 'the flags were read');
  const unknown: string[] = [];
  let n = 0;
  for (const f of docs) {
    const s = text(f);
    // ppr, node src/cli.ts, node bin/ppr.mjs: the words after it up to `--` (the command it runs), a
    // shell separator, or prose (a word not in ASCII)
    for (const m of s.matchAll(/(?:(?<![\w/.{-])ppr|src\/cli\.ts|bin\/ppr\.mjs)((?:[ \t]+[^\s`|;&#)]+)*)/g)) {
      for (const word of m[1].trim().split(/\s+/)) {
        if (word === '--' || /[^\x20-\x7e]/.test(word)) break;
        if (!word.startsWith('--')) continue;
        n++;
        const name = word.slice(2).split('=')[0];
        if (!flags.has(name)) unknown.push(`${f}:${lineOf(s, m.index)} ${word}`);
      }
    }
  }
  assert.ok(n > 50, `the flags were read (${n})`);
  assert.deepEqual(unknown, []);
});

test('docs: every flag ppr takes is in docs/commands.md', () => {
  const commands = text('docs/commands.md');
  const missing = [...pprFlags()].filter((f) => !new RegExp(`--${f}(?![\\w-])`).test(commands));
  assert.deepEqual(missing, [], `not in ${relative(root, join(root, 'docs/commands.md'))}`);
});
