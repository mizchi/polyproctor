import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ValidationError } from '../src/errors.ts';
import type { Issue } from '../src/errors.ts';
import { parseBookQuery, parseCartItem, parseCheckoutOptions, parseCredentials, parseSkuParam } from '../src/validate.ts';

/** The issues of the ValidationError `fn` throws. */
function issues(fn: () => unknown): Issue[] {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof ValidationError, `expected a ValidationError, got ${err}`);
    assert.equal(err.status, 400);
    return err.details as Issue[];
  }
  assert.fail('expected a ValidationError');
}

describe('request validation', () => {
  it('reads credentials: email trimmed and lower-cased, password as typed', () => {
    assert.deepEqual(parseCredentials({ email: ' Alice@Example.com', password: ' pass word ' }), { email: 'alice@example.com', password: ' pass word ' });
    assert.deepEqual(issues(() => parseCredentials({ email: 'alice', password: 42 })), [
      { path: 'email', message: 'must match ^[^\\s@]+@[^\\s@]+$' },
      { path: 'password', message: 'must be a string' },
    ]);
    assert.deepEqual(issues(() => parseCredentials([])), [{ path: 'body', message: 'must be a JSON object' }]);
  });

  it('reads cart items: adding needs 1..99 (default 1), setting allows 0', () => {
    assert.deepEqual(parseCartItem({ sku: 'bk-001' }, 'add'), { sku: 'bk-001', qty: 1 });
    assert.deepEqual(parseCartItem({ sku: 'bk-001', qty: 0 }, 'set'), { sku: 'bk-001', qty: 0 });
    assert.deepEqual(issues(() => parseCartItem({ sku: 'bk-001', qty: 0 }, 'add')), [{ path: 'qty', message: 'must be between 1 and 99' }]);
    assert.deepEqual(issues(() => parseCartItem({ sku: 'BK-1', qty: 1.5 }, 'set')).map((i) => i.path), ['sku', 'qty']);
    assert.deepEqual(issues(() => parseCartItem({ sku: 'bk-001' }, 'set')), [{ path: 'qty', message: 'is required' }]);
  });

  it('reads checkout options: coupons upper-cased, standard shipping by default', () => {
    assert.deepEqual(parseCheckoutOptions({ region: 'JP', coupons: [' save10 ', 'Winter25'] }), {
      region: 'JP',
      coupons: ['SAVE10', 'WINTER25'],
      shippingService: 'standard',
    });
    assert.deepEqual(issues(() => parseCheckoutOptions({ region: 'US', coupons: ['A', 'OK1', 7], shippingService: 'drone' })).map((i) => i.path), [
      'region',
      'coupons/0',
      'coupons/2',
      'shippingService',
    ]);
    assert.deepEqual(issues(() => parseCheckoutOptions({ region: 'DE', coupons: ['A1', 'B2', 'C3', 'D4', 'E5', 'F6'] })), [
      { path: 'coupons', message: 'must have at most 5 items' },
    ]);
  });

  it('reads the book query string, treating empty parameters as absent', () => {
    assert.deepEqual(parseBookQuery(new URLSearchParams('query=&category=&page=')), {
      query: '', category: undefined, sort: 'featured', page: 1, pageSize: 12, region: 'US-CA',
    });
    assert.deepEqual(parseBookQuery(new URLSearchParams('query=+river+&category=comics&sort=price-desc&page=3&pageSize=50&region=GB')), {
      query: 'river', category: 'comics', sort: 'price-desc', page: 3, pageSize: 50, region: 'GB',
    });
    assert.deepEqual(issues(() => parseBookQuery(new URLSearchParams('category=poetry&sort=random&page=0&pageSize=51&region=XX'))).map((i) => i.path), [
      'category', 'sort', 'page', 'pageSize', 'region',
    ]);
    assert.deepEqual(issues(() => parseBookQuery(new URLSearchParams('pageSize=1e3'))), [{ path: 'pageSize', message: 'must be an integer' }]);
  });

  it('reads the sku of DELETE /api/cart, which is optional', () => {
    assert.equal(parseSkuParam(new URLSearchParams('')), undefined);
    assert.equal(parseSkuParam(new URLSearchParams('sku=bk-042')), 'bk-042');
    assert.deepEqual(issues(() => parseSkuParam(new URLSearchParams('sku='))), [{ path: 'sku', message: 'is required' }]);
  });
});
