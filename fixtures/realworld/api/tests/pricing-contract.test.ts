// Contract test against the pricing crate's golden cases (contracts/quotes/*.json, written by the
// pricing component's tests). The fake CLI answers each case's quote, after checking that the
// client sent exactly the case's request; the client must accept and map every quote.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';
import { PricingClient, QuoteRejectedError } from '../src/pricing-client.ts';
import type { Quote, QuoteRequest } from '../src/pricing-client.ts';
import { FAKE_PRICING, QUOTES_DIR } from './helpers/fixtures.ts';

interface GoldenCase {
  request: Partial<QuoteRequest> & Pick<QuoteRequest, 'region' | 'currency' | 'date' | 'items'>;
  quote?: Quote;
  error?: string;
}

const cases = existsSync(QUOTES_DIR) ? readdirSync(QUOTES_DIR).filter((f) => f.endsWith('.json')).sort() : [];

it('accepts and maps every golden quote of the pricing CLI', async (t) => {
  if (cases.length === 0) {
    t.skip('no golden quotes in contracts/quotes/ yet');
    return;
  }
  for (const file of cases) {
    await t.test(file, async () => {
      const path = join(QUOTES_DIR, file);
      const golden = JSON.parse(readFileSync(path, 'utf8')) as GoldenCase;
      // The CLI's documented defaults; the API always sends both fields.
      const request: QuoteRequest = { coupons: [], shippingCents: 0, ...golden.request };
      const client = new PricingClient({ bin: FAKE_PRICING, timeoutMs: 10_000, env: { ...process.env, FAKE_PRICING_MODE: 'golden', FAKE_PRICING_GOLDEN: path } });
      if (golden.quote === undefined) {
        await assert.rejects(client.quote(request), (err) => err instanceof QuoteRejectedError && err.message === golden.error);
        return;
      }
      const quote = await client.quote(request);
      assert.deepEqual(quote, {
        currency: golden.quote.currency,
        lines: golden.quote.lines.map(({ sku, qty, unitPriceCents, subtotalCents, discountCents, taxCents, totalCents }) => ({ sku, qty, unitPriceCents, subtotalCents, discountCents, taxCents, totalCents })),
        subtotalCents: golden.quote.subtotalCents,
        discountCents: golden.quote.discountCents,
        taxCents: golden.quote.taxCents,
        shippingCents: golden.quote.shippingCents,
        totalCents: golden.quote.totalCents,
        appliedCoupons: golden.quote.appliedCoupons,
        rejectedCoupons: golden.quote.rejectedCoupons.map(({ code, reason }) => ({ code, reason })),
      });
    });
  }
});
