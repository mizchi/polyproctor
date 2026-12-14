/**
 * The cart (`#/cart`): lines with quantity and remove, the destination region, coupons, the
 * shipping service, and the quote for all of it. Every change asks the API for a fresh quote; the
 * region, coupons and shipping service are kept in the store for checkout.
 */
import { REGIONS, SHIPPING_LABELS } from '../constants.js';
import { h } from '../dom.js';
import { formatEta } from '../format.js';
import { createQuoteSummary, money } from './components.js';

export const title = 'Cart';

const COUPON_PATTERN = /^[A-Z0-9]{2,20}$/;
const MAX_COUPONS = 5;
const MAX_QTY = 99;

export function render(root, { api, store, navigate }) {
  let cart = null;
  let quoteSeq = 0;
  const summary = createQuoteSummary();

  const lines = h('tbody');
  const table = h(
    'table',
    { class: 'cart-lines', 'data-testid': 'cart-lines', hidden: true },
    h('thead', {}, h('tr', {}, h('th', {}, 'Book'), h('th', {}, 'Price'), h('th', {}, 'Quantity'), h('th', {}, 'Total'), h('th', {}, ''))),
    lines,
  );
  const empty = h('p', { class: 'empty', 'data-testid': 'cart-empty', hidden: true }, 'Your cart is empty. ', h('a', { href: '#/' }, 'Browse the catalog'), '.');
  const cartError = h('p', { class: 'error', role: 'alert', 'data-testid': 'cart-error', hidden: true });

  const region = h(
    'select',
    {
      'data-testid': 'region-select',
      'aria-label': 'Ship to',
      onchange: (e) => {
        store.set({ region: e.target.value });
        loadCart();
      },
    },
    REGIONS.map((r) => h('option', { value: r.code, selected: r.code === store.get().region }, `${r.label} (${r.currency})`)),
  );

  const couponInput = h('input', { type: 'text', 'data-testid': 'coupon-input', placeholder: 'Coupon code', 'aria-label': 'Coupon code', autocomplete: 'off' });
  const couponError = h('p', { class: 'error', role: 'alert', 'data-testid': 'coupon-error', hidden: true });
  const couponList = h('ul', { class: 'coupon-chips', 'data-testid': 'coupon-list' });
  const couponForm = h('form', { class: 'coupon-form', 'data-testid': 'coupon-form' }, couponInput, h('button', { type: 'submit', class: 'secondary', 'data-testid': 'coupon-apply' }, 'Apply'));
  couponForm.addEventListener('submit', (e) => {
    e.preventDefault();
    applyCoupon(couponInput.value.trim().toUpperCase());
  });

  const shippingOptions = h('div', { class: 'shipping-choices' }, h('p', { class: 'muted' }, 'Shipping options appear with the quote.'));
  const checkout = h('button', { type: 'button', class: 'primary', 'data-testid': 'checkout-button', disabled: true, onclick: () => navigate('/checkout') }, 'Checkout');
  const hint = h('p', { class: 'muted', 'data-testid': 'checkout-hint' });

  const section = h(
    'section',
    { class: 'cart', 'data-testid': 'cart-view', 'data-state': 'loading' },
    h('h2', {}, 'Your cart'),
    cartError,
    empty,
    table,
    h(
      'div',
      { class: 'cart-columns' },
      h(
        'div',
        { class: 'cart-options' },
        h('label', { class: 'field' }, 'Ship to ', region),
        h('div', { class: 'field' }, h('span', {}, 'Coupons'), couponForm, couponError, couponList),
        h('fieldset', { class: 'shipping-options', 'data-testid': 'shipping-options' }, h('legend', {}, 'Shipping'), shippingOptions),
      ),
      h('div', { class: 'cart-summary' }, summary.element, checkout, hint),
    ),
  );
  root.append(section);

  async function loadCart() {
    try {
      cart = await api.cart();
      cartError.hidden = true;
      section.dataset.state = 'ready';
    } catch (err) {
      showError(err);
      section.dataset.state = 'error';
    }
    renderCart();
  }

  /** Runs a cart change; on failure shows why and reloads the cart, so inputs show the truth. */
  async function change(call) {
    section.dataset.state = 'updating';
    try {
      cart = await call();
      cartError.hidden = true;
      section.dataset.state = 'ready';
      renderCart();
    } catch (err) {
      showError(err);
      await loadCart();
    }
  }

  function showError(err) {
    cartError.textContent = err.message;
    cartError.hidden = false;
  }

  function renderCart() {
    const items = cart?.items ?? [];
    table.hidden = items.length === 0;
    empty.hidden = cart === null || items.length > 0;
    lines.replaceChildren(...items.map(line));
    renderCoupons();
    renderCheckout();
    requestQuote();
  }

  function line(item) {
    const qty = h('input', {
      type: 'number',
      min: 1,
      max: Math.max(1, Math.min(MAX_QTY, item.stock)),
      value: String(item.qty),
      'data-testid': 'cart-line-qty',
      'aria-label': `Quantity of ${item.title}`,
    });
    qty.addEventListener('change', () => change(() => api.setQty(item.sku, Math.max(0, Math.trunc(Number(qty.value) || 0)))));
    return h(
      'tr',
      { 'data-testid': 'cart-line', 'data-sku': item.sku },
      h('td', {}, h('a', { href: `#/book/${item.sku}`, 'data-testid': 'cart-line-title' }, item.title), h('div', { class: 'muted' }, item.author)),
      h('td', {}, money(item.unitPriceCents, cart.currency, 'cart-line-price')),
      h('td', {}, qty),
      h('td', {}, money(item.lineTotalCents, cart.currency, 'cart-line-total')),
      h('td', {}, h('button', { type: 'button', class: 'link', 'data-testid': 'cart-line-remove', onclick: () => change(() => api.removeFromCart(item.sku)) }, 'Remove')),
    );
  }

  function applyCoupon(code) {
    const { coupons } = store.get();
    const problem = !COUPON_PATTERN.test(code)
      ? 'Coupon codes are 2 to 20 letters and digits.'
      : coupons.length >= MAX_COUPONS && !coupons.includes(code)
        ? `At most ${MAX_COUPONS} coupons per order.`
        : null;
    couponError.textContent = problem ?? '';
    couponError.hidden = problem === null;
    if (problem) return;
    couponInput.value = '';
    if (!coupons.includes(code)) store.set({ coupons: [...coupons, code] });
    renderCoupons();
    requestQuote();
  }

  function renderCoupons() {
    couponList.replaceChildren(
      ...store.get().coupons.map((code) =>
        h(
          'li',
          { class: 'chip', 'data-testid': 'coupon-chip', 'data-code': code },
          code,
          h(
            'button',
            {
              type: 'button',
              class: 'link',
              'data-testid': 'coupon-remove',
              'aria-label': `Remove coupon ${code}`,
              onclick: () => {
                store.set({ coupons: store.get().coupons.filter((c) => c !== code) });
                renderCoupons();
                requestQuote();
              },
            },
            '×',
          ),
        ),
      ),
    );
  }

  function renderShipping(quote) {
    shippingOptions.replaceChildren(
      ...quote.shipping.options.map((o) =>
        h(
          'label',
          { class: 'shipping-option', 'data-testid': 'shipping-option', 'data-service': o.service },
          h('input', {
            type: 'radio',
            name: 'shipping-service',
            value: o.service,
            checked: o.service === quote.shipping.service,
            'data-testid': `shipping-option-${o.service}`,
            onchange: () => {
              store.set({ shippingService: o.service });
              requestQuote();
            },
          }),
          h('span', { class: 'name' }, SHIPPING_LABELS[o.service] ?? o.service),
          h('span', { class: 'muted' }, o.carrier),
          money(o.costCents, quote.currency, 'shipping-cost'),
          h('span', { class: 'eta', 'data-testid': 'shipping-eta', 'data-eta': o.etaDate }, `arrives ${formatEta(o.etaDate)}`),
        ),
      ),
      quote.shipping.estimated ? h('p', { class: 'muted', 'data-testid': 'shipping-estimated' }, 'Estimated flat rates: live shipping prices are unavailable.') : null,
    );
  }

  function renderCheckout() {
    const loggedIn = store.get().session !== null;
    const hasItems = (cart?.items.length ?? 0) > 0;
    checkout.disabled = !(loggedIn && hasItems);
    if (!hasItems) hint.replaceChildren('Add a book to check out.');
    else if (!loggedIn) hint.replaceChildren('Please ', h('a', { href: '#/login?next=/cart', 'data-testid': 'checkout-login-link' }, 'log in'), ' to check out.');
    else hint.replaceChildren();
  }

  async function requestQuote() {
    const seq = ++quoteSeq;
    if (!cart || cart.items.length === 0) {
      summary.idle();
      return;
    }
    summary.loading();
    try {
      const quote = await api.quote();
      if (seq !== quoteSeq) return; // superseded by a newer change
      summary.show(quote);
      renderShipping(quote);
    } catch (err) {
      if (seq !== quoteSeq) return;
      summary.error(err.message);
    }
  }

  const unsubscribe = store.subscribe((_, patch) => {
    if ('session' in patch) renderCheckout();
  });
  loadCart();
  return unsubscribe;
}
