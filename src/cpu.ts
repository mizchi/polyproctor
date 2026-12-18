// CPU accounting from /proc (Linux), to learn how many cores a busy worker of
// a suite really uses (its CPU weight w).
//
// The planner used to assume a batch with k workers keeps k cores busy for its
// whole life. That is wrong in two separate ways, and they must be learned
// separately because only one of them depends on the shape:
//
//   - how many workers are busy: at the start only the runner itself works,
//     near the end LPT_k leaves workers without files. The planner already
//     knows this from its own estimate: the batch's busy worker-time is
//     O + sum(d) out of k * T. Run alone, vitest at k=3 used 2.9 cores on
//     average and go at k=4 used 2.5, not 3 and 4.
//   - how many cores a busy worker uses: a Playwright worker also drives a
//     browser renderer (w > 1), an agentic E2E worker mostly waits for the
//     model API (w < 1). This is w, and it does not depend on k.
//
// For a batch that ran for T ms:
//
//   w = CPU / (r * busy)
//
//   CPU   CPU time of the batch's process tree, exact: the runner is started
//         under a shell that, after the runner exits, reads its own cutime and
//         cstime, which include every descendant that was waited for (forks
//         that lived 100ms included). Plus the batch's share of the CPU of the
//         shared services it used (the browser's renderers work for it).
//   busy  busy worker-time as observed: the runner's overhead (T minus LPT_k of
//         the reported unit times) plus the sum of the reported unit times.
//   r     the batch's progress rate relative to running alone, measured:
//         the share of a CPU its threads (and its part of the services'
//         threads) got, CPU-weighted across threads in each sampler tick,
//         s_t = sum c_i^2 / (c_i + q_i) / sum c_i, with c_i and q_i a thread's
//         time on a CPU and waiting in the run queue, from
//         /proc/<pid>/task/<tid>/schedstat, and averaged over the ticks by
//         the time the batch wanted a CPU (see Share); divided by the same
//         share when the machine was not oversubscribed. r * busy is the busy time the batch
//         would have had alone. (The planner's model, mean of
//         min(1, C / demand(t)) with demand(t) the cores the live batches
//         wanted, slows every thread alike; a thread blocked on I/O or on the
//         browser is not slowed, so that over-corrected. It is the fallback.)
//   (the executor computes r and w once all batches have finished)
//
// Plain CPU / (k * T) would be wrong exactly when it matters: on a saturated
// machine the CPU a batch gets says nothing about how much it wanted. The
// run-queue wait does (8 busy loops on 4 cores: cpu 3.97 cores, cpu + wait
// 7.98 cores).
//
// A worker blocked on the disk is neither on a CPU nor waiting for one, so it
// looks like a worker that waits for an API: w < 1. That is right for the
// agentic suite and wrong for a cold page cache (the first run after a boot
// reads node_modules, the Python and Go toolchains and Chromium from disk). The
// machine's I/O pressure (PSI, /proc/pressure/io, "some": time during which at
// least one task was stalled on I/O) tells them apart, and the executor does
// not learn from a batch that ran while the machine was stalled on the disk.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { availableParallelism, freemem } from 'node:os';

export const procAvailable = existsSync('/proc/self/schedstat') && existsSync('/proc/self/stat');

/** clock ticks per second of /proc/<pid>/stat: AT_CLKTCK (17) of the auxiliary vector, read once when needed
 * (spawning getconf at import cost every run about 10ms); getconf, then 100, where there is no auxv */
let clkTck: number | undefined;
export function CLK_TCK(): number {
  if (clkTck !== undefined) return clkTck;
  try {
    const a = readFileSync('/proc/self/auxv');
    for (let i = 0; i + 16 <= a.length; i += 16) {
      const type = a.readBigUInt64LE(i);
      if (type === 0n) break;
      if (type === 17n) return (clkTck = Number(a.readBigUInt64LE(i + 8)));
    }
  } catch {
    // not Linux, or no /proc
  }
  try {
    return (clkTck = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim()) || 100);
  } catch {
    return (clkTck = 100);
  }
}
const ticksToMs = (t: number) => (t * 1000) / CLK_TCK();

