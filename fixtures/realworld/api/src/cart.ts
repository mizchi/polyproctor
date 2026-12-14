/**
 * Shopping carts. A cart is anonymous: whoever holds its id (the `x-cart-id` header) can use it.
 * Quantities are checked against the stock when they change; the stock itself is only taken at
 * checkout (`orders.ts`), so a cart can go stale and checkout re-checks.
 */
import type { Catalog, Category } from './catalog.ts';
import { convertUsdCents, currencyOf } from './currency.ts';
import type { Currency, Region } from './currency.ts';
import type { CartLine, Database } from './db.ts';
import { ConflictError } from './errors.ts';
import { isCartId, newCartId } from './ids.ts';
import { isoDateTime, systemClock } from './time.ts';
import type { Clock } from './time.ts';
import { MAX_LINE_QTY } from './validate.ts';

export interface CartItemView {
  sku: string;
  title: string;
  author: string;
  category: Category;
  qty: number;
  /** In the view's currency. */
  unitPriceCents: number;
  lineTotalCents: number;
  stock: number;
}

/** A cart priced in one region's currency, before discounts, tax and shipping. */
export interface CartView {
  id: string;
  region: Region;
  currency: Currency;
  items: CartItemView[];
  itemCount: number;
  subtotalCents: number;
}

export class CartService {
  readonly #db: Database;
  readonly #catalog: Catalog;
  readonly #clock: Clock;

  constructor(options: { db: Database; catalog: Catalog; clock?: Clock }) {
    this.#db = options.db;
    this.#catalog = options.catalog;
    this.#clock = options.clock ?? systemClock;
  }

  /**
   * The cart to work on: `requested` if it names an existing cart, otherwise a new empty one (no
   * id yet, or a stale id from before a restart). Callers return the id to the client.
   */
  open(requested: string | undefined): string {
    if (requested !== undefined && isCartId(requested) && this.#db.cartExists(requested)) return requested;
    const id = newCartId();
    this.#db.insertCart(id, this.#now());
    return id;
  }

  lines(cartId: string): CartLine[] {
    return this.#db.cartLines(cartId);
  }

  /** Adds `qty` of a book (to the existing line, if any). */
  add(cartId: string, sku: string, qty: number): void {
    const current = this.lines(cartId).find((l) => l.sku === sku)?.qty ?? 0;
    this.#setChecked(cartId, sku, current + qty);
  }

  /** Sets the quantity of a book; 0 removes the line. */
  setQty(cartId: string, sku: string, qty: number): void {
    if (qty === 0) this.remove(cartId, sku);
    else this.#setChecked(cartId, sku, qty);
  }

  /** Removes a line; removing a book that is not in the cart is a no-op. */
  remove(cartId: string, sku: string): void {
    this.#db.deleteCartLine(cartId, sku, this.#now());
  }

  clear(cartId: string): void {
    this.#db.clearCart(cartId, this.#now());
  }

  view(cartId: string, region: Region): CartView {
    const currency = currencyOf(region);
    const items = this.lines(cartId).map(({ sku, qty }) => {
      const book = this.#catalog.get(sku);
      const unitPriceCents = convertUsdCents(book.priceCents, currency);
      return { sku, title: book.title, author: book.author, category: book.category, qty, unitPriceCents, lineTotalCents: unitPriceCents * qty, stock: book.stock };
    });
    return {
      id: cartId,
      region,
      currency,
      items,
      itemCount: items.reduce((n, i) => n + i.qty, 0),
      subtotalCents: items.reduce((n, i) => n + i.lineTotalCents, 0),
    };
  }

  #setChecked(cartId: string, sku: string, qty: number): void {
    const book = this.#catalog.get(sku);
    if (qty > MAX_LINE_QTY) throw new ConflictError('quantity_limit', `At most ${MAX_LINE_QTY} of one book per order`, { sku, max: MAX_LINE_QTY });
    if (qty > book.stock) {
      throw new ConflictError('insufficient_stock', book.stock === 0 ? `${book.title} is out of stock` : `Only ${book.stock} of ${book.title} left`, { sku, available: book.stock });
    }
    this.#db.setCartLine(cartId, sku, qty, this.#now());
  }

  #now(): string {
    return isoDateTime(this.#clock());
  }
}
