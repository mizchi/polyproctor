import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from './tmp.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const REAPER = join(root, 'src', 'tmp-reaper.mjs');
const linux = process.platform === 'linux';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** running: not gone, nor a zombie (killed, not yet waited for by its new parent) */
function running(pid: number): boolean {
  if (linux) {
    try {
      const s = readFileSync(`/proc/${pid}/stat`, 'utf8');
      return s.slice(s.lastIndexOf(')') + 2)[0] !== 'Z';
    } catch {
      return false;
    }
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(f: () => boolean, ms = 10000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(20)) if (f()) return true;
  return f();
}

/** a project whose batch leaves files in its PROCTOR_TMP and processes behind: a child, and an orphan (its parent gone) */
function project(): string {
  const dir = tempDir('proctor-reaper-');
  writeFileSync(
    join(dir, 'cfg.json'),
    JSON.stringify({
      cores: 1,
      services: [],
      suites: [{ name: 's', adapter: 'command', cwd: '.', defaultWorkers: 1, command: { run: ['node', 't.mjs', '{units}'], discover: { glob: '*.t' }, format: 'tap' } }],
    }),
  );
  writeFileSync(
    join(dir, 't.mjs'),
    [
      "import { spawn, spawnSync } from 'node:child_process';",
      "import { mkdirSync, writeFileSync } from 'node:fs';",
      "import { join } from 'node:path';",
      "mkdirSync(join(process.env.PROCTOR_TMP, 'work'));",
      "writeFileSync(join(process.env.PROCTOR_TMP, 'work', 'left'), 'x');",
      "const sleep = ['-e', 'setTimeout(() => {}, 60000)'];",
      "const kid = spawn(process.execPath, sleep, { stdio: 'ignore' });",
      // started by a process that is gone: below no one of the batch's
      "const mid = spawnSync(process.execPath, ['-e', `const c = require('node:child_process').spawn(process.execPath, ${JSON.stringify(sleep)}, { detached: true, stdio: 'ignore' }); c.unref(); process.stdout.write(String(c.pid))`]);",
      "writeFileSync('batch.json', JSON.stringify({ tmp: process.env.PROCTOR_TMP, pids: [process.pid, kid.pid, Number(mid.stdout)] }));",
      'setTimeout(() => {}, 60000);',
      '',
    ].join('\n'),
  );
  writeFileSync(join(dir, 'a.t'), '');
  return dir;
}

for (const sig of ['SIGKILL', 'SIGTERM', 'SIGINT'] as const) {
  test(`ppr killed (${sig}): its reaper kills the processes of the batches still running and removes their directories`, { skip: process.platform === 'win32' && 'no signals' }, async () => {
    const dir = project();
    const ppr = spawn(process.execPath, [join(root, 'src', 'cli.ts'), 'run', '--config', join(dir, 'cfg.json'), '--state', join(dir, 'st')], { cwd: dir, stdio: 'ignore' });
    const exited = new Promise((r) => ppr.on('close', r));
    let b: { tmp: string; pids: number[] } | undefined;
    try {
      assert.ok(await until(() => existsSync(join(dir, 'batch.json')), 30000), 'the batch started');
      const { tmp, pids } = (b = JSON.parse(readFileSync(join(dir, 'batch.json'), 'utf8')) as { tmp: string; pids: number[] });
      assert.ok(tmp.startsWith(join(tmpdir(), 'ppr-tmp-')), tmp);
      assert.ok(existsSync(join(tmp, 'work', 'left')));
      for (const p of pids) assert.ok(running(p), `${p} runs`);
      ppr.kill(sig);
      await exited;
      assert.ok(await until(() => !existsSync(tmp)), `${tmp} is removed`);
      // the orphan by its environment (Linux); elsewhere the batch's own process only
      for (const p of linux ? pids : pids.slice(0, 1)) assert.ok(await until(() => !running(p)), `${p} is killed`);
    } finally {
      ppr.kill('SIGKILL');
      for (const p of b?.pids ?? []) {
        try {
          process.kill(p, 'SIGKILL');
        } catch {
          // gone
        }
      }
      if (b) rmSync(b.tmp, { recursive: true, force: true });
    }
  });
}

test("a reaper, as it starts, removes the directories of ppr processes gone with their reaper: not a running one's, another host's, one not ppr's, nor one a process still has", { skip: process.platform === 'win32' && 'no signals' }, async () => {
  const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']);
  const dead = Number(gone.stdout);
  assert.ok(dead > 0 && !running(dead));
  const boot = linux ? readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() : undefined;
  const make = (owner?: object) => {
    const d = mkdtempSync(join(tmpdir(), 'ppr-tmp-'));
    mkdirSync(join(d, 'work'));
    if (owner) writeFileSync(join(d, '.ppr-owner.json'), JSON.stringify(owner));
    return d;
  };
  const stale = make({ host: hostname(), boot, pid: dead, reaper: dead });
  const runningOne = make({ host: hostname(), boot, pid: process.pid, reaper: dead });
  const reaping = make({ host: hostname(), boot, pid: dead, reaper: process.pid });
  const elsewhere = make({ host: `not-${hostname()}`, boot, pid: dead, reaper: dead });
  const notPpr = make();
  const held = make({ host: hostname(), boot, pid: dead, reaper: dead });
  const rebooted = make({ host: hostname(), boot: 'another-boot', pid: process.pid, reaper: process.pid });
  // a process of the gone run that still runs, with the directory as its PROCTOR_TMP
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { env: { ...process.env, PROCTOR_TMP: held }, stdio: 'ignore' });
  try {
    await until(() => running(holder.pid!));
    const r = spawnSync(process.execPath, [REAPER], { input: '', timeout: 10000 });
    assert.equal(r.status, 0, String(r.stderr));
    assert.equal(existsSync(stale), false, 'stale');
    for (const d of [runningOne, reaping, elsewhere, notPpr]) assert.ok(existsSync(d), d);
    // on Linux: the processes' environments, and the boot
    assert.equal(existsSync(held), linux, 'held');
    assert.equal(existsSync(rebooted), !linux, 'rebooted');
  } finally {
    holder.kill('SIGKILL');
    for (const d of [stale, runningOne, reaping, elsewhere, notPpr, held, rebooted]) rmSync(d, { recursive: true, force: true });
  }
});

