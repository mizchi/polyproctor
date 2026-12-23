// A local cache of file-order hints only. An unreadable input or a changing tree
// costs a fresh select-tests. Neither a cached hint nor a miss can omit a test.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');

/** Only local snapshots and declarative settings. Bound the work on a miss. */
function fingerprint(cwd: string, ref: string): string | undefined {
  try {
    if (!existsSync(join(cwd, '.git')) || process.env.GIT_DIR || process.env.GIT_WORK_TREE) return;
    if (['ts', 'mts', 'js', 'mjs'].some((ext) => existsSync(join(cwd, 'mutator.config.' + ext)))) return;
    const config = readFileSync(join(cwd, 'mutator.config.json'), 'utf8');
    const settings = JSON.parse(config);
    if (settings.sharedCache || settings.plugins || settings.snapshotPath) return;
    const bin = realpathSync(join(cwd, 'node_modules/.bin/mutator'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
    const base = git('merge-base', ref, 'HEAD').trim();
    // -t keeps the distinction between a new untracked file and the same file staged.
    const listing = git('ls-files', '-tz', '--cached', '--others', '--exclude-standard');
    const files = new Set(listing.split('\0').filter(Boolean).map((line) => line.slice(2)));
    const digest = createHash('sha256').update(JSON.stringify([1, process.version, cwd, ref, base, config, bin, listing]));
    let remaining = 32 * 1024 * 1024;
    const add = (file: string, path = resolve(cwd, file)) => {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      digest.update(JSON.stringify([file, stat?.size ?? null]));
      if (!stat) return;
      if (!stat.isFile() || (remaining -= stat.size) < 0) throw new Error('uncacheable input');
      const data = readFileSync(path);
      digest.update(data);
      return data;
    };
    add('mutator', bin);
    add('node_modules/@mizchi/mutator/package.json');
    const scopes = join(cwd, '.mutator/scopes');
    const snapshots = existsSync(scopes) ? readdirSync(scopes).filter((f) => f.endsWith('.json')).map((f) => '.mutator/scopes/' + f) : [];
    if (existsSync(join(cwd, '.mutator/snapshot.json'))) snapshots.push('.mutator/snapshot.json');
    if (!snapshots.length) return;
    for (const file of snapshots.sort()) {
      const snapshot = JSON.parse(add(file)!.toString());
      if (snapshot.envFiles !== undefined && !Array.isArray(snapshot.envFiles)) return;
      for (const env of snapshot.envFiles ?? []) files.add(env);
    }
    if (files.size > 4096) return;
    for (const file of [...files].sort()) {
      if (isAbsolute(file) || !resolve(cwd, file).startsWith(cwd + sep)) return;
      add(file);
    }
    return digest.digest('hex');
  } catch {
    return;
  }
}

/** One entry per suite. Verify the inputs again after generation before publishing a new entry. */
export function cachedDetections(state: string, suite: string, cwd: string, ref: string, generate: () => Set<string>) {
  const key = fingerprint(cwd, ref);
  const dir = join(state, 'mutator');
  const file = join(dir, hash(suite) + '.json');
  if (key) {
    try {
      const entry = JSON.parse(readFileSync(file, 'utf8'));
      if (entry.key === key && Array.isArray(entry.files) && entry.files.every((f: unknown) => typeof f === 'string' && f))
        return { files: new Set<string>(entry.files), cached: true };
    } catch { /* absent or interrupted write */ }
  }
  const files = generate();
  if (key && fingerprint(cwd, ref) === key) {
    try {
      mkdirSync(dir, { recursive: true });
      const tmp = file + '.' + randomUUID();
      writeFileSync(tmp, JSON.stringify({ key, files: [...files] }));
      renameSync(tmp, file);
    } catch { /* a read-only state still uses the fresh report */ }
  }
  return { files, cached: false };
}
