/**
 * Regions, their currencies, and the conversion of catalog prices (USD) into them.
 *
 * Amounts are integers in the currency's minor unit (cents; yen for JPY), see contracts/README.md.
 * The conversion uses a fixed table, not live rates: the shop reprices manually.
 */

export const REGIONS = ['US-CA', 'US-NY', 'US-OR', 'US-TX', 'DE', 'FR', 'GB', 'JP'] as const;
export type Region = (typeof REGIONS)[number];

export const CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const DEFAULT_REGION: Region = 'US-CA';

/** US-* pay USD, DE and FR EUR, GB GBP, JP JPY. */
export function currencyOf(region: Region): Currency {
  if (region.startsWith('US-')) return 'USD';
  switch (region) {
    case 'DE':
    case 'FR':
      return 'EUR';
    case 'GB':
      return 'GBP';
    default:
      return 'JPY';
  }
}

/**
 * Units of the target currency per USD, as an exact fraction of minor units: a USD cent is worth
 * `num / den` target minor units (EUR 0.92, GBP 0.79, JPY 150 per dollar = 1.5 yen per cent).
 */
const RATES: Record<Currency, { num: number; den: number }> = {
  USD: { num: 1, den: 1 },
  EUR: { num: 92, den: 100 },
  GBP: { num: 79, den: 100 },
  JPY: { num: 150, den: 100 },
};

/** JPY prices are rounded to whole 10 yen. */
const JPY_STEP = 10;

/** `n / d` rounded to the nearest integer, ties up. Integer arithmetic, so no float error. */
function divRoundHalfUp(n: number, d: number): number {
  return Math.floor((2 * n + d) / (2 * d));
}

/**
 * Converts a USD price in cents to `currency`'s minor unit.
 *
 * Rounding: EUR and GBP to the nearest cent, JPY to the nearest 10 yen; ties go up (prices are
 * never negative, so that is also "away from zero"). For example 1999 USD cents are 1839 EUR
 * cents (1839.08), 1579 GBP pence (1579.21) and 3000 yen (2998.5 -> 300 tens of yen). These are the
 * unit prices of `orders.sample.jsonl`.
 */
export function convertUsdCents(usdCents: number, currency: Currency): number {
  if (!Number.isSafeInteger(usdCents) || usdCents < 0) {
    throw new RangeError(`price must be a non-negative integer number of cents, got ${usdCents}`);
  }
  const { num, den } = RATES[currency];
  if (currency === 'JPY') return divRoundHalfUp(usdCents * num, den * JPY_STEP) * JPY_STEP;
  return divRoundHalfUp(usdCents * num, den);
}