/** Fields of /proc/<pid>/stat after the command name, which may contain spaces and parentheses. */
export function statFields(line: string): string[] {
  return line.slice(line.lastIndexOf(')') + 2).trim().split(/\s+/);
}
// statFields(...)[i] is field i + 3 of proc(5): ppid = 4, utime = 14, stime = 15, cutime = 16, cstime = 17, rss = 24
const PPID = 1;
const UTIME = 11;
const RSS = 21;
/** kB per page of stat's rss: VmRSS over statm's resident pages of this process, once, to a power of two (4 without /proc) */
let pageKb: number | undefined;
function pageKbOf(): number {
  if (pageKb !== undefined) return pageKb;
  try {
    const kb = Number(/^VmRSS:\s+(\d+)/m.exec(readFileSync('/proc/self/status', 'utf8'))?.[1]);
    const pages = Number(readFileSync('/proc/self/statm', 'utf8').split(' ')[1]);
    if (kb > 0 && pages > 0) return (pageKb = 2 ** Math.round(Math.log2(kb / pages)));
  } catch {
    // no /proc
  }
  return (pageKb = 4);
}

/** utime + stime + cutime + cstime of one process, in ms. */
export function cpuMsOfStat(line: string): number {
  const f = statFields(line);
  return ticksToMs(Number(f[UTIME]) + Number(f[UTIME + 1]) + Number(f[UTIME + 2]) + Number(f[UTIME + 3]));
}

/**
 * Wrap argv so that the CPU time of its whole process tree lands in statFile
 * when it exits. The exit code is passed through.
 */
export function wrapForCpu(argv: string[], statFile: string): string[] {
  return ['/bin/sh', '-c', '"$@"; rc=$?; cat /proc/$$/stat > "$0"; exit $rc', statFile, ...argv];
}

export function readWrappedCpuMs(statFile: string): number | undefined {
  try {
    return cpuMsOfStat(readFileSync(statFile, 'utf8'));
  } catch {
    return undefined;
  }
}

interface ProcRow {
  ppid: number;
  cpuMs: number;
  /** resident memory, kB */
  rssKb: number;
}

function procTable(): Map<number, ProcRow> {
  const rows = new Map<number, ProcRow>();
  for (const name of readdirSync('/proc')) {
    if (name.charCodeAt(0) < 48 || name.charCodeAt(0) > 57) continue;
    try {
      const line = readFileSync(`/proc/${name}/stat`, 'utf8');
      const f = statFields(line);
      rows.set(Number(name), { ppid: Number(f[PPID]), cpuMs: cpuMsOfStat(line), rssKb: Number(f[RSS]) * pageKbOf() });
    } catch {
      // the process exited between readdir and read
    }
  }
  return rows;
}

function treeOf(root: number, table: Map<number, ProcRow>): number[] {
  const children = new Map<number, number[]>();
  for (const [pid, r] of table) children.set(r.ppid, [...(children.get(r.ppid) ?? []), pid]);
  const out: number[] = [];
  const stack = table.has(root) ? [root] : [];
  while (stack.length) {
    const p = stack.pop()!;
    out.push(p);
    stack.push(...(children.get(p) ?? []));
  }
  return out;
}

/** The CPU time, in ms, of a process and everything below it so far (undefined without /proc). */
export function treeCpuMs(root: number): number | undefined {
  if (!procAvailable) return undefined;
  const table = procTable();
  if (!table.has(root)) return undefined;
  return treeOf(root, table).reduce((n, p) => n + table.get(p)!.cpuMs, 0);
}

/** The resident memory, in MB, of a process and everything below it (undefined without /proc). */
export function treeRssMb(root: number): number | undefined {
  if (!procAvailable) return undefined;
  const table = procTable();
  if (!table.has(root)) return undefined;
  let kb = 0;
  for (const p of treeOf(root, table)) {
    try {
      kb += Number(/^VmRSS:\s+(\d+)/m.exec(readFileSync(`/proc/${p}/status`, 'utf8'))?.[1] ?? 0);
    } catch {
      // the process exited
    }
  }
  return kb / 1024;
}

/** The memory, in MB, the machine can give without swapping (MemAvailable; free memory without /proc). */
export function memAvailableMb(): number {
  try {
    const m = /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync('/proc/meminfo', 'utf8'));
    if (m) return Number(m[1]) / 1024;
  } catch {
    // no /proc
  }
  return freemem() / (1 << 20);
}

