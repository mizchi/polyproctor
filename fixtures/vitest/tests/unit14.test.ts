import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit14 heavy part', () => {
  expect(burn(44)).toBeGreaterThan(0);
});

test('unit14 light part', () => {
  expect(burn(19)).toBeGreaterThan(0);
});
