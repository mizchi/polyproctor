import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyCoupon } from '../src/coupon.mjs';

test('percent, fixed and shipping coupons', () => {
  assert.deepEqual(applyCoupon(1000, 'SAVE10'), { total: 900 });
  assert.deepEqual(applyCoupon(4000, 'HALF'), { total: 2000 });
  assert.deepEqual(applyCoupon(300, 'MINUS500'), { total: 0 });
  assert.deepEqual(applyCoupon(1500, 'FREESHIP', { shippingFee: 500 }), { total: 1000 });
});

// The refusals (an unknown code, a minimum not reached) have no unit test: the e2e suite tries an
// unknown code, nothing tries a minimum.
