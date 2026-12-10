import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit01 heavy part', () => {
  expect(burn(1400)).toBeGreaterThan(0);
});

test('unit01 light part', () => {
  expect(burn(600)).toBeGreaterThan(0);
});