/** SIGKILL a process and everything below it (the wrapper shell alone would leave the runner behind). */
export function killTree(root: number) {
  const pids = procAvailable ? treeOf(root, procTable()) : [root];
  for (const p of pids.reverse()) {
    try {
      process.kill(p, 'SIGKILL');
    } catch {
      // already gone
    }
  }
}

/** Total time, in ms, during which some task was stalled on I/O since boot (PSI), or undefined without PSI. */
export function ioStallMs(): number | undefined {
  try {
    const m = /^some .*total=(\d+)/m.exec(readFileSync('/proc/pressure/io', 'utf8'));
    return m ? Number(m[1]) / 1000 : undefined;
  } catch {
    return undefined;
  }
}

/** the least of /proc/stat's clock ticks per CPU (10ms each on most kernels) the sampler takes the steal share over */
export const STEAL_WINDOW_TICKS = 5;

function machineTicks(): { busy: number; total: number; steal: number } {
  const f = readFileSync('/proc/stat', 'utf8').split('\n', 1)[0].trim().split(/\s+/).slice(1).map(Number);
  const total = f.slice(0, 8).reduce((a, b) => a + b, 0); // user nice system idle iowait irq softirq steal
  return { busy: total - f[3] - f[4], total, steal: f[7] ?? 0 };
}

/** this process's own CPU (all its threads), ms */
const selfCpuMs = () => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
};

/**
 * Thread time of some threads over an interval, in ms: on a CPU (c), waiting
 * for one in the run queue (q), and the numerator of the CPU-weighted share,
 * sum over threads of c_i^2 / (c_i + q_i) (divided by c it weights each
 * thread's share by its CPU, so that short-burst threads, which wait a lot
 * relative to the little they run, count little).
 */
export interface Sched {
  c: number;
  q: number;
  cw: number;
}
export const ZERO_SCHED: Sched = { c: 0, q: 0, cw: 0 };
export const addSched = (a: Sched, b: Sched, f = 1): Sched => ({ c: a.c + f * b.c, q: a.q + f * b.q, cw: a.cw + f * b.cw });

/** Below this much sampled thread time (CPU + wait, ms) a share says nothing. */
export const MIN_SHARE_SAMPLE_MS = 100;

/**
 * How fast a batch's CPU-bound threads progressed, accumulated over sampler
 * ticks. In a tick, the share is CPU-weighted across threads, over the batch's
 * own threads and its part of the services' threads (a Playwright test waits
 * for the browser's renderer, which is slowed by contention too):
 *   s_t = sum c_i^2 / (c_i + q_i) / sum c_i
 * Across ticks it is weighted by the thread time the batch wanted (den, CPU +
 * wait, ms); num is that time times s_t, and num / den the share over time.
 * Summing cw over ticks instead weights each tick by the CPU the batch got, so
 * the ticks in which it got a CPU count more and the share comes out high when
 * contention varies: a share of 1 in one tick and 0.2 in the next is 0.6 over
 * time but 0.87 weighted by CPU. That under-corrected crowded runs.
 */
export interface Share {
  num: number;
  den: number;
}
export const ZERO_SHARE: Share = { num: 0, den: 0 };
export const addShare = (a: Share, b: Share, f = 1): Share => ({ num: a.num + f * b.num, den: a.den + f * b.den });

/** the share of one tick, as a Share to accumulate */
export function tickShare(own: Sched, svc: Sched = ZERO_SCHED): Share {
  const den = own.c + own.q + svc.c + svc.q;
  const c = own.c + svc.c;
  return { num: c > 0 ? (den * (own.cw + svc.cw)) / c : 0, den };
}

/** The share, or undefined if too little was sampled. */
export const shareOf = (x: Share, minMs = MIN_SHARE_SAMPLE_MS): number | undefined => (x.den >= minMs && x.den > 0 ? x.num / x.den : undefined);

/** the share of one batch over [t0, t1] (run time, ms), from the samples; ticks are weighted by their overlap */
export function windowShare(samples: CpuSample[], id: string, t0: number, t1: number): Share {
  let out = ZERO_SHARE;
  let prev = 0;
  for (const s of samples) {
    const a = prev;
    const z = s.t;
    prev = s.t;
    const v = s.sched?.[id];
    if (!v || z <= a || z <= t0 || a >= t1) continue;
    const f = (Math.min(z, t1) - Math.max(a, t0)) / (z - a);
    out = addShare(out, tickShare({ c: v[0], q: v[1], cw: v[2] }, { c: v[3], q: v[4], cw: v[5] }), f);
  }
  return out;
}

