// run --status github: the verdict as a commit status as soon as it is known (src/status.ts, §85)

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { githubStatusTarget, postStatus, statusDescription, statusPoster } from '../src/status.ts';
import { tempDir } from './tmp.ts';

interface Posted {
  at: number;
  url: string;
  auth: string;
  body: { state: string; context: string; description: string; target_url?: string };
}

/** a GitHub API that takes statuses (after delayMs; with this HTTP status) */
async function api(o: { status?: number; delayMs?: number } = {}) {
  const posted: Posted[] = [];
  const server = createServer((req, res) => {
    let data = '';
    req.on('data', (d) => (data += d));
    req.on('end', () => {
      posted.push({ at: Date.now(), url: `${req.method} ${req.url}`, auth: req.headers.authorization ?? '', body: JSON.parse(data || '{}') });
      setTimeout(() => {
        res.statusCode = o.status ?? 201;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(o.status && o.status >= 400 ? { message: 'Resource not accessible by integration' } : { id: posted.length }));
      }, o.delayMs ?? 0);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, posted, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const ciEnv = (url: string) => ({ GITHUB_API_URL: url, PPR_STATUS_TOKEN: 't0ken', GITHUB_TOKEN: 'not-this', GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'merge0', PPR_STATUS_SHA: 'head1', GITHUB_RUN_ID: '9', GITHUB_SERVER_URL: 'https://gh.example' });

test('githubStatusTarget: the pull request head, the run page; what is missing', () => {
  assert.deepEqual(githubStatusTarget(ciEnv('https://api.example/')), {
    api: 'https://api.example',
    repo: 'o/r',
    sha: 'head1',
    token: 't0ken',
    context: 'ppr',
    targetUrl: 'https://gh.example/o/r/actions/runs/9',
  });
  assert.equal((githubStatusTarget({ GITHUB_TOKEN: 'x', GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 's', PPR_STATUS_CONTEXT: 'ci/ppr' }) as { sha: string; context: string }).sha, 's');
  assert.equal((githubStatusTarget({ GITHUB_TOKEN: 'g', GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 's' }) as { token: string }).token, 'g');
  assert.deepEqual(githubStatusTarget({ GITHUB_REPOSITORY: 'o/r' }), { missing: ['PPR_STATUS_TOKEN or GITHUB_TOKEN', 'PPR_STATUS_SHA or GITHUB_SHA'] });
  assert.equal(statusDescription('x'.repeat(200)).length, 140);
});

test('postStatus and statusPoster: in order, each after the one before; a refusal is a warning', async () => {
  const gh = await api({ delayMs: 100 });
  try {
    const t = githubStatusTarget(ciEnv(gh.url)) as Exclude<ReturnType<typeof githubStatusTarget>, { missing: string[] }>;
    const warned: string[] = [];
    const p = statusPoster(t, (l) => warned.push(l));
    p.post('pending', 'running');
    p.post('failure', 'a failed');
    assert.equal(p.last(), 'failure');
    await p.done();
    assert.deepEqual(
      gh.posted.map((x) => [x.url, x.auth, x.body.state, x.body.context, x.body.target_url]),
      [
        ['POST /repos/o/r/statuses/head1', 'Bearer t0ken', 'pending', 'ppr', 'https://gh.example/o/r/actions/runs/9'],
        ['POST /repos/o/r/statuses/head1', 'Bearer t0ken', 'failure', 'ppr', 'https://gh.example/o/r/actions/runs/9'],
      ],
    );
    // the second only once the first was answered
    assert.ok(gh.posted[1].at - gh.posted[0].at >= 90, `${gh.posted[1].at - gh.posted[0].at}`);
    assert.deepEqual(warned, []);
  } finally {
    await gh.close();
  }
  const denied = await api({ status: 403 });
  try {
    const t = githubStatusTarget(ciEnv(denied.url)) as Exclude<ReturnType<typeof githubStatusTarget>, { missing: string[] }>;
    assert.equal(await postStatus(t, 'success', 'ok'), '403 Resource not accessible by integration');
    assert.match((await postStatus({ ...t, api: 'http://127.0.0.1:1' }, 'success', 'ok'))!, /fetch failed|ECONNREFUSED/);
  } finally {
    await denied.close();
  }
});

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

/** ppr run (in its own process, the server answering in this one); when it ended */
function run(dir: string, args: string[], env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string; endedAt: number }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [cli, 'run', '--config', join(dir, 'cfg.json'), ...args], { cwd: dir, env: { ...process.env, ...env } });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (code) => resolve({ code, stdout, stderr, endedAt: Date.now() }));
  });
}

