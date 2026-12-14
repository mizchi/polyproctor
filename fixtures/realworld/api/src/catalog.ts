/**
 * The product catalog: books seeded from contracts/catalog.json, searched and paged in memory, and
 * the stock counts that orders draw down. Prices are in USD cents; see `currency.ts` for others.
 */
import { readFile } from 'node:fs/promises';
import { ConflictError, NotFoundError } from './errors.ts';
import { compileSchema } from './schema.ts';

export const CATEGORIES = ['fiction', 'nonfiction', 'children', 'comics', 'textbook'] as const;
export type Category = (typeof CATEGORIES)[number];

/** `featured` is catalog order; every sort breaks ties by sku so pages are stable. */
export const SORTS = ['featured', 'title', 'author', 'price-asc', 'price-desc', 'newest'] as const;
export type Sort = (typeof SORTS)[number];

export const SKU_PATTERN = /^bk-\d{3}$/;

export interface Book {
  sku: string;
  title: string;
  author: string;
  category: Category;
  priceCents: number;
  weightGrams: number;
  isbn: string;
  publishedYear: number;
  stock: number;
}

export interface SearchParams {
  /** Whitespace-separated terms; a book matches when every term occurs in its title or author. */
  query: string;
  category?: Category;
  sort: Sort;
  /** 1-based. A page past the end is empty, not an error. */
  page: number;
  pageSize: number;
}

export interface SearchResult {
  items: Book[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** A quantity of one book, as in a cart or an order. */
export interface StockLine {
  sku: string;
  qty: number;
}

/** catalog.json failed validation. */
export class CatalogError extends Error {}

const validateBook = compileSchema({
  type: 'object',
  required: ['sku', 'title', 'author', 'category', 'priceCents', 'weightGrams', 'isbn', 'publishedYear', 'stock'],
  properties: {
    sku: { type: 'string', pattern: SKU_PATTERN.source },
    title: { type: 'string' },
    author: { type: 'string' },
    category: { type: 'string', enum: CATEGORIES },
    priceCents: { type: 'integer', minimum: 0 },
    weightGrams: { type: 'integer', minimum: 1 },
    isbn: { type: 'string', pattern: '^97[89][0-9]{10}$' },
    publishedYear: { type: 'integer', minimum: 1450 },
    stock: { type: 'integer', minimum: 0 },
  },
});

const COMPARE: Record<Sort, (a: Book, b: Book) => number> = {
  featured: () => 0,
  title: (a, b) => a.title.localeCompare(b.title, 'en'),
  author: (a, b) => a.author.localeCompare(b.author, 'en'),
  'price-asc': (a, b) => a.priceCents - b.priceCents,
  'price-desc': (a, b) => b.priceCents - a.priceCents,
  newest: (a, b) => b.publishedYear - a.publishedYear,
};

export class Catalog {
  /** In catalog order; the records are private (stock changes), callers get copies. */
  readonly #books: Book[];
  readonly #bySku: Map<string, Book>;
  readonly #searchText: Map<string, string>;

  constructor(books: readonly Book[]) {
    this.#books = books.map((b) => ({ ...b }));
    this.#bySku = new Map();
    this.#searchText = new Map();
    for (const book of this.#books) {
      if (this.#bySku.has(book.sku)) throw new CatalogError(`duplicate sku ${book.sku}`);
      this.#bySku.set(book.sku, book);
      this.#searchText.set(book.sku, `${book.title} ${book.author}`.toLowerCase());
    }
  }

  /** Reads and validates a catalog file (an array of books, contracts/catalog.json). */
  static async load(path: string): Promise<Catalog> {
    const data: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!Array.isArray(data)) throw new CatalogError(`${path}: expected an array of books`);
    data.forEach((record, i) => {
      const issues = validateBook(record);
      if (issues.length > 0) throw new CatalogError(`${path}: book ${i}${issues[0].path}: ${issues[0].message}`);
    });
    return new Catalog(data as Book[]);
  }

  /** A copy of the book; a missing book is a 404. */
  get(sku: string): Book {
    const book = this.#bySku.get(sku);
    if (!book) throw new NotFoundError('book_not_found', `No book with sku ${sku}`);
    return { ...book };
  }

  search(params: SearchParams): SearchResult {
    const terms = params.query.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = this.#books.filter(
      (b) =>
        (params.category === undefined || b.category === params.category) &&
        terms.every((t) => this.#searchText.get(b.sku)!.includes(t)),
    );
    const compare = COMPARE[params.sort];
    matches.sort((a, b) => compare(a, b) || a.sku.localeCompare(b.sku));
    const start = (params.page - 1) * params.pageSize;
    return {
      items: matches.slice(start, start + params.pageSize).map((b) => ({ ...b })),
      total: matches.length,
      page: params.page,
      pageSize: params.pageSize,
      totalPages: Math.ceil(matches.length / params.pageSize),
    };
  }

  /** Takes `lines` out of stock, all or nothing: 409 `insufficient_stock` names the first short sku. */
  reserve(lines: readonly StockLine[]): void {
    const wanted = new Map<string, number>();
    for (const { sku, qty } of lines) wanted.set(sku, (wanted.get(sku) ?? 0) + qty);
    for (const [sku, qty] of wanted) {
      const book = this.#bySku.get(sku);
      if (!book) throw new NotFoundError('book_not_found', `No book with sku ${sku}`);
      if (book.stock < qty) {
        throw new ConflictError('insufficient_stock', `Only ${book.stock} of ${sku} left`, { sku, available: book.stock });
      }
    }
    for (const [sku, qty] of wanted) this.#bySku.get(sku)!.stock -= qty;
  }

  /** Puts `lines` back into stock (a cancelled order, a failed checkout). */
  release(lines: readonly StockLine[]): void {
    for (const { sku, qty } of lines) {
      const book = this.#bySku.get(sku);
      if (book) book.stock += qty;
    }
  }
}
