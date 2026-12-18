import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { addSched, addShare, aloneDensityTicks, busyIn, CLK_TCK, CpuSampler, cpuMsOfStat, ioStallMs, procAvailable, readWrappedCpuMs, shareOf, statFields, tickShare, windowCpu, windowShare, workerSpans, wrapForCpu } from '../src/cpu.ts';

test('stat fields survive a command name with spaces and parentheses', () => {
  const line = '4242 (node (worker) 1) S 4200 4242 4200 0 -1 4194560 100 0 0 0 150 50 30 20 20 0 1 0 1 1 1';
  const f = statFields(line);
  assert.equal(f[0], 'S');
  assert.equal(f[1], '4200'); // ppid
  // utime 150 + stime 50 + cutime 30 + cstime 20 ticks
  assert.equal(cpuMsOfStat(line), (250 * 1000) / CLK_TCK());
});

test('the wrapper passes the exit code through and measures the CPU of the whole tree', { skip: !procAvailable }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'proctor-cpu-test-'));
  const stat = join(dir, 'x.stat');
  // a grandchild burns CPU for ~300ms of wall time, then the runner exits with 3
  const burn = `const end = Date.now() + 300; while (Date.now() < end);`;
  const script = `"${process.execPath}" -e "${burn}"; exit 3`;
  const [cmd, ...args] = wrapForCpu(['sh', '-c', script], stat);
  const t0 = performance.now();
  const sampler = new CpuSampler(() => performance.now() - t0, 50);
  sampler.start();
  const child = spawn(cmd, args, { stdio: 'ignore' });
  sampler.addBatch('x', child.pid!, [], 1);
  const [code] = await once(child, 'exit');
  const wall = performance.now() - t0;
  const cpu = sampler.finishBatch('x', wall, readWrappedCpuMs(stat));
  sampler.stop();
  assert.equal(code, 3);
  assert.ok(cpu.cpuMs! > 50 && cpu.cpuMs! < 600, `cpu ${cpu.cpuMs}`);
  assert.ok(cpu.share! > 0 && cpu.share! <= 1);
  assert.ok(cpu.demandCores! > 0.2 && cpu.demandCores! < 1.6, `cores ${cpu.demandCores}`);
  // the ticks' CPU of the tree adds up to the wrapper's, the grandchild's included once it exited
  const ticks = sampler.samples.reduce((n, x) => n + (x.cpu?.x ?? 0), 0);
  assert.ok(Math.abs(ticks - cpu.cpuMs!) < 1, `ticks ${ticks} wrapper ${cpu.cpuMs}`);
});

test('a grandchild that exits between ticks keeps its CPU in the tree\'s ticks, not in the threads\'', { skip: !procAvailable }, async () => {
  // five short burners one after the other (~60ms each), under a shell that stays: the threads'
  // times lose each one's time since the tick before it exited, the tree's CPU keeps it (§73)
  const burn = `const end = Date.now() + 60; while (Date.now() < end);`;
  const script = `for i in 1 2 3 4 5; do "${process.execPath}" -e "${burn}"; done; exec sleep 0.3`;
  const t0 = performance.now();
  const sampler = new CpuSampler(() => performance.now() - t0, 200);
  sampler.start();
  const child = spawn('sh', ['-c', script], { stdio: 'ignore' });
  sampler.addBatch('x', child.pid!, [], 1);
  await once(child, 'exit');
  sampler.finishBatch('x', performance.now() - t0, undefined);
  sampler.stop();
  const tree = sampler.samples.reduce((n, x) => n + (x.cpu?.x ?? 0), 0);
  const threads = sampler.samples.reduce((n, x) => n + (x.sched?.x?.[0] ?? 0), 0);
  assert.ok(tree > 250, `tree ${tree}`);
  assert.ok(threads < tree * 0.9, `threads ${threads} tree ${tree}`);
});

test('the sampler keeps the most memory a batch\'s tree took at a tick', { skip: !procAvailable }, async () => {
  // a grandchild takes some 64 MB for ~500ms
  const take = `const b = Buffer.alloc(64 << 20, 1); setTimeout(() => b.length, 500);`;
  const t0 = performance.now();
  const sampler = new CpuSampler(() => performance.now() - t0, 50);
  sampler.start();
  const child = spawn('sh', ['-c', `"${process.execPath}" -e "${take}"; exit 0`], { stdio: 'ignore' });
  sampler.addBatch('x', child.pid!, [], 1);
  let seen = 0;
  const t = setInterval(() => (seen = Math.max(seen, sampler.rssMb('x') ?? 0)), 50);
  await once(child, 'exit');
  clearInterval(t);
  const cpu = sampler.finishBatch('x', performance.now() - t0, undefined);
  sampler.stop();
  assert.ok(cpu.peakRssMb! > 64 && cpu.peakRssMb! < 400, `peak ${cpu.peakRssMb}`);
  assert.ok(seen > 64 && seen <= cpu.peakRssMb!, `seen ${seen}`);
  assert.equal(sampler.rssMb('x'), undefined);
});

