/**
 * The repository: users, carts and orders in SQLite (`node:sqlite`). The shop runs on an in-memory
 * database that is seeded at start; every query of the app goes through this class.
 */
import { DatabaseSync } from 'node:sqlite';
import type { StatementSync } from 'node:sqlite';
import type { Currency, Region } from './currency.ts';
import type { OrderItem, OrderStatus } from './orders.ts';
import type { ShippingService } from './shipping-client.ts';

const SCHEMA = `
  CREATE TABLE users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    password_hash TEXT NOT NULL
  );
  CREATE TABLE carts (
    id         TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE cart_items (
    cart_id TEXT NOT NULL REFERENCES carts (id) ON DELETE CASCADE,
    sku     TEXT NOT NULL,
    qty     INTEGER NOT NULL CHECK (qty > 0),
    PRIMARY KEY (cart_id, sku)
  );
  CREATE TABLE orders (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id      TEXT NOT NULL,
    placed_at        TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    status           TEXT NOT NULL CHECK (status IN ('placed', 'shipped', 'delivered', 'cancelled', 'refunded')),
    region           TEXT NOT NULL,
    currency         TEXT NOT NULL,
    shipping_service TEXT NOT NULL,
    subtotal_cents   INTEGER NOT NULL,
    discount_cents   INTEGER NOT NULL,
    tax_cents        INTEGER NOT NULL,
    shipping_cents   INTEGER NOT NULL,
    total_cents      INTEGER NOT NULL,
    coupons          TEXT NOT NULL
  );
  CREATE INDEX orders_by_customer ON orders (customer_id, id);
  CREATE TABLE order_items (
    order_id         INTEGER NOT NULL REFERENCES orders (id),
    position         INTEGER NOT NULL,
    sku              TEXT NOT NULL,
    title            TEXT NOT NULL,
    category         TEXT NOT NULL,
    qty              INTEGER NOT NULL,
    unit_price_cents INTEGER NOT NULL,
    PRIMARY KEY (order_id, position)
  );
`;

export interface UserRow {
  id: number;
  email: string;
  name: string;
  passwordHash: string;
}

export interface CartLine {
  sku: string;
  qty: number;
}

/** An order as stored; `orders.ts` turns `id` into the public `ord_NNNNNN`. */
export interface OrderRow {
  id: number;
  customerId: string;
  placedAt: string;
  updatedAt: string;
  status: OrderStatus;
  region: Region;
  currency: Currency;
  shippingService: ShippingService;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  shippingCents: number;
  totalCents: number;
  coupons: string[];
  items: OrderItem[];
}

export type NewOrder = Omit<OrderRow, 'id' | 'updatedAt'>;

type Row = Record<string, unknown>;

const ORDER_COLUMNS = `id, customer_id, placed_at, updated_at, status, region, currency, shipping_service,
  subtotal_cents, discount_cents, tax_cents, shipping_cents, total_cents, coupons`;

export class Database {
  readonly #db: DatabaseSync;
  readonly #sql: Record<string, StatementSync>;
  #inTransaction = false;

