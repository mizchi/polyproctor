import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit18 heavy part', () => {
  expect(burn(70)).toBeGreaterThan(0);
});

test('unit18 light part', () => {
  expect(burn(30)).toBeGreaterThan(0);
});
