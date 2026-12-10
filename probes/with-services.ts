// Start services, then run a command with their env. Probe helper.
// usage: node probes/with-services.ts <cwd> -- <cmd...>
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { startService } from '../src/services.ts';
const sep = process.argv.indexOf('--');
const cwd = process.argv[2];
const argv = process.argv.slice(sep + 1);
const root = new URL('..', import.meta.url).pathname;
const svcs = await Promise.all([
  startService({ name: 'browser', kind: 'browser', executablePath: '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome' }, root),
  startService({ name: 'web', kind: 'static', dir: 'fixtures/app' }, root),
]);
const env = Object.assign({}, process.env, ...svcs.map((s) => s.env));
console.error('services', svcs.map((s) => `${s.name}:${s.startupMs.toFixed(0)}ms`).join(' '));
// async spawn: the services live in this process, a sync spawn would block them
const child = spawn(argv[0], argv.slice(1), { cwd, env, stdio: 'inherit' });
const [code] = await once(child, 'exit');
for (const s of svcs) await s.stop();
process.exit(code ?? 1);
