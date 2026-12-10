import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit03 heavy part', () => {
  expect(burn(93)).toBeGreaterThan(0);
});

test('unit03 light part', () => {
  expect(burn(40)).toBeGreaterThan(0);
});
