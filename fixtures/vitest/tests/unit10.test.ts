import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit10 heavy part', () => {
  expect(burn(350)).toBeGreaterThan(0);
});

test('unit10 light part', () => {
  expect(burn(150)).toBeGreaterThan(0);
});
