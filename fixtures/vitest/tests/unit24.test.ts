import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit24 heavy part', () => {
  expect(burn(64)).toBeGreaterThan(0);
});

test('unit24 light part', () => {
  expect(burn(27)).toBeGreaterThan(0);
});