test('I/O pressure reads as a cumulative time in ms', { skip: !existsSync('/proc/pressure/io') }, () => {
  const a = ioStallMs()!;
  const b = ioStallMs()!;
  assert.ok(Number.isFinite(a) && a >= 0 && b >= a, `${a} ${b}`);
});

test('a unit window takes the overlapping part of each tick, and the share weights threads by CPU and ticks by time', () => {
  // ticks end at 200, 400, 600; the batch ran 100 ms on a CPU and waited 100 ms in each of the first two
  // (one thread, share 0.5; in the second its part of the browser too, share 0.5), then 200 ms alone
  const samples = [
    { t: 200, busyCores: 4, demand: {}, sched: { a: [100, 100, 50, 0, 0, 0] as [number, number, number, number, number, number] } },
    { t: 400, busyCores: 4, demand: {}, sched: { a: [100, 100, 50, 20, 20, 10] as [number, number, number, number, number, number] } },
    { t: 600, busyCores: 2, demand: {}, sched: { a: [200, 0, 200, 0, 0, 0] as [number, number, number, number, number, number] } },
  ];
  const w = windowShare(samples, 'a', 100, 500); // half of tick 1, all of tick 2, half of tick 3
  // wanted: 100 + 240 + 100 ms, at shares 0.5, 0.5, 1
  assert.ok(Math.abs(w.den - 440) < 1e-9);
  assert.ok(Math.abs(shareOf(w)! - (50 + 120 + 100) / 440) < 1e-9);
  assert.equal(shareOf({ num: 10, den: 20 }), undefined); // too little sampled
  // one busy thread that got half the CPU and a burst thread that ran 1 ms and waited 9: the plain share
  // says 0.48, the CPU-weighted one 0.5 (the share of the thread doing the work)
  const busy = { c: 100, q: 100, cw: 100 ** 2 / 200 };
  const burst = { c: 1, q: 9, cw: 1 / 10 };
  const both = addSched(busy, burst);
  assert.ok(Math.abs(both.c / (both.c + both.q) - 0.481) < 0.01);
  assert.ok(Math.abs(shareOf(tickShare(both))! - 0.496) < 0.01);
  // a thread that got the whole CPU for 100 ms, then a fifth of it for 500 ms: it took 600 ms for what takes
  // 200 alone, a share of 1/3 over time. Summing over ticks weighted by CPU would say (100 + 20) / 200 = 0.6
  const free = { c: 100, q: 0, cw: 100 };
  const crowded = { c: 100, q: 400, cw: 100 ** 2 / 500 };
  assert.ok(Math.abs(shareOf(addShare(tickShare(free), tickShare(crowded)))! - 200 / 600) < 1e-9);
  const summed = addSched(free, crowded);
  assert.ok(Math.abs(summed.cw / summed.c - 0.6) < 1e-9);
});

test('window CPU and busy workers; the density alone counts the ticks within the units\' windows in which the threads hardly waited', () => {
  // [c, q, cw] of the batch's threads: in a crowded tick they got 100 of the 250 ms they wanted
  const S = (t: number, c: number, crowded = false) => ({ t, busyCores: 4, demand: {}, cpu: { a: c }, sched: { a: (crowded ? [100, 150, 40, 0, 0, 0] : [c, 5, c * c / (c + 5), 0, 0, 0]) as [number, number, number, number, number, number] } });
  // ticks end at 200, 400, 600, 800: 200 ms of CPU in each of the first two, then 100 in each (crowded)
  const samples = [S(200, 200), S(400, 200), S(600, 100, true), S(800, 100, true)];
  assert.equal(windowCpu(samples, 'a', 100, 500), 100 + 200 + 50);
  assert.equal(windowCpu(samples, 'b', 0, 800), undefined);
  assert.equal(windowCpu([{ t: 200, busyCores: 1, demand: {} }], 'a', 0, 200), undefined); // samples without cpu
  // two units: one over [0, 400], one over [100, 800]
  const windows: [number, number][] = [[0, 400], [100, 800]];
  assert.equal(busyIn(windows, 300, 600), 100 + 300);
  const r3 = (xs: [number, number, number][]) => xs.map(([c, b, sh]) => [c, b, Math.round(sh * 1000) / 1000]);
  // ticks 1 and 2 (share 0.98), which the windows cover whole: the tree's CPU, over 300 and 400 busy ms, and the share
  assert.deepEqual(r3(aloneDensityTicks(samples, 'a', windows)), [[200, 300, 0.976], [200, 400, 0.976]]);
  // a tick a window covers in part does not count (its CPU is partly the batch's start or end)
  assert.deepEqual(aloneDensityTicks([S(200, 200)], 'a', [[100, 200]]), []);
  // two windows that cover it together do
  assert.deepEqual(r3(aloneDensityTicks([S(200, 200)], 'a', [[0, 120], [100, 200]])), [[200, 220, 0.976]]);
  // a tick that was not oversubscribed but in which the threads waited does not count
  assert.deepEqual(aloneDensityTicks([{ ...S(200, 100, true), saturated: false }], 'a', [[0, 200]]), []);
  // the threads got 0.85 of what they wanted: kept, with its share, for when the ticks at 0.9 are too few; 0.75 is not
  const at = (sh: number) => ({ t: 200, busyCores: 4, demand: {}, cpu: { a: 170 }, sched: { a: [200, 35, 200 * sh, 0, 0, 0] as [number, number, number, number, number, number] } });
  assert.deepEqual(r3(aloneDensityTicks([at(0.85)], 'a', [[0, 200]])), [[170, 200, 0.85]]);
  assert.deepEqual(aloneDensityTicks([at(0.75)], 'a', [[0, 200]]), []);
});

