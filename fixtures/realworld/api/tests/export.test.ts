import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { CartService } from '../src/cart.ts';
import { CATEGORIES } from '../src/catalog.ts';
import { convertUsdCents, currencyOf, REGIONS } from '../src/currency.ts';
import { Database } from '../src/db.ts';
import type { NewOrder } from '../src/db.ts';
import { orderLines, toOrderRecord } from '../src/export.ts';
import { formatCustomerId } from '../src/ids.ts';
import { ORDER_STATUSES, OrderService } from '../src/orders.ts';
import type { CartPricer, Order } from '../src/orders.ts';
import { compileSchema } from '../src/schema.ts';
import type { JsonSchema } from '../src/schema.ts';
import { isoDateTime } from '../src/time.ts';
import { catalogBooks, NOW, ORDER_SCHEMA_PATH, ORDERS_SAMPLE_PATH, testCatalog } from './helpers/fixtures.ts';

const schema = JSON.parse(readFileSync(ORDER_SCHEMA_PATH, 'utf8')) as JsonSchema;
const validate = compileSchema(schema);

const order: Order = {
  orderId: 'ord_000042',
  customerId: 'cus_0007',
  placedAt: '2026-12-14T09:30:00Z',
  updatedAt: '2026-12-15T08:00:00Z',
  status: 'shipped',
  region: 'FR',
  currency: 'EUR',
  shippingService: 'express',
  items: [{ sku: 'bk-001', title: 'The Winter Garden II', category: 'fiction', qty: 2, unitPriceCents: 1563 }],
  subtotalCents: 3126,
  discountCents: 313,
  taxCents: 155,
  shippingCents: 1590,
  totalCents: 4558,
  coupons: ['SAVE10'],
};

/** An order service over `db` whose pricer is never called (the orders are inserted directly). */
function orderService(db: Database): OrderService {
  const catalog = testCatalog();
  const unused: CartPricer = { price: () => Promise.reject(new Error('not used')) };
  return new OrderService({ db, catalog, carts: new CartService({ db, catalog }), pricer: unused });
}

describe('orders export', () => {
  it('writes the fields of order.schema.json in its order, and nothing else', () => {
    const record = toOrderRecord(order);
    assert.deepEqual(Object.keys(record), Object.keys(schema.properties!));
    assert.deepEqual(Object.keys(record.items[0]), Object.keys(schema.properties!.items.items!.properties!));
    assert.deepEqual(validate(record), []);
    assert.equal('shippingService' in record || 'updatedAt' in record, false);
    const sample = JSON.parse(readFileSync(ORDERS_SAMPLE_PATH, 'utf8').split('\n')[0]) as Record<string, unknown>;
    assert.deepEqual(Object.keys(record), Object.keys(sample), 'the same shape as orders.sample.jsonl');
  });

  it('writes one JSON object per line', () => {
    const lines = [...orderLines([order, { ...order, orderId: 'ord_000043', coupons: [] }])];
    assert.equal(lines.length, 2);
    for (const line of lines) {
      assert.ok(line.endsWith('\n') && !line.slice(0, -1).includes('\n'));
      assert.deepEqual(validate(JSON.parse(line)), []);
    }
    assert.equal(JSON.parse(lines[1]).orderId, 'ord_000043');
  });

  it('exports thousands of stored orders, every line valid against the schema', () => {
    const db = new Database();
    const books = catalogBooks();
    const count = 4000;
    db.transaction(() => {
      for (let n = 0; n < count; n++) {
        const region = REGIONS[n % REGIONS.length];
        const currency = currencyOf(region);
        const items = [0, 1, 2].slice(0, 1 + (n % 3)).map((k) => {
          const book = books[(n * 7 + k * 13) % books.length];
          return { sku: book.sku, title: book.title, category: book.category, qty: 1 + ((n + k) % 4), unitPriceCents: convertUsdCents(book.priceCents, currency) };
        });
        const subtotalCents = items.reduce((s, i) => s + i.qty * i.unitPriceCents, 0);
        const discountCents = n % 5 === 0 ? Math.round(subtotalCents / 10) : 0;
        const stored: NewOrder = {
          customerId: formatCustomerId(1 + (n % 150)),
          placedAt: isoDateTime(NOW - (count - n) * 3_600_000),
          status: ORDER_STATUSES[n % ORDER_STATUSES.length],
          region,
          currency,
          shippingService: n % 4 === 0 ? 'express' : 'standard',
          subtotalCents,
          discountCents,
          taxCents: 0,
          shippingCents: 599,
          totalCents: subtotalCents - discountCents + 599,
          coupons: discountCents > 0 ? ['SAVE10'] : [],
          items,
        };
        db.insertOrder(stored);
      }
    });

    const text = [...orderLines(orderService(db).all())].join('');
    const lines = text.trimEnd().split('\n');
    assert.equal(lines.length, count);
    const categories = new Set<string>();
    lines.forEach((line, i) => {
      const record = JSON.parse(line);
      assert.deepEqual(validate(record), [], `line ${i + 1}`);
      assert.equal(record.orderId, `ord_${String(i + 1).padStart(6, '0')}`);
      for (const item of record.items) categories.add(item.category);
    });
    assert.deepEqual([...categories].sort(), [...CATEGORIES].sort());
  });
});
