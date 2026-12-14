import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { call, startTestServer } from '../helpers/test-server.ts';
import type { TestServer } from '../helpers/test-server.ts';

describe('catalog API', () => {
  let server: TestServer;
  let get: (path: string) => ReturnType<typeof call>;

  before(async () => {
    server = await startTestServer({ pricingBin: null });
    get = (path) => call(server.baseUrl, 'GET', path);
  });
  after(() => server.close());

  it('answers the health check', async () => {
    const res = await get('/healthz');
    assert.equal(res.status, 200);
    assert.equal(res.body, 'ok');
  });

  it('lists, searches, filters, sorts and pages books', async () => {
    const first = await get('/api/books');
    assert.equal(first.status, 200);
    assert.equal(first.body.total, 60);
    assert.equal(first.body.items.length, 12);
    assert.equal(first.body.currency, 'USD');
    assert.deepEqual(first.body.items[5], {
      sku: 'bk-006', title: 'The Harbor Promise', author: 'Farah Kim', category: 'fiction', priceCents: 1199, weightGrams: 753,
      isbn: '9784687991263', publishedYear: 2023, stock: 0, inStock: false, currency: 'USD',
    });

    const fiction = await get('/api/books?query=the&category=fiction&sort=price-desc&page=2&pageSize=5');
    assert.equal(fiction.body.page, 2);
    assert.ok(fiction.body.items.every((b: { category: string }) => b.category === 'fiction'));
    const prices = fiction.body.items.map((b: { priceCents: number }) => b.priceCents);
    assert.deepEqual(prices, [...prices].sort((a, b) => b - a));
  });

  it('prices books in the currency of the region', async () => {
    const res = await get('/api/books/bk-001?region=JP');
    assert.equal(res.status, 200);
    assert.equal(res.body.currency, 'JPY');
    assert.equal(res.body.priceCents, 2550);
    assert.equal((await get('/api/books?region=GB&pageSize=1')).body.items[0].priceCents, 1342);
  });

  it('answers 404 for unknown books and routes, 405 for wrong methods', async () => {
    const missing = await get('/api/books/bk-999');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, 'book_not_found');
    assert.equal((await get('/api/nothing-here')).body.error.code, 'not_found');
    const wrongMethod = await call(server.baseUrl, 'PUT', '/api/books');
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get('allow'), 'GET');
  });

  it('answers 400 with every problem of the query', async () => {
    const res = await get('/api/books?pageSize=500&sort=random');
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'invalid_request');
    assert.deepEqual(res.body.error.details.map((d: { path: string }) => d.path), ['sort', 'pageSize']);
  });
});
