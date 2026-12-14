/** A book's page (`#/book/bk-001`) with the add-to-cart form. */
import { categoryLabel } from '../constants.js';
import { h } from '../dom.js';
import { money, stockBadge } from './components.js';

export const title = 'Book';

/** The API's limit for one line of a cart. */
const MAX_QTY = 99;

export function render(root, { params, api }) {
  const section = h('section', { class: 'book-page', 'data-testid': 'book-view', 'data-state': 'loading' }, h('a', { href: '#/', 'data-testid': 'back-to-catalog' }, '← Back to the catalog'));
  root.append(section);

  api.book(params.sku).then(
    (book) => {
      section.append(detail(book));
      section.dataset.state = 'ready';
      document.title = `${book.title} · Bookshop`;
    },
    (err) => {
      const message = err.status === 404 ? 'There is no such book.' : err.message;
      section.append(h('p', { class: 'error', role: 'alert', 'data-testid': 'book-not-found' }, message));
      section.dataset.state = 'error';
    },
  );

  function detail(book) {
    const max = Math.min(MAX_QTY, book.stock);
    const qty = h('input', { type: 'number', min: 1, max: Math.max(1, max), value: '1', 'data-testid': 'add-qty', disabled: !book.inStock, 'aria-label': 'Quantity' });
    const submit = h('button', { type: 'submit', 'data-testid': 'add-to-cart', disabled: !book.inStock }, 'Add to cart');
    const status = h('p', { class: 'status', role: 'status', 'data-testid': 'add-to-cart-status' });

    const form = h('form', { class: 'add-to-cart', 'data-testid': 'add-to-cart-form' }, h('label', {}, 'Quantity ', qty), submit);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      submit.disabled = true;
      status.dataset.kind = '';
      try {
        const n = Number(qty.value);
        const cart = await api.addToCart(book.sku, n);
        const inCart = cart.items.find((i) => i.sku === book.sku)?.qty ?? n;
        status.textContent = `Added ${n} to your cart (${inCart} in cart).`;
        status.dataset.kind = 'success';
      } catch (err) {
        status.textContent = err.message;
        status.dataset.kind = 'error';
      } finally {
        submit.disabled = !book.inStock;
      }
    });

    return h(
      'article',
      { class: 'book-detail', 'data-testid': 'book-detail', 'data-sku': book.sku },
      h('h2', { 'data-testid': 'book-detail-title' }, book.title),
      h('p', { class: 'author', 'data-testid': 'book-detail-author' }, `by ${book.author}`),
      h(
        'dl',
        { class: 'facts' },
        h('dt', {}, 'Category'), h('dd', { 'data-testid': 'book-detail-category' }, categoryLabel(book.category)),
        h('dt', {}, 'Published'), h('dd', {}, book.publishedYear),
        h('dt', {}, 'ISBN'), h('dd', { 'data-testid': 'book-detail-isbn' }, book.isbn),
        h('dt', {}, 'Weight'), h('dd', {}, `${book.weightGrams} g`),
      ),
      h('p', { class: 'buy' }, money(book.priceCents, book.currency, 'book-detail-price'), stockBadge(book.stock)),
      form,
      status,
    );
  }
}