/**
 * The CPU of a batch's process tree over [t0, t1] (run time, ms), from the samples' cpu; a tick
 * counts by its overlap, as if its CPU were spread evenly over it. undefined where no tick of the
 * window has it (samples from before §73).
 */
export function windowCpu(samples: CpuSample[], id: string, t0: number, t1: number): number | undefined {
  let out: number | undefined;
  let prev = 0;
  for (const s of samples) {
    const a = prev;
    const z = s.t;
    prev = s.t;
    const c = s.cpu?.[id];
    if (c === undefined || z <= a || z <= t0 || a >= t1) continue;
    out = (out ?? 0) + (c * (Math.min(z, t1) - Math.max(a, t0))) / (z - a);
  }
  return out;
}

/** how long the windows ([start, end], ms) overlap [t0, t1] together: busy-worker ms */
export function busyIn(windows: [number, number][], t0: number, t1: number): number {
  return windows.reduce((n, [a, z]) => n + Math.max(0, Math.min(z, t1) - Math.max(a, t0)), 0);
}

/** a unit that starts this soon before another ends (the runners' rounding) may follow it on its worker */
const SPAN_SLACK_MS = 5;

/**
 * The workers' busy time from the units' windows ([start, end], ms). A runner keeps its workers busy
 * while some unit has not begun: between its units a worker imports and collects the next file
 * (vitest: the window its JSON reporter gives holds the tests only, 70% of the workers' time; its
 * units take 96ms at the median, the sampler's ticks 200ms) or builds the next package (go). So n
 * workers (the most windows at once) are busy from the first unit's start, and the j-th of them
 * until the j-th last unit's end: once fewer units are left than workers, they free one by one.
 * Counted by the windows alone, the CPU of those gaps went to the units in their windows: vitest's
 * density alone read 1.00, 1.14 and 1.11 at k = 2, 3, 4 (by spans 1.02, 0.98, 0.97) and its crowded
 * units were learned 15% long (by spans 3%) (§74). The windows do not say which worker ran which
 * unit: given in the order they started to the free worker that finished last (§74), a worker
 * looked done while it imported a file given to another, its CPU in that tick went to the others,
 * and vitest's units shorter than a tick, in the ticks where such a span ended, were learned 12%
 * long (by these spans 0%) (§75).
 */
export function workerSpans(windows: [number, number][]): [number, number][] {
  if (!windows.length) return [];
  const first = Math.min(...windows.map(([a]) => a));
  return windows
    .map(([, z]) => z)
    .sort((x, y) => y - x)
    .slice(0, mostAtOnce(windows))
    .map((z): [number, number] => [first, z]);
}

/** the most windows ([start, end], ms) at once: one that starts a few ms before another ends (the runners' rounding) follows it */
function mostAtOnce(windows: [number, number][]): number {
  const ends: number[] = [];
  for (const [a, z] of [...windows].sort((x, y) => x[0] - y[0] || x[1] - y[1])) {
    const i = ends.findIndex((e) => e <= a + SPAN_SLACK_MS);
    if (i < 0) ends.push(z);
    else ends[i] = z;
  }
  return ends.length;
}

/** the length of the union of the windows ([start, end], ms) */
function unionMs(windows: [number, number][]): number {
  let out = 0;
  let end = -Infinity;
  for (const [a, z] of [...windows].sort((x, y) => x[0] - y[0])) {
    if (z <= end) continue;
    out += z - Math.max(a, end);
    end = z;
  }
  return out;
}

/**
 * A tick in which a batch's threads got the lower of these shares of what they wanted, or more,
 * ran as if alone (aloneDensityTicks); the density alone is the trend from the ticks at 0.8 to 0.9
 * to those at 0.9 or more, at a share of 1 (History, aloneDensity, §74). go at 6 packages on 4 cores
 * crowds itself and gets 0.06s of ticks at 0.9 in 8 runs, 1.9s at 0.8 (§73).
 */
export const ALONE_TICK_SHARES = [0.9, 0.8] as const;

