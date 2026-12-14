import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { loadConfig } from '../../src/config.ts';
import { startTestServer } from '../helpers/test-server.ts';
import type { TestServer } from '../helpers/test-server.ts';

/** A raw GET, so the path reaches the server exactly as written (fetch would normalize `..`). */
function rawGet(baseUrl: string, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(`${baseUrl}${path}`, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode!, body }));
    });
    req.path = path;
    req.on('error', reject).end();
  });
}

describe('storefront static files', () => {
  let server: TestServer;
  const webDir = loadConfig({}).webDir;

  before(async () => {
    server = await startTestServer({ pricingBin: null });
  });
  after(() => server.close());

  it('serves index.html at the root', async () => {
    const res = await fetch(`${server.baseUrl}/`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const html = await res.text();
    assert.equal(html, readFileSync(`${webDir}/index.html`, 'utf8'));
    assert.match(html, /<script type="module" src="app.js"><\/script>/);
  });

  it('serves every module the page imports, as JavaScript', async () => {
    const pending = ['app.js'];
    const seen = new Set<string>();
    while (pending.length > 0) {
      const path = pending.pop()!;
      if (seen.has(path)) continue;
      seen.add(path);
      const res = await fetch(`${server.baseUrl}/${path}`);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get('content-type'), 'text/javascript; charset=utf-8', path);
      const source = await res.text();
      for (const [, spec] of source.matchAll(/^import .* from '(\.[^']+)';$/gm)) {
        pending.push(new URL(spec, `http://x/${path}`).pathname.slice(1));
      }
    }
    assert.ok(seen.has('views/cart.js') && seen.has('views/components.js'), [...seen].join(' '));
    const css = await fetch(`${server.baseUrl}/styles.css`);
    assert.equal(css.headers.get('content-type'), 'text/css; charset=utf-8');
  });

  it('answers HEAD and revalidates with the ETag', async () => {
    const head = await fetch(`${server.baseUrl}/styles.css`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('content-length')), readFileSync(`${webDir}/styles.css`).length);
    const etag = head.headers.get('etag')!;
    assert.match(etag, /^W\/"[0-9a-f]+-[0-9a-f]+"$/);
    const again = await fetch(`${server.baseUrl}/styles.css`, { headers: { 'if-none-match': etag } });
    assert.equal(again.status, 304);
  });

  it('answers 404 outside the web directory, for dotfiles and missing files, 405 for POST', async () => {
    for (const path of ['/nope.js', '/../api/package.json', '/%2e%2e/api/package.json', '/views/..%2f..%2fapi%2fpackage.json', '/.env']) {
      assert.equal((await rawGet(server.baseUrl, path)).status, 404, path);
    }
    assert.equal((await fetch(`${server.baseUrl}/index.html`, { method: 'POST' })).status, 405);
  });
});
