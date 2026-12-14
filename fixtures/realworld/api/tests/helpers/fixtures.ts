/** Shared test fixtures: paths, the real catalog, a controllable clock. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Catalog } from '../../src/catalog.ts';
import type { Book } from '../../src/catalog.ts';
import type { Clock } from '../../src/time.ts';

export const CONTRACTS_DIR = fileURLToPath(new URL('../../../contracts/', import.meta.url));
export const CATALOG_PATH = `${CONTRACTS_DIR}catalog.json`;
export const ORDER_SCHEMA_PATH = `${CONTRACTS_DIR}order.schema.json`;
export const ORDERS_SAMPLE_PATH = `${CONTRACTS_DIR}orders.sample.jsonl`;
export const QUOTES_DIR = `${CONTRACTS_DIR}quotes/`;
export const FAKE_PRICING = fileURLToPath(new URL('../fixtures/fake-pricing.mjs', import.meta.url));

/** 2026-12-14T09:30:00Z, a Monday. */
export const NOW = Date.parse('2026-12-14T09:30:00Z');

/** The books of contracts/catalog.json. */
export function catalogBooks(): Book[] {
  return JSON.parse(readFileSync(CATALOG_PATH, 'utf8')) as Book[];
}

/** A fresh catalog (stock is mutable, so every test gets its own). */
export function testCatalog(): Catalog {
  return new Catalog(catalogBooks());
}

/** A new empty directory, removed when the test ends. */
export function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'bookshop-api-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A clock that stands still until a test moves it. */
export class ManualClock {
  ms: number;

  constructor(ms = NOW) {
    this.ms = ms;
  }

  readonly now: Clock = () => this.ms;

  advance(ms: number): void {
    this.ms += ms;
  }
}