/**
 * A batch's CPU per busy worker where nobody slowed it: the ticks in which its threads got the
 * lowest of ALONE_TICK_SHARES or more of the CPU they wanted (CPU-weighted, as in tickShare) and
 * some worker was busy all along (windows: the workers' spans, workerSpans), each as [CPU of its
 * tree, the busy-worker ms in it, the share].
 * Within the units' windows only: a batch's start (go's build and link) runs more threads than its
 * workers, and a tick a window covers in part reads the CPU around it (go 1.04 where the whole
 * ticks read 0.98). The ticks in which the machine was not oversubscribed read low instead (go
 * 0.82-0.88, pytest 0.67-0.79, where alone go is 1.00 and pytest 0.95): they are few, fall where
 * batches start or end, and ppr and the hypervisor's steal still take their cores (§73). The
 * lower the share, the lower the reading (go 0.97-1.00 at 0.9, 0.95-1.00 at 0.8, 0.90-0.96 at 0.7;
 * pytest 0.94-0.98, 0.89-0.93): the threads ran less than they wanted. Dividing by the share does
 * not undo it for go (1.09-1.17 at 0.8), whose threads wait with nothing to do while the goroutine
 * runs on another M, so the share under-reads its progress; it would for pytest (0.97-0.99). Hence
 * the trend over the share (History, aloneDensity, §74).
 */
export function aloneDensityTicks(samples: CpuSample[], id: string, windows: [number, number][]): [number, number, number][] {
  return coveredTicks(samples, id, windows, ALONE_TICK_SHARES.at(-1)!, Infinity);
}

/** The shares of the ticks crowdedTicks takes: crowded, not so crowded that the threads hardly ran */
export const CROWDED_TICK_SHARES = [0.3, 0.8] as const;

/**
 * A batch's crowded ticks in which some worker was busy all along, as aloneDensityTicks gives them:
 * those in which its threads got CROWDED_TICK_SHARES of what they wanted. Their CPU over the
 * share is what the threads wanted, the demand; per busy worker it stays where each worker runs
 * one thread (pytest 0.98-1.00, vitest 1.00-1.04 by state) and grows past a core where idle
 * threads wait too (go 1.14-1.22: History, aloneDensity, §74). The history reads the less crowded
 * half of them: crowded hard, vitest's read more than a core too (§76).
 */
export function crowdedTicks(samples: CpuSample[], id: string, windows: [number, number][]): [number, number, number][] {
  return coveredTicks(samples, id, windows, CROWDED_TICK_SHARES[0], CROWDED_TICK_SHARES[1]);
}

/** the ticks with a share in [lo, hi) that the windows cover whole, as [CPU of the tree, busy-worker ms, share] */
function coveredTicks(samples: CpuSample[], id: string, windows: [number, number][], lo: number, hi: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  let prev = 0;
  for (const s of samples) {
    const a = prev;
    const z = s.t;
    prev = s.t;
    const c = s.cpu?.[id];
    const v = s.sched?.[id];
    const share = v && v[0] + v[3] > 0 ? (v[2] + v[5]) / (v[0] + v[3]) : 0;
    if (c === undefined || z <= a || !(share >= lo && share < hi)) continue;
    const clipped = windows.flatMap(([u, w]): [number, number][] => (Math.min(w, z) > Math.max(u, a) ? [[Math.max(u, a), Math.min(w, z)]] : []));
    if (!clipped.length || unionMs(clipped) < (z - a) * (1 - 1e-9)) continue;
    out.push([c, busyIn(clipped, a, z), share]);
  }
  return out;
}

