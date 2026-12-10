import assert from 'node:assert/strict';
import { test } from 'node:test';
import { email, postalCode } from '../src/address.mjs';

test('postal codes with or without the dash', () => {
  assert.deepEqual(postalCode(' 1500001 '), { ok: true, value: '150-0001' });
  assert.equal(postalCode('15-0001').ok, false);
});

test('email', () => {
  assert.deepEqual(email('A@Example.com'), { ok: true, value: 'a@example.com' });
  assert.equal(email('nobody').error, 'missing @');
  assert.equal(email('a@localhost').error, 'bad address');
});
