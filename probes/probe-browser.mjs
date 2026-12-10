// launchServer / connect / bind() (1.59) against the preinstalled Chromium headless shell.
import { chromium } from 'playwright-core';
const exe = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const t0 = performance.now();
const server = await chromium.launchServer({ executablePath: exe, args: ['--remote-debugging-port=0'] , headless: true});
const t1 = performance.now();
console.log('launchServer ms', (t1 - t0).toFixed(0), server.wsEndpoint());
const b = await chromium.connect(server.wsEndpoint());
const t2 = performance.now();
console.log('connect ms', (t2 - t1).toFixed(0), 'version', b.version());
const ctx = await b.newContext(); const p = await ctx.newPage(); await p.setContent('<h1>hi</h1>'); console.log(await p.textContent('h1'));
await ctx.close();
// bind() experiment (1.59+)
try {
  const r = await b.bind('probe', { host: '127.0.0.1', port: 0 });
  console.log('bind ->', r);
} catch (e) { console.log('bind error:', e.message.split('\n')[0]); }
await b.close();
// local launch timing
const t3 = performance.now();
const lb = await chromium.launch({ executablePath: exe });
console.log('launch ms', (performance.now() - t3).toFixed(0));
await lb.close();
await server.close();