  constructor(location = ':memory:') {
    this.#db = new DatabaseSync(location);
    this.#db.exec('PRAGMA foreign_keys = ON;');
    this.#db.exec(SCHEMA);
    const prepare = (sql: string) => this.#db.prepare(sql);
    this.#sql = {
      insertUser: prepare('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)'),
      userByEmail: prepare('SELECT id, email, name, password_hash FROM users WHERE email = ?'),
      userById: prepare('SELECT id, email, name, password_hash FROM users WHERE id = ?'),
      insertCart: prepare('INSERT INTO carts (id, created_at, updated_at) VALUES (?, ?, ?)'),
      cartExists: prepare('SELECT 1 AS found FROM carts WHERE id = ?'),
      touchCart: prepare('UPDATE carts SET updated_at = ? WHERE id = ?'),
      cartLines: prepare('SELECT sku, qty FROM cart_items WHERE cart_id = ? ORDER BY rowid'),
      upsertCartLine: prepare(
        'INSERT INTO cart_items (cart_id, sku, qty) VALUES (?, ?, ?) ON CONFLICT (cart_id, sku) DO UPDATE SET qty = excluded.qty',
      ),
      deleteCartLine: prepare('DELETE FROM cart_items WHERE cart_id = ? AND sku = ?'),
      clearCart: prepare('DELETE FROM cart_items WHERE cart_id = ?'),
      insertOrder: prepare(`INSERT INTO orders (customer_id, placed_at, updated_at, status, region, currency, shipping_service,
        subtotal_cents, discount_cents, tax_cents, shipping_cents, total_cents, coupons) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      insertOrderItem: prepare(
        'INSERT INTO order_items (order_id, position, sku, title, category, qty, unit_price_cents) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ),
      orderById: prepare(`SELECT ${ORDER_COLUMNS} FROM orders WHERE id = ?`),
      ordersByCustomer: prepare(`SELECT ${ORDER_COLUMNS} FROM orders WHERE customer_id = ? ORDER BY id DESC`),
      orderItems: prepare('SELECT sku, title, category, qty, unit_price_cents FROM order_items WHERE order_id = ? ORDER BY position'),
      updateOrderStatus: prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ? AND status = ?'),
    };
  }

  close(): void {
    this.#db.close();
  }

  /**
   * Runs `fn` in a transaction: committed if it returns, rolled back if it throws. Called inside
   * another transaction, `fn` simply joins it.
   */
  transaction<T>(fn: () => T): T {
    if (this.#inTransaction) return fn();
    this.#db.exec('BEGIN IMMEDIATE');
    this.#inTransaction = true;
    try {
      const result = fn();
      this.#db.exec('COMMIT');
      return result;
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    } finally {
      this.#inTransaction = false;
    }
  }

  // users

  insertUser(user: Omit<UserRow, 'id'>): UserRow {
    const { lastInsertRowid } = this.#sql.insertUser.run(user.email, user.name, user.passwordHash);
    return { id: Number(lastInsertRowid), ...user };
  }

  findUserByEmail(email: string): UserRow | undefined {
    const row = this.#sql.userByEmail.get(email) as Row | undefined;
    return row && toUser(row);
  }

  findUserById(id: number): UserRow | undefined {
    const row = this.#sql.userById.get(id) as Row | undefined;
    return row && toUser(row);
  }

  // carts

  insertCart(id: string, now: string): void {
    this.#sql.insertCart.run(id, now, now);
  }

  cartExists(id: string): boolean {
    return this.#sql.cartExists.get(id) !== undefined;
  }

  /** The cart's lines in the order they were first added. */
  cartLines(cartId: string): CartLine[] {
    return (this.#sql.cartLines.all(cartId) as Row[]).map((r) => ({ sku: String(r.sku), qty: Number(r.qty) }));
  }

  /** Sets the quantity of a line, adding it at the end if it is new. */
  setCartLine(cartId: string, sku: string, qty: number, now: string): void {
    this.#sql.upsertCartLine.run(cartId, sku, qty);
    this.#sql.touchCart.run(now, cartId);
  }

  deleteCartLine(cartId: string, sku: string, now: string): void {
    this.#sql.deleteCartLine.run(cartId, sku);
    this.#sql.touchCart.run(now, cartId);
  }

  clearCart(cartId: string, now: string): void {
    this.#sql.clearCart.run(cartId);
    this.#sql.touchCart.run(now, cartId);
  }

  // orders

  /** Stores a new order with its items and returns its numeric id. */
  insertOrder(order: NewOrder): number {
    return this.transaction(() => {
      const { lastInsertRowid } = this.#sql.insertOrder.run(
        order.customerId, order.placedAt, order.placedAt, order.status, order.region, order.currency, order.shippingService,
        order.subtotalCents, order.discountCents, order.taxCents, order.shippingCents, order.totalCents, JSON.stringify(order.coupons),
      );
      const id = Number(lastInsertRowid);
      order.items.forEach((item, position) => {
        this.#sql.insertOrderItem.run(id, position, item.sku, item.title, item.category, item.qty, item.unitPriceCents);
      });
      return id;
    });
  }

  findOrder(id: number): OrderRow | undefined {
    const row = this.#sql.orderById.get(id) as Row | undefined;
    return row && this.#toOrder(row);
  }

  /** A customer's orders, newest first. */
  ordersByCustomer(customerId: string): OrderRow[] {
    return (this.#sql.ordersByCustomer.all(customerId) as Row[]).map((r) => this.#toOrder(r));
  }

  /**
   * Every order, oldest first, read lazily. Each call prepares its own statement, so two exports
   * running at once do not reset each other's cursor.
   */
  *allOrders(): Generator<OrderRow> {
    const statement = this.#db.prepare(`SELECT ${ORDER_COLUMNS} FROM orders ORDER BY id`);
    for (const row of statement.iterate() as Iterable<Row>) yield this.#toOrder(row);
  }

  /** Moves an order from status `from` to `to`; false if it was not in `from` (or does not exist). */
  updateOrderStatus(id: number, from: OrderStatus, to: OrderStatus, now: string): boolean {
    return this.#sql.updateOrderStatus.run(to, now, id, from).changes === 1;
  }

  #toOrder(r: Row): OrderRow {
    const items = (this.#sql.orderItems.all(r.id as number) as Row[]).map((i) => ({
      sku: String(i.sku),
      title: String(i.title),
      category: i.category as OrderItem['category'],
      qty: Number(i.qty),
      unitPriceCents: Number(i.unit_price_cents),
    }));
    return {
      id: Number(r.id),
      customerId: String(r.customer_id),
      placedAt: String(r.placed_at),
      updatedAt: String(r.updated_at),
      status: r.status as OrderStatus,
      region: r.region as Region,
      currency: r.currency as Currency,
      shippingService: r.shipping_service as ShippingService,
      subtotalCents: Number(r.subtotal_cents),
      discountCents: Number(r.discount_cents),
      taxCents: Number(r.tax_cents),
      shippingCents: Number(r.shipping_cents),
      totalCents: Number(r.total_cents),
      coupons: JSON.parse(String(r.coupons)) as string[],
      items,
    };
  }
}

function toUser(r: Row): UserRow {
  return { id: Number(r.id), email: String(r.email), name: String(r.name), passwordHash: String(r.password_hash) };
}