test("a reaper told of directories and their processes: at the pipe's end, those not taken back are killed and removed; those taken back are left, and a directory not ppr's is never removed", { skip: process.platform === 'win32' && 'no signals' }, async () => {
  const kept = tempDir('proctor-reaper-kept-');
  const ours = mkdtempSync(join(tmpdir(), 'ppr-tmp-'));
  const back = mkdtempSync(join(tmpdir(), 'ppr-tmp-'));
  const sleep = ['-e', 'setTimeout(() => {}, 60000)'];
  const batch = spawn(process.execPath, sleep, { stdio: 'ignore' });
  const other = spawn(process.execPath, sleep, { stdio: 'ignore' });
  try {
    await until(() => running(batch.pid!) && running(other.pid!));
    const r = spawn(process.execPath, [REAPER], { stdio: ['pipe', 'ignore', 'pipe'] });
    const done = new Promise<number | null>((res) => r.on('close', res));
    const say = (m: unknown[]) => r.stdin.write(`${JSON.stringify(m)}\n`);
    say(['+', ours]);
    say(['pid', ours, batch.pid]);
    say(['+', back]);
    say(['pid', back, other.pid]);
    say(['-', back]);
    // not ppr's own: never removed
    say(['+', kept]);
    r.stdin.end();
    assert.equal(await done, 0);
    assert.equal(existsSync(ours), false);
    assert.ok(await until(() => !running(batch.pid!)), 'the batch is killed');
    assert.ok(existsSync(back));
    assert.ok(running(other.pid!), 'a batch taken back is not killed');
    assert.ok(existsSync(kept));
  } finally {
    batch.kill('SIGKILL');
    other.kill('SIGKILL');
    rmSync(ours, { recursive: true, force: true });
    rmSync(back, { recursive: true, force: true });
  }
});
