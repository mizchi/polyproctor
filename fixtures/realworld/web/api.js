/**
 * The storefront's client of the bookshop API (same origin). It sends the cart id and the login
 * token from the store, keeps the cart id the API answers with, and forgets the login on a 401.
 */

/** An error response: `code` is the API's error code (`insufficient_stock`, `quote_rejected`...). */
export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function createApi(store) {
  async function request(method, path, { body, auth = false } = {}) {
    const { cartId, session } = store.get();
    const headers = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (cartId) headers['x-cart-id'] = cartId;
    if (auth && session) headers.authorization = `Bearer ${session.token}`;

    let res;
    try {
      res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new ApiError(0, 'network_error', 'The shop cannot be reached. Check your connection.');
    }
    const newCartId = res.headers.get('x-cart-id');
    if (newCartId && newCartId !== cartId) store.set({ cartId: newCartId });
    const data = (res.headers.get('content-type') ?? '').startsWith('application/json') ? await res.json() : null;
    if (!res.ok) {
      if (res.status === 401 && auth) store.set({ session: null });
      const error = data?.error ?? { code: 'http_error', message: `HTTP ${res.status}` };
      throw new ApiError(res.status, error.code, error.message, error.details);
    }
    return data;
  }

  const region = () => store.get().region;
  const withRegion = (path, params = {}) => `${path}?${new URLSearchParams({ ...params, region: region() })}`;
  /** Every cart response updates the header badge. */
  const cartCall = async (method, path, body) => {
    const cart = await request(method, path, { body });
    store.set({ cartCount: cart.itemCount });
    return cart;
  };

  return {
    books: (params) => request('GET', withRegion('/api/books', params)),
    book: (sku) => request('GET', withRegion(`/api/books/${encodeURIComponent(sku)}`)),

    cart: () => cartCall('GET', withRegion('/api/cart')),
    addToCart: (sku, qty) => cartCall('POST', withRegion('/api/cart'), { sku, qty }),
    setQty: (sku, qty) => cartCall('PATCH', withRegion('/api/cart'), { sku, qty }),
    removeFromCart: (sku) => cartCall('DELETE', withRegion('/api/cart', { sku })),

    /** The quote for the cart with the stored region, coupons and shipping service. */
    quote: () => {
      const { coupons, shippingService } = store.get();
      return request('POST', '/api/quote', { body: { region: region(), coupons, shippingService } });
    },

    async login(email, password) {
      const result = await request('POST', '/api/login', { body: { email, password } });
      store.set({ session: { token: result.token, expiresAt: result.expiresAt, customer: result.customer } });
      return result;
    },

    async placeOrder() {
      const { coupons, shippingService } = store.get();
      const order = await request('POST', '/api/orders', { body: { region: region(), coupons, shippingService }, auth: true });
      store.set({ cartCount: 0 });
      return order;
    },
    orders: () => request('GET', '/api/orders', { auth: true }),
    cancelOrder: (orderId) => request('POST', `/api/orders/${encodeURIComponent(orderId)}/cancel`, { auth: true }),
  };
}
