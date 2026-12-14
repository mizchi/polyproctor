/**
 * Orders: checkout (cart + fresh quote -> order), the order lifecycle and its state machine.
 *
 *   placed -> shipped -> delivered -> refunded
 *   placed -> cancelled
 *
 * Any other move is an `InvalidTransitionError` (409). Placing an order takes the books out of
 * stock; cancelling puts them back (a refund does not: returned books go through the warehouse).
 */
import type { CartService } from './cart.ts';
import type { Catalog, Category } from './catalog.ts';
import type { Currency, Region } from './currency.ts';
import type { Database, OrderRow } from './db.ts';
import { ConflictError, NotFoundError } from './errors.ts';
import { formatOrderId, parseOrderId } from './ids.ts';
import type { PricedCart } from './quote.ts';
import type { ShippingService } from './shipping-client.ts';
import { isoDateTime, systemClock } from './time.ts';
import type { Clock } from './time.ts';
import type { CheckoutOptions } from './validate.ts';

export const ORDER_STATUSES = ['placed', 'shipped', 'delivered', 'cancelled', 'refunded'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

const TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  placed: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: ['refunded'],
  cancelled: [],
  refunded: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export class InvalidTransitionError extends ConflictError {
  readonly from: OrderStatus;
  readonly to: OrderStatus;

  constructor(orderId: string, from: OrderStatus, to: OrderStatus) {
    super('invalid_transition', `Order ${orderId} is ${from} and cannot become ${to}`, { from, to });
    this.from = from;
    this.to = to;
  }
}

/** A book as ordered: title, category and price are copied, later catalog changes do not apply. */
export interface OrderItem {
  sku: string;
  title: string;
  category: Category;
  qty: number;
  /** In the order's currency. */
  unitPriceCents: number;
}

/** An order as the API shows it. */
export interface Order {
  orderId: string;
  customerId: string;
  placedAt: string;
  updatedAt: string;
  status: OrderStatus;
  region: Region;
  currency: Currency;
  shippingService: ShippingService;
  items: OrderItem[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  shippingCents: number;
  totalCents: number;
  /** The coupons that applied. */
  coupons: string[];
}

/** Prices a cart; `QuoteService` in production. */
export interface CartPricer {
  price(cartId: string, options: CheckoutOptions): Promise<PricedCart>;
}

export interface OrderServiceOptions {
  db: Database;
  carts: CartService;
  catalog: Catalog;
  pricer: CartPricer;
  clock?: Clock;
}

export class OrderService {
  readonly #db: Database;
  readonly #carts: CartService;
  readonly #catalog: Catalog;
  readonly #pricer: CartPricer;
  readonly #clock: Clock;

  constructor(options: OrderServiceOptions) {
    this.#db = options.db;
    this.#carts = options.carts;
    this.#catalog = options.catalog;
    this.#pricer = options.pricer;
    this.#clock = options.clock ?? systemClock;
  }

  /**
   * Turns the cart into an order at today's price, takes the stock and empties the cart. Fails
   * with 409 `cart_empty`, `insufficient_stock`, or `cart_changed` when the cart was modified
   * while it was being priced.
   */
  async place(customerId: string, cartId: string, options: CheckoutOptions): Promise<Order> {
    const priced = await this.#pricer.price(cartId, options);
    const lines = this.#carts.lines(cartId);
    const pricedLines = priced.items.map((i) => ({ sku: i.sku, qty: i.qty }));
    if (JSON.stringify(lines) !== JSON.stringify(pricedLines)) {
      throw new ConflictError('cart_changed', 'The cart changed during checkout, please review it');
    }
    const { quote } = priced;
    this.#catalog.reserve(lines);
    try {
      const id = this.#db.transaction(() => {
        const orderId = this.#db.insertOrder({
          customerId,
          placedAt: isoDateTime(this.#clock()),
          status: 'placed',
          region: priced.region,
          currency: priced.currency,
          shippingService: priced.shippingService,
          subtotalCents: quote.subtotalCents,
          discountCents: quote.discountCents,
          taxCents: quote.taxCents,
          shippingCents: quote.shippingCents,
          totalCents: quote.totalCents,
          coupons: quote.appliedCoupons,
          items: priced.items,
        });
        this.#carts.clear(cartId);
        return orderId;
      });
      return toOrder(this.#db.findOrder(id)!);
    } catch (err) {
      this.#catalog.release(lines);
      throw err;
    }
  }

  /** A customer's orders, newest first. */
  list(customerId: string): Order[] {
    return this.#db.ordersByCustomer(customerId).map(toOrder);
  }

  /** One of the customer's orders; someone else's order is a 404, like a missing one. */
  get(orderId: string, customerId: string): Order {
    const row = this.#find(orderId);
    if (row.customerId !== customerId) throw orderNotFound(orderId);
    return toOrder(row);
  }

  /** The customer cancels an order that has not shipped yet; its books go back into stock. */
  cancel(orderId: string, customerId: string): Order {
    const order = this.get(orderId, customerId);
    const cancelled = this.transition(orderId, 'cancelled');
    this.#catalog.release(order.items);
    return cancelled;
  }

  /** Moves an order along its lifecycle (fulfilment calls this for shipped, delivered, refunded). */
  transition(orderId: string, to: OrderStatus): Order {
    const row = this.#find(orderId);
    if (!canTransition(row.status, to) || !this.#db.updateOrderStatus(row.id, row.status, to, isoDateTime(this.#clock()))) {
      throw new InvalidTransitionError(orderId, row.status, to);
    }
    return toOrder(this.#db.findOrder(row.id)!);
  }

  /** Every order, oldest first, read lazily (the export). */
  *all(): Generator<Order> {
    for (const row of this.#db.allOrders()) yield toOrder(row);
  }

  #find(orderId: string): OrderRow {
    const id = parseOrderId(orderId);
    const row = id === undefined ? undefined : this.#db.findOrder(id);
    if (!row) throw orderNotFound(orderId);
    return row;
  }
}

function orderNotFound(orderId: string): NotFoundError {
  return new NotFoundError('order_not_found', `No order ${orderId}`);
}

function toOrder(row: OrderRow): Order {
  const { id, ...rest } = row;
  return { orderId: formatOrderId(id), ...rest };
}
