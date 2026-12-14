#!/usr/bin/env node
// The stack for the browser tests and for local development, as `docker compose up` would be: builds
// the delivery service (go build), starts it and then the API on free ports, and prints
//
//   stack ready at http://127.0.0.1:<port>
//
// once the API listens (ppr's "stack" service waits for that line). SIGTERM or SIGINT stops both.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const bin = join(root, 'delivery', '.bin');
mkdirSync(bin, { recursive: true });
execFileSync('go', ['build', '-o', join(bin, 'delivery'), './cmd/delivery'], { cwd: join(root, 'delivery'), stdio: ['ignore', 'inherit', 'inherit'] });

const children = [];
const stop = () => {
  for (const c of children) c.kill('SIGTERM');
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

/** start a process and wait for the line that says where it listens */
function start(cmd, args, opts, re) {
  return new Promise((resolve, reject) => {
    const c = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(c);
    let out = '';
    c.stdout.on('data', (d) => {
      out += d;
      const m = out.match(re);
      if (m) resolve(m[1]);
    });
    c.on('exit', (code) => reject(new Error(`${cmd} exited with ${code}`)));
  });
}

const delivery = await start(join(bin, 'delivery'), ['-addr', '127.0.0.1:0'], {}, /listening on (http:\/\/\S+)/);
const api = await start(process.execPath, [join(root, 'api', 'src', 'server.ts'), '--port', '0'], { env: { ...process.env, DELIVERY_URL: delivery } }, /listening on (http:\/\/\S+)/);
console.log(`stack ready at ${api}`);
