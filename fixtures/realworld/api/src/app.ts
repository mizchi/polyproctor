/**
 * The composition root: builds the services from a `Config`, seeds the database and wraps it all
 * in an HTTP server. `main.ts` runs it; the integration tests start it in-process.
 */
import type { AddressInfo } from 'node:net';
import { AuthService, TokenSigner } from './auth.ts';
import { TtlCache } from './cache.ts';
import { CartService } from './cart.ts';
import { Catalog } from './catalog.ts';
import type { Config } from './config.ts';
import { Database } from './db.ts';
import { createLogger } from './logger.ts';
import type { Logger } from './logger.ts';
import { OrderService } from './orders.ts';
import { PricingClient } from './pricing-client.ts';
import { QuoteService } from './quote.ts';
import { buildRouter } from './routes.ts';
import { seedUsers } from './seed.ts';
import { createHttpServer } from './server.ts';
import { ShippingClient } from './shipping-client.ts';
import type { ShippingEstimate } from './shipping-client.ts';
import { StaticFiles } from './static-files.ts';
import { systemClock } from './time.ts';
import type { Clock } from './time.ts';

export interface AppOptions {
  config: Config;
  clock?: Clock;
  logger?: Logger;
}

export interface App {
  /** Starts listening on 127.0.0.1 and `config.port`; resolves to the actual port. */
  listen(): Promise<number>;
  /** Stops accepting connections, waits up to `graceMs` for open requests, then closes the database. */
  close(graceMs?: number): Promise<void>;
}

const HOST = '127.0.0.1';

export async function createApp(options: AppOptions): Promise<App> {
  const { config } = options;
  const clock = options.clock ?? systemClock;
  const logger = options.logger ?? createLogger();

  const db = new Database();
  await seedUsers(db);
  const catalog = await Catalog.load(config.catalogPath);
  const carts = new CartService({ db, catalog, clock });
  const shipping = new ShippingClient({
    baseUrl: config.shippingUrl,
    timeoutMs: config.shippingTimeoutMs,
    cache: new TtlCache<string, ShippingEstimate>({ ttlMs: config.shippingCacheTtlMs, clock }),
    logger,
  });
  const pricing = config.pricingBin === undefined ? undefined : new PricingClient({ bin: config.pricingBin, timeoutMs: config.pricingTimeoutMs });
  const quotes = new QuoteService({ carts, catalog, pricing, shipping, clock });
  const orders = new OrderService({ db, carts, catalog, pricer: quotes, clock });
  const auth = new AuthService({ db, tokens: new TokenSigner({ secret: config.tokenSecret, ttlSeconds: config.tokenTtlSeconds, clock }) });
  const server = createHttpServer({
    router: buildRouter({ catalog, carts, quotes, orders, auth }),
    staticFiles: new StaticFiles(config.webDir),
    logger,
    maxBodyBytes: config.maxBodyBytes,
  });

  return {
    listen: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, HOST, () => {
          server.off('error', reject);
          resolve((server.address() as AddressInfo).port);
        });
      }),
    close: (graceMs = 5000) =>
      new Promise((resolve) => {
        const force = setTimeout(() => server.closeAllConnections(), graceMs);
        server.close(() => {
          clearTimeout(force);
          db.close();
          resolve();
        });
        server.closeIdleConnections();
      }),
  };
}
