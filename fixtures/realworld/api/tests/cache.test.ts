import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, it } from 'node:test';
import { TtlCache } from '../src/cache.ts';
import { ManualClock } from './helpers/fixtures.ts';

describe('TtlCache', () => {
  it('returns a value until its TTL has passed', () => {
    const clock = new ManualClock();
    const cache = new TtlCache<string, number>({ ttlMs: 1000, clock: clock.now });
    cache.set('a', 1);
    clock.advance(999);
    assert.equal(cache.get('a'), 1);
    clock.advance(1);
    assert.equal(cache.get('a'), undefined);
    assert.equal(cache.size, 0, 'the expired entry is dropped');
  });

  it('renews an entry that is set again', () => {
    const clock = new ManualClock();
    const cache = new TtlCache<string, number>({ ttlMs: 1000, clock: clock.now });
    cache.set('a', 1);
    clock.advance(800);
    cache.set('a', 2);
    clock.advance(800);
    assert.equal(cache.get('a'), 2);
  });

  it('evicts the entry set longest ago when full', () => {
    const cache = new TtlCache<string, number>({ ttlMs: 60_000, maxEntries: 3, clock: new ManualClock().now });
    for (const [i, key] of ['a', 'b', 'c'].entries()) cache.set(key, i);
    cache.set('a', 10); // renewing moves "a" to the back
    cache.set('d', 3);
    assert.equal(cache.size, 3);
    assert.equal(cache.get('b'), undefined);
    assert.deepEqual(['a', 'c', 'd'].map((k) => cache.get(k)), [10, 2, 3]);
  });

  it('caches nothing with a TTL of 0', () => {
    const cache = new TtlCache<string, number>({ ttlMs: 0 });
    cache.set('a', 1);
    assert.equal(cache.get('a'), undefined);
    assert.throws(() => new TtlCache({ ttlMs: -1 }), RangeError);
  });

  // timing-sensitive: this test uses the real clock and real timers, as the shipping client does in
  // production. The entry must still be there 40 ms into its 60 ms TTL; if the timer fires more
  // than 20 ms late (a busy CPU, a long GC pause, a starved test worker), the first assertion
  // fails. On an idle machine timers are about 1 ms late, so it passes.
  it('keeps an entry for its TTL and drops it right after, on the real clock', async () => {
    const cache = new TtlCache<string, string>({ ttlMs: 60 });
    cache.set('US-CA/2026-12-14', 'estimate');
    await sleep(40);
    assert.equal(cache.get('US-CA/2026-12-14'), 'estimate', 'expired before its TTL');
    await sleep(30);
    assert.equal(cache.get('US-CA/2026-12-14'), undefined, 'still cached after its TTL');
  });
});
