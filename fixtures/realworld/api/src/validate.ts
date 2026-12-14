/**
 * Validation of request bodies and query strings. Each `parse*` function turns untrusted input into
 * a typed value or throws a `ValidationError` listing every problem at once.
 */
import { CATEGORIES, SKU_PATTERN, SORTS } from './catalog.ts';
import type { Category, SearchParams } from './catalog.ts';
import { DEFAULT_REGION, REGIONS } from './currency.ts';
import type { Region } from './currency.ts';
import { ValidationError } from './errors.ts';
import type { Issue } from './errors.ts';
import { SHIPPING_SERVICES } from './shipping-client.ts';
import type { ShippingService } from './shipping-client.ts';

/** The pricing CLI accepts 1..=99 of a line (contracts/pricing-rules.md). */
export const MAX_LINE_QTY = 99;
export const MAX_COUPONS = 5;
export const MAX_PAGE_SIZE = 50;
export const DEFAULT_PAGE_SIZE = 12;
const COUPON_PATTERN = /^[A-Z0-9]{2,20}$/;

/**
 * Reads typed fields from a JSON object or a query string and collects the problems. A failed read
 * returns a placeholder; call `finish()` before using any value.
 */
export class InputReader {
  readonly #values: Readonly<Record<string, unknown>>;
  readonly #fromQuery: boolean;
  readonly #issues: Issue[] = [];

  private constructor(values: Readonly<Record<string, unknown>>, fromQuery: boolean) {
    this.#values = values;
    this.#fromQuery = fromQuery;
  }

  /** A reader over a parsed JSON body, which must be an object. */
  static body(body: unknown): InputReader {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new ValidationError([{ path: 'body', message: 'must be a JSON object' }]);
    }
    return new InputReader(body as Record<string, unknown>, false);
  }

  /** A reader over a query string; empty parameters count as absent, numbers are parsed. */
  static query(params: URLSearchParams): InputReader {
    const values: Record<string, string> = {};
    for (const [key, value] of params) if (value !== '' && !(key in values)) values[key] = value;
    return new InputReader(values, true);
  }

  #fail(path: string, message: string): void {
    this.#issues.push({ path, message });
  }

  /** A string, trimmed unless `trim` is false. Missing: `fallback`, or an issue when there is none. */
  string(key: string, rules: { fallback?: string; maxLength: number; pattern?: RegExp; trim?: boolean }): string {
    const value = this.#values[key];
    if (value === undefined) {
      if (rules.fallback === undefined) this.#fail(key, 'is required');
      return rules.fallback ?? '';
    }
    if (typeof value !== 'string') {
      this.#fail(key, 'must be a string');
      return '';
    }
    const s = rules.trim === false ? value : value.trim();
    if (s.length > rules.maxLength) this.#fail(key, `must be at most ${rules.maxLength} characters`);
    else if (rules.pattern && !rules.pattern.test(s)) this.#fail(key, `must match ${rules.pattern.source}`);
    return s;
  }

  /** An integer in `min..=max`. Missing: `fallback`, or an issue when there is none. */
  integer(key: string, rules: { min: number; max: number; fallback?: number }): number {
    const raw = this.#values[key];
    if (raw === undefined) {
      if (rules.fallback === undefined) this.#fail(key, 'is required');
      return rules.fallback ?? rules.min;
    }
    const value = this.#fromQuery && typeof raw === 'string' && /^-?\d+$/.test(raw) ? Number(raw) : raw;
    if (!Number.isSafeInteger(value)) {
      this.#fail(key, 'must be an integer');
      return rules.min;
    }
    const n = value as number;
    if (n < rules.min || n > rules.max) this.#fail(key, `must be between ${rules.min} and ${rules.max}`);
    return n;
  }

  /** One of `allowed`. Missing: `fallback`, or an issue when there is none. */
  choice<T extends string>(key: string, allowed: readonly T[], fallback?: T): T {
    const value = this.#values[key];
    if (value === undefined) {
      if (fallback === undefined) this.#fail(key, 'is required');
      return fallback ?? allowed[0];
    }
    if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
      this.#fail(key, `must be one of ${allowed.join(', ')}`);
      return allowed[0];
    }
    return value as T;
  }

  /** An array of strings, each trimmed, transformed and checked against `pattern`. Missing: `[]`. */
  stringList(key: string, rules: { maxItems: number; pattern: RegExp; transform: (s: string) => string }): string[] {
    const value = this.#values[key];
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      this.#fail(key, 'must be an array of strings');
      return [];
    }
    if (value.length > rules.maxItems) this.#fail(key, `must have at most ${rules.maxItems} items`);
    const out: string[] = [];
    value.forEach((item, i) => {
      const s = typeof item === 'string' ? rules.transform(item.trim()) : undefined;
      if (s === undefined || !rules.pattern.test(s)) this.#fail(`${key}/${i}`, `must match ${rules.pattern.source}`);
      else out.push(s);
    });
    return out;
  }

  /** Throws the collected problems, if any. */
  finish(): void {
    if (this.#issues.length > 0) throw new ValidationError(this.#issues);
  }
}

