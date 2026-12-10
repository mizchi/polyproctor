import assert from 'node:assert/strict';
import { test } from 'node:test';
import { total } from '../src/cart.mjs';

for (const [qty, want] of [[1, 100], [2, 200], [3, 300], [5, 500], [8, 800]]) test(`prices ${qty} items`, () => assert.equal(total([{ price: 100, qty }]), want));