export interface BatchCpu {
  /** CPU of the batch's own tree, exact (from the wrapper), if it could be read. */
  cpuMs?: number;
  /** CPU of shared services attributed to this batch (split by worker count among the batches using them). */
  serviceCpuMs: number;
  /** Sampled thread time on a CPU and waiting for one. Short-lived threads are partly missed; only the ratio is used. */
  sampledCpuMs: number;
  sampledWaitMs: number;
  /** sampledCpu / (sampledCpu + sampledWait), or undefined if too little was sampled to say */
  share?: number;
  /** average cores the batch wanted over its life: (cpu + service cpu) / (T * share) */
  demandCores?: number;
  /** time during the batch's life when the machine was stalled on I/O (PSI some, machine-wide), if PSI is available */
  ioStallMs?: number;
  /** cores per busy worker (set by the executor once the run is over: it needs the runner's report and every batch's demand) */
  weight?: number;
  /** own threads over the batch's life (sampled) */
  sched?: Sched;
  /** the batch's part of the threads of the shared services it uses (split by workers, like the CPU) */
  serviceSched?: Sched;
  /** own threads during the ticks when the machine was not oversubscribed (wanted cores of all batches and services <= cores) */
  aloneSched?: Sched;
  /** its part of the services' threads during those ticks */
  aloneServiceSched?: Sched;
  /** the share over the batch's life, by ticks (see Share) */
  shareTicks?: Share;
  /** the share over the ticks when the machine was not oversubscribed */
  aloneShareTicks?: Share;
  /** CPU-weighted share over the life from per-thread totals: sum c_i^2 / (c_i + q_i) / sum c_i */
  threadShare?: number;
  /** the most resident memory (MB) of its tree at a tick */
  peakRssMb?: number;
}

export interface CpuSample {
  t: number;
  /** cores busy on the whole machine */
  busyCores: number;
  /** per live batch: cores wanted (on a CPU or waiting for one) */
  demand: Record<string, number>;
  /** share of the interval when the machine was stalled on I/O (PSI some), if available */
  ioStall?: number;
  /** per live batch, ms in this interval: own threads [c, q, cw] and its part of the services' threads [c, q, cw] */
  sched?: Record<string, [number, number, number, number, number, number]>;
  /**
   * per live batch, the CPU of its process tree in this interval (ms), with the processes that
   * exited in it (a parent's reaped children); the last interval gets the rest from the wrapper.
   * The threads' times in sched miss a thread's time since the last tick when it exits: a 0.5s go
   * test binary lost about a fifth of its CPU (§73).
   */
  cpu?: Record<string, number>;
  /** the batches and services wanted more than the machine's cores in this interval */
  saturated?: boolean;
  /** cores the tests could not have in this interval: stolen by the hypervisor (steal) and taken by this process */
  lost?: number;
}

type Threads = Map<string, [number, number]>;

/** CPU and run-queue wait of every thread of a process tree since the last call, in ms. */
function sampleTree(root: number, table: Map<number, ProcRow>, threads: Threads): Sched {
  const out = { c: 0, q: 0, cw: 0 };
  for (const pid of treeOf(root, table)) {
    let tids: string[];
    try {
      tids = readdirSync(`/proc/${pid}/task`);
    } catch {
      continue;
    }
    for (const tid of tids) {
      try {
        const [cpu, wait] = readFileSync(`/proc/${pid}/task/${tid}/schedstat`, 'utf8').split(' ').map(Number);
        const key = `${pid}/${tid}`;
        const [pc, pw] = threads.get(key) ?? [0, 0];
        const dc = Math.max(0, cpu - pc) / 1e6;
        const dq = Math.max(0, wait - pw) / 1e6;
        out.c += dc;
        out.q += dq;
        if (dc + dq > 0) out.cw += (dc * dc) / (dc + dq);
        threads.set(key, [cpu, wait]);
      } catch {
        // thread exited
      }
    }
  }
  return out;
}

interface TrackedBatch {
  root: number;
  services: string[];
  workers: number;
  threads: Threads;
  own: Sched;
  svc: Sched;
  alone: Sched;
  aloneSvc: Sched;
  share: Share;
  aloneShare: Share;
  serviceCpuMs: number;
  io0?: number;
  /** resident memory (MB) of its tree at the last tick, and the most at any */
  rssMb?: number;
  peakRssMb?: number;
  /** the CPU of its tree at the last tick (ms) */
  treeMs: number;
}

const MIN_SAMPLED_MS = 100;
const r1 = (x: number) => Math.round(x * 10) / 10;

