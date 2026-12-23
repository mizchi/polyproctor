import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { Writable } from 'node:stream';
import { test } from 'node:test';
import { killTree } from '../src/cpu.ts';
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

/** a project whose batch leaves files in its PROCTOR_TMP and processes behind: a child, an orphan (its parent gone), and one not node */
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
      "import { mkdirSync, renameSync, writeFileSync } from 'node:fs';",
      "import { join } from 'node:path';",
      "mkdirSync(join(process.env.PROCTOR_TMP, 'work'));",
      "writeFileSync(join(process.env.PROCTOR_TMP, 'work', 'left'), 'x');",
      "const sleep = ['-e', 'setTimeout(() => {}, 60000)'];",
      "const kid = spawn(process.execPath, sleep, { stdio: 'ignore' });",
      // started by a process that is gone: below no one of the batch's
      "const mid = spawnSync(process.execPath, ['-e', `const c = require('node:child_process').spawn(process.execPath, ${JSON.stringify(sleep)}, { detached: true, stdio: 'ignore' }); c.unref(); process.stdout.write(String(c.pid))`]);",
      // not named node: a kill of node by name leaves it
      "const other = process.platform === 'win32' ? kid : spawn('sleep', ['60'], { stdio: 'ignore' });",
      // The parent treats the file's existence as readiness. Publish only the complete JSON.
      "writeFileSync('batch.tmp', JSON.stringify({ tmp: process.env.PROCTOR_TMP, pids: [process.pid, kid.pid, Number(mid.stdout), other.pid] }));",
      "renameSync('batch.tmp', 'batch.json');",
      'setTimeout(() => {}, 60000);',
      '',
    ].join('\n'),
  );
  writeFileSync(join(dir, 'a.t'), '');
  return dir;
}

const procs = () => readdirSync('/proc').filter((f) => /^\d+$/.test(f)).map(Number);
const proc = (pid: number, f: string) => {
  try {
    return readFileSync(`/proc/${pid}/${f}`, 'utf8');
  } catch {
    return '';
  }
};
const comm = (pid: number) => proc(pid, 'comm').trim();
/** a node process: by its executable, as its name is node on Node 22 but MainThread on Node 24 (it names its main thread) */
const isNode = (pid: number) => {
  try {
    return /^node(\.exe)?$/.test(basename(readlinkSync(`/proc/${pid}/exe`)));
  } catch {
    return false;
  }
};
const envOf = (pid: number) => proc(pid, 'environ').split('\0');

/** the reapers of ppr process `of` (its environment's PROCTOR_REAPER_OF), running the reaper: not the shell that starts it, nor node not yet at it */
function reapersOf(of: number): number[] {
  return procs().filter((p) => envOf(p).includes(`PROCTOR_REAPER_OF=${of}`) && comm(p) === 'ppr-reaper' && running(p));
}

/** ppr, what is below it, and what has the run's directory: its processes, but its reapers */
function runOf(ppr: number, tmp: string): number[] {
  const all = new Set([ppr]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of procs()) {
      if (all.has(p)) continue;
      const pp = Number(proc(p, 'stat').split(') ')[1]?.split(' ')[1]);
      if (all.has(pp) || envOf(p).includes(`PROCTOR_TMP=${tmp}`)) {
        all.add(p);
        grew = true;
      }
    }
  }
  return [...all].filter(running);
}
const killAll = (pids: number[]) => {
  for (const p of pids) {
    try {
      process.kill(p, 'SIGKILL');
    } catch {
      // gone
    }
  }
};

/** ppr runs the project's batch; `end` ends it (the test's way), then the batch's directory is to be removed and its processes killed */
async function killed(end: (ppr: ReturnType<typeof spawn>, b: { tmp: string; pids: number[] }) => Promise<void> | void) {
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
    await end(ppr, b);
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
}

for (const sig of ['SIGKILL', 'SIGTERM', 'SIGINT'] as const) {
  test(`ppr killed (${sig}): its reaper kills the processes of the batches still running and removes their directories`, { skip: process.platform === 'win32' && 'no signals' }, () =>
    killed((ppr) => {
      ppr.kill(sig);
    }),
  );
}

