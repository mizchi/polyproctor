/** Pieces several views share: prices, stock badges, the quote breakdown. */
import { COUPON_REASONS } from '../constants.js';
import { h } from '../dom.js';
import { formatMoney, stockLevel } from '../format.js';

/** A price; `data-amount` (minor units) and `data-currency` carry the exact value for tests. */
export function money(minor, currency, testid, prefix = '') {
  return h('span', { class: 'money', 'data-testid': testid, 'data-amount': minor, 'data-currency': currency }, `${prefix}${formatMoney(minor, currency)}`);
}

export function stockBadge(stock) {
  const { level, label } = stockLevel(stock);
  return h('span', { class: `badge stock-${level}`, 'data-testid': 'stock-badge', 'data-stock': stock, 'data-stock-level': level }, label);
}

/**
 * The quote breakdown (subtotal, discount, tax, shipping, total, coupons). Its `data-state` is
 * `idle`, `loading`, `ready` or `error`; wait for `ready` before reading amounts.
 */
export function createQuoteSummary() {
  const body = h('div', { class: 'quote-body' });
  const element = h('section', { class: 'quote-summary', 'data-testid': 'quote-summary', 'data-state': 'idle', 'aria-live': 'polite' }, h('h3', {}, 'Order summary'), body);
  const setState = (state, ...content) => {
    element.dataset.state = state;
    body.replaceChildren(...content);
  };

  return {
    element,
    idle: () => setState('idle'),
    loading: () => setState('loading', h('p', { class: 'muted', 'data-testid': 'quote-loading' }, 'Calculating...')),
    error: (message) => setState('error', h('p', { class: 'error', role: 'alert', 'data-testid': 'quote-error' }, message)),
    show(quote) {
      const c = quote.currency;
      const row = (label, amount, testid, prefix) => [h('dt', {}, label), h('dd', {}, money(amount, c, testid, prefix))];
      setState(
        'ready',
        h(
          'dl',
          { class: 'totals' },
          row('Subtotal', quote.subtotalCents, 'quote-subtotal'),
          row('Discount', quote.discountCents, 'quote-discount', quote.discountCents > 0 ? '-' : ''),
          row('Tax', quote.taxCents, 'quote-tax'),
          row(`Shipping${quote.shipping.estimated ? ' (estimated)' : ''}`, quote.shippingCents, 'quote-shipping'),
          h('dt', { class: 'total' }, 'Total'),
          h('dd', { class: 'total' }, money(quote.totalCents, c, 'quote-total')),
        ),
        quote.appliedCoupons.length > 0 &&
          h('ul', { class: 'coupons applied', 'data-testid': 'applied-coupons' }, quote.appliedCoupons.map((code) => h('li', { 'data-testid': 'applied-coupon', 'data-code': code }, `${code} applied`))),
        quote.rejectedCoupons.length > 0 &&
          h(
            'ul',
            { class: 'coupons rejected', 'data-testid': 'rejected-coupons' },
            quote.rejectedCoupons.map(({ code, reason }) =>
              h('li', { 'data-testid': 'rejected-coupon', 'data-code': code, 'data-reason': reason }, `${code}: ${COUPON_REASONS[reason] ?? reason}`),
            ),
          ),
      );
    },
  };
}
