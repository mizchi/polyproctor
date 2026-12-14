/**
 * Checkout (`#/checkout`): a last look at the order (with the region, coupons and shipping chosen in
 * the cart) and the button that places it. The button is disabled while the cart is empty or
 * nobody is logged in. A placed order leads to the order history with a confirmation.
 */
import { regionLabel, SHIPPING_LABELS } from '../constants.js';
import { h } from '../dom.js';
import { formatEta } from '../format.js';
import { createQuoteSummary, money } from './components.js';

export const title = 'Checkout';

export function render(root, { api, store, navigate }) {
  const summary = createQuoteSummary();
  const lines = h('ul', { class: 'checkout-lines', 'data-testid': 'checkout-lines' });
  const details = h('dl', { class: 'facts', 'data-testid': 'checkout-details' });
  const notice = h('div', { class: 'notice', 'data-testid': 'checkout-notice' });
  const error = h('p', { class: 'error', role: 'alert', 'data-testid': 'checkout-error', hidden: true });
  const place = h('button', { type: 'button', class: 'primary', 'data-testid': 'place-order', disabled: true, onclick: placeOrder }, 'Place order');
  const section = h(
    'section',
    { class: 'checkout', 'data-testid': 'checkout-view', 'data-state': 'loading' },
    h('h2', {}, 'Checkout'),
    notice,
    h('div', { class: 'cart-columns' }, h('div', {}, details, lines), h('div', { class: 'cart-summary' }, summary.element, place, error)),
    h('a', { href: '#/cart', 'data-testid': 'back-to-cart' }, '← Back to the cart'),
  );
  root.append(section);

  let itemCount = 0;
  let placing = false;

  function renderState() {
    const loggedIn = store.get().session !== null;
    if (itemCount === 0) notice.replaceChildren(h('p', { 'data-testid': 'checkout-empty' }, 'Your cart is empty. ', h('a', { href: '#/' }, 'Browse the catalog'), '.'));
    else if (!loggedIn) notice.replaceChildren(h('p', { 'data-testid': 'checkout-login-required' }, 'Please ', h('a', { href: '#/login?next=/checkout', 'data-testid': 'checkout-login-link' }, 'log in'), ' to place your order.'));
    else notice.replaceChildren();
    place.disabled = placing || itemCount === 0 || !loggedIn;
  }

  async function load() {
    try {
      itemCount = (await api.cart()).itemCount;
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      section.dataset.state = 'error';
      return;
    }
    renderState();
    section.dataset.state = 'ready';
    if (itemCount === 0) {
      summary.idle();
      return;
    }
    summary.loading();
    try {
      const quote = await api.quote();
      summary.show(quote);
      renderOrder(quote);
    } catch (err) {
      summary.error(err.message);
    }
  }

  function renderOrder(quote) {
    const { coupons } = store.get();
    const option = quote.shipping.options.find((o) => o.service === quote.shipping.service);
    details.replaceChildren(
      h('dt', {}, 'Ship to'), h('dd', { 'data-testid': 'checkout-region', 'data-region': quote.region }, regionLabel(quote.region)),
      h('dt', {}, 'Shipping'),
      h('dd', { 'data-testid': 'checkout-shipping', 'data-service': quote.shipping.service }, `${SHIPPING_LABELS[quote.shipping.service]}${option ? `, arrives ${formatEta(option.etaDate)}` : ''}`),
      h('dt', {}, 'Coupons'), h('dd', { 'data-testid': 'checkout-coupons' }, coupons.length > 0 ? coupons.join(', ') : 'none'),
    );
    lines.replaceChildren(
      ...quote.lines.map((l) =>
        h('li', { 'data-testid': 'checkout-line', 'data-sku': l.sku }, h('span', {}, `${l.qty} × ${l.title}`), money(l.subtotalCents, quote.currency, 'checkout-line-total')),
      ),
    );
  }

  async function placeOrder() {
    placing = true;
    renderState();
    error.hidden = true;
    try {
      const order = await api.placeOrder();
      navigate(`/orders?placed=${encodeURIComponent(order.orderId)}`);
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      placing = false;
      renderState();
    }
  }

  const unsubscribe = store.subscribe((_, patch) => {
    if ('session' in patch) renderState();
  });
  load();
  return unsubscribe;
}
