/**
 * Client of the shipping service (`POST <SHIPPING_URL>/estimate`, contracts/README.md).
 *
 * Shipping must never block a sale: when the service is not configured, fails, is slow or answers
 * something unusable, the client falls back to the flat rates below and marks the estimate
 * `estimated: true`. Good answers are cached (`TtlCache`); fallbacks are not, so the next request
 * tries the service again.
 */
import type { TtlCache } from './cache.ts';
import { currencyOf } from './currency.ts';
import type { Currency, Region } from './currency.ts';
import { silentLogger } from './logger.ts';
import type { Logger } from './logger.ts';
import { compileSchema } from './schema.ts';
import { addBusinessDays } from './time.ts';

export const SHIPPING_SERVICES = ['standard', 'express'] as const;
export type ShippingService = (typeof SHIPPING_SERVICES)[number];

export interface ParcelItem {
  sku: string;
  weightGrams: number;
  qty: number;
}

export interface EstimateRequest {
  destination: Region;
  /** `YYYY-MM-DD`, the day the order would be placed. */
  date: string;
  items: ParcelItem[];
}

export interface ShippingOption {
  service: ShippingService;
  carrier: string;
  costCents: number;
  businessDays: number;
  etaDate: string;
}

export interface ShippingEstimate {
  destination: Region;
  currency: Currency;
  boxes: number;
  weightGrams: number;
  options: ShippingOption[];
  /** True when these are the flat rates, not the shipping service's answer. */
  estimated: boolean;
}

/**
 * Flat rates per order, whatever the weight, in the minor unit of the destination's currency.
 * Deliberately a little above typical service prices so the fallback does not lose money.
 */
export const FLAT_RATES: Readonly<Record<Currency, Readonly<Record<ShippingService, number>>>> = {
  USD: { standard: 799, express: 1999 },
  EUR: { standard: 899, express: 2199 },
  GBP: { standard: 749, express: 1899 },
  JPY: { standard: 1200, express: 3000 },
};
/** Business days the flat-rate services promise. */
export const FLAT_RATE_DAYS: Readonly<Record<ShippingService, number>> = { standard: 5, express: 2 };
export const FLAT_RATE_CARRIER = 'Bookshop Flat Rate';
/** The flat-rate estimate assumes one box per 10 kg. */
const FLAT_RATE_BOX_GRAMS = 10_000;

/** The flat-rate estimate for a request (no network involved). */
function flatRateEstimate(request: EstimateRequest): ShippingEstimate {
  const currency = currencyOf(request.destination);
  const weightGrams = request.items.reduce((sum, i) => sum + i.weightGrams * i.qty, 0);
  return {
    destination: request.destination,
    currency,
    boxes: Math.max(1, Math.ceil(weightGrams / FLAT_RATE_BOX_GRAMS)),
    weightGrams,
    options: SHIPPING_SERVICES.map((service) => ({
      service,
      carrier: FLAT_RATE_CARRIER,
      costCents: FLAT_RATES[currency][service],
      businessDays: FLAT_RATE_DAYS[service],
      etaDate: addBusinessDays(request.date, FLAT_RATE_DAYS[service]),
    })),
    estimated: true,
  };
}

const COUNT = { type: 'integer', minimum: 0 } as const;
const validateEstimate = compileSchema({
  type: 'object',
  required: ['destination', 'currency', 'boxes', 'weightGrams', 'options'],
  properties: {
    destination: { type: 'string' },
    currency: { type: 'string' },
    boxes: COUNT,
    weightGrams: COUNT,
    options: {
      type: 'array',
      items: {
        type: 'object',
        required: ['service', 'carrier', 'costCents', 'businessDays', 'etaDate'],
        properties: {
          service: { type: 'string' },
          carrier: { type: 'string' },
          costCents: COUNT,
          businessDays: COUNT,
          etaDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        },
      },
    },
  },
});

export interface ShippingClientOptions {
  /** The service's base URL; without one every estimate is the flat rate. */
  baseUrl: string | undefined;
  timeoutMs: number;
  cache: TtlCache<string, ShippingEstimate>;
  logger?: Logger;
}

export class ShippingClient {
  readonly #endpoint: URL | undefined;
  readonly #timeoutMs: number;
  readonly #cache: TtlCache<string, ShippingEstimate>;
  readonly #logger: Logger;

  constructor(options: ShippingClientOptions) {
    this.#endpoint = options.baseUrl === undefined ? undefined : new URL('estimate', options.baseUrl.endsWith('/') ? options.baseUrl : `${options.baseUrl}/`);
    this.#timeoutMs = options.timeoutMs;
    this.#cache = options.cache;
    this.#logger = options.logger ?? silentLogger;
  }

  /** Shipping options for a parcel: the service's answer (maybe cached) or the flat rates. */
  async estimate(request: EstimateRequest): Promise<ShippingEstimate> {
    if (!this.#endpoint) return flatRateEstimate(request);
    const key = cacheKey(request);
    const cached = this.#cache.get(key);
    if (cached) return cached;
    try {
      const estimate = await this.#fetch(this.#endpoint, request);
      this.#cache.set(key, estimate);
      return estimate;
    } catch (err) {
      this.#logger.warn('shipping estimate failed, using flat rates', { destination: request.destination, error: (err as Error).message });
      return flatRateEstimate(request);
    }
  }

  async #fetch(endpoint: URL, request: EstimateRequest): Promise<ShippingEstimate> {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    const body: unknown = JSON.parse(text);
    const issues = validateEstimate(body);
    if (issues.length > 0) throw new Error(`unexpected estimate: ${issues[0].path} ${issues[0].message}`);
    const raw = body as Omit<ShippingEstimate, 'estimated'>;
    const currency = currencyOf(request.destination);
    if (raw.currency !== currency || raw.destination !== request.destination) {
      throw new Error(`estimate is for ${raw.destination} in ${raw.currency}, expected ${request.destination} in ${currency}`);
    }
    // Services this shop does not offer are ignored rather than rejected.
    const options = raw.options
      .filter((o) => (SHIPPING_SERVICES as readonly string[]).includes(o.service))
      .map((o) => ({ service: o.service, carrier: o.carrier, costCents: o.costCents, businessDays: o.businessDays, etaDate: o.etaDate }));
    if (options.length === 0) throw new Error('estimate offers no known shipping service');
    return { destination: request.destination, currency, boxes: raw.boxes, weightGrams: raw.weightGrams, options, estimated: false };
  }
}

/** Same destination, date and parcel contents give the same estimate, whatever the item order. */
function cacheKey(request: EstimateRequest): string {
  const items = [...request.items].sort((a, b) => a.sku.localeCompare(b.sku)).map((i) => [i.sku, i.weightGrams, i.qty]);
  return JSON.stringify([request.destination, request.date, items]);
}
