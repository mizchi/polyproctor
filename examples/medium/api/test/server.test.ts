import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { app } from '../src/server.ts';

async function withServer(fn: (base: string) => Promise<void>) {
  const server = app(async (postcode) => (postcode.startsWith('1') ? 300 : 600));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

test('GET /api/menu?without= filters by allergy', async () => {
  await withServer(async (base) => {
    const body = (await (await fetch(`${base}/api/menu?without=fish`)).json()) as { items: { sku: string }[] };
    assert.ok(!body.items.some((i) => i.sku === 'bento-salmon'));
  });
});

test('POST /api/quote prices a cart with the fee for its postcode', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/quote`, { method: 'POST', body: JSON.stringify({ lines: [{ sku: 'onigiri-ume', qty: 2 }], postcode: '150-0001' }) });
    assert.equal(((await res.json()) as { total: number }).total, 660);
  });
});

test('a bad cart is a 400', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/quote`, { method: 'POST', body: JSON.stringify({ lines: [], postcode: '150-0001' }) });
    assert.equal(res.status, 400);
  });
});
