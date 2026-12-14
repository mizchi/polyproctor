/**
 * The HTTP API. Handlers validate the request (`validate.ts`), call a service and shape the reply;
 * the services do the work.
 *
 * Carts are addressed by the `x-cart-id` header. Every cart endpoint answers with the id of the
 * cart it used in the same header (and as `id` in the body): a request without an id, or with an
 * id the server does not know, gets a new cart, and the client keeps that id.
 *
 * Prices are shown in the currency of the `region` query parameter (default US-CA).
 */
import type { AuthService, Customer } from './auth.ts';
import type { CartService } from './cart.ts';
import type { Book, Catalog } from './catalog.ts';
import { convertUsdCents, currencyOf } from './currency.ts';
import type { Currency, Region } from './currency.ts';
import { JSONL_CONTENT_TYPE, orderLines } from './export.ts';
import type { OrderService } from './orders.ts';
import { toQuoteView } from './quote.ts';
import type { QuoteService } from './quote.ts';
import { json, Router, stream, text } from './router.ts';
import type { RequestContext } from './router.ts';
import {
  parseBookQuery,
  parseCartItem,
  parseCheckoutOptions,
  parseCredentials,
  parseRegionParam,
  parseSkuParam,
} from './validate.ts';

export const CART_HEADER = 'x-cart-id';

export interface Services {
  catalog: Catalog;
  carts: CartService;
  quotes: QuoteService;
  orders: OrderService;
  auth: AuthService;
}

/** A book with its price in one currency. */
export interface BookView extends Omit<Book, 'priceCents'> {
  inStock: boolean;
  currency: Currency;
  priceCents: number;
}

function bookView(book: Book, region: Region): BookView {
  const currency = currencyOf(region);
  return { ...book, inStock: book.stock > 0, currency, priceCents: convertUsdCents(book.priceCents, currency) };
}

function header(ctx: RequestContext, name: string): string | undefined {
  const value = ctx.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export function buildRouter(services: Services): Router {
  const { catalog, carts, quotes, orders, auth } = services;
  const router = new Router();
  const openCart = (ctx: RequestContext) => carts.open(header(ctx, CART_HEADER));
  const customer = (ctx: RequestContext): Customer => auth.authenticate(header(ctx, 'authorization'));
  const cartReply = (cartId: string, ctx: RequestContext) =>
    json(200, carts.view(cartId, parseRegionParam(ctx.url.searchParams)), { [CART_HEADER]: cartId });

  router.add('GET', '/healthz', () => text(200, 'ok'));

  router.add('GET', '/api/books', (ctx) => {
    const { region, ...params } = parseBookQuery(ctx.url.searchParams);
    const result = catalog.search(params);
    return json(200, { ...result, currency: currencyOf(region), items: result.items.map((b) => bookView(b, region)) });
  });

  router.add('GET', '/api/books/:sku', (ctx) => json(200, bookView(catalog.get(ctx.params.sku), parseRegionParam(ctx.url.searchParams))));

  router.add('POST', '/api/login', async (ctx) => {
    const { email, password } = parseCredentials(await ctx.body());
    return json(200, await auth.login(email, password));
  });

  router.add('GET', '/api/cart', (ctx) => cartReply(openCart(ctx), ctx));

  router.add('POST', '/api/cart', async (ctx) => {
    const { sku, qty } = parseCartItem(await ctx.body(), 'add');
    const cartId = openCart(ctx);
    carts.add(cartId, sku, qty);
    return cartReply(cartId, ctx);
  });

  router.add('PATCH', '/api/cart', async (ctx) => {
    const { sku, qty } = parseCartItem(await ctx.body(), 'set');
    const cartId = openCart(ctx);
    carts.setQty(cartId, sku, qty);
    return cartReply(cartId, ctx);
  });

  /** `?sku=` removes one line; without it the cart is emptied. */
  router.add('DELETE', '/api/cart', (ctx) => {
    const sku = parseSkuParam(ctx.url.searchParams);
    const cartId = openCart(ctx);
    if (sku === undefined) carts.clear(cartId);
    else carts.remove(cartId, sku);
    return cartReply(cartId, ctx);
  });

  router.add('POST', '/api/quote', async (ctx) => {
    const options = parseCheckoutOptions(await ctx.body());
    const cartId = openCart(ctx);
    return json(200, toQuoteView(await quotes.price(cartId, options)), { [CART_HEADER]: cartId });
  });

  router.add('POST', '/api/orders', async (ctx) => {
    const { customerId } = customer(ctx);
    const options = parseCheckoutOptions(await ctx.body());
    const order = await orders.place(customerId, openCart(ctx), options);
    return json(201, order, { location: `/api/orders/${order.orderId}` });
  });

  router.add('GET', '/api/orders', (ctx) => json(200, { orders: orders.list(customer(ctx).customerId) }));

  router.add('GET', '/api/orders/:id', (ctx) => json(200, orders.get(ctx.params.id, customer(ctx).customerId)));

  router.add('POST', '/api/orders/:id/cancel', (ctx) => json(200, orders.cancel(ctx.params.id, customer(ctx).customerId)));

  router.add('GET', '/api/export/orders.jsonl', () =>
    stream(200, JSONL_CONTENT_TYPE, orderLines(orders.all()), { 'content-disposition': 'attachment; filename="orders.jsonl"' }),
  );

  return router;
}
