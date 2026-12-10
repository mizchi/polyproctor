import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit38 heavy part', () => {
  expect(burn(35)).toBeGreaterThan(0);
});

test('unit38 light part', () => {
  expect(burn(15)).toBeGreaterThan(0);
});
