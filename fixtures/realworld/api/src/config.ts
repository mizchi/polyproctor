/**
 * Configuration from environment variables. Everything has a development default except the
 * downstream services: without `PRICING_BIN` quotes and checkout answer 503, without
 * `SHIPPING_URL` shipping uses the flat rates of `shipping-client.ts`.
 *
 * | variable | default | |
 * |---|---|---|
 * | `PORT` | `0` | 0 picks a free port; the server binds 127.0.0.1 |
 * | `PRICING_BIN` | - | the `pricing` CLI, run as `PRICING_BIN quote` (a bare name is looked up on PATH) |
 * | `PRICING_TIMEOUT_MS` | `5000` | |
 * | `SHIPPING_URL` | - | base URL of the shipping service (`POST <url>/estimate`) |
 * | `SHIPPING_TIMEOUT_MS` | `2000` | |
 * | `SHIPPING_CACHE_TTL_MS` | `60000` | how long a shipping estimate is reused |
 * | `WEB_DIR` | `../web` | the storefront's static files |
 * | `CATALOG_PATH` | `../contracts/catalog.json` | the catalog seed |
 * | `TOKEN_SECRET` | random per process | HMAC key of login tokens (set it, or tokens die on restart) |
 * | `TOKEN_TTL_SECONDS` | `86400` | |
 * | `MAX_BODY_BYTES` | `65536` | request body limit |
 *
 * Relative paths are resolved against the api directory, not the working directory.
 */
import { randomBytes } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Config {
  port: number;
  pricingBin: string | undefined;
  pricingTimeoutMs: number;
  shippingUrl: string | undefined;
  shippingTimeoutMs: number;
  shippingCacheTtlMs: number;
  webDir: string;
  catalogPath: string;
  tokenSecret: string;
  tokenTtlSeconds: number;
  maxBodyBytes: number;
}

/** An environment variable has a value that cannot be used. */
export class ConfigError extends Error {}

/** The api package directory (the parent of `src/`). */
export const API_DIR = fileURLToPath(new URL('..', import.meta.url));

type Env = Readonly<Record<string, string | undefined>>;

export function loadConfig(env: Env = process.env): Config {
  const value = (name: string): string | undefined => {
    const v = env[name]?.trim();
    return v === '' ? undefined : v;
  };
  const int = (name: string, fallback: number, min: number, max: number): number => {
    const raw = value(name);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || n < min || n > max) throw new ConfigError(`${name} must be an integer in ${min}..${max}, got "${raw}"`);
    return n;
  };
  const path = (name: string, fallback: string): string => {
    const p = value(name) ?? fallback;
    return isAbsolute(p) ? p : resolve(API_DIR, p);
  };
  const shippingUrl = value('SHIPPING_URL');
  if (shippingUrl !== undefined && !/^https?:$/.test(URL.parse(shippingUrl)?.protocol ?? '')) {
    throw new ConfigError(`SHIPPING_URL must be an http(s) URL, got "${shippingUrl}"`);
  }
  const pricingBin = value('PRICING_BIN');

  return {
    port: int('PORT', 0, 0, 65535),
    pricingBin: pricingBin === undefined || !pricingBin.includes('/') ? pricingBin : path('PRICING_BIN', pricingBin),
    pricingTimeoutMs: int('PRICING_TIMEOUT_MS', 5000, 1, 600_000),
    shippingUrl,
    shippingTimeoutMs: int('SHIPPING_TIMEOUT_MS', 2000, 1, 600_000),
    shippingCacheTtlMs: int('SHIPPING_CACHE_TTL_MS', 60_000, 0, 86_400_000),
    webDir: path('WEB_DIR', '../web'),
    catalogPath: path('CATALOG_PATH', '../contracts/catalog.json'),
    tokenSecret: value('TOKEN_SECRET') ?? randomBytes(32).toString('base64url'),
    tokenTtlSeconds: int('TOKEN_TTL_SECONDS', 86_400, 60, 31_536_000),
    maxBodyBytes: int('MAX_BODY_BYTES', 65_536, 1024, 16_777_216),
  };
}
