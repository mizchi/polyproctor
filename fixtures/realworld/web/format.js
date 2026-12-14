/** Display formats: money in minor units, dates, stock levels. Always en-US, like the rest of the UI. */

/** Digits after the decimal point; amounts from the API are integers in this minor unit. */
const MINOR_DIGITS = { USD: 2, EUR: 2, GBP: 2, JPY: 0 };

const moneyFormats = new Map();

/** `1699, 'USD'` -> `$16.99`; `2550, 'JPY'` -> `¥2,550` (yen have no minor unit). */
export function formatMoney(minor, currency) {
  const digits = MINOR_DIGITS[currency] ?? 2;
  if (!moneyFormats.has(currency)) {
    moneyFormats.set(currency, new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }));
  }
  return moneyFormats.get(currency).format(minor / 10 ** digits);
}

const dateFormat = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
const etaFormat = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

/** `2026-12-14T09:30:00Z` -> `Dec 14, 2026`. */
export function formatDate(iso) {
  return dateFormat.format(new Date(iso));
}

/** `2026-12-18` -> `Fri, Dec 18`. */
export function formatEta(isoDate) {
  return etaFormat.format(new Date(`${isoDate}T00:00:00Z`));
}

/** Books with at most this many copies left show "Only N left". */
export const LOW_STOCK = 5;

/** `{ level: 'in' | 'low' | 'out', label }` for a stock count. */
export function stockLevel(stock) {
  if (stock <= 0) return { level: 'out', label: 'Out of stock' };
  if (stock <= LOW_STOCK) return { level: 'low', label: `Only ${stock} left` };
  return { level: 'in', label: 'In stock' };
}
