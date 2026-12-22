// The reaper of a ppr process's batch directories (PROCTOR_TMP, src/executor.ts batchTmp). ppr starts
// it with its first batch, detached (a session of its own, so a Ctrl-C or a closed terminal that ends
// ppr does not end it) and out of ppr's tree (by a shell that starts it and exits: its parent is then
// init, so a kill of the tree ppr is in does not reach it), with a socket on its fd 3 (not stdin: a
// shell's background job reads stdin from /dev/null), and says there, a JSON array a line, each
// directory it makes (["+", dir]), the process it gives it to (["pid", dir, pid]) and each it removes
// (["-", dir]). ppr sees it end on the same socket, and starts another, told it all again. It is not
// named node (process.title: /proc's comm and cmdline), so that a kill of node by name (pkill node,
// killall node) that ends ppr and its batches does not end it as well.
//
// When the socket ends, ppr has exited, however it did (killed, SIGKILL too; crashed; done). The
// directories still there are those of batches it did not see end: their processes are killed
// (SIGKILL), then the directories removed. A batch's processes are those below the batch's own
// process (/proc's parents, the batch's start time checked so that a pid used again is not taken for
// it; elsewhere the batch's process alone), and those with the directory as PROCTOR_TMP in their
// environment (on Linux, /proc/<pid>/environ: also those whose parent died) with what is below them.
//
// As it starts, and every minute while it waits, it does the same for the directories of ppr
// processes gone with their reaper (both killed at once, or the reaper first and ppr before it
// started another): those of this user whose owner (.ppr-owner.json: the host, the boot, the pid
// namespace, ppr's pid and its start time) is of this host and pid namespace, and whose ppr no longer
// runs (its pid gone, or another process's now: the start time). Their batches' processes still
// running (those with the directory as PROCTOR_TMP, and what is below them) are killed, then the
// directories removed. Those of a boot that is over are removed if no process has them (none of that
// boot runs).
//
// A reaper never kills a reaper (another ppr's: that ppr ran inside a batch), so each removes its own.

import { readdirSync, readFileSync, readlinkSync, rmSync, statSync } from 'node:fs';
import { Socket } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TITLE = 'ppr-reaper';
process.title = TITLE;

const SELF = fileURLToPath(import.meta.url);
const PREFIX = 'ppr-tmp-';
const OWNER = '.ppr-owner.json';
const linux = process.platform === 'linux';
// how often it sweeps while it waits (PROCTOR_REAPER_SWEEP_MS: for tests)
const SWEEP_MS = Number(process.env.PROCTOR_REAPER_SWEEP_MS) || 60_000;

const read = (f) => {
  try {
    return readFileSync(f, 'utf8');
  } catch {
    return undefined;
  }
};
/** the fields of /proc/<pid>/stat after the command's name: state, ppid, ... (starttime is the 20th) */
const stat = (pid) => {
  const s = read(`/proc/${pid}/stat`);
  return s ? s.slice(s.lastIndexOf(')') + 2).split(' ') : undefined;
};
const startOf = (pid) => stat(pid)?.[19];
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};
const procs = () => (linux ? readdirSync('/proc').filter((f) => /^\d+$/.test(f)).map(Number) : []);
const isReaper = (pid) =>
  pid === process.pid || read(`/proc/${pid}/comm`)?.trim() === TITLE || (read(`/proc/${pid}/cmdline`) ?? '').split('\0').includes(SELF);
const bootId = () => (linux ? read('/proc/sys/kernel/random/boot_id')?.trim() : undefined);
const pidNs = () => {
  try {
    return linux ? readlinkSync('/proc/self/ns/pid') : undefined;
  } catch {
    return undefined;
  }
};

/** each directory's processes: those with it as PROCTOR_TMP in their environment */
function byEnv(dirs) {
  const of = new Map(dirs.map((d) => [`PROCTOR_TMP=${d}`, d]));
  const out = new Map(dirs.map((d) => [d, new Set()]));
  for (const p of procs()) {
    const env = read(`/proc/${p}/environ`);
    if (!env) continue;
    for (const v of env.split('\0')) {
      const d = of.get(v);
      if (d) out.get(d).add(p);
    }
  }
  return out;
}