export interface Credentials {
  email: string;
  password: string;
}

export function parseCredentials(body: unknown): Credentials {
  const r = InputReader.body(body);
  const email = r.string('email', { maxLength: 254, pattern: /^[^\s@]+@[^\s@]+$/ });
  const password = r.string('password', { maxLength: 200, pattern: /./, trim: false });
  r.finish();
  return { email: email.toLowerCase(), password };
}

export interface CartItemInput {
  sku: string;
  qty: number;
}

/**
 * `{sku, qty}` of a cart change. Adding needs `qty >= 1`; setting a quantity also accepts 0
 * (removes the line).
 */
export function parseCartItem(body: unknown, mode: 'add' | 'set'): CartItemInput {
  const r = InputReader.body(body);
  const sku = r.string('sku', { maxLength: 16, pattern: SKU_PATTERN });
  const qty = r.integer('qty', { min: mode === 'add' ? 1 : 0, max: MAX_LINE_QTY, fallback: mode === 'add' ? 1 : undefined });
  r.finish();
  return { sku, qty };
}

export interface CheckoutOptions {
  region: Region;
  /** Upper-cased, in the order given; the pricing CLI decides which apply. */
  coupons: string[];
  shippingService: ShippingService;
}

/** The body of `POST /api/quote` and `POST /api/orders`. */
export function parseCheckoutOptions(body: unknown): CheckoutOptions {
  const r = InputReader.body(body);
  const region = r.choice('region', REGIONS);
  const coupons = r.stringList('coupons', { maxItems: MAX_COUPONS, pattern: COUPON_PATTERN, transform: (s) => s.toUpperCase() });
  const shippingService = r.choice('shippingService', SHIPPING_SERVICES, 'standard');
  r.finish();
  return { region, coupons, shippingService };
}

/** The query of `GET /api/books`. */
export function parseBookQuery(params: URLSearchParams): SearchParams & { region: Region } {
  const r = InputReader.query(params);
  const query = r.string('query', { maxLength: 100, fallback: '' });
  const category: Category | undefined = params.get('category') ? r.choice('category', CATEGORIES) : undefined;
  const sort = r.choice('sort', SORTS, 'featured');
  const page = r.integer('page', { min: 1, max: 10_000, fallback: 1 });
  const pageSize = r.integer('pageSize', { min: 1, max: MAX_PAGE_SIZE, fallback: DEFAULT_PAGE_SIZE });
  const region = r.choice('region', REGIONS, DEFAULT_REGION);
  r.finish();
  return { query, category, sort, page, pageSize, region };
}

/** The optional `region` query parameter (prices are shown in its currency). */
export function parseRegionParam(params: URLSearchParams): Region {
  const r = InputReader.query(params);
  const region = r.choice('region', REGIONS, DEFAULT_REGION);
  r.finish();
  return region;
}

/** The optional `sku` query parameter of `DELETE /api/cart` (absent: clear the cart). */
export function parseSkuParam(params: URLSearchParams): string | undefined {
  if (!params.has('sku')) return undefined;
  const r = InputReader.query(params);
  const sku = r.string('sku', { maxLength: 16, pattern: SKU_PATTERN });
  r.finish();
  return sku;
}
