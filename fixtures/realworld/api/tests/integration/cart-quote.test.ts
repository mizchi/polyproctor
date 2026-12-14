import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import { FakeShipping } from '../helpers/fake-shipping.ts';
import { call, startTestServer } from '../helpers/test-server.ts';
import type { TestServer } from '../helpers/test-server.ts';

describe('cart and quote API', () => {
  let shipping: FakeShipping;
  let server: TestServer;

  before(async () => {
    shipping = await FakeShipping.start();
    server = await startTestServer({ shippingUrl: shipping.url });
  });
  after(async () => {
    await server.close();
    await shipping.close();
  });
  afterEach(() => {
    delete process.env.FAKE_PRICING_MODE;
    shipping.mode = 'ok';
  });

  /** Calls the API with a cart id. */
  const cart = (cartId: string, method: string, path: string, body?: unknown) => call(server.baseUrl, method, path, { body, headers: { 'x-cart-id': cartId } });

  /** A new cart holding `items`; returns its id. */
  async function newCart(items: [string, number][]): Promise<string> {
    let cartId = (await call(server.baseUrl, 'GET', '/api/cart')).headers.get('x-cart-id')!;
    for (const [sku, qty] of items) {
      const res = await cart(cartId, 'POST', '/api/cart', { sku, qty });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      cartId = res.body.id;
    }
    return cartId;
  }

  it('hands out a cart id and keeps using it', async () => {
    const fresh = await call(server.baseUrl, 'GET', '/api/cart');
    const cartId = fresh.headers.get('x-cart-id')!;
    assert.match(cartId, /^crt_/);
    assert.deepEqual(fresh.body, { id: cartId, region: 'US-CA', currency: 'USD', items: [], itemCount: 0, subtotalCents: 0 });
    assert.equal((await cart(cartId, 'GET', '/api/cart')).headers.get('x-cart-id'), cartId);
    const stale = await cart('crt_AAAAAAAAAAAAAAAAAAAAAA', 'GET', '/api/cart');
    assert.notEqual(stale.body.id, 'crt_AAAAAAAAAAAAAAAAAAAAAA');
  });

  it('adds, changes and removes lines, within the stock', async () => {
    const cartId = await newCart([['bk-001', 1], ['bk-004', 2]]);
    let res = await cart(cartId, 'POST', '/api/cart?region=DE', { sku: 'bk-001' });
    assert.equal(res.body.currency, 'EUR');
    assert.deepEqual(res.body.items.map((i: { sku: string; qty: number; unitPriceCents: number }) => [i.sku, i.qty, i.unitPriceCents]), [['bk-001', 2, 1563], ['bk-004', 2, 735]]);
    res = await cart(cartId, 'PATCH', '/api/cart', { sku: 'bk-004', qty: 5 });
    assert.equal(res.body.itemCount, 7);
    res = await cart(cartId, 'DELETE', '/api/cart?sku=bk-001');
    assert.deepEqual(res.body.items.map((i: { sku: string }) => i.sku), ['bk-004']);
    res = await cart(cartId, 'DELETE', '/api/cart');
    assert.equal(res.body.itemCount, 0);

    res = await cart(cartId, 'POST', '/api/cart', { sku: 'bk-006', qty: 1 });
    assert.equal(res.status, 409);
    assert.deepEqual(res.body.error, { code: 'insufficient_stock', message: 'The Harbor Promise is out of stock', details: { sku: 'bk-006', available: 0 } });
  });

  it('quotes the cart with the chosen shipping service and the coupons', async () => {
    const cartId = await newCart([['bk-001', 2], ['bk-004', 1]]);
    const standard = await cart(cartId, 'POST', '/api/quote', { region: 'US-CA', coupons: ['save10', 'BOGUS'] });
    assert.equal(standard.status, 200, JSON.stringify(standard.body));
    assert.deepEqual(
      { ...standard.body, shipping: { ...standard.body.shipping, options: standard.body.shipping.options.map((o: { service: string; costCents: number }) => [o.service, o.costCents]) } },
      {
        region: 'US-CA',
        date: '2026-12-14',
        currency: 'USD',
        subtotalCents: 4197,
        discountCents: 420,
        taxCents: 189,
        shippingCents: 599,
        totalCents: 4565,
        appliedCoupons: ['SAVE10'],
        rejectedCoupons: [{ code: 'BOGUS', reason: 'unknown' }],
        lines: [
          { sku: 'bk-001', qty: 2, unitPriceCents: 1699, subtotalCents: 3398, discountCents: 340, taxCents: 153, totalCents: 3211, title: 'The Winter Garden II' },
          { sku: 'bk-004', qty: 1, unitPriceCents: 799, subtotalCents: 799, discountCents: 80, taxCents: 36, totalCents: 755, title: 'The Winter Machine' },
        ],
        shipping: { service: 'standard', estimated: false, options: [['standard', 599], ['express', 1499]] },
      },
    );
    const express = await cart(cartId, 'POST', '/api/quote', { region: 'US-CA', coupons: ['SAVE10'], shippingService: 'express' });
    assert.equal(express.body.shippingCents, 1499);
    assert.equal(express.body.totalCents, 4565 - 599 + 1499);
    assert.equal(shipping.requests.length, 1, 'the second quote reused the shipping estimate');
  });

  it('quotes with flat-rate shipping when the shipping service fails', async () => {
    shipping.mode = 'server-error';
    const cartId = await newCart([['bk-010', 1]]);
    const res = await cart(cartId, 'POST', '/api/quote', { region: 'JP' });
    assert.equal(res.status, 200);
    assert.equal(res.body.currency, 'JPY');
    assert.equal(res.body.shipping.estimated, true);
    assert.equal(res.body.shippingCents, 1200);
  });

  it('maps pricing failures to 422 and 5xx', async (t) => {
    const cartId = await newCart([['bk-002', 1]]);
    const quote = () => cart(cartId, 'POST', '/api/quote', { region: 'US-NY' });
    await t.test('rejected (exit 2) is a 422', async () => {
      process.env.FAKE_PRICING_MODE = 'reject';
      const res = await quote();
      assert.equal(res.status, 422);
      assert.deepEqual(res.body.error, { code: 'quote_rejected', message: 'unsupported region' });
    });
    await t.test('a crash is a 502', async () => {
      process.env.FAKE_PRICING_MODE = 'crash';
      assert.equal((await quote()).body.error.code, 'pricing_crashed');
    });
    await t.test('an empty cart is a 409', async () => {
      const empty = await cart(await newCart([]), 'POST', '/api/quote', { region: 'US-NY' });
      assert.equal(empty.status, 409);
      assert.equal(empty.body.error.code, 'cart_empty');
    });
  });

  it('refuses bodies that are not JSON, not an object, or too large', async () => {
    const post = (body: string, contentType = 'application/json') =>
      fetch(`${server.baseUrl}/api/quote`, { method: 'POST', headers: { 'content-type': contentType }, body }).then(async (r) => ({ status: r.status, body: (await r.json()) as { error: { code: string } } }));
    assert.deepEqual((await post('{"region":')).body.error.code, 'invalid_json');
    assert.equal((await post('region=US-CA', 'application/x-www-form-urlencoded')).status, 415);
    assert.equal((await post('[]')).body.error.code, 'invalid_request');
    const huge = await post(JSON.stringify({ region: 'US-CA', padding: 'x'.repeat(70_000) }));
    assert.equal(huge.status, 413);
    assert.equal(huge.body.error.code, 'payload_too_large');
  });
});

describe('quote API without PRICING_BIN', () => {
  it('answers 503 pricing_unavailable', async () => {
    const server = await startTestServer({ pricingBin: null });
    try {
      const added = await call(server.baseUrl, 'POST', '/api/cart', { body: { sku: 'bk-001' } });
      const res = await call(server.baseUrl, 'POST', '/api/quote', { body: { region: 'US-CA' }, headers: { 'x-cart-id': added.body.id } });
      assert.equal(res.status, 503);
      assert.equal(res.body.error.code, 'pricing_unavailable');
    } finally {
      await server.close();
    }
  });
});
