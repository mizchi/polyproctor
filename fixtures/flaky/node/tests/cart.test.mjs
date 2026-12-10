import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reserve, reserveUnderLoad, total } from '../src/cart.mjs';

test('totals the cart', () => assert.equal(total([{ price: 100, qty: 2 }, { price: 50, qty: 1 }]), 250));
test('totals an empty cart', () => assert.equal(total([]), 0));
test('reserves stock', () => assert.equal(reserve(5, 2), 3));
test('refuses more than the stock', () => assert.throws(() => reserve(1, 2), /only 1 left/));
test('reserves the last items under load', () => assert.equal(reserveUnderLoad(3, 3), 0));
