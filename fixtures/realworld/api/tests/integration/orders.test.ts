import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { compileSchema } from '../../src/schema.ts';
import type { JsonSchema } from '../../src/schema.ts';
import { ORDER_SCHEMA_PATH } from '../helpers/fixtures.ts';
import { call, loginAs, startTestServer } from '../helpers/test-server.ts';
import type { TestServer } from '../helpers/test-server.ts';

describe('login, checkout and orders API', () => {
  let server: TestServer;
  let alice: Record<string, string>;

  before(async () => {
    server = await startTestServer();
    alice = await loginAs(server.baseUrl);
  });
  after(() => server.close());

  /** A cart holding `items`; returns its id. */
  async function cartWith(items: [string, number][]): Promise<string> {
    let cartId = '';
    for (const [sku, qty] of items) cartId = (await call(server.baseUrl, 'POST', '/api/cart', { body: { sku, qty }, headers: cartId ? { 'x-cart-id': cartId } : {} })).body.id;
    return cartId;
  }

  const checkout = (cartId: string, auth: Record<string, string>, body: unknown = { region: 'US-CA', coupons: ['SAVE10'] }) =>
    call(server.baseUrl, 'POST', '/api/orders', { body, headers: { 'x-cart-id': cartId, ...auth } });

  it('logs in with a demo account and refuses wrong passwords', async () => {
    const ok = await call(server.baseUrl, 'POST', '/api/login', { body: { email: 'chika@example.com', password: 'origami' } });
    assert.equal(ok.status, 200);
    assert.match(ok.body.token, /^[\w-]+\.[\w-]+$/);
    assert.equal(ok.body.expiresAt, '2026-12-15T09:30:00.000Z');
    assert.deepEqual(ok.body.customer, { id: 'cus_0003', email: 'chika@example.com', name: 'Chika Castillo' });
    const bad = await call(server.baseUrl, 'POST', '/api/login', { body: { email: 'chika@example.com', password: 'paper' } });
    assert.equal(bad.status, 401);
    assert.equal(bad.body.error.code, 'invalid_credentials');
  });

  it('requires a valid login for orders', async () => {
    assert.equal((await call(server.baseUrl, 'GET', '/api/orders')).body.error.code, 'login_required');
    const forged = await call(server.baseUrl, 'GET', '/api/orders', { headers: { authorization: 'Bearer eyJzdWIiOjF9.c2lnbmF0dXJl' } });
    assert.equal(forged.status, 401);
    assert.equal(forged.body.error.code, 'invalid_token');
  });

  it('places an order from the cart, empties the cart and takes the stock', async () => {
    const cartId = await cartWith([['bk-009', 2], ['bk-011', 1]]);
    const res = await checkout(cartId, alice);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.headers.get('location'), `/api/orders/${res.body.orderId}`);
    assert.match(res.body.orderId, /^ord_\d{6}$/);
    assert.equal(res.body.customerId, 'cus_0001');
    assert.equal(res.body.status, 'placed');
    assert.equal(res.body.placedAt, '2026-12-14T09:30:00Z');
    assert.deepEqual(res.body.coupons, ['SAVE10']);
    // flat-rate shipping (no SHIPPING_URL): 799; fake pricing: 10% off, 5% tax
    assert.deepEqual([res.body.subtotalCents, res.body.discountCents, res.body.taxCents, res.body.shippingCents, res.body.totalCents], [4797, 480, 216, 799, 5332]);
    assert.deepEqual((await call(server.baseUrl, 'GET', '/api/cart', { headers: { 'x-cart-id': cartId } })).body.items, []);
    assert.equal((await call(server.baseUrl, 'GET', '/api/books/bk-009')).body.stock, 1);
    assert.equal((await checkout(cartId, alice)).body.error.code, 'cart_empty');
  });

  it("lists the customer's own orders and hides everybody else's", async () => {
    const placed = (await checkout(await cartWith([['bk-012', 1]]), alice)).body;
    const list = await call(server.baseUrl, 'GET', '/api/orders', { headers: alice });
    assert.equal(list.body.orders[0].orderId, placed.orderId, 'newest first');
    assert.ok(list.body.orders.every((o: { customerId: string }) => o.customerId === 'cus_0001'));
    assert.equal((await call(server.baseUrl, 'GET', `/api/orders/${placed.orderId}`, { headers: alice })).body.items[0].sku, 'bk-012');

    const bob = await loginAs(server.baseUrl, 'bob@example.com', 'builder123');
    assert.deepEqual((await call(server.baseUrl, 'GET', '/api/orders', { headers: bob })).body.orders, []);
    assert.equal((await call(server.baseUrl, 'GET', `/api/orders/${placed.orderId}`, { headers: bob })).status, 404);
    assert.equal((await call(server.baseUrl, 'POST', `/api/orders/${placed.orderId}/cancel`, { headers: bob })).status, 404);
  });

  it('cancels an order once and puts the books back', async () => {
    const stock = async () => (await call(server.baseUrl, 'GET', '/api/books/bk-020')).body.stock;
    const before = await stock();
    const order = (await checkout(await cartWith([['bk-020', 3]]), alice)).body;
    assert.equal(await stock(), before - 3);
    const cancelled = await call(server.baseUrl, 'POST', `/api/orders/${order.orderId}/cancel`, { headers: alice });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.status, 'cancelled');
    assert.equal(await stock(), before);
    const again = await call(server.baseUrl, 'POST', `/api/orders/${order.orderId}/cancel`, { headers: alice });
    assert.equal(again.status, 409);
    assert.deepEqual(again.body.error.details, { from: 'cancelled', to: 'cancelled' });
  });

  it('exports every order as JSONL in the shape of order.schema.json', async () => {
    await checkout(await cartWith([['bk-030', 1], ['bk-031', 2]]), alice, { region: 'JP' });
    const res = await fetch(`${server.baseUrl}/api/export/orders.jsonl`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/x-ndjson; charset=utf-8');
    const lines = (await res.text()).trimEnd().split('\n').map((l) => JSON.parse(l));
    assert.ok(lines.length >= 4);
    const validate = compileSchema(JSON.parse(readFileSync(ORDER_SCHEMA_PATH, 'utf8')) as JsonSchema);
    for (const line of lines) assert.deepEqual(validate(line), [], line.orderId);
    assert.deepEqual(lines.map((l) => l.orderId), lines.map((l) => l.orderId).sort());
    const jp = lines.at(-1);
    assert.equal(jp.currency, 'JPY');
    assert.ok(lines.some((l) => l.status === 'cancelled'));
  });
});
