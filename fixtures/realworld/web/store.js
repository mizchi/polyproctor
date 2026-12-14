/**
 * Client state, persisted in localStorage so a reload keeps the cart and the login:
 *
 *   bookshop.cartId           the cart id (the API's x-cart-id)
 *   bookshop.session          {token, expiresAt, customer: {id, email, name}} after login
 *   bookshop.region           region code; prices and quotes use its currency
 *   bookshop.coupons          JSON array of coupon codes entered in the cart
 *   bookshop.shippingService  standard | express
 *
 * `cartCount` (for the header badge) is not persisted; it is refreshed from the API.
 */
import { DEFAULT_REGION } from './constants.js';

export const STORAGE_KEYS = {
  cartId: 'bookshop.cartId',
  session: 'bookshop.session',
  region: 'bookshop.region',
  coupons: 'bookshop.coupons',
  shippingService: 'bookshop.shippingService',
};

const JSON_KEYS = new Set(['session', 'coupons']);

export function createStore(storage = window.localStorage) {
  const read = (key, fallback) => {
    const raw = storage.getItem(STORAGE_KEYS[key]);
    if (raw === null) return fallback;
    if (!JSON_KEYS.has(key)) return raw;
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  };

  const state = {
    cartId: read('cartId', null),
    session: read('session', null),
    region: read('region', DEFAULT_REGION),
    coupons: read('coupons', []),
    shippingService: read('shippingService', 'standard'),
    cartCount: 0,
  };
  if (state.session && Date.parse(state.session.expiresAt) <= Date.now()) state.session = null;

  const listeners = new Set();

  return {
    get: () => state,

    /** Merges `patch` into the state, persists what is persisted, and notifies subscribers. */
    set(patch) {
      Object.assign(state, patch);
      for (const key of Object.keys(patch)) {
        if (!(key in STORAGE_KEYS)) continue;
        const value = patch[key];
        if (value === null || value === undefined) storage.removeItem(STORAGE_KEYS[key]);
        else storage.setItem(STORAGE_KEYS[key], JSON_KEYS.has(key) ? JSON.stringify(value) : value);
      }
      for (const listener of listeners) listener(state, patch);
    },

    /** Calls `listener(state, patch)` after every change; returns the unsubscribe function. */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
