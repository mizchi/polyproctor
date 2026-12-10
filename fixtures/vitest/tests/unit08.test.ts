import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit08 heavy part', () => {
  expect(burn(47)).toBeGreaterThan(0);
});

test('unit08 light part', () => {
  expect(burn(20)).toBeGreaterThan(0);
});
