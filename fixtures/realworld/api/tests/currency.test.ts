import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { convertUsdCents, currencyOf, REGIONS } from '../src/currency.ts';
import type { Currency } from '../src/currency.ts';
import { catalogBooks, ORDERS_SAMPLE_PATH } from './helpers/fixtures.ts';

describe('currency', () => {
  it('maps every region to its currency', () => {
    assert.deepEqual(
      Object.fromEntries(REGIONS.map((r) => [r, currencyOf(r)])),
      { 'US-CA': 'USD', 'US-NY': 'USD', 'US-OR': 'USD', 'US-TX': 'USD', DE: 'EUR', FR: 'EUR', GB: 'GBP', JP: 'JPY' },
    );
  });

  it('keeps USD and rounds EUR and GBP to the nearest cent', () => {
    assert.equal(convertUsdCents(1999, 'USD'), 1999);
    assert.equal(convertUsdCents(1999, 'EUR'), 1839); // 1839.08
    assert.equal(convertUsdCents(1999, 'GBP'), 1579); // 1579.21
    assert.equal(convertUsdCents(25, 'EUR'), 23); // 23.0 exactly
    assert.equal(convertUsdCents(50, 'GBP'), 40); // 39.5, ties up
    assert.equal(convertUsdCents(0, 'GBP'), 0);
  });

  it('rounds JPY to whole 10 yen, ties up', () => {
    assert.equal(convertUsdCents(1999, 'JPY'), 3000); // 2998.5
    assert.equal(convertUsdCents(1699, 'JPY'), 2550); // 2548.5
    assert.equal(convertUsdCents(1000, 'JPY'), 1500);
    assert.equal(convertUsdCents(10, 'JPY'), 20); // 15, ties up
    assert.equal(convertUsdCents(3, 'JPY'), 0); // 4.5
  });

  it('gives the unit prices of contracts/orders.sample.jsonl', () => {
    const usd = new Map(catalogBooks().map((b) => [b.sku, b.priceCents]));
    let checked = 0;
    for (const line of readFileSync(ORDERS_SAMPLE_PATH, 'utf8').trim().split('\n')) {
      const order = JSON.parse(line) as { currency: Currency; items: { sku: string; unitPriceCents: number }[] };
      for (const item of order.items) {
        assert.equal(convertUsdCents(usd.get(item.sku)!, order.currency), item.unitPriceCents, `${item.sku} in ${order.currency}`);
        checked++;
      }
    }
    assert.ok(checked > 1000);
  });

  it('rejects negative and fractional amounts', () => {
    assert.throws(() => convertUsdCents(-1, 'EUR'), RangeError);
    assert.throws(() => convertUsdCents(19.99, 'USD'), RangeError);
  });
});
