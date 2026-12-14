import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CartService } from '../src/cart.ts';
import { Database } from '../src/db.ts';
import { ConflictError, NotFoundError } from '../src/errors.ts';
import { canTransition, InvalidTransitionError, ORDER_STATUSES, OrderService } from '../src/orders.ts';
import type { CartPricer, OrderStatus } from '../src/orders.ts';
import type { PricedCart } from '../src/quote.ts';
import { ManualClock, testCatalog } from './helpers/fixtures.ts';

/** An order service over a fresh database, with a pricer that charges list price plus 599 shipping. */
function setup(options: { duringPricing?: (carts: CartService, cartId: string) => void } = {}) {
  const clock = new ManualClock();
  const db = new Database();
  const catalog = testCatalog();
  const carts = new CartService({ db, catalog, clock: clock.now });
  const pricer: CartPricer = {
    async price(cartId, opts): Promise<PricedCart> {
      const items = carts.lines(cartId).map(({ sku, qty }) => {
        const book = catalog.get(sku);
        return { sku, title: book.title, category: book.category, qty, unitPriceCents: book.priceCents };
      });
      if (items.length === 0) throw new ConflictError('cart_empty', 'The cart is empty');
      options.duringPricing?.(carts, cartId);
      const lines = items.map((i) => ({ sku: i.sku, qty: i.qty, unitPriceCents: i.unitPriceCents, subtotalCents: i.qty * i.unitPriceCents, discountCents: 0, taxCents: 0, totalCents: i.qty * i.unitPriceCents }));
      const subtotalCents = lines.reduce((s, l) => s + l.subtotalCents, 0);
      const quote = { currency: 'USD' as const, lines, subtotalCents, discountCents: 0, taxCents: 0, shippingCents: 599, totalCents: subtotalCents + 599, appliedCoupons: opts.coupons, rejectedCoupons: [] };
      const shipping = { destination: opts.region, currency: 'USD' as const, boxes: 1, weightGrams: 500, options: [], estimated: true };
      return { region: opts.region, currency: 'USD', date: '2026-12-14', shippingService: opts.shippingService, items, shipping, quote };
    },
  };
  const orders = new OrderService({ db, carts, catalog, pricer, clock: clock.now });
  const cartId = carts.open(undefined);
  return { clock, catalog, carts, orders, cartId };
}

const checkout = { region: 'US-CA' as const, coupons: ['SAVE10'], shippingService: 'standard' as const };

describe('order state machine', () => {
  it('allows exactly placed->shipped->delivered->refunded and placed->cancelled', () => {
    const allowed = new Set(['placed>shipped', 'placed>cancelled', 'shipped>delivered', 'delivered>refunded']);
    for (const from of ORDER_STATUSES) {
      for (const to of ORDER_STATUSES) assert.equal(canTransition(from, to), allowed.has(`${from}>${to}`), `${from} -> ${to}`);
    }
  });

  it('walks an order through fulfilment and refuses to go back', async () => {
    const { carts, orders, cartId, clock } = setup();
    carts.add(cartId, 'bk-002', 1);
    const order = await orders.place('cus_0001', cartId, checkout);
    const seen: OrderStatus[] = [];
    for (const status of ['shipped', 'delivered', 'refunded'] as const) {
      clock.advance(86_400_000);
      const moved = orders.transition(order.orderId, status);
      seen.push(moved.status);
      assert.ok(moved.updatedAt > moved.placedAt);
    }
    assert.deepEqual(seen, ['shipped', 'delivered', 'refunded']);
    assert.throws(() => orders.transition(order.orderId, 'placed'), (err) => err instanceof InvalidTransitionError && err.from === 'refunded' && err.status === 409);
  });
});

