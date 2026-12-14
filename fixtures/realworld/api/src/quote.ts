/**
 * Prices a cart: the cart's books in the region's currency, the shipping estimate for the parcel,
 * and the pricing CLI's quote with the chosen shipping service's cost as `shippingCents`. Used for
 * the cart page (`POST /api/quote`) and again, from scratch, at checkout.
 */
import type { CartService } from './cart.ts';
import type { Catalog } from './catalog.ts';
import { convertUsdCents, currencyOf } from './currency.ts';
import type { Currency, Region } from './currency.ts';
import { ConflictError, UnprocessableError } from './errors.ts';
import type { OrderItem } from './orders.ts';
import { PricingFailureError } from './pricing-client.ts';
import type { PricingClient, Quote, QuoteLine } from './pricing-client.ts';
import type { ShippingClient, ShippingEstimate, ShippingService } from './shipping-client.ts';
import { isoDate, systemClock } from './time.ts';
import type { Clock } from './time.ts';
import type { CheckoutOptions } from './validate.ts';

/** Everything that went into a price, as an order needs it. */
export interface PricedCart {
  region: Region;
  currency: Currency;
  date: string;
  shippingService: ShippingService;
  items: OrderItem[];
  shipping: ShippingEstimate;
  quote: Quote;
}

/** The response of `POST /api/quote`. */
export interface QuoteView extends Omit<Quote, 'lines'> {
  region: Region;
  date: string;
  lines: (QuoteLine & { title: string })[];
  shipping: { service: ShippingService; estimated: boolean; options: ShippingEstimate['options'] };
}

export interface QuoteServiceOptions {
  carts: CartService;
  catalog: Catalog;
  /** Undefined when `PRICING_BIN` is not set: pricing answers 503. */
  pricing: PricingClient | undefined;
  shipping: ShippingClient;
  clock?: Clock;
}

export class QuoteService {
  readonly #carts: CartService;
  readonly #catalog: Catalog;
  readonly #pricing: PricingClient | undefined;
  readonly #shipping: ShippingClient;
  readonly #clock: Clock;

  constructor(options: QuoteServiceOptions) {
    this.#carts = options.carts;
    this.#catalog = options.catalog;
    this.#pricing = options.pricing;
    this.#shipping = options.shipping;
    this.#clock = options.clock ?? systemClock;
  }

  async price(cartId: string, options: CheckoutOptions): Promise<PricedCart> {
    const lines = this.#carts.lines(cartId);
    if (lines.length === 0) throw new ConflictError('cart_empty', 'The cart is empty');
    const { region, shippingService } = options;
    const currency = currencyOf(region);
    const date = isoDate(this.#clock());
    const books = lines.map((l) => this.#catalog.get(l.sku));
    const items: OrderItem[] = lines.map((l, i) => ({
      sku: l.sku,
      title: books[i].title,
      category: books[i].category,
      qty: l.qty,
      unitPriceCents: convertUsdCents(books[i].priceCents, currency),
    }));

    const shipping = await this.#shipping.estimate({
      destination: region,
      date,
      items: lines.map((l, i) => ({ sku: l.sku, weightGrams: books[i].weightGrams, qty: l.qty })),
    });
    const option = shipping.options.find((o) => o.service === shippingService);
    if (!option) throw new UnprocessableError('shipping_unavailable', `${shippingService} shipping is not available to ${region}`);

    if (!this.#pricing) throw new PricingFailureError('unavailable', 'Pricing is not configured (PRICING_BIN)');
    const quote = await this.#pricing.quote({
      region,
      currency,
      date,
      items: items.map((i) => ({ sku: i.sku, category: i.category, unitPriceCents: i.unitPriceCents, qty: i.qty })),
      coupons: options.coupons,
      shippingCents: option.costCents,
    });
    return { region, currency, date, shippingService, items, shipping, quote };
  }
}

export function toQuoteView(priced: PricedCart): QuoteView {
  const titles = new Map(priced.items.map((i) => [i.sku, i.title]));
  const { lines, ...totals } = priced.quote;
  return {
    region: priced.region,
    date: priced.date,
    ...totals,
    lines: lines.map((l) => ({ ...l, title: titles.get(l.sku) ?? l.sku })),
    shipping: { service: priced.shippingService, estimated: priced.shipping.estimated, options: priced.shipping.options },
  };
}
