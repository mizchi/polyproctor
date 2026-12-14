/**
 * The orders export for analytics (`GET /api/export/orders.jsonl`): one JSON object per line, in
 * exactly the shape of contracts/order.schema.json, the same as contracts/orders.sample.jsonl.
 * Fields the API shows but the contract does not have (`updatedAt`, `shippingService`) are left out.
 */
import type { Category } from './catalog.ts';
import type { Currency, Region } from './currency.ts';
import type { Order, OrderStatus } from './orders.ts';

export const JSONL_CONTENT_TYPE = 'application/x-ndjson; charset=utf-8';

/** A line of the export (contracts/order.schema.json). */
export interface OrderRecord {
  orderId: string;
  customerId: string;
  placedAt: string;
  status: OrderStatus;
  region: Region;
  currency: Currency;
  items: { sku: string; title: string; category: Category; qty: number; unitPriceCents: number }[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  shippingCents: number;
  totalCents: number;
  coupons: string[];
}

/** The export record of an order, with the contract's fields in the contract's order. */
export function toOrderRecord(order: Order): OrderRecord {
  return {
    orderId: order.orderId,
    customerId: order.customerId,
    placedAt: order.placedAt,
    status: order.status,
    region: order.region,
    currency: order.currency,
    items: order.items.map((i) => ({ sku: i.sku, title: i.title, category: i.category, qty: i.qty, unitPriceCents: i.unitPriceCents })),
    subtotalCents: order.subtotalCents,
    discountCents: order.discountCents,
    taxCents: order.taxCents,
    shippingCents: order.shippingCents,
    totalCents: order.totalCents,
    coupons: [...order.coupons],
  };
}

/** The export as lines, each ending in `\n`, produced as `orders` is consumed. */
export function* orderLines(orders: Iterable<Order>): Generator<string> {
  for (const order of orders) yield `${JSON.stringify(toOrderRecord(order))}\n`;
}
