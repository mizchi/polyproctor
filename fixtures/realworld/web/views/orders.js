/**
 * Order history (`#/orders`), newest first, with cancel for orders that have not shipped. After
 * checkout the URL carries `?placed=<orderId>` and the page confirms that order.
 */
import { h } from '../dom.js';
import { formatDate } from '../format.js';
import { money } from './components.js';

export const title = 'Orders';

export function render(root, { query, api, store }) {
  const placed = query.get('placed');
  const list = h('tbody');
  const table = h(
    'table',
    { class: 'orders', 'data-testid': 'order-list', hidden: true },
    h('thead', {}, h('tr', {}, h('th', {}, 'Order'), h('th', {}, 'Placed'), h('th', {}, 'Books'), h('th', {}, 'Status'), h('th', {}, 'Total'), h('th', {}, ''))),
    list,
  );
  const message = h('div', { class: 'notice' });
  const error = h('p', { class: 'error', role: 'alert', 'data-testid': 'orders-error', hidden: true });
  const section = h(
    'section',
    { class: 'orders-page', 'data-testid': 'orders-view', 'data-state': 'loading' },
    placed && h('p', { class: 'confirmation', 'data-testid': 'order-confirmation' }, 'Thank you! Your order ', h('strong', { 'data-testid': 'order-confirmation-id' }, placed), ' has been placed.'),
    h('h2', {}, 'Your orders'),
    message,
    error,
    table,
  );
  root.append(section);

  async function load() {
    if (store.get().session === null) {
      message.replaceChildren(h('p', { 'data-testid': 'orders-login-required' }, 'Please ', h('a', { href: '#/login?next=/orders', 'data-testid': 'orders-login-link' }, 'log in'), ' to see your orders.'));
      table.hidden = true;
      section.dataset.state = 'ready';
      return;
    }
    try {
      const { orders } = await api.orders();
      message.replaceChildren(orders.length === 0 ? h('p', { 'data-testid': 'orders-empty' }, 'You have no orders yet.') : '');
      table.hidden = orders.length === 0;
      list.replaceChildren(...orders.map(row));
      section.dataset.state = 'ready';
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      // A 401 also logs the user out; the store subscription below then shows the login prompt.
      section.dataset.state = 'error';
    }
  }

  function row(order) {
    const books = order.items.map((i) => `${i.title} × ${i.qty}`).join(', ');
    const cancel =
      order.status === 'placed' &&
      h('button', { type: 'button', class: 'link', 'data-testid': 'order-cancel' }, 'Cancel');
    if (cancel) {
      cancel.addEventListener('click', async () => {
        cancel.disabled = true;
        try {
          await api.cancelOrder(order.orderId);
          error.hidden = true;
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
        }
        load();
      });
    }
    return h(
      'tr',
      { 'data-testid': 'order-row', 'data-order-id': order.orderId, 'data-status': order.status },
      h('td', { 'data-testid': 'order-id' }, order.orderId),
      h('td', { 'data-testid': 'order-date' }, formatDate(order.placedAt)),
      h('td', { 'data-testid': 'order-items' }, books),
      h('td', {}, h('span', { class: `badge status-${order.status}`, 'data-testid': 'order-status' }, order.status)),
      h('td', {}, money(order.totalCents, order.currency, 'order-total')),
      h('td', {}, cancel),
    );
  }

  const unsubscribe = store.subscribe((_, patch) => {
    if ('session' in patch) load();
  });
  load();
  return unsubscribe;
}