test('the workers are busy from the first unit until fewer units are left than workers: the gaps in which they import the next file count', () => {
  // vitest at k = 2: the tests of each file, with ~100 ms of import and collection before the next one on the worker
  const windows: [number, number][] = [[300, 1300], [300, 500], [600, 700], [800, 1000], [1400, 1500], [1100, 1200]];
  assert.deepEqual(workerSpans(windows), [[300, 1500], [300, 1300]]);
  // the busy workers in [500, 600]: both (one in its window, one between two files), where the windows say one
  assert.equal(busyIn(workerSpans(windows), 500, 600), 200);
  assert.equal(busyIn(windows, 500, 600), 100);
  // in [1200, 1300] a file is left to begin: the worker that finished at 1200 imports it, so both are busy;
  // given to the worker that finished last (§74), the other one looked done at 1200
  assert.equal(busyIn(workerSpans(windows), 1200, 1300), 200);
  assert.equal(busyIn(workerSpans(windows), 1300, 1500), 200);
  // a unit that starts a few ms before another ends (the runners' rounding) follows it; a longer overlap is another worker
  assert.deepEqual(workerSpans([[0, 100], [97, 200]]), [[0, 200]]);
  assert.deepEqual(workerSpans([[0, 100], [50, 200]]), [[0, 200], [0, 100]]);
  // four workers, three units: three spans
  assert.deepEqual(workerSpans([[0, 100], [0, 300], [0, 200]]), [[0, 300], [0, 200], [0, 100]]);
  assert.deepEqual(workerSpans([]), []);
  // the ticks a worker's gap covers count toward the density alone
  const S = (t: number, c: number) => ({ t, busyCores: 2, demand: {}, cpu: { a: c }, sched: { a: [c, 1, (c * c) / (c + 1), 0, 0, 0] as [number, number, number, number, number, number] } });
  const files: [number, number][] = [[0, 150], [250, 400]];
  assert.deepEqual(aloneDensityTicks([S(200, 200), S(400, 380)], 'a', files), []);
  assert.deepEqual(aloneDensityTicks([S(200, 200), S(400, 380)], 'a', workerSpans(files)).map(([c, b]) => [c, b]), [[200, 200], [380, 200]]);
});

test('the sampler marks the ticks in which the batches wanted more than the cores, and the cores ppr and steal took', { skip: !procAvailable }, async () => {
  const cpus = availableParallelism();
  const spin = 'const t = Date.now(); while (Date.now() - t < 700) {}';
  const t0 = performance.now();
  const sampler = new CpuSampler(() => performance.now() - t0, 100);
  sampler.start();
  const kids = Array.from({ length: cpus + 2 }, () => spawn(process.execPath, ['-e', spin], { stdio: 'ignore' }));
  kids.forEach((k, i) => sampler.addBatch(`b${i}`, k.pid!, [], 1));
  await Promise.all(kids.map((k) => once(k, 'exit')));
  for (let i = 0; i < kids.length; i++) sampler.finishBatch(`b${i}`, performance.now() - t0, undefined);
  sampler.stop();
  const sat = sampler.samples.filter((x) => x.saturated);
  assert.ok(sat.length > 0, 'no saturated tick');
  for (const x of sampler.samples) assert.ok(x.lost !== undefined && x.lost >= 0 && x.lost <= cpus, `lost ${x.lost}`);
  // as the executor learns it: over the saturated ticks, by their length (a short tick can catch
  // ppr's own CPU of a few ms in one ms; reading it after the processes gave all the cores, §72)
  let satMs = 0;
  let lostMs = 0;
  for (let i = 1; i < sampler.samples.length; i++) {
    const x = sampler.samples[i];
    if (!x.saturated) continue;
    satMs += x.t - sampler.samples[i - 1].t;
    lostMs += x.lost! * (x.t - sampler.samples[i - 1].t);
  }
  assert.ok(satMs > 0 && lostMs / satMs < cpus / 2, `lost ${lostMs / satMs} over ${satMs}ms`);
});
