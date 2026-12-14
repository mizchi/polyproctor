/**
 * The storefront: a single page with hash routes, no framework, no build step.
 *
 *   #/                  catalog (query, category, sort, page in the hash query)
 *   #/book/<sku>        book detail
 *   #/cart              cart and quote
 *   #/checkout          checkout
 *   #/login?next=<path> login
 *   #/orders            order history
 *
 * Each view module exports `title` and `render(root, context)`, which may return a cleanup
 * function that runs when the route changes.
 */
import { createApi } from './api.js';
import { h } from './dom.js';
import { createStore } from './store.js';
import * as book from './views/book.js';
import * as cart from './views/cart.js';
import * as catalog from './views/catalog.js';
import * as checkout from './views/checkout.js';
import * as login from './views/login.js';
import * as orders from './views/orders.js';

const ROUTES = [
  { name: 'catalog', pattern: /^\/$/, view: catalog },
  { name: 'book', pattern: /^\/book\/([^/]+)$/, keys: ['sku'], view: book },
  { name: 'cart', pattern: /^\/cart$/, view: cart },
  { name: 'checkout', pattern: /^\/checkout$/, view: checkout },
  { name: 'login', pattern: /^\/login$/, view: login },
  { name: 'orders', pattern: /^\/orders$/, view: orders },
];

const TOAST_MS = 3000;

const store = createStore();
const api = createApi(store);
const main = document.getElementById('app');
const toastEl = document.querySelector('[data-testid="toast"]');
let cleanup = null;
let toastTimer;

function navigate(path) {
  location.hash = `#${path}`;
}

/** A short message at the bottom of the page; `kind` is `info` or `error`. */
function toast(message, kind = 'info') {
  toastEl.textContent = message;
  toastEl.dataset.kind = kind;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), TOAST_MS);
}

/** `#/book/bk-001?x=1` -> `{ path: '/book/bk-001', query: URLSearchParams }`. */
function parseHash(hash) {
  const raw = hash.replace(/^#/, '') || '/';
  const [path, search = ''] = raw.split('?', 2);
  return { path: path || '/', query: new URLSearchParams(search) };
}

function route() {
  const { path, query } = parseHash(location.hash);
  cleanup?.();
  cleanup = null;
  main.replaceChildren();
  window.scrollTo(0, 0);

  for (const r of ROUTES) {
    const m = r.pattern.exec(path);
    if (!m) continue;
    const params = Object.fromEntries((r.keys ?? []).map((key, i) => [key, decodeURIComponent(m[i + 1])]));
    main.dataset.route = r.name;
    document.title = `${r.view.title} · Bookshop`;
    cleanup = r.view.render(main, { params, query, store, api, navigate, toast }) ?? null;
    return;
  }
  main.dataset.route = 'not-found';
  document.title = 'Not found · Bookshop';
  main.append(h('section', { 'data-testid': 'not-found', 'data-state': 'ready' }, h('h2', {}, 'Page not found'), h('a', { href: '#/' }, 'Back to the catalog')));
}

function renderHeader() {
  const { session, cartCount } = store.get();
  document.querySelector('[data-testid="cart-count"]').textContent = String(cartCount);
  const user = document.querySelector('[data-testid="user-name"]');
  user.textContent = session ? session.customer.name : '';
  user.hidden = !session;
  document.querySelector('[data-testid="nav-login"]').hidden = Boolean(session);
  document.querySelector('[data-testid="logout-button"]').hidden = !session;
}

document.querySelector('[data-testid="logout-button"]').addEventListener('click', () => {
  store.set({ session: null });
  toast('You are logged out');
});
store.subscribe(renderHeader);
window.addEventListener('hashchange', route);

renderHeader();
// Fetch the cart first: it fills the header's badge and gives first-time visitors (or a stale id)
// a cart id before any view can create a second cart in parallel.
api
  .cart()
  .catch((err) => toast(err.message, 'error'))
  .finally(route);
