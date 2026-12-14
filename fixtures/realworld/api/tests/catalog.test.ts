import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Catalog, CatalogError, CATEGORIES, SORTS } from '../src/catalog.ts';
import type { SearchParams } from '../src/catalog.ts';
import { ConflictError } from '../src/errors.ts';
import { CATALOG_PATH, catalogBooks, tempDir, testCatalog } from './helpers/fixtures.ts';

const defaults: SearchParams = { query: '', sort: 'featured', page: 1, pageSize: 12 };

describe('Catalog.search', () => {
  it('returns the first page in catalog order by default, and an empty page past the end', () => {
    const catalog = testCatalog();
    const result = catalog.search(defaults);
    assert.equal(result.total, 60);
    assert.equal(result.totalPages, 5);
    assert.deepEqual(result.items.map((b) => b.sku), Array.from({ length: 12 }, (_, i) => `bk-${String(i + 1).padStart(3, '0')}`));
    assert.deepEqual(catalog.search({ ...defaults, page: 9 }), { items: [], total: 60, page: 9, pageSize: 12, totalPages: 5 });
  });

  it('matches title and author case-insensitively, every term', () => {
    const catalog = testCatalog();
    const garden = catalog.search({ ...defaults, query: 'GARDEN', pageSize: 50 });
    assert.ok(garden.total > 0);
    for (const b of garden.items) assert.match(`${b.title} ${b.author}`, /garden/i);

    const byAuthor = catalog.search({ ...defaults, query: 'priya novak', pageSize: 50 });
    assert.ok(byAuthor.items.some((b) => b.sku === 'bk-002'));
    for (const b of byAuthor.items) assert.match(b.author, /Priya Novak/);

    assert.equal(catalog.search({ ...defaults, query: 'garden zebra' }).total, 0);
  });

  it('filters by category', () => {
    const result = testCatalog().search({ ...defaults, category: 'textbook', pageSize: 50 });
    assert.ok(result.total > 0);
    assert.ok(result.items.every((b) => b.category === 'textbook'));
    assert.equal(result.total, catalogBooks().filter((b) => b.category === 'textbook').length);
  });

  it('sorts by price, title and year, breaking ties by sku', () => {
    const catalog = testCatalog();
    const all = (sort: SearchParams['sort']) => catalog.search({ ...defaults, sort, pageSize: 100 }).items;
    const asc = all('price-asc');
    for (let i = 1; i < asc.length; i++) {
      const [a, b] = [asc[i - 1], asc[i]];
      assert.ok(a.priceCents < b.priceCents || (a.priceCents === b.priceCents && a.sku < b.sku), `${a.sku} before ${b.sku}`);
    }
    assert.equal(all('price-desc')[0].priceCents, Math.max(...asc.map((b) => b.priceCents)));
    const titles = all('title').map((b) => b.title);
    assert.deepEqual(titles, [...titles].sort((a, b) => a.localeCompare(b, 'en')));
    const years = all('newest').map((b) => b.publishedYear);
    assert.deepEqual(years, [...years].sort((a, b) => b - a));
  });

  it('pages through every query, category and sort without losing or repeating a book', () => {
    const catalog = testCatalog();
    const words = new Set(catalogBooks().flatMap((b) => `${b.title} ${b.author}`.toLowerCase().split(' ')));
    const queries = ['', ...[...words].filter((w) => w !== 'the'), 'the garden', ...'abcdefghijklmnopqrstuvwxyz'];
    let searches = 0;
    for (const query of queries) {
      for (const category of [undefined, ...CATEGORIES]) {
        for (const sort of SORTS) {
          const everything = catalog.search({ query, category, sort, page: 1, pageSize: 100 });
          for (const pageSize of [1, 2, 3, 4, 7, 25]) {
            const paged = [];
            for (let page = 1; page <= Math.max(1, Math.ceil(everything.total / pageSize)); page++) {
              const result = catalog.search({ query, category, sort, page, pageSize });
              assert.equal(result.total, everything.total);
              paged.push(...result.items.map((b) => b.sku));
              searches++;
            }
            assert.deepEqual(paged, everything.items.map((b) => b.sku), `${query}/${category}/${sort}/${pageSize}`);
          }
        }
      }
    }
    assert.ok(searches > 40_000, `${searches} searches`);
  });
});

describe('Catalog stock', () => {
  it('reserves all lines or none, and releases them back', () => {
    const catalog = testCatalog();
    const before = catalog.get('bk-009').stock;
    assert.throws(
      () => catalog.reserve([{ sku: 'bk-001', qty: 1 }, { sku: 'bk-009', qty: before + 1 }]),
      (err) => err instanceof ConflictError && err.code === 'insufficient_stock',
    );
    assert.equal(catalog.get('bk-001').stock, 32, 'nothing was taken');

    catalog.reserve([{ sku: 'bk-009', qty: before }]);
    assert.equal(catalog.get('bk-009').stock, 0);
    catalog.release([{ sku: 'bk-009', qty: 2 }]);
    assert.equal(catalog.get('bk-009').stock, 2);

    catalog.get('bk-001').stock = 0;
    catalog.search(defaults).items[0].stock = 0;
    assert.equal(catalog.get('bk-001').stock, 32, 'callers get copies');
  });
});

describe('Catalog.load', () => {
  it('loads contracts/catalog.json and rejects an invalid catalog', async (t) => {
    const catalog = await Catalog.load(CATALOG_PATH);
    assert.equal(catalog.get('bk-060').sku, 'bk-060');

    const dir = tempDir(t);
    const bad = catalogBooks();
    bad[3] = { ...bad[3], priceCents: -1 };
    writeFileSync(join(dir, 'bad.json'), JSON.stringify(bad));
    await assert.rejects(Catalog.load(join(dir, 'bad.json')), (err) => err instanceof CatalogError && /book 3\/priceCents/.test(err.message));
    writeFileSync(join(dir, 'dup.json'), JSON.stringify([bad[0], bad[0]]));
    await assert.rejects(Catalog.load(join(dir, 'dup.json')), /duplicate sku bk-001/);
  });
});