export class CpuSampler {
  readonly samples: CpuSample[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private batches = new Map<string, TrackedBatch>();
  private services = new Map<string, { root: number; lastMs?: number; threads: Threads }>();
  private lastMachine?: { busy: number; total: number; steal: number };
  /** the steal share of the machine's time, over the last STEAL_WINDOW_TICKS or more of /proc/stat's clock ticks per CPU, and where that window started */
  private stealShare = 0;
  private stealFrom?: { total: number; steal: number };
  private lastSelfMs = 0;
  private lastIo?: number;
  private lastT = 0;
  /** the trees' CPU of ticks that made no sample (/proc/stat had not moved): it goes into the next one, whose interval covers them */
  private carryCpu: Record<string, number> = {};
  private cpus = availableParallelism();
  /** wall time spent reading /proc, to check the sampler stays cheap */
  overheadMs = 0;
  ticks = 0;

  private now: () => number;
  private intervalMs: number;

  constructor(now: () => number, intervalMs = 200) {
    this.now = now;
    this.intervalMs = intervalMs;
  }

  start() {
    this.lastMachine = machineTicks();
    this.stealFrom = this.lastMachine;
    this.lastIo = ioStallMs();
    this.lastSelfMs = selfCpuMs();
    this.lastT = this.now();
    this.timer = setInterval(() => this.tick(), this.intervalMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  addService(name: string, pid: number) {
    this.services.set(name, { root: pid, threads: new Map() });
  }

  addBatch(id: string, pid: number, services: string[], workers: number) {
    this.tick();
    this.batches.set(id, { root: pid, services, workers, threads: new Map(), own: ZERO_SCHED, svc: ZERO_SCHED, alone: ZERO_SCHED, aloneSvc: ZERO_SCHED, share: ZERO_SHARE, aloneShare: ZERO_SHARE, serviceCpuMs: 0, io0: ioStallMs(), treeMs: 0 });
  }

  /** Call when the batch's root process has exited. */
  finishBatch(id: string, wallMs: number, cpuMs: number | undefined): BatchCpu {
    this.tick();
    const b = this.batches.get(id)!;
    this.batches.delete(id);
    // the root has exited: the rest of the tree's CPU since the last tick, from the wrapper
    // (and what a last tick that made no sample carried)
    const last = this.samples.at(-1);
    const carried = this.carryCpu[id] ?? 0;
    delete this.carryCpu[id];
    if (last?.cpu?.[id] !== undefined) last.cpu[id] = r1(last.cpu[id] + carried + (cpuMs !== undefined ? Math.max(0, cpuMs - b.treeMs) : 0));
    const sampledCpuMs = b.own.c;
    const sampledWaitMs = b.own.q;
    const share = sampledCpuMs + sampledWaitMs >= MIN_SAMPLED_MS ? sampledCpuMs / (sampledCpuMs + sampledWaitMs) : undefined;
    // too little sampled to measure a share means the batch hardly wanted a CPU: it did not wait either
    const demandCores = cpuMs !== undefined && wallMs > 0 ? (cpuMs + b.serviceCpuMs) / (wallMs * (share ?? 1)) : undefined;
    const io1 = ioStallMs();
    const ioStall = b.io0 !== undefined && io1 !== undefined ? io1 - b.io0 : undefined;
    let tc = 0;
    let tcw = 0;
    for (const [cpu, wait] of b.threads.values()) {
      tc += cpu;
      if (cpu + wait > 0) tcw += (cpu * cpu) / (cpu + wait);
    }
    const threadShare = share !== undefined && tc > 0 ? tcw / tc : undefined;
    return { cpuMs, serviceCpuMs: b.serviceCpuMs, sampledCpuMs, sampledWaitMs, share, demandCores, ioStallMs: ioStall, sched: b.own, serviceSched: b.svc, aloneSched: b.alone, aloneServiceSched: b.aloneSvc, shareTicks: b.share, aloneShareTicks: b.aloneShare, threadShare, ...(b.peakRssMb !== undefined ? { peakRssMb: b.peakRssMb } : {}) };
  }

  /** a running batch's resident memory (MB) at the last tick */
  rssMb(id: string): number | undefined {
    return this.batches.get(id)?.rssMb;
  }

  tick() {
    const t0 = performance.now();
    const t = this.now();
    const dt = t - this.lastT;
    // this process's CPU at the same moment as t, so that it covers the same interval as dt (read
    // after the parse below, a tick right after another counted the parse in a few ms: 4 cores)
    const self = selfCpuMs();
    const table = procTable();
    const demand: Record<string, number> = {};
    const cpu: Record<string, number> = {};
    const carried = this.carryCpu;
    this.carryCpu = {};
    const own = new Map<string, Sched>();
    const svc = new Map<string, Sched>();
    let wanted = 0;

    for (const [id, b] of this.batches) {
      const x = sampleTree(b.root, table, b.threads);
      if (table.has(b.root)) {
        const tree = treeOf(b.root, table);
        b.rssMb = tree.reduce((a, p) => a + table.get(p)!.rssKb, 0) / 1024;
        b.peakRssMb = Math.max(b.peakRssMb ?? 0, b.rssMb);
        const ms = tree.reduce((a, p) => a + table.get(p)!.cpuMs, 0);
        cpu[id] = (carried[id] ?? 0) + Math.max(0, ms - b.treeMs);
        b.treeMs = Math.max(b.treeMs, ms);
      } else cpu[id] = carried[id] ?? 0;
      own.set(id, x);
      svc.set(id, ZERO_SCHED);
      wanted += x.c + x.q;
      if (dt > 0) demand[id] = (x.c + x.q) / dt;
    }

    for (const [name, s] of this.services) {
      const ms = treeOf(s.root, table).reduce((a, p) => a + table.get(p)!.cpuMs, 0);
      const first = s.lastMs === undefined;
      const delta = first ? 0 : Math.max(0, ms - s.lastMs!);
      s.lastMs = ms;
      const x = sampleTree(s.root, table, s.threads);
      if (first) continue; // everything since the service started, not this interval
      wanted += x.c + x.q;
      const users = [...this.batches].filter(([, b]) => b.services.includes(name));
      const workers = users.reduce((a, [, b]) => a + b.workers, 0);
      for (const [id, b] of users) {
        b.serviceCpuMs += (delta * b.workers) / workers;
        svc.set(id, addSched(svc.get(id)!, x, b.workers / workers));
      }
    }

    // not oversubscribed: whatever a batch waited in this interval, it would have waited alone
    const uncontended = dt > 0 && wanted <= this.cpus * dt;
    const sched: NonNullable<CpuSample['sched']> = {};
    for (const [id, b] of this.batches) {
      const o = own.get(id)!;
      const v = svc.get(id)!;
      const ts = tickShare(o, v);
      b.own = addSched(b.own, o);
      b.svc = addSched(b.svc, v);
      b.share = addShare(b.share, ts);
      if (uncontended) {
        b.alone = addSched(b.alone, o);
        b.aloneSvc = addSched(b.aloneSvc, v);
        b.aloneShare = addShare(b.aloneShare, ts);
      }
      sched[id] = [r1(o.c), r1(o.q), r1(o.cw), r1(v.c), r1(v.q), r1(v.cw)];
    }

    const m = machineTicks();
    const io = ioStallMs();
    if (this.lastMachine && m.total > this.lastMachine.total && dt > 0) {
      const busyCores = ((m.busy - this.lastMachine.busy) / (m.total - this.lastMachine.total)) * this.cpus;
      const ioStall = io !== undefined && this.lastIo !== undefined ? Math.min(1, (io - this.lastIo) / dt) : undefined;
      // what the tests could not have: the hypervisor's steal, and this process (the sampler, the parsers).
      // /proc/stat counts in clock ticks (10ms) summed over the CPUs, so a sampler tick a few ms
      // long (at a batch's start or end) sees one or none of them: steal 1 of 1 read as all the
      // cores (§72). The share is taken over a window of STEAL_WINDOW_TICKS per CPU or more.
      if (!this.stealFrom || m.total < this.stealFrom.total) this.stealFrom = this.lastMachine;
      if (m.total - this.stealFrom.total >= STEAL_WINDOW_TICKS * this.cpus) {
        this.stealShare = (m.steal - this.stealFrom.steal) / (m.total - this.stealFrom.total);
        this.stealFrom = m;
      }
      const lost = Math.min(this.cpus, this.stealShare * this.cpus + Math.max(0, self - this.lastSelfMs) / dt);
      for (const id of Object.keys(cpu)) cpu[id] = r1(cpu[id]);
      this.samples.push({ t, busyCores, demand, sched, cpu, ...(ioStall !== undefined ? { ioStall } : {}), ...(uncontended ? {} : { saturated: true }), lost });
    }
    else this.carryCpu = cpu;
    this.lastMachine = m;
    this.lastSelfMs = self;
    this.lastIo = io;
    this.lastT = t;
    this.overheadMs += performance.now() - t0;
    this.ticks++;
  }
}
