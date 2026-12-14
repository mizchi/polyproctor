// The menu, from contracts/menu.json (the kitchen's prep list reads the same file).
import { readFileSync } from 'node:fs';

export interface Item {
  sku: string;
  name: string;
  price: number;
  station: string;
  prepMinutes: number;
  allergens: string[];
}

export interface Menu {
  currency: string;
  items: Item[];
}

const path = new URL('../../contracts/menu.json', import.meta.url);

export function loadMenu(): Menu {
  return JSON.parse(readFileSync(path, 'utf8')) as Menu;
}

/** the items without any of these allergens */
export function safeFor(menu: Menu, allergies: string[]): Item[] {
  return menu.items.filter((i) => !i.allergens.some((a) => allergies.includes(a)));
}

export function itemOf(menu: Menu, sku: string): Item {
  const item = menu.items.find((i) => i.sku === sku);
  if (!item) throw new Error(`no such item: ${sku}`);
  return item;
}
