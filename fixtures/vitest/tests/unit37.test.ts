import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit37 heavy part', () => {
  expect(burn(108)).toBeGreaterThan(0);
});

test('unit37 light part', () => {
  expect(burn(46)).toBeGreaterThan(0);
});