test("ppr's whole tree killed (a CI job's end, killTree of an outer ppr): its reaper is not in it, and does the same", { skip: !linux && 'the tree by /proc' }, () =>
  killed((ppr) => {
    killTree(ppr.pid!);
  }),
);

test("every node process of the run killed at once (pkill -9 node): its reaper is not named node, and kills what is left of the batch (not node) and removes the directory", { skip: !linux && 'the name by /proc' }, () =>
  killed(async (ppr, { tmp }) => {
    assert.ok(await until(() => reapersOf(ppr.pid!).length === 1), 'a reaper, named ppr-reaper');
    const named = runOf(ppr.pid!, tmp).filter(isNode);
    assert.ok(named.includes(ppr.pid!) && named.length >= 4, `${named.length} node processes`);
    killAll(named);
  }),
);

test("ppr and its reaper killed at once: the batch runs on, and the next reaper's sweep kills it and removes the directory", { skip: !linux && 'reapers found by /proc' }, () =>
  killed(async (ppr) => {
    assert.ok(await until(() => reapersOf(ppr.pid!).length === 1), 'a reaper');
    killAll([ppr.pid!, ...reapersOf(ppr.pid!)]);
    await new Promise((r) => ppr.on('close', r));
    // the next run's reaper, as it starts (no socket: it sweeps and ends)
    const r = spawnSync(process.execPath, [REAPER], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 10000 });
    assert.equal(r.status, 0, String(r.stderr));
  }),
);

test('the reaper killed while ppr runs: ppr starts another, told the batches still running, which does the same when ppr is killed', { skip: !linux && 'reapers found by /proc' }, () =>
  killed(async (ppr) => {
    assert.ok(await until(() => reapersOf(ppr.pid!).length === 1), 'a reaper');
    const [first] = reapersOf(ppr.pid!);
    process.kill(first!, 'SIGKILL');
    assert.ok(await until(() => reapersOf(ppr.pid!).some((p) => p !== first)), 'another reaper');
    ppr.kill('SIGKILL');
  }),
);

