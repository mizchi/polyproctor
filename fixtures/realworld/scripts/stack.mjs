#!/usr/bin/env node
// The bookshop's stack for end-to-end tests and local development, as `docker compose up` would be:
// builds the pricing CLI (cargo build) and the shipping service (go build), starts shipping and then
// the api (which serves web/) on free ports, and prints
//
//   stack ready at http://127.0.0.1:<port>
//
// once the api listens. SIGTERM or SIGINT stops both. --no-build starts what was built before.
//
//   node scripts/stack.mjs [--no-build]

import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const children = [];
let stopping = false;

function stop(code) {
  stopping = true;
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
  setTimeout(() => process.exit(code), 200).unref();
  if (children.every((c) => c.exitCode !== null)) process.exit(code);
}
process.on('SIGTERM', () => stop(0));
process.on('SIGINT', () => stop(0));

/** run a build step to its end; its output goes to stderr */
function build(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    // stdout is for the ready line: a build's output goes to stderr
    const p = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.pipe(process.stderr);
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(' ')} (in ${cwd}) exited ${code}`))));
  });
}

/** start a long-running process and wait for the line that says where it listens */
function start(name, cmd, args, opts, ready) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(p);
    let out = '';
    const on = (d) => {
      process.stderr.write(`[${name}] ${d}`);
      out += d;
      const m = ready.exec(out);
      if (m) resolve(m[1]);
    };
    p.stdout.on('data', on);
    p.stderr.on('data', (d) => process.stderr.write(`[${name}] ${d}`));
    p.on('error', reject);
    p.on('exit', (code) => {
      if (!stopping) {
        process.stderr.write(`[${name}] exited (${code})\n`);
        reject(new Error(`${name} exited (${code})`));
        stop(1);
      }
    });
  });
}

try {
  const bin = join(root, 'shipping', '.bin');
  if (!process.argv.includes('--no-build')) {
    mkdirSync(bin, { recursive: true });
    await Promise.all([
      build('cargo', ['build', '--quiet', '--bin', 'pricing'], join(root, 'pricing')),
      build('go', ['build', '-o', join(bin, 'shipping'), './cmd/shipping'], join(root, 'shipping')),
    ]);
  }
  const shipping = await start('shipping', join(bin, 'shipping'), [], { cwd: join(root, 'shipping'), env: { ...process.env, PORT: '0' } }, /shipping listening on (http:\/\/\S+)/);
  const api = await start(
    'api',
    process.execPath,
    ['src/main.ts'],
    {
      cwd: join(root, 'api'),
      env: { ...process.env, PORT: '0', PRICING_BIN: join(root, 'pricing', 'target', 'debug', 'pricing'), SHIPPING_URL: shipping, WEB_DIR: join(root, 'web'), TOKEN_SECRET: process.env.TOKEN_SECRET ?? 'dev-secret' },
    },
    /api listening on (http:\/\/\S+)/,
  );
  process.stdout.write(`stack ready at ${api}\n`);
} catch (e) {
  process.stderr.write(`stack: ${e.message}\n`);
  stop(1);
}
