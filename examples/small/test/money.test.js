import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatAmount, parseAmount } from '../src/money.js';

test('parses amounts with and without decimals', () => {
  assert.equal(parseAmount('12.30'), 1230);
  assert.equal(parseAmount('12.3'), 1230);
  assert.equal(parseAmount('1,230', 0), 1230);
});

test('rejects what is not an amount', () => {
  assert.throws(() => parseAmount('12.345'), /too many decimals/);
  assert.throws(() => parseAmount('twelve'), /not an amount/);
});

test('formats minor units', () => {
  assert.equal(formatAmount(1230), '12.30');
  assert.equal(formatAmount(123456, 0), '123,456');
  assert.equal(formatAmount(-5), '-0.05');
});