/** a TAP runner over unit files {"ms", "fail"}: a then b on one worker */
function project(units: Record<string, { ms: number; fail?: boolean }>) {
  const dir = tempDir('proctor-status-');
  writeFileSync(
    join(dir, 'cfg.json'),
    JSON.stringify({ cores: 1, services: [], suites: [{ name: 's', adapter: 'command', cwd: '.', defaultWorkers: 1, maxWorkers: 1, command: { run: ['node', 't.mjs', '{units}'], discover: { glob: '*.t' }, format: 'tap' } }] }),
  );
  writeFileSync(
    join(dir, 't.mjs'),
    [
      "import { readFileSync, writeFileSync } from 'node:fs';",
      "writeFileSync('seen-env.json', JSON.stringify({ token: process.env.PPR_STATUS_TOKEN ?? null, github: process.env.GITHUB_TOKEN ?? null }));",
      "console.log('TAP version 13');",
      'let n = 0;',
      'let bad = false;',
      'for (const f of process.argv.slice(2)) {',
      "  const u = JSON.parse(readFileSync(f, 'utf8'));",
      '  await new Promise((r) => setTimeout(r, u.ms));',
      '  bad ||= !!u.fail;',
      "  console.log(`${u.fail ? 'not ok' : 'ok'} ${++n} - ${f}`);",
      '}',
      'console.log(`1..${n}`);',
      'process.exitCode = bad ? 1 : 0;',
      '',
    ].join('\n'),
  );
  for (const [name, u] of Object.entries(units)) writeFileSync(join(dir, name), JSON.stringify(u));
  return dir;
}

test('run --status github: pending, then failure as soon as a test fails for good, before the run ends; a pass: success', async () => {
  const gh = await api();
  try {
    // a fails at 0.3s, b runs 1.5s more: the failure is posted while b runs
    const dir = project({ 'a.t': { ms: 300, fail: true }, 'b.t': { ms: 1500 } });
    let r = await run(dir, ['--shapes', 's=1x1', '--status', 'github'], ciEnv(gh.url));
    assert.equal(r.code, 1, r.stderr);
    // the end: a failure still, with the counts and the first failure (§93)
    assert.deepEqual(
      gh.posted.map((x) => x.body.state),
      ['pending', 'failure', 'failure'],
    );
    assert.match(gh.posted[1].body.description, /^a\.t failed for good at 0\.\ds$/);
    assert.match(gh.posted[2].body.description, /^1 passed, 1 failed in [\d.]+s; first: a\.t at 0\.\ds$/);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'seen-env.json'), 'utf8')), { token: null, github: 'not-this' }, 'the tests do not see the status token');
    assert.ok(r.endedAt - gh.posted[1].at >= 1000, `posted ${r.endedAt - gh.posted[1].at}ms before the run ended`);
    // --bail says it stops
    gh.posted.length = 0;
    r = await run(dir, ['--shapes', 's=1x1', '--status', 'github', '--bail'], ciEnv(gh.url));
    assert.equal(r.code, 1, r.stderr);
    assert.match(gh.posted.at(-2)!.body.description, /failed for good at [\d.]+s \(stopping: --bail\)$/);
    assert.match(gh.posted.at(-1)!.body.description, /^0 passed, 1 failed in [\d.]+s; first: a\.t at [\d.]+s \(stopped: --bail\)$/);
    // all pass: success at the end, with the counts
    writeFileSync(join(dir, 'a.t'), JSON.stringify({ ms: 300 }));
    gh.posted.length = 0;
    r = await run(dir, ['--shapes', 's=1x1', '--status', 'github'], ciEnv(gh.url));
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(
      gh.posted.map((x) => [x.body.state, x.body.description.replace(/[\d.]+s$/, 'Ns')]),
      [
        ['pending', 'running the tests'],
        ['success', '2 passed, 0 failed in Ns'],
      ],
    );
  } finally {
    await gh.close();
  }
});

test('run --status github: refused or not configured, the run goes on and its exit code is the tests\'', async () => {
  const denied = await api({ status: 403 });
  try {
    const dir = project({ 'a.t': { ms: 50 } });
    let r = await run(dir, ['--status', 'github'], ciEnv(denied.url));
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /^status: could not post pending to o\/r@head1: 403 Resource not accessible by integration$/m);
    r = await run(dir, ['--status', 'github'], { PPR_STATUS_TOKEN: '', GITHUB_TOKEN: '', GITHUB_REPOSITORY: '', GITHUB_SHA: '', PPR_STATUS_SHA: '' });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /^status: none posted \(PPR_STATUS_TOKEN or GITHUB_TOKEN, GITHUB_REPOSITORY, PPR_STATUS_SHA or GITHUB_SHA not set\)$/m);
    r = await run(dir, ['--status', 'gitlab'], {});
    assert.equal(r.code, 2);
    assert.match(r.stderr, /--status: github, not gitlab/);
  } finally {
    await denied.close();
  }
});