/** each process's children (/proc's parents) */
function children() {
  const kids = new Map();
  for (const p of procs()) {
    const pp = Number(stat(p)?.[1]);
    kids.set(pp, [...(kids.get(pp) ?? []), p]);
  }
  return kids;
}

/** root and the processes below it */
function below(root, kids) {
  const out = [];
  for (const todo = [root]; todo.length; ) {
    const p = todo.pop();
    out.push(p);
    todo.push(...(kids.get(p) ?? []));
  }
  return out;
}

const remove = (d) => {
  // only what ppr makes
  if (!basename(d).startsWith(PREFIX)) return;
  try {
    rmSync(d, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // a process outside these still holds it
  }
};
const kill = (pids) => {
  for (const p of pids) {
    if (isReaper(p)) continue;
    try {
      process.kill(p, 'SIGKILL');
    } catch {
      // gone
    }
  }
};

/**
 * Kill the processes of these batches and remove their directories: below each batch's process (when
 * it is still the one ppr gave the directory to), then, twice (what started in between), those with
 * the directory as PROCTOR_TMP and what is below them.
 */
function clear(batches) {
  if (!batches.length) return;
  const dirs = batches.map((b) => b.dir);
  let kids = children();
  for (const b of batches) {
    if (!b.pid) continue;
    if (linux ? b.start !== undefined && startOf(b.pid) === b.start : alive(b.pid)) kill(below(b.pid, kids));
  }
  for (let round = 0; round < 2; round++) {
    kids = children();
    for (const ps of byEnv(dirs).values()) for (const p of ps) kill(below(p, kids));
  }
  for (const d of dirs) remove(d);
}

/** dir -> the batch's process and its start time */
const live = new Map();

function reap() {
  clear([...live].map(([dir, b]) => ({ dir, ...b })));
  process.exit(0);
}

function sweep() {
  const tmp = tmpdir();
  let names;
  try {
    names = readdirSync(tmp).filter((f) => f.startsWith(PREFIX));
  } catch {
    return;
  }
  const host = hostname();
  const boot = bootId();
  const ns = pidNs();
  const uid = process.getuid?.();
  const dead = [];
  const over = [];
  for (const n of names) {
    const d = join(tmp, n);
    if (live.has(d)) continue;
    let o;
    try {
      // another user's: not ours to remove, nor its processes to kill
      if (uid !== undefined && statSync(d).uid !== uid) continue;
      o = JSON.parse(readFileSync(join(d, OWNER), 'utf8'));
    } catch {
      // not ppr's, or being made
      continue;
    }
    if (o.host !== host) continue;
    // Without a local boot id we cannot identify the owner of a boot-scoped directory.
    if (o.boot && !boot) continue;
    if (boot && o.boot && o.boot !== boot) {
      over.push(d);
      continue;
    }
    // another pid namespace's (a container that shares the directory): its pids are not ours to see
    if (ns && o.ns && o.ns !== ns) continue;
    const runs = o.pid && (linux && o.start !== undefined ? startOf(o.pid) === o.start : alive(o.pid));
    if (!runs) dead.push(d);
  }
  // a boot that is over: none of its processes runs, and one with the directory is not of it
  if (over.length) for (const [d, ps] of byEnv(over)) if (!ps.size) remove(d);
  // a ppr gone on this boot with its reaper: what its reaper would have done
  clear(dead.map((dir) => ({ dir })));
}

function on(line) {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  const [op, d, pid] = m;
  if (op === '+') live.set(d, {});
  else if (op === 'pid') live.set(d, { pid, start: linux ? startOf(pid) : undefined });
  else if (op === '-') live.delete(d);
}

sweep();
let io;
try {
  io = new Socket({ fd: 3, readable: true, writable: false });
} catch {
  // no socket (started by hand): no ppr to wait for
  reap();
}
let buf = '';
io.setEncoding('utf8');
io.on('data', (s) => {
  buf += s;
  for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) on(buf.slice(0, i));
});
io.on('end', reap);
io.on('error', reap);
// the socket keeps it running; this does not
setInterval(sweep, SWEEP_MS).unref();
