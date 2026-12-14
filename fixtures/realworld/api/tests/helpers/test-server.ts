/**
 * Starts the real app in-process on a free port, wired to the fake pricing CLI and (optionally) a
 * fake shipping service, and offers a small JSON client for it.
 */
import { createApp } from '../../src/app.ts';
import { loadConfig } from '../../src/config.ts';
import { silentLogger } from '../../src/logger.ts';
import { FAKE_PRICING, NOW } from './fixtures.ts';

export interface TestServer {
  baseUrl: string;
  close(): Promise<void>;
}

export interface TestServerOptions {
  /** Defaults to the fake pricing CLI; `null` leaves PRICING_BIN unset. */
  pricingBin?: string | null;
  shippingUrl?: string;
}

export async function startTestServer(options: TestServerOptions = {}): Promise<TestServer> {
  const pricingBin = options.pricingBin === undefined ? FAKE_PRICING : options.pricingBin;
  const config = loadConfig({
    PORT: '0',
    TOKEN_SECRET: 'integration-test-secret',
    PRICING_TIMEOUT_MS: '10000',
    ...(pricingBin === null ? {} : { PRICING_BIN: pricingBin }),
    ...(options.shippingUrl === undefined ? {} : { SHIPPING_URL: options.shippingUrl, SHIPPING_TIMEOUT_MS: '5000' }),
  });
  const app = await createApp({ config, clock: () => NOW, logger: silentLogger });
  const port = await app.listen();
  return { baseUrl: `http://127.0.0.1:${port}`, close: () => app.close(1000) };
}

export interface JsonResponse {
  status: number;
  headers: Headers;
  // Tests read whatever fields they assert on.
  body: any;
}

/** A JSON request; `body` is serialized, the response body parsed (when it is JSON). */
export async function call(
  baseUrl: string,
  method: string,
  path: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<JsonResponse> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...(options.body === undefined ? {} : { 'content-type': 'application/json' }), ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await res.text();
  const isJson = res.headers.get('content-type')?.startsWith('application/json') ?? false;
  return { status: res.status, headers: res.headers, body: isJson ? JSON.parse(text) : text };
}

/** Logs in a demo user and returns the Authorization header. */
export async function loginAs(baseUrl: string, email = 'alice@example.com', password = 'wonderland'): Promise<Record<string, string>> {
  const res = await call(baseUrl, 'POST', '/api/login', { body: { email, password } });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { authorization: `Bearer ${res.body.token}` };
}
