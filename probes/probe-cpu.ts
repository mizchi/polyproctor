// Checks the CPU-weight measurement against known answers:
//   node probes/probe-cpu.ts
// Each batch is a shell that runs N busy loops (or N sleeps) for D seconds under
// the CPU wrapper. The true answer is the cores each loop wants: 1 for busy loops, ~0 for sleep.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CpuSampler, readWrappedCpuMs, wrapForCpu } from '../src/cpu.ts';

const t0 = performance.now();
const now = () => performance.now() - t0;
const dir = mkdtempSync(join(tmpdir(), 'proctor-cpu-'));
const sampler = new CpuSampler(now);
sampler.start();

async function batch(id: string, loops: number, seconds: number, body = 'while :; do :; done') {
  const stat = join(dir, `${id}.stat`);
  const script = `for i in $(seq ${loops}); do timeout ${seconds} sh -c '${body}' & done; wait`;
  const start = now();
  const child = spawn(wrapForCpu(['sh', '-c', script], stat)[0], wrapForCpu(['sh', '-c', script], stat).slice(1), { stdio: 'ignore' });
  sampler.addBatch(id, child.pid!, [], loops);
  await once(child, 'exit');
  const wall = now() - start;
  const r = sampler.finishBatch(id, wall, readWrappedCpuMs(stat));
  const perLoop = (r.demandCores ?? NaN) / loops;
  console.log(`${id.padEnd(22)} wall ${(wall / 1000).toFixed(2)}s cpu ${((r.cpuMs ?? NaN) / 1000).toFixed(2)}s share ${r.share?.toFixed(2) ?? '-'} -> ${perLoop.toFixed(2)} cores per loop (naive cpu/(k*T) ${((r.cpuMs ?? 0) / (loops * wall)).toFixed(2)})`);
}

console.log('alone:');
await batch('2 loops alone', 2, 2);
console.log('two batches of 4 loops on 4 cores at once (demand 8):');
await Promise.all([batch('4 loops A', 4, 2), batch('4 loops B', 4, 2)]);
console.log('one batch of 4 loops next to 4 sleepers:');
await Promise.all([batch('4 loops', 4, 2), batch('4 sleepers', 4, 2, 'sleep 5')]);
sampler.stop();
console.log(`sampler: ${sampler.ticks} ticks, ${(sampler.overheadMs / sampler.ticks).toFixed(1)}ms per tick`);
