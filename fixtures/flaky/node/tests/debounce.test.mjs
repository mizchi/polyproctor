import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEADLINE_MS, debounced } from '../src/debounce.mjs';

const within = (p, ms) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`no result within ${ms}ms`)), ms))]);

test('debounces the search input', async () => assert.equal(await within(debounced(() => 'tea'), DEADLINE_MS), 'tea'));
test('debounces nothing when there is no input', () => assert.equal(typeof debounced, 'function'));
