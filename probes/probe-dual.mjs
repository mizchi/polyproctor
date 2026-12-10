// One Chromium, two protocols: Playwright ws (for @playwright/test) + CDP (for e2e web engine)
import { chromium } from 'playwright-core';
import { createServer } from 'node:net';
const freePort = () => new Promise(r => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const exe = process.env.CHROMIUM ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const cdpPort = await freePort();
const t0 = performance.now();
const server = await chromium.launchServer({ executablePath: exe, args: [`--remote-debugging-port=${cdpPort}`] });
console.log('launchServer(full chromium) ms', (performance.now() - t0).toFixed(0));
const ver = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
console.log('cdp ws', ver.webSocketDebuggerUrl);
const a = await chromium.connect(server.wsEndpoint());
const b = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
const pa = await (await a.newContext()).newPage(); await pa.setContent('<p>A</p>');
const pb = await (await b.newContext()).newPage(); await pb.setContent('<p>B</p>');
console.log(await pa.textContent('p'), await pb.textContent('p'), 'contexts via cdp:', b.contexts().length);
await a.close(); await b.close();
for (let i = 0; i < 3; i++) { const t = performance.now(); const x = await chromium.launch({ executablePath: exe }); const pg = await x.newPage(); await pg.setContent('x'); console.log('cold launch+page ms', (performance.now() - t).toFixed(0)); await x.close(); }
for (let i = 0; i < 3; i++) { const t = performance.now(); const x = await chromium.connect(server.wsEndpoint()); const pg = await (await x.newContext()).newPage(); await pg.setContent('x'); console.log('connect+context+page ms', (performance.now() - t).toFixed(0)); await x.close(); }
await server.close();
