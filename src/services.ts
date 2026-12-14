// Services: long-lived drivers the orchestrator owns so that runners don't
// each pay for them. A service exports env vars; a suite that declares it
// gets them. The contract with runners is env only:
//
//   browser -> PW_TEST_CONNECT_WS_ENDPOINT  (@playwright/test reads it natively:
//                                            workers connect instead of launching)
//              PROCTOR_CDP_ENDPOINT             (npm e2e: web({ connect: { cdpEndpoint } }))
//   static  -> PROCTOR_BASE_URL
//   command -> whatever `exports` says, filled from named groups of `ready`
//              (same idea as Playwright's webServer.wait named groups)

import { spawn } from 'node:child_process';
import { pathFor } from './adapters.ts';
import { createReadStream, existsSync, statSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve } from 'node:path';
import type { ServiceSpec } from './model.ts';

export interface RunningService {
  name: string;
  env: Record<string, string>;
  /** wall time from start() to ready */
  startupMs: number;
  /** root process, for CPU accounting (none for services that live in this process) */
  pid?: number;
  stop(): Promise<void>;
}

// node:net and node:http load when a service needs them, not with the CLI (about 10ms of every run)
export const freePort = async () => {
  const { createServer: createNetServer } = await import('node:net');
  return new Promise<number>((res, rej) => {
    const s = createNetServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => res(port));
    });
  });
};

const fill = (template: Record<string, string>, vars: Record<string, string>) =>
  Object.fromEntries(Object.entries(template).map(([k, v]) => [k, v.replace(/\{(\w+)\}/g, (_, g) => vars[g] ?? '')]));

export async function startService(spec: ServiceSpec, root: string): Promise<RunningService> {
  const t0 = performance.now();
  const done = (env: Record<string, string>, stop: () => Promise<void>, pid?: number): RunningService => ({
    name: spec.name,
    env: spec.exports ? { ...env, ...fill(spec.exports, env) } : env,
    startupMs: performance.now() - t0,
    stop,
    pid,
  });

  if (spec.kind === 'browser') {
    const { chromium } = await import('playwright-core');
    const cdpPort = await freePort();
    const executablePath = spec.executablePath ?? process.env.PROCTOR_CHROMIUM;
    // One Chromium, two protocols: the Playwright server endpoint for @playwright/test
    // and a CDP port for engines that attach over CDP (npm e2e's web engine).
    const server = await chromium.launchServer({
      ...(executablePath ? { executablePath } : {}),
      args: [`--remote-debugging-port=${cdpPort}`],
    });
    let cdp = '';
    for (let i = 0; i < 100 && !cdp; i++) {
      try {
        const v = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json()) as { webSocketDebuggerUrl: string };
        cdp = v.webSocketDebuggerUrl;
      } catch {
        await new Promise((r) => setTimeout(r, 20));
      }
    }
    if (!cdp) throw new Error(`browser service: CDP port ${cdpPort} never answered`);
    return done({ PW_TEST_CONNECT_WS_ENDPOINT: server.wsEndpoint(), PROCTOR_CDP_ENDPOINT: cdp }, () => server.close(), server.process().pid);
  }

  if (spec.kind === 'static') {
    const dir = resolve(root, spec.dir ?? '.');
    const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
    const { createServer } = await import('node:http');
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      let p = join(dir, decodeURIComponent(url.pathname));
      if (!p.startsWith(dir)) return void res.writeHead(403).end();
      if (existsSync(p) && statSync(p).isDirectory()) p = join(p, 'index.html');
      if (!existsSync(p)) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': types[extname(p)] ?? 'application/octet-stream' });
      createReadStream(p).pipe(res);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    return done({ PROCTOR_BASE_URL: `http://127.0.0.1:${port}` }, () => new Promise((r) => server.close(() => r())));
  }

  // generic command
  const [cmd, ...args] = spec.command ?? [];
  if (!cmd) throw new Error(`service ${spec.name}: command is empty`);
  const cwd = resolve(root, spec.cwd ?? '.');
  const child = spawn(cmd, args, { cwd, env: { ...process.env, PATH: pathFor(cwd) }, stdio: ['ignore', 'pipe', 'pipe'] });
  const re = new RegExp(spec.ready ?? '.');
  const vars = await new Promise<Record<string, string>>((res, rej) => {
    let buf = '';
    const onData = (d: Buffer) => {
      buf += d.toString();
      const m = re.exec(buf);
      if (m) res({ ...(m.groups ?? {}) });
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code) => rej(new Error(`service ${spec.name} exited (${code}) before ready:\n${buf}`)));
  });
  return done(
    vars,
    async () => {
      child.kill('SIGTERM');
    },
    child.pid,
  );
}