describe('OrderService', () => {
  it('places an order from the cart and the quote, takes the stock and empties the cart', async () => {
    const { carts, catalog, orders, cartId } = setup();
    carts.add(cartId, 'bk-001', 2);
    carts.add(cartId, 'bk-004', 1);
    const order = await orders.place('cus_0001', cartId, checkout);
    assert.deepEqual(order, {
      orderId: 'ord_000001',
      customerId: 'cus_0001',
      placedAt: '2026-12-14T09:30:00Z',
      updatedAt: '2026-12-14T09:30:00Z',
      status: 'placed',
      region: 'US-CA',
      currency: 'USD',
      shippingService: 'standard',
      subtotalCents: 4197,
      discountCents: 0,
      taxCents: 0,
      shippingCents: 599,
      totalCents: 4796,
      coupons: ['SAVE10'],
      items: [
        { sku: 'bk-001', title: 'The Winter Garden II', category: 'fiction', qty: 2, unitPriceCents: 1699 },
        { sku: 'bk-004', title: 'The Winter Machine', category: 'comics', qty: 1, unitPriceCents: 799 },
      ],
    });
    assert.deepEqual(carts.lines(cartId), []);
    assert.equal(catalog.get('bk-001').stock, 30);
    assert.equal(catalog.get('bk-004').stock, 36);
  });

  it('refuses an empty cart, and a cart whose books sold out meanwhile', async () => {
    const { carts, catalog, orders, cartId } = setup();
    await assert.rejects(orders.place('cus_0001', cartId, checkout), (err) => err instanceof ConflictError && err.code === 'cart_empty');
    carts.add(cartId, 'bk-009', 3);
    catalog.reserve([{ sku: 'bk-009', qty: 1 }]); // someone else bought one
    await assert.rejects(orders.place('cus_0001', cartId, checkout), (err) => err instanceof ConflictError && err.code === 'insufficient_stock');
    assert.deepEqual(carts.lines(cartId), [{ sku: 'bk-009', qty: 3 }], 'the cart is kept');
    assert.deepEqual(orders.list('cus_0001'), []);
  });

  it('refuses a cart that changed while it was being priced', async () => {
    const { carts, catalog, orders, cartId } = setup({ duringPricing: (c, id) => c.add(id, 'bk-002', 1) });
    carts.add(cartId, 'bk-001', 1);
    await assert.rejects(orders.place('cus_0001', cartId, checkout), (err) => err instanceof ConflictError && err.code === 'cart_changed');
    assert.equal(catalog.get('bk-001').stock, 32);
  });

  it('cancels a placed order once, putting the books back, but not a shipped one', async () => {
    const { carts, catalog, orders, cartId } = setup();
    carts.add(cartId, 'bk-003', 4);
    const order = await orders.place('cus_0002', cartId, checkout);
    assert.equal(catalog.get('bk-003').stock, 24);
    assert.equal(orders.cancel(order.orderId, 'cus_0002').status, 'cancelled');
    assert.equal(catalog.get('bk-003').stock, 28);
    assert.throws(() => orders.cancel(order.orderId, 'cus_0002'), InvalidTransitionError);
    assert.equal(catalog.get('bk-003').stock, 28);

    carts.add(cartId, 'bk-003', 1);
    const shipped = await orders.place('cus_0002', cartId, checkout);
    orders.transition(shipped.orderId, 'shipped');
    assert.throws(() => orders.cancel(shipped.orderId, 'cus_0002'), (err) => err instanceof ConflictError && err.code === 'invalid_transition');
  });

  it("lists a customer's orders newest first and hides other customers' orders", async () => {
    const { carts, orders, cartId } = setup();
    for (const [customer, sku] of [['cus_0001', 'bk-001'], ['cus_0002', 'bk-002'], ['cus_0001', 'bk-003']] as const) {
      carts.add(cartId, sku, 1);
      await orders.place(customer, cartId, checkout);
    }
    assert.deepEqual(orders.list('cus_0001').map((o) => o.orderId), ['ord_000003', 'ord_000001']);
    assert.equal(orders.get('ord_000002', 'cus_0002').items[0].sku, 'bk-002');
    for (const id of ['ord_000002', 'ord_000009', 'ord_2', 'bogus']) {
      assert.throws(() => orders.get(id, 'cus_0001'), (err) => err instanceof NotFoundError && err.code === 'order_not_found', id);
    }
  });
});
