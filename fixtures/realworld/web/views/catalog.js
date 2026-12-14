/**
 * The catalog: search (debounced), category filter, sort, pagination. The search state lives in
 * the URL (`#/?query=river&category=fiction&sort=title&page=2`), so it survives reloads and the
 * back button; typing replaces the URL instead of adding history entries.
 */
import { CATEGORIES, categoryLabel, PAGE_SIZE, SEARCH_DEBOUNCE_MS, SORTS } from '../constants.js';
import { debounce, h } from '../dom.js';
import { money, stockBadge } from './components.js';

export const title = 'Catalog';

export function render(root, { query, api, toast }) {
  const state = {
    query: query.get('query') ?? '',
    category: query.get('category') ?? '',
    sort: query.get('sort') ?? 'featured',
    page: Math.max(1, Number(query.get('page')) || 1),
  };
  let requestSeq = 0;
  const searchLater = debounce((value) => update({ query: value.trim(), page: 1 }), SEARCH_DEBOUNCE_MS);

  const search = h('input', {
    type: 'search',
    'data-testid': 'catalog-search',
    placeholder: 'Search by title or author',
    'aria-label': 'Search by title or author',
    value: state.query,
    oninput: (e) => searchLater(e.target.value),
  });
  const category = h(
    'select',
    { 'data-testid': 'category-filter', 'aria-label': 'Category', onchange: (e) => update({ category: e.target.value, page: 1 }) },
    h('option', { value: '' }, 'All categories'),
    CATEGORIES.map((c) => h('option', { value: c.code, selected: c.code === state.category }, c.label)),
  );
  const sort = h(
    'select',
    { 'data-testid': 'sort-select', 'aria-label': 'Sort by', onchange: (e) => update({ sort: e.target.value, page: 1 }) },
    SORTS.map((s) => h('option', { value: s.code, selected: s.code === state.sort }, s.label)),
  );
  const count = h('p', { class: 'muted', 'data-testid': 'catalog-count' });
  const list = h('ul', { class: 'book-grid', 'data-testid': 'catalog-list' });
  const empty = h('p', { class: 'empty', 'data-testid': 'catalog-empty', hidden: true }, 'No books match your search.');
  const error = h('p', { class: 'error', role: 'alert', 'data-testid': 'catalog-error', hidden: true });
  const prev = h('button', { type: 'button', 'data-testid': 'page-prev', onclick: () => update({ page: state.page - 1 }) }, 'Previous');
  const next = h('button', { type: 'button', 'data-testid': 'page-next', onclick: () => update({ page: state.page + 1 }) }, 'Next');
  const indicator = h('span', { 'data-testid': 'page-indicator' });
  const section = h(
    'section',
    { class: 'catalog', 'data-testid': 'catalog-view', 'data-state': 'loading' },
    h('div', { class: 'filters' }, search, category, sort),
    count,
    error,
    list,
    empty,
    h('nav', { class: 'pagination', 'data-testid': 'pagination', 'aria-label': 'Pages' }, prev, indicator, next),
  );
  root.append(section);

  function update(patch) {
    Object.assign(state, patch);
    const params = new URLSearchParams();
    if (state.query) params.set('query', state.query);
    if (state.category) params.set('category', state.category);
    if (state.sort !== 'featured') params.set('sort', state.sort);
    if (state.page > 1) params.set('page', String(state.page));
    const hash = params.toString() ? `#/?${params}` : '#/';
    if (location.hash !== hash) history.replaceState(null, '', hash);
    load();
  }

  async function load() {
    const seq = ++requestSeq;
    section.dataset.state = 'loading';
    const params = { query: state.query, category: state.category, sort: state.sort, page: state.page, pageSize: PAGE_SIZE };
    try {
      const result = await api.books(params);
      if (seq !== requestSeq) return; // a newer search is on its way
      show(result);
      error.hidden = true;
      section.dataset.state = 'ready';
    } catch (err) {
      if (seq !== requestSeq) return;
      error.textContent = err.message;
      error.hidden = false;
      section.dataset.state = 'error';
    }
  }

  function show(result) {
    list.replaceChildren(...result.items.map(card));
    empty.hidden = result.total > 0;
    count.textContent = `${result.total} ${result.total === 1 ? 'book' : 'books'}`;
    indicator.textContent = `Page ${result.totalPages === 0 ? 0 : result.page} of ${result.totalPages}`;
    prev.disabled = result.page <= 1;
    next.disabled = result.page >= result.totalPages;
  }

  function card(book) {
    const add = h('button', { type: 'button', class: 'secondary', 'data-testid': 'book-card-add', disabled: !book.inStock }, 'Add to cart');
    add.addEventListener('click', async () => {
      add.disabled = true;
      try {
        await api.addToCart(book.sku, 1);
        toast(`Added "${book.title}" to your cart`);
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        add.disabled = !book.inStock;
      }
    });
    return h(
      'li',
      { class: 'book-card', 'data-testid': 'book-card', 'data-sku': book.sku },
      h('a', { href: `#/book/${book.sku}`, 'data-testid': 'book-link' }, h('h3', { 'data-testid': 'book-title' }, book.title)),
      h('p', { class: 'author', 'data-testid': 'book-author' }, book.author),
      h('p', { class: 'meta' }, h('span', { 'data-testid': 'book-category' }, categoryLabel(book.category)), ' · ', book.publishedYear),
      h('p', { class: 'buy' }, money(book.priceCents, book.currency, 'book-price'), stockBadge(book.stock)),
      add,
    );
  }

  load();
  return () => searchLater.cancel();
}
