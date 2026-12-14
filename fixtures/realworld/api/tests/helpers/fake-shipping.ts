/**
 * A fake of the Go shipping service for tests: `POST /estimate` with fixed prices per currency,
 * switchable into failure modes, recording the requests it got.
 */
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type FakeShippingMode = 'ok' | 'bad-request' | 'server-error' | 'garbage' | 'slow';

const PRICES: Record<string, { currency: string; standard: number; express: number }> = {
  US: { currency: 'USD', standard: 599, express: 1499 },
  DE: { currency: 'EUR', standard: 690, express: 1590 },
  FR: { currency: 'EUR', standard: 690, express: 1590 },
  GB: { currency: 'GBP', standard: 450, express: 1250 },
  JP: { currency: 'JPY', standard: 900, express: 2400 },
};

export class FakeShipping {
  mode: FakeShippingMode = 'ok';
  /** How long `slow` waits before answering. */
  delayMs = 1000;
  readonly requests: unknown[] = [];
  readonly #server: Server;

  private constructor(server: Server) {
    this.#server = server;
  }

  static async start(): Promise<FakeShipping> {
    let fake: FakeShipping | undefined;
    const server = createServer((req, res) => fake!.#handle(req, res));
    fake = new FakeShipping(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return fake;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.url !== '/estimate') {
      res.writeHead(404).end();
      return;
    }
    const body = JSON.parse(raw) as { destination: string; date: string; items: { weightGrams: number; qty: number }[] };
    this.requests.push(body);
    const reply = (status: number, value: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(typeof value === 'string' ? value : JSON.stringify(value));
    };
    switch (this.mode) {
      case 'bad-request':
        return reply(400, { error: 'unknown destination' });
      case 'server-error':
        return reply(500, { error: 'boom' });
      case 'garbage':
        return reply(200, '<html>maintenance</html>');
      case 'slow':
        // Waits, unless the client gives up first (then there is nobody to answer).
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, this.delayMs);
          res.once('close', () => {
            clearTimeout(timer);
            resolve();
          });
        });
        if (res.destroyed) return;
        break;
      default:
        break;
    }
    const prices = PRICES[body.destination.startsWith('US-') ? 'US' : body.destination];
    const weightGrams = body.items.reduce((s, i) => s + i.weightGrams * i.qty, 0) + 200;
    reply(200, {
      destination: body.destination,
      currency: prices.currency,
      boxes: 1,
      weightGrams,
      options: [
        { service: 'standard', carrier: 'PostNet', costCents: prices.standard, businessDays: 4, etaDate: '2026-12-18' },
        { service: 'express', carrier: 'SwiftAir', costCents: prices.express, businessDays: 1, etaDate: '2026-12-15' },
      ],
    });
  }

  close(): Promise<void> {
    this.#server.closeAllConnections();
    return new Promise((resolve) => this.#server.close(() => resolve()));
  }
}
