// The package as npm installs it: package.json's "files" under node_modules/polyproctor, its dist/
// built by its own scripts/build.mjs (as npm pack's prepack does), and its sources' times after their
// dist/ files' (as npm unpacks them). Node strips no TS types under node_modules, so what runs there
// is dist/ and the .mjs/.cjs files, and a path is a path (a space in it), not a URL's.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempDir } from './tmp.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkgJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string; files: string[] };

/** the package installed in DIR/node_modules/polyproctor, its dependencies linked beside it */
function installed(dir: string): string {
  const nm = join(dir, 'node_modules');
  const pkg = join(nm, 'polyproctor');
  for (const f of [...pkgJson.files.filter((x) => x !== 'dist'), 'package.json', 'LICENSE']) {
    mkdirSync(dirname(join(pkg, f)), { recursive: true });
    cpSync(join(root, f), join(pkg, f), { recursive: true });
  }
  for (const d of readdirSync(join(root, 'node_modules'))) if (/^@?oxc-/.test(d)) symlinkSync(join(root, 'node_modules', d), join(nm, d));
  const b = spawnSync(process.execPath, [join(pkg, 'scripts', 'build.mjs')], { encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
  assert.match(b.stderr, /^built [1-9]\d* files/);
  const later = new Date(Date.now() + 60_000);
  for (const f of readdirSync(join(pkg, 'src'))) utimesSync(join(pkg, 'src', f), later, later);
  return pkg;
}

const pprOf = (pkg: string, cwd: string) => (...args: string[]) => spawnSync(process.execPath, [join(pkg, 'bin', 'ppr.mjs'), ...args], { cwd, encoding: 'utf8' });

test('the package as npm installs it, in a path with a space: help and version with no config, a run with per-test coverage, --affected; dist/ as it was built', () => {
  const dir = join(tempDir('proctor-pkg-'), 'with space');
  mkdirSync(dir);
  const pkg = installed(dir);
  const ppr = pprOf(pkg, dir);
  const v = ppr('--version');
  assert.equal(v.status, 0, v.stderr);
  assert.equal(v.stdout, `${pkgJson.version}\n`);
  assert.equal(ppr('-v').stdout, v.stdout);
  for (const h of ['--help', '-h', 'help']) {
    const r = ppr(h);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^proctor \(polyproctor\): a polyglot test orchestrator/);
    assert.match(r.stdout, /^ {2}ppr run /m);
    assert.match(r.stdout, /^--budget D: /m);
    assert.doesNotMatch(r.stdout, /node src\/cli\.ts/);
    assert.match(r.stdout.trim().split('\n').at(-1)!, new RegExp(`^ppr ${pkgJson.version.replaceAll('.', '\\.')}: README\\.md beside it`));
  }
  assert.match(ppr('--bogus').stderr, /^ {2}fix: `ppr --help` lists them/m);
  const stamps = statSync(join(pkg, 'dist', '.sources.json')).mtimeMs;
  writeFileSync(
    join(dir, 'proctor.config.json'),
    JSON.stringify({
      cores: 2,
      services: [],
      suites: [
        {
          name: 'u',
          adapter: 'command',
          cwd: '.',
          defaultWorkers: 2,
          maxWorkers: 2,
          command: { run: ['node', '{ppr}/src/node-each.mjs', '--concurrency={workers}', '--coverage={out}/coverage', '--grep={grep}', '--', '{units}'], discover: { glob: 'test/*.test.mjs' }, format: 'tap' },
          coverage: { format: 'v8', path: 'coverage', include: ['src/**'], role: 'unit' },
        },
      ],
    }),
  );
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'test'));
  writeFileSync(join(dir, 'src', 'a.mjs'), 'export const add = (a, b) => a + b;\n');
  writeFileSync(join(dir, 'src', 'm.mjs'), 'export const mul = (a, b) => a * b;\n');
  writeFileSync(join(dir, 'test', 'a.test.mjs'), "import { test } from 'node:test';\nimport { add } from '../src/a.mjs';\ntest('add', () => { if (add(1, 1) !== 2) throw new Error('add'); });\n");
  writeFileSync(join(dir, 'test', 'm.test.mjs'), "import { test } from 'node:test';\nimport { mul } from '../src/m.mjs';\ntest('mul', () => { if (mul(2, 3) !== 6) throw new Error('mul'); });\n");
  writeFileSync(join(dir, '.gitignore'), 'node_modules/\n.proctor/\n');
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '.');
  git('add', '-A');
  git('commit', '-qm', 'init');
  const first = ppr('run');
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /^verdicts: 2 passed, 0 failed/m);
  writeFileSync(join(dir, 'src', 'm.mjs'), 'export const mul = (a, b) => a * b + 1;\n');
  const a = ppr('run', '--affected');
  assert.equal(a.status, 1, a.stdout + a.stderr);
  assert.match(a.stdout + a.stderr, /^affected: 1 of 2 units/m);
  assert.match(a.stdout, /^verdicts: 0 passed, 1 failed/m);
  assert.match(a.stdout, /m\.test\.mjs/);
  // nothing built again: dist/ was built from these sources, whatever their times
  assert.equal(statSync(join(pkg, 'dist', '.sources.json')).mtimeMs, stamps);
  // and nothing written where a URL's pathname of it points (the compile cache once went there)
  assert.ok(!existsSync(join(dirname(dir), 'with%20space')));
});

const chmodTree = (d: string, dirMode: number, fileMode: number) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) chmodTree(join(d, e.name), dirMode, fileMode);
    else if (e.isFile()) chmodSync(join(d, e.name), fileMode);
  }
  chmodSync(d, dirMode);
};

test('the package where it cannot be written: it runs as built, without the compile cache; a build it needs says why it cannot (exit 2)', { skip: process.getuid?.() === 0 && 'root writes anywhere' }, () => {
  const dir = tempDir('proctor-pkg-ro-');
  const pkg = installed(dir);
  const ppr = pprOf(pkg, dir);
  chmodTree(pkg, 0o555, 0o444);
  try {
    const v = ppr('--version');
    assert.equal(v.status, 0, v.stderr);
    assert.equal(v.stdout, `${pkgJson.version}\n`);
    assert.ok(!existsSync(join(pkg, '.proctor')));
    // a source not what dist/ was built from (a hand edit in the install)
    chmodSync(join(pkg, 'src'), 0o755);
    chmodSync(join(pkg, 'src', 'results.ts'), 0o644);
    appendFileSync(join(pkg, 'src', 'results.ts'), '// edited\n');
    chmodSync(join(pkg, 'src', 'results.ts'), 0o444);
    chmodSync(join(pkg, 'src'), 0o555);
    const r = ppr('--version');
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /^error: dist\/ was not built from this src\/ \(results\.ts\), and .* cannot be written \(EACCES\)$/m);
    assert.match(r.stderr, /^ {2}fix: run `node .*build\.mjs` as a user who can write there, or install the package from npm \(its dist\/ is built\)$/m);
  } finally {
    chmodTree(pkg, 0o755, 0o644);
  }
});
