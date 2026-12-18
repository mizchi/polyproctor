// The reaper of a ppr process's batch directories (PROCTOR_TMP, src/executor.ts batchTmp). ppr starts
// it once, detached (a session of its own, so a Ctrl-C or a closed terminal that ends ppr does not end
// it), with a pipe on its stdin, and says there, a JSON array a line, each directory it makes
// (["+", dir]), the process it gives it to (["pid", dir, pid]) and each it removes (["-", dir]).
//
// When the pipe ends, ppr has exited, however it did (killed, SIGKILL too; crashed; done). The
// directories still there are those of batches it did not see end: their processes are killed
// (SIGKILL), then the directories removed. A batch's processes are those with the directory as
// PROCTOR_TMP in their environment (on Linux, /proc/<pid>/environ: also those whose parent died),
// and those below the batch's own process (/proc's parents, the batch's start time checked so that
// a pid used again is not taken for it; elsewhere the batch's process alone).
//
// As it starts, it also removes the directories of ppr processes gone without their reaper (both
// killed, the machine restarted): those whose owner (.ppr-owner.json: the host, the boot, ppr's pid,
// its reaper's pid) is of this host, whose ppr and reaper are no longer running (or whose boot is
// over), and that no running process has as its PROCTOR_TMP.
//
// A reaper never kills a reaper (another ppr's: that ppr ran inside a batch), so each removes its own.

import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const PREFIX = 'ppr-tmp-';
const OWNER = '.ppr-owner.json';
const linux = process.platform === 'linux';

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
const isReaper = (pid) => pid === process.pid || (read(`/proc/${pid}/cmdline`) ?? '').split('\0').includes(SELF);
const bootId = () => (linux ? read('/proc/sys/kernel/random/boot_id')?.trim() : undefined);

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

/** root and the processes below it */
function below(root) {
  const kids = new Map();
  for (const p of procs()) {
    const pp = Number(stat(p)?.[1]);
    kids.set(pp, [...(kids.get(pp) ?? []), p]);
  }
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

/** dir -> the batch's process and its start time */
const live = new Map();

function reap() {
  const dirs = [...live.keys()];
  if (dirs.length) {
    // the batches first (a parent killed starts no more), then what is below them, then once more
    // what still has a directory (started in between)
    for (const d of dirs) {
      const b = live.get(d);
      if (!b.pid) continue;
      if (linux ? b.start !== undefined && startOf(b.pid) === b.start : alive(b.pid)) kill(below(b.pid));
    }
    for (let round = 0; round < 2; round++) for (const ps of byEnv(dirs).values()) kill(ps);
    for (const d of dirs) remove(d);
  }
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
  const stale = [];
  for (const n of names) {
    const d = join(tmp, n);
    let o;
    try {
      o = JSON.parse(readFileSync(join(d, OWNER), 'utf8'));
    } catch {
      // not ppr's, or being made
      continue;
    }
    if (o.host !== host) continue;
    const over = boot && o.boot && o.boot !== boot;
    if (!over && ((o.pid && alive(o.pid)) || (o.reaper && alive(o.reaper)))) continue;
    stale.push(d);
  }
  if (!stale.length) return;
  for (const [d, ps] of byEnv(stale)) if (!ps.size) remove(d);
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

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (s) => {
  buf += s;
  for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) on(buf.slice(0, i));
});
process.stdin.on('end', reap);
process.stdin.on('error', reap);
sweep();
