import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { TtlCache } from '../src/cache.ts';
import { FLAT_RATE_CARRIER, ShippingClient } from '../src/shipping-client.ts';
import type { EstimateRequest, ShippingEstimate } from '../src/shipping-client.ts';
import { FakeShipping } from './helpers/fake-shipping.ts';
import { ManualClock } from './helpers/fixtures.ts';

const parcel: EstimateRequest = {
  destination: 'US-CA',
  date: '2026-12-14',
  items: [
    { sku: 'bk-001', weightGrams: 403, qty: 2 },
    { sku: 'bk-004', weightGrams: 395, qty: 1 },
  ],
};

describe('ShippingClient', () => {
  let fake: FakeShipping;
  let clock: ManualClock;
  let client: ShippingClient;

  before(async () => {
    fake = await FakeShipping.start();
  });
  after(() => fake.close());
  beforeEach(() => {
    fake.mode = 'ok';
    fake.requests.length = 0;
    clock = new ManualClock();
    client = new ShippingClient({ baseUrl: fake.url, timeoutMs: 5000, cache: new TtlCache<string, ShippingEstimate>({ ttlMs: 60_000, clock: clock.now }) });
  });

  it("returns the service's estimate", async () => {
    const estimate = await client.estimate(parcel);
    assert.deepEqual(fake.requests, [parcel]);
    assert.equal(estimate.estimated, false);
    assert.equal(estimate.weightGrams, 1401);
    assert.deepEqual(estimate.options.map((o) => [o.service, o.costCents, o.etaDate]), [['standard', 599, '2026-12-18'], ['express', 1499, '2026-12-15']]);
  });

  it('reuses an estimate for the same parcel, in any item order, until the TTL ends', async () => {
    await client.estimate(parcel);
    await client.estimate({ ...parcel, items: [...parcel.items].reverse() });
    assert.equal(fake.requests.length, 1);
    await client.estimate({ ...parcel, destination: 'US-NY' });
    assert.equal(fake.requests.length, 2);
    clock.advance(60_000);
    await client.estimate(parcel);
    assert.equal(fake.requests.length, 3);
  });

  it('falls back to flat rates when the service fails, and asks again next time', async (t) => {
    for (const mode of ['bad-request', 'server-error', 'garbage'] as const) {
      await t.test(mode, async () => {
        fake.mode = mode;
        const estimate = await client.estimate(parcel);
        assert.equal(estimate.estimated, true);
        assert.equal(estimate.options[0].carrier, FLAT_RATE_CARRIER);
      });
    }
    await t.test('slow', async () => {
      fake.mode = 'slow';
      fake.delayMs = 3000;
      const impatient = new ShippingClient({ baseUrl: fake.url, timeoutMs: 100, cache: new TtlCache({ ttlMs: 60_000 }) });
      assert.equal((await impatient.estimate(parcel)).estimated, true);
    });
    fake.mode = 'ok';
    assert.equal((await client.estimate(parcel)).estimated, false, 'fallbacks are not cached');
  });

  it('uses the flat rates of each currency without a service URL', async () => {
    const offline = new ShippingClient({ baseUrl: undefined, timeoutMs: 5000, cache: new TtlCache({ ttlMs: 60_000 }) });
    const costs = async (destination: EstimateRequest['destination']) => (await offline.estimate({ ...parcel, destination })).options.map((o) => o.costCents);
    assert.deepEqual(await costs('US-TX'), [799, 1999]);
    assert.deepEqual(await costs('FR'), [899, 2199]);
    assert.deepEqual(await costs('GB'), [749, 1899]);
    assert.deepEqual(await costs('JP'), [1200, 3000]);
  });

  it('dates flat-rate deliveries in business days', async () => {
    const offline = new ShippingClient({ baseUrl: undefined, timeoutMs: 5000, cache: new TtlCache({ ttlMs: 0 }) });
    const friday = await offline.estimate({ ...parcel, date: '2026-12-18', items: [{ sku: 'bk-005', weightGrams: 1663, qty: 7 }] });
    assert.deepEqual(friday.options.map((o) => [o.service, o.businessDays, o.etaDate]), [['standard', 5, '2026-12-25'], ['express', 2, '2026-12-22']]);
    assert.equal(friday.boxes, 2);
    assert.equal(friday.weightGrams, 11641);
  });
});
