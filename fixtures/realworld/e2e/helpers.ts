// Setup through the API, as a user's earlier visits would have left it: a cart with books in it, a
// login, a region. Each test has a browser context of its own, so its own localStorage and cart.
import type { APIRequestContext, Page } from '@playwright/test';
import { expect } from './cov.ts';

export const ALICE = { email: 'alice@example.com', password: 'wonderland', name: 'Alice' };
export const BOB = { email: 'bob@example.com', password: 'builder123', name: 'Bob' };

/** a new cart with these lines; its id */
export async function seedCart(request: APIRequestContext, lines: [sku: string, qty: number][]): Promise<string> {
  let id = '';
  for (const [sku, qty] of lines) {
    const res = await request.post('/api/cart', { data: { sku, qty }, headers: id ? { 'x-cart-id': id } : {} });
    expect(res.ok(), await res.text()).toBe(true);
    id = res.headers()['x-cart-id'];
  }
  return id;
}

/** the storefront's state in localStorage before its scripts run */
export async function withState(page: Page, state: { cartId?: string; region?: string; coupons?: string[]; session?: unknown }) {
  await page.addInitScript((s) => {
    if (sessionStorage.getItem('seeded')) return; // once: a reload keeps what the page changed
    sessionStorage.setItem('seeded', '1');
    if (s.cartId) localStorage.setItem('bookshop.cartId', s.cartId);
    if (s.region) localStorage.setItem('bookshop.region', s.region);
    if (s.coupons) localStorage.setItem('bookshop.coupons', JSON.stringify(s.coupons));
    if (s.session) localStorage.setItem('bookshop.session', JSON.stringify(s.session));
  }, state);
}

export async function login(request: APIRequestContext, who: { email: string; password: string }) {
  const res = await request.post('/api/login', { data: { email: who.email, password: who.password } });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { token: string; expiresAt: string; customer: { id: string; email: string; name: string } };
}

/** a view once it has loaded */
export const ready = (page: Page, view: string) => page.locator(`[data-testid="${view}"][data-state="ready"]`);
/** the quote's summary once it is priced */
export const priced = (page: Page) => page.locator('[data-testid="quote-summary"][data-state="ready"]');
export const amount = (page: Page, testid: string) => priced(page).getByTestId(testid);
