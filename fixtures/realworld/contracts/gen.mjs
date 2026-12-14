// Writes catalog.json (60 books) and orders.sample.jsonl (orders from 2025-01 to 2026-11), the same
// every time (a seeded generator): node gen.mjs
import { writeFileSync } from 'node:fs';

let seed = 20261214;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

const CATEGORIES = ['fiction', 'nonfiction', 'children', 'comics', 'textbook'];
const WORDS = ['River', 'Glass', 'Winter', 'Garden', 'Signal', 'Harbor', 'Lantern', 'Orbit', 'Paper', 'Silent', 'Copper', 'Atlas', 'Meadow', 'Ember', 'Northern', 'Hidden', 'Clockwork', 'Salt', 'Velvet', 'Thunder'];
const NOUNS = ['City', 'Machine', 'Letters', 'Kingdom', 'Sea', 'Theory', 'Road', 'Island', 'House', 'Promise', 'Algorithm', 'Fox', 'Mountain', 'Library', 'Garden'];
const FIRST = ['Ana', 'Ben', 'Chika', 'Dmitri', 'Elif', 'Farah', 'Goro', 'Hana', 'Ivan', 'Jun', 'Kofi', 'Lena', 'Mateo', 'Nora', 'Omar', 'Priya'];
const LAST = ['Arai', 'Brooks', 'Castillo', 'Dubois', 'Eriksen', 'Fujita', 'Garcia', 'Hughes', 'Ito', 'Jensen', 'Kim', 'Laurent', 'Moreau', 'Novak'];

const catalog = Array.from({ length: 60 }, (_, i) => {
  const category = CATEGORIES[i % 5 === 4 && i % 2 ? 3 : i % 5];
  const base = { fiction: [899, 2499], nonfiction: [1299, 3499], children: [599, 1899], comics: [799, 2299], textbook: [3999, 12999] }[category];
  return {
    sku: `bk-${String(i + 1).padStart(3, '0')}`,
    title: `The ${pick(WORDS)} ${pick(NOUNS)}${i % 7 === 0 ? ` ${['II', 'Returns', 'Collected'][i % 3]}` : ''}`,
    author: `${pick(FIRST)} ${pick(LAST)}`,
    category,
    priceCents: Math.round(int(base[0], base[1]) / 100) * 100 - 1,
    weightGrams: category === 'textbook' ? int(900, 2200) : category === 'children' ? int(150, 600) : int(250, 900),
    isbn: `978${String(int(100000000, 999999999))}${int(0, 9)}`,
    publishedYear: int(1965, 2026),
    stock: i % 13 === 5 ? 0 : int(1, 40),
  };
});
writeFileSync(new URL('./catalog.json', import.meta.url), `${JSON.stringify(catalog, null, 2)}\n`);

const REGIONS = [['US-CA', 'USD', 7250, 599], ['US-NY', 'USD', 8875, 699], ['US-OR', 'USD', 0, 599], ['US-TX', 'USD', 6250, 649], ['DE', 'EUR', 7000, 990], ['FR', 'EUR', 5500, 990], ['GB', 'GBP', 0, 750], ['JP', 'JPY', 10000, 1200]];
const RATE = { USD: 1, EUR: 0.92, GBP: 0.79, JPY: 150 };
const customers = Array.from({ length: 150 }, (_, i) => ({ id: `cus_${String(i + 1).padStart(4, '0')}`, region: REGIONS[i % 8 < 5 ? i % 4 : 4 + (i % 4)] }));
const STATUSES = ['delivered', 'delivered', 'delivered', 'delivered', 'shipped', 'placed', 'cancelled', 'refunded'];
const orders = [];
const start = Date.UTC(2025, 0, 1);
const end = Date.UTC(2026, 10, 30, 23, 59, 59);
for (let n = 0; n < 640; n++) {
  // more orders toward the end and in December
  let t = start + Math.sqrt(rand()) * (end - start);
  if (new Date(t).getUTCMonth() !== 11 && rand() < 0.08) t = Date.UTC(new Date(t).getUTCFullYear(), 11, int(1, 24), int(0, 23), int(0, 59));
  if (t > end) t = end - int(0, 86400) * 1000;
  const c = customers[Math.floor(Math.pow(rand(), 1.6) * customers.length)];
  const [region, currency, rate, shipUsd] = c.region;
  const lines = new Map();
  for (let k = int(1, 4); k > 0; k--) {
    const b = catalog[Math.floor(Math.pow(rand(), 1.3) * catalog.length)];
    const unit = currency === 'JPY' ? Math.round((b.priceCents / 100) * RATE.JPY / 10) * 10 : Math.round(b.priceCents * RATE[currency]);
    const l = lines.get(b.sku) ?? { sku: b.sku, title: b.title, category: b.category, qty: 0, unitPriceCents: unit };
    l.qty += rand() < 0.1 ? int(2, 6) : 1;
    lines.set(b.sku, l);
  }
  const items = [...lines.values()];
  const subtotalCents = items.reduce((a, l) => a + l.qty * l.unitPriceCents, 0);
  const coupons = rand() < 0.22 ? [pick(['SAVE10', 'SAVE10', 'FIVEOFF', 'FICTION2', 'WINTER25'])] : [];
  const discountCents = coupons[0] === 'SAVE10' ? Math.round(subtotalCents / 10) : coupons[0] === 'FIVEOFF' && currency === 'USD' && subtotalCents >= 2500 ? 500 : coupons.length ? Math.round(subtotalCents * 0.07) : 0;
  const taxCents = Math.round(((subtotalCents - discountCents) * rate) / 100000);
  const shippingCents = currency === 'JPY' ? shipUsd : Math.round(shipUsd * RATE[currency]);
  orders.push({
    orderId: '',
    customerId: c.id,
    placedAt: new Date(Math.floor(t / 1000) * 1000).toISOString().replace('.000Z', 'Z'),
    status: pick(STATUSES),
    region,
    currency,
    items,
    subtotalCents,
    discountCents,
    taxCents,
    shippingCents,
    totalCents: subtotalCents - discountCents + taxCents + shippingCents,
    coupons,
  });
}
orders.sort((a, b) => a.placedAt.localeCompare(b.placedAt));
orders.forEach((o, i) => (o.orderId = `ord_${String(i + 1).padStart(6, '0')}`));
writeFileSync(new URL('./orders.sample.jsonl', import.meta.url), orders.map((o) => JSON.stringify(o)).join('\n') + '\n');
console.log(`catalog.json: ${catalog.length} books; orders.sample.jsonl: ${orders.length} orders`);
