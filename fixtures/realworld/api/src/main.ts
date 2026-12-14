/**
 * Entry point: `node src/main.ts`. Prints `api listening on http://127.0.0.1:<port>` on stdout once
 * it accepts connections (scripts and tests wait for that line); logs go to stderr. SIGTERM and
 * SIGINT close the server gracefully.
 */
import { createApp } from './app.ts';
import { ConfigError, loadConfig } from './config.ts';
import { createLogger } from './logger.ts';

const logger = createLogger();

async function main(): Promise<void> {
  const config = loadConfig();
  const app = await createApp({ config, logger });
  const port = await app.listen();
  console.log(`api listening on http://127.0.0.1:${port}`);
  logger.info('started', { port, pricing: config.pricingBin ?? null, shipping: config.shippingUrl ?? null, webDir: config.webDir });

  const shutdown = (signal: string) => {
    logger.info('shutting down', { signal });
    // If open requests outlive the grace period by far, give up on them.
    setTimeout(() => process.exit(1), 10_000).unref();
    app.close().then(() => logger.info('stopped'));
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

main().catch((err: unknown) => {
  if (err instanceof ConfigError) logger.error(`configuration: ${err.message}`);
  else logger.error('failed to start', { error: err instanceof Error ? err.stack : String(err) });
  process.exitCode = 1;
});
