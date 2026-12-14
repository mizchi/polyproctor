// The API: the menu, quotes (with the delivery service's fee), and the storefront (web/).
//   node src/server.ts [--port N]   DELIVERY_URL: the delivery service (default http://127.0.0.1:8081)
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { quote, type Line } from './cart.ts';
import { loadMenu, safeFor } from './menu.ts';

export type FeeOf = (postcode: string) => Promise<number>;

/** the fee the delivery service asks for a postcode */
export const deliveryFee = (base: string): FeeOf => async (postcode) => {
  const res = await fetch(`${base}/fee?postcode=${encodeURIComponent(postcode)}`);
  if (!res.ok) throw new Error(`delivery: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { fee: number }).fee;
};

const web = new URL('../../web/', import.meta.url).pathname;
const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

export function app(feeOf: FeeOf): Server {
  const menu = loadMenu();
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const json = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    try {
      if (url.pathname === '/api/menu') {
        const allergies = url.searchParams.getAll('without');
        return json(200, { currency: menu.currency, items: safeFor(menu, allergies) });
      }
      if (url.pathname === '/api/quote' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const { lines, postcode } = JSON.parse(body) as { lines: Line[]; postcode: string };
        return json(200, quote(menu, lines, await feeOf(postcode)));
      }
      const file = normalize(join(web, url.pathname === '/' ? 'index.html' : url.pathname));
      if (file.startsWith(web) && existsSync(file) && statSync(file).isFile()) {
        res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
        return void createReadStream(file).pipe(res);
      }
      json(404, { error: 'not found' });
    } catch (e) {
      json(400, { error: (e as Error).message });
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { values } = parseArgs({ options: { port: { type: 'string', default: '8080' } } });
  const server = app(deliveryFee(process.env.DELIVERY_URL ?? 'http://127.0.0.1:8081'));
  server.listen(Number(values.port), '127.0.0.1', () => {
    const a = server.address();
    console.log(`api listening on http://127.0.0.1:${typeof a === 'object' && a ? a.port : values.port}`);
  });
}