test("a reaper, as it starts, kills what is left of ppr processes gone with their reaper and removes their directories: not a running one's (its pid another's now: removed), another host's or pid namespace's, one not ppr's, nor one of a boot over that a process has", { skip: process.platform === 'win32' && 'no signals' }, async () => {
  const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']);
  const dead = Number(gone.stdout);
  assert.ok(dead > 0 && !running(dead));
  const boot = linux ? readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() : undefined;
  // a temp root of its own, which its reaper alone sweeps: the reaper of another file's ppr, sweeping
  // the shared one between a directory made and its process started, would remove it
  const tmp = tempDir('proctor-reaper-sweep-');
  const make = (owner?: object) => {
    const d = mkdtempSync(join(tmp, 'ppr-tmp-'));
    mkdirSync(join(d, 'work'));
    if (owner) writeFileSync(join(d, '.ppr-owner.json'), JSON.stringify(owner));
    return d;
  };
  const start = linux ? readFileSync('/proc/self/stat', 'utf8').split(') ')[1]!.split(' ')[19] : undefined;
  const ns = linux ? readlinkSync('/proc/self/ns/pid') : undefined;
  const stale = make({ host: hostname(), boot, ns, pid: dead });
  const runningOne = make({ host: hostname(), boot, ns, pid: process.pid, start });
  // a ppr gone whose pid is this process's now: by its start time (Linux)
  const reused = make({ host: hostname(), boot, ns, pid: process.pid, start: '1' });
  const elsewhere = make({ host: `not-${hostname()}`, boot, ns, pid: dead });
  // a container's with the same host name: its pids are not this one's to see (Linux)
  const otherNs = make({ host: hostname(), boot, ns: 'pid:[1]', pid: dead });
  const notPpr = make();
  // of a gone run whose process still runs, with the directory as its PROCTOR_TMP: it is killed
  const held = make({ host: hostname(), boot, ns, pid: dead });
  const rebooted = make({ host: hostname(), boot: 'another-boot', pid: process.pid, start });
  // of a boot that is over, but a process of this boot has it: not that boot's, left
  const rebootedHeld = make({ host: hostname(), boot: 'another-boot', pid: dead });
  const sleep = ['-e', 'setTimeout(() => {}, 60000)'];
  const holder = spawn(process.execPath, sleep, { env: { ...process.env, PROCTOR_TMP: held }, stdio: 'ignore' });
  const other = spawn(process.execPath, sleep, { env: { ...process.env, PROCTOR_TMP: rebootedHeld }, stdio: 'ignore' });
  try {
    await until(() => running(holder.pid!) && running(other.pid!));
    // no socket on its fd 3: no ppr to wait for
    const r = spawnSync(process.execPath, [REAPER], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 10000, env: { ...process.env, TMPDIR: tmp } });
    assert.equal(r.status, 0, String(r.stderr));
    assert.equal(existsSync(stale), false, 'stale');
    assert.equal(existsSync(held), false, 'held');
    for (const d of [runningOne, elsewhere, notPpr]) assert.ok(existsSync(d), d);
    // on Linux: the start time, the pid namespace, the processes' environments, and the boot
    assert.equal(existsSync(reused), !linux, 'reused');
    assert.equal(existsSync(otherNs), linux, 'another pid namespace');
    assert.equal(existsSync(rebooted), !linux, 'rebooted');
    assert.equal(existsSync(rebootedHeld), true, 'rebooted, held');
    if (linux) {
      assert.ok(await until(() => !running(holder.pid!)), 'the holder is killed');
      assert.ok(running(other.pid!), "a process of this boot is not the boot's that is over");
    }
  } finally {
    holder.kill('SIGKILL');
    other.kill('SIGKILL');
    for (const d of [stale, runningOne, reused, elsewhere, otherNs, notPpr, held, rebooted, rebootedHeld]) rmSync(d, { recursive: true, force: true });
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
    const r = spawn(process.execPath, [REAPER], { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] });
    const io = r.stdio[3] as Writable;
    const done = new Promise<number | null>((res) => r.on('close', res));
    const say = (m: unknown[]) => io.write(`${JSON.stringify(m)}\n`);
    say(['+', ours]);
    say(['pid', ours, batch.pid]);
    say(['+', back]);
    say(['pid', back, other.pid]);
    say(['-', back]);
    // not ppr's own: never removed
    say(['+', kept]);
    io.end();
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

test('a reaper sweeps every minute while it waits: the directory of a ppr gone with its reaper, made after it started, is removed', { skip: process.platform === 'win32' && 'no signals' }, async () => {
  // a temp root of its own: removed by this reaper, not by the reaper of another file's ppr
  const tmp = tempDir('proctor-reaper-sweep-');
  const r = spawn(process.execPath, [REAPER], { stdio: ['ignore', 'ignore', 'pipe', 'pipe'], env: { ...process.env, PROCTOR_REAPER_SWEEP_MS: '100', TMPDIR: tmp } });
  const io = r.stdio[3] as Writable;
  const done = new Promise<number | null>((res) => r.on('close', res));
  let d: string | undefined;
  try {
    const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']);
    // after its sweep as it starts: node runs it, and some time more
    if (linux) assert.ok(await until(() => proc(r.pid!, 'cmdline').includes(REAPER) || comm(r.pid!) === 'ppr-reaper'), 'it runs');
    await wait(linux ? 300 : 1000);
    d = mkdtempSync(join(tmp, 'ppr-tmp-'));
    writeFileSync(join(d, '.ppr-owner.json'), JSON.stringify({ host: hostname(), pid: Number(gone.stdout) }));
    assert.ok(await until(() => !existsSync(d!), 5000), 'removed while it waits');
    assert.equal(r.exitCode, null, 'still waiting');
  } finally {
    io.end();
    await done;
    if (d) rmSync(d, { recursive: true, force: true });
  }
});
