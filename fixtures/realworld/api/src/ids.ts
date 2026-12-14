/**
 * Public identifiers. Orders and customers have numeric primary keys in the database and are shown
 * as `ord_NNNNNN` and `cus_NNNN` (the format of the orders export); carts get random ids because a
 * cart id is the only thing that grants access to a cart.
 */
import { randomBytes } from 'node:crypto';

const ORDER_ID = /^ord_(\d{6})$/;
const CART_ID = /^crt_[A-Za-z0-9_-]{22}$/;

function pad(prefix: string, n: number, width: number): string {
  if (!Number.isInteger(n) || n < 1 || n >= 10 ** width) {
    throw new RangeError(`${prefix} id out of range: ${n}`);
  }
  return `${prefix}_${String(n).padStart(width, '0')}`;
}

export function formatOrderId(n: number): string {
  return pad('ord', n, 6);
}

/** The numeric key of `ord_NNNNNN`, or `undefined` if `id` is not an order id. */
export function parseOrderId(id: string): number | undefined {
  const m = ORDER_ID.exec(id);
  return m ? Number(m[1]) : undefined;
}

export function formatCustomerId(n: number): string {
  return pad('cus', n, 4);
}

/** A new unguessable cart id: `crt_` and 128 random bits in base64url. */
export function newCartId(): string {
  return `crt_${randomBytes(16).toString('base64url')}`;
}

export function isCartId(id: string): boolean {
  return CART_ID.test(id);
}
