// A cart and its price: lines, a set discount, the delivery fee from the delivery service.
import type { Menu } from './menu.ts';
import { itemOf } from './menu.ts';

export interface Line {
  sku: string;
  qty: number;
}

export interface Quote {
  lines: { sku: string; qty: number; amount: number }[];
  subtotal: number;
  discount: number;
  delivery: number;
  total: number;
}

/** a bento with a soup is a set: 100 off each pair */
export function setDiscount(menu: Menu, lines: Line[]): number {
  const count = (pred: (sku: string) => boolean) => lines.filter((l) => pred(l.sku)).reduce((a, l) => a + l.qty, 0);
  const bentos = count((s) => itemOf(menu, s).sku.startsWith('bento-'));
  const soups = count((s) => s === 'miso-soup');
  return Math.min(bentos, soups) * 100;
}

export function quote(menu: Menu, lines: Line[], delivery: number): Quote {
  if (!lines.length) throw new Error('the cart is empty');
  for (const l of lines) if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > 20) throw new Error(`bad quantity for ${l.sku}: ${l.qty}`);
  const priced = lines.map((l) => ({ ...l, amount: itemOf(menu, l.sku).price * l.qty }));
  const subtotal = priced.reduce((a, l) => a + l.amount, 0);
  const discount = setDiscount(menu, lines);
  // free delivery from 3000
  const fee = subtotal - discount >= 3000 ? 0 : delivery;
  return { lines: priced, subtotal, discount, delivery: fee, total: subtotal - discount + fee };
}
