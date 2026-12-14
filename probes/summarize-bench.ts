// Markdown tables from a bench JSON: node probes/summarize-bench.ts .proctor/bench-*.json
import { readFileSync } from 'node:fs';

const file = process.argv[2];
const b = JSON.parse(readFileSync(file, 'utf8')) as { rows: any[]; gantts: Record<string, string>; analysis: string };
const s = (ms: number) => (ms / 1000).toFixed(1);
const median = (xs: number[]) => {
  const ys = [...xs].sort((a, c) => a - c);
  const m = Math.floor(ys.length / 2);
  return ys.length % 2 ? ys[m] : (ys[m - 1] + ys[m]) / 2;
};
const group = (rows: any[], key: (r: any) => string) => {
  const g = new Map<string, any[]>();
  for (const r of rows) g.set(key(r), [...(g.get(key(r)) ?? []), r]);
  return g;
};
const err = (est: number, act: number) => `${est >= act ? '+' : ''}${(((est - act) / act) * 100).toFixed(0)}%`;

const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
const batchesOf = (parent: string) => b.rows.filter((r) => r.exp === 'batch' && r.parent === parent);
console.log('### learning\n\n| run | actual | estimated | lower bound | cold batches (of all) |\n|---|---:|---:|---:|---|');
for (const r of b.rows.filter((r) => r.exp === 'learn' || r.exp === 'calibrate')) {
  const bs = batchesOf(`${r.exp}/${r.label}`);
  const cold = bs.filter((x) => x.cold);
  console.log(`| ${r.label} | ${s(r.wallMs)}s | ${s(r.estMs)}s | ${s(r.lbMs)}s | ${cold.length} of ${bs.length}${cold.length ? ': ' + cold.map((x) => `${x.id} ${pct(x.ioStallMs / x.wallMs)}`).join(', ') : ''} |`);
}
const coldRows = b.rows.filter((r) => r.exp === 'batch' && r.cold);
if (coldRows.length) {
  console.log('\n### cold batches (machine stalled on I/O > 10% of the batch\'s life): not learned from where warm data exists\n\n| run | batch | wall | overhead | I/O stall | cores per busy worker |\n|---|---|---:|---:|---:|---:|');
  for (const r of coldRows) console.log(`| ${r.parent} | ${r.id} k=${r.workers} | ${s(r.wallMs)}s | ${s(r.residualMs)}s | ${pct(r.ioStallMs / r.wallMs)} | ${r.weight?.toFixed(2) ?? '-'} |`);
  const coldSvc = b.rows.filter((r) => r.exp === 'service' && r.cold);
  if (coldSvc.length) console.log('\ncold service startups: ' + coldSvc.map((r) => `${r.parent} ${r.name} ${s(r.startupMs)}s`).join(', '));
}

console.log('\n### strategies\n\n| strategy | actual (median) | runs | estimated (median) | estimate error | lower bound | shapes |\n|---|---:|---|---:|---:|---:|---|');
const strat = b.rows.filter((r) => r.exp === 'strategy');
const base = median(strat.filter((r) => r.label === 'sequential').map((r) => r.wallMs));
for (const [label, rs] of group(strat, (r) => r.label)) {
  const m = median(rs.map((r) => r.wallMs));
  const e = median(rs.map((r) => r.estMs));
  const sh = rs[0].search ? Object.entries(rs[0].search.shapes).map(([k, v]: any) => `${k} ${v.m}x${v.k}`).join(', ') + `; admit=${rs[0].search.admitFactor === null ? '∞' : rs[0].search.admitFactor + 'C'}` : '';
  console.log(`| ${label} | **${s(m)}s** (×${(base / m).toFixed(2)}) | ${rs.map((r) => s(r.wallMs)).join(' / ')} | ${s(e)}s | ${err(e, m)} | ${s(rs[0].lbMs)}s | ${sh} |`);
}

if (strat.some((r) => r.est_flat !== undefined)) {
  console.log('\n### the same plans estimated with unit durations that do not depend on k (the stretch f(n) ignored)\n\n| strategy | actual (median) | estimated | error | flat | error |\n|---|---:|---:|---:|---:|---:|');
  for (const [label, rs] of group(strat, (r) => r.label)) {
    const m = median(rs.map((r) => r.wallMs));
    const e = median(rs.map((r) => r.estMs));
    const f = median(rs.map((r) => r.est_flat));
    console.log(`| ${label} | ${s(m)}s | ${s(e)}s | ${err(e, m)} | ${s(f)}s | ${err(f, m)} |`);
  }
}

console.log('\n### the same runs, estimated under each CPU model (sequential and parallel do not depend on the model)\n');
console.log('| strategy | actual (median) | workers (k cores) | util (busy workers) | learned (busy workers x w) |\n|---|---:|---:|---:|---:|');
for (const [label, rs] of group(strat.filter((r) => r.est_workers !== undefined), (r) => r.label)) {
  const m = median(rs.map((r) => r.wallMs));
  const cell = (k: string) => {
    const e = median(rs.map((r) => r[k]));
    return `${s(e)}s (${err(e, m)})`;
  };
  console.log(`| ${label} | ${s(m)}s | ${cell('est_workers')} | ${cell('est_util')} | ${cell('est_learned')} |`);
}

