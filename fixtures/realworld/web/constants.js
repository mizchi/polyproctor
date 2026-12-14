/** The shop's fixed vocabularies (contracts/pricing-rules.md, contracts/catalog.json). */

export const REGIONS = [
  { code: 'US-CA', label: 'United States (California)', currency: 'USD' },
  { code: 'US-NY', label: 'United States (New York)', currency: 'USD' },
  { code: 'US-OR', label: 'United States (Oregon)', currency: 'USD' },
  { code: 'US-TX', label: 'United States (Texas)', currency: 'USD' },
  { code: 'DE', label: 'Germany', currency: 'EUR' },
  { code: 'FR', label: 'France', currency: 'EUR' },
  { code: 'GB', label: 'United Kingdom', currency: 'GBP' },
  { code: 'JP', label: 'Japan', currency: 'JPY' },
];

export const DEFAULT_REGION = 'US-CA';

export const CATEGORIES = [
  { code: 'fiction', label: 'Fiction' },
  { code: 'nonfiction', label: 'Nonfiction' },
  { code: 'children', label: 'Children' },
  { code: 'comics', label: 'Comics' },
  { code: 'textbook', label: 'Textbooks' },
];

export const SORTS = [
  { code: 'featured', label: 'Featured' },
  { code: 'title', label: 'Title A-Z' },
  { code: 'author', label: 'Author A-Z' },
  { code: 'price-asc', label: 'Price: low to high' },
  { code: 'price-desc', label: 'Price: high to low' },
  { code: 'newest', label: 'Newest' },
];

export const SHIPPING_LABELS = { standard: 'Standard', express: 'Express' };

export const COUPON_REASONS = {
  unknown: 'unknown code',
  expired: 'expired',
  'not-eligible': 'not eligible for this order',
  'not-combinable': 'cannot be combined',
};

/** The catalog's page size (the API allows up to 50). */
export const PAGE_SIZE = 12;

/** How long the search box waits after the last keystroke before searching. */
export const SEARCH_DEBOUNCE_MS = 250;

export function regionLabel(code) {
  return REGIONS.find((r) => r.code === code)?.label ?? code;
}

export function categoryLabel(code) {
  return CATEGORIES.find((c) => c.code === code)?.label ?? code;
}
