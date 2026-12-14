import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { CartService } from '../src/cart.ts';
import { Database } from '../src/db.ts';
import { ConflictError, NotFoundError } from '../src/errors.ts';
import { ManualClock, testCatalog } from './helpers/fixtures.ts';

const conflict = (code: string) => (err: unknown) => err instanceof ConflictError && err.code === code;

describe('CartService', () => {
  let carts: CartService;
  let cartId: string;

  beforeEach(() => {
    carts = new CartService({ db: new Database(), catalog: testCatalog(), clock: new ManualClock().now });
    cartId = carts.open(undefined);
  });

  it('opens a new cart unless given the id of an existing one', () => {
    assert.match(cartId, /^crt_[\w-]{22}$/);
    assert.equal(carts.open(cartId), cartId);
    const stale = carts.open('crt_AAAAAAAAAAAAAAAAAAAAAA');
    assert.notEqual(stale, 'crt_AAAAAAAAAAAAAAAAAAAAAA');
    assert.notEqual(carts.open('not-a-cart-id'), cartId);
  });

  it('adds to a line, sets and removes quantities, keeping the order lines were added in', () => {
    carts.add(cartId, 'bk-003', 1);
    carts.add(cartId, 'bk-001', 2);
    carts.add(cartId, 'bk-003', 2);
    assert.deepEqual(carts.lines(cartId), [{ sku: 'bk-003', qty: 3 }, { sku: 'bk-001', qty: 2 }]);
    carts.setQty(cartId, 'bk-001', 5);
    carts.setQty(cartId, 'bk-003', 0);
    assert.deepEqual(carts.lines(cartId), [{ sku: 'bk-001', qty: 5 }]);
    carts.remove(cartId, 'bk-001');
    carts.remove(cartId, 'bk-001');
    assert.deepEqual(carts.lines(cartId), []);
  });

  it('refuses unknown books, more than the stock and more than 99 of a book', () => {
    assert.throws(() => carts.add(cartId, 'bk-999', 1), NotFoundError);
    assert.throws(() => carts.add(cartId, 'bk-006', 1), conflict('insufficient_stock')); // stock 0
    carts.add(cartId, 'bk-009', 3); // stock 3
    assert.throws(() => carts.add(cartId, 'bk-009', 1), conflict('insufficient_stock'));
    assert.deepEqual(carts.lines(cartId), [{ sku: 'bk-009', qty: 3 }]);

    const big = new CartService({ db: new Database(), catalog: testCatalog() });
    const id = big.open(undefined);
    big.add(id, 'bk-001', 32);
    assert.throws(() => big.setQty(id, 'bk-001', 100), conflict('quantity_limit'));
  });

  it('prices the cart in the currency of a region', () => {
    carts.add(cartId, 'bk-001', 2); // 1699 USD cents
    carts.add(cartId, 'bk-004', 1); // 799
    const usd = carts.view(cartId, 'US-NY');
    assert.equal(usd.currency, 'USD');
    assert.equal(usd.subtotalCents, 2 * 1699 + 799);
    assert.equal(usd.itemCount, 3);
    assert.deepEqual(usd.items[0], {
      sku: 'bk-001', title: 'The Winter Garden II', author: 'Jun Moreau', category: 'fiction', qty: 2, unitPriceCents: 1699, lineTotalCents: 3398, stock: 32,
    });
    const jpy = carts.view(cartId, 'JP');
    assert.equal(jpy.currency, 'JPY');
    assert.deepEqual(jpy.items.map((i) => i.unitPriceCents), [2550, 1200]);
    assert.equal(jpy.subtotalCents, 2 * 2550 + 1200);
  });

  it('clears a cart and keeps it usable', () => {
    carts.add(cartId, 'bk-001', 1);
    carts.clear(cartId);
    assert.deepEqual(carts.view(cartId, 'DE').items, []);
    assert.equal(carts.open(cartId), cartId);
  });
});