const batches = b.rows.filter((r) => r.exp === 'batch' && r.parent.startsWith('strategy/') && r.weight !== undefined && !r.cold);
console.log('\n### cores per busy worker (strategy runs, every warm batch)\n\n| suite | batches | median | min – max | wanted cores per worker (median) |\n|---|---:|---:|---|---:|');
for (const [suite, rs] of group(batches, (r) => r.suite)) {
  const ws = rs.map((r) => r.weight);
  console.log(`| ${suite} | ${rs.length} | ${median(ws).toFixed(2)} | ${Math.min(...ws).toFixed(2)} – ${Math.max(...ws).toFixed(2)} | ${median(rs.map((r) => r.cores / r.workers)).toFixed(2)} |`);
}

const hasRate = batches.some((r) => r.rate !== undefined);
if (hasRate) {
  console.log('\n### cores per busy worker by the measured rate of the batch (strategy runs, warm)\n\n| rate | ' + [...new Set(batches.map((r) => r.suite))].join(' | ') + ' |\n|---|' + [...new Set(batches.map((r) => r.suite))].map(() => '---:').join('|') + '|');
  for (const [lo, hi] of [[0.8, 1.01], [0.5, 0.8], [0, 0.5]]) {
    const g = group(batches.filter((r) => r.rate >= lo && r.rate < hi), (r) => r.suite);
    console.log(`| ${lo}–${hi > 1 ? 1 : hi} | ` + [...new Set(batches.map((r) => r.suite))].map((s) => (g.get(s) ? `${median(g.get(s)!.map((r) => r.weight)).toFixed(2)} (${g.get(s)!.length})` : '-')).join(' | ') + ' |');
  }
  console.log('\n### measured rate vs the model\'s uniform rate (strategy runs)\n\n| strategy | batches | median measured rate | median model rate | median CPU share (plain) |\n|---|---:|---:|---:|---:|');
  for (const [parent, rs] of group(batches.filter((r) => r.rate !== undefined), (r) => r.parent.slice('strategy/'.length)))
    console.log(`| ${parent} | ${rs.length} | ${median(rs.map((r) => r.rate)).toFixed(2)} | ${median(rs.map((r) => r.modelRate)).toFixed(2)} | ${median(rs.map((r) => r.share)).toFixed(2)} |`);
}
console.log('\n### model rate vs measured CPU share (strategy runs)\n\n| strategy | batches | median share | median model rate | median abs difference |\n|---|---:|---:|---:|---:|');
for (const [parent, rs] of group(batches.filter((r) => r.share !== undefined), (r) => r.parent.slice('strategy/'.length))) {
  console.log(`| ${parent} | ${rs.length} | ${median(rs.map((r) => r.share)).toFixed(2)} | ${median(rs.map((r) => r.modelRate)).toFixed(2)} | ${median(rs.map((r) => Math.abs(r.share - r.modelRate))).toFixed(2)} |`);
}

console.log('\n### drivers (playwright, no CPU work)\n\n| setup | wall (median) | batches only | browser service startup | CPU per batch (median), of which browser service | runs |\n|---|---:|---:|---:|---|---|');
const drv = b.rows.filter((r) => r.exp === 'driver' && !r.warmup);
for (const [label, rs] of group(drv, (r) => r.label)) {
  const bs = rs.map((r) => r.browserStartupMs).filter((x) => x !== null);
  const cpu = rs.flatMap((r) => (r.cpu ?? []).filter((c: any) => c.cpuMs !== undefined));
  const cpuCell = cpu.length ? `${s(median(cpu.map((c: any) => c.cpuMs + c.serviceCpuMs)))}s, ${s(median(cpu.map((c: any) => c.serviceCpuMs)))}s` : '-';
  console.log(`| ${label} | ${(median(rs.map((r) => r.wallMs)) / 1000).toFixed(2)}s | ${(median(rs.map((r) => r.batchSpanMs)) / 1000).toFixed(2)}s | ${bs.length ? (median(bs) / 1000).toFixed(2) + 's' : '-'} | ${cpuCell} | ${rs.map((r) => (r.wallMs / 1000).toFixed(2)).join(' / ')} |`);
}

const ticks = b.rows.filter((r) => r.samplerTickMs !== undefined).map((r) => r.samplerTickMs);
if (ticks.length) console.log(`\nsampler: ${median(ticks).toFixed(1)}ms per tick (median over runs), every 200ms`);

console.log('\n### analysis\n\n```\n' + b.analysis + '\n```');
for (const [k, g] of Object.entries(b.gantts)) console.log(`\n#### ${k}\n\n\`\`\`\n${g}\n\`\`\``);
