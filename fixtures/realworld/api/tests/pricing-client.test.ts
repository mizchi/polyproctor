import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { PricingClient, PricingFailureError, QuoteRejectedError } from '../src/pricing-client.ts';
import type { QuoteRequest } from '../src/pricing-client.ts';
import { FAKE_PRICING, tempDir } from './helpers/fixtures.ts';

const request: QuoteRequest = {
  region: 'US-CA',
  currency: 'USD',
  date: '2026-12-14',
  items: [
    { sku: 'bk-001', category: 'fiction', unitPriceCents: 1999, qty: 2 },
    { sku: 'bk-004', category: 'comics', unitPriceCents: 799, qty: 1 },
  ],
  coupons: ['SAVE10', 'OLD5'],
  shippingCents: 599,
};

/** A client of the fake CLI in `mode`; generous timeout so a loaded machine does not matter. */
function client(mode: string, env: Record<string, string> = {}, timeoutMs = 10_000): PricingClient {
  return new PricingClient({ bin: FAKE_PRICING, timeoutMs, env: { ...process.env, FAKE_PRICING_MODE: mode, ...env } });
}

const failure = (kind: string, status: number) => (err: unknown) => err instanceof PricingFailureError && err.kind === kind && err.status === status;

describe('PricingClient', () => {
  it('writes the request on stdin and returns the quote', async (t) => {
    const record = join(tempDir(t), 'request.json');
    const quote = await client('compute', { FAKE_PRICING_RECORD: record }).quote(request);
    assert.deepEqual(JSON.parse(readFileSync(record, 'utf8')), request);
    assert.deepEqual(quote, {
      currency: 'USD',
      lines: [
        { sku: 'bk-001', qty: 2, unitPriceCents: 1999, subtotalCents: 3998, discountCents: 400, taxCents: 180, totalCents: 3778 },
        { sku: 'bk-004', qty: 1, unitPriceCents: 799, subtotalCents: 799, discountCents: 80, taxCents: 36, totalCents: 755 },
      ],
      subtotalCents: 4797,
      discountCents: 480,
      taxCents: 216,
      shippingCents: 599,
      totalCents: 5132,
      appliedCoupons: ['SAVE10'],
      rejectedCoupons: [{ code: 'OLD5', reason: 'unknown' }],
    });
  });

  it('turns exit code 2 into a 422 with the reason', async () => {
    await assert.rejects(client('reject').quote(request), (err) => err instanceof QuoteRejectedError && err.status === 422 && err.message === 'unsupported region');
    await assert.rejects(client('compute').quote({ ...request, items: [] }), (err) => err instanceof QuoteRejectedError && err.message === 'no items');
  });

  it('rejects output that is not a consistent quote', async (t) => {
    await t.test('not JSON', () => assert.rejects(client('malformed').quote(request), failure('malformed', 502)));
    await t.test('totals that do not add up', () => assert.rejects(client('inconsistent').quote(request), /totalCents does not add up/));
  });

  it('rejects a quote that does not answer the request', async (t) => {
    const dir = tempDir(t);
    const quote = await client('compute').quote(request);
    const cases = {
      'another currency': { ...quote, currency: 'EUR' },
      'a line missing': { ...quote, lines: quote.lines.slice(0, 1), subtotalCents: 3998, discountCents: 400, taxCents: 180, totalCents: 4377 },
      'another shipping cost': { ...quote, shippingCents: 0, totalCents: quote.totalCents - 599 },
      'an unknown rejection reason': { ...quote, rejectedCoupons: [{ code: 'OLD5', reason: 'tired' }] },
    };
    for (const [name, bad] of Object.entries(cases)) {
      const golden = join(dir, `${name}.json`);
      writeFileSync(golden, JSON.stringify({ request, quote: bad }));
      await assert.rejects(client('golden', { FAKE_PRICING_GOLDEN: golden }).quote(request), failure('malformed', 502), name);
    }
  });

  it('reports a crash with the end of stderr', async () => {
    await assert.rejects(client('crash').quote(request), (err) => failure('crashed', 502)(err) && /exit 1: thread main panicked/.test((err as Error).message));
  });

  it('kills a CLI that does not answer in time', async () => {
    await assert.rejects(client('hang', {}, 300).quote(request), (err) => failure('timeout', 504)(err) && (err as PricingFailureError).code === 'pricing_timeout');
  });

  it('reports a CLI that cannot be started as unavailable', async () => {
    const missing = new PricingClient({ bin: join(tmpdir(), 'no-such-pricing-binary'), timeoutMs: 10_000 });
    await assert.rejects(missing.quote(request), (err) => failure('unavailable', 503)(err) && /ENOENT/.test((err as Error).message));
  });
});
