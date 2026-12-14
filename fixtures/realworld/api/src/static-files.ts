/**
 * Serves the storefront (`WEB_DIR`): GET and HEAD of files under one directory, `index.html` for
 * directories, content types by extension (browsers refuse ES modules served as anything but
 * JavaScript), and weak ETags so reloads revalidate cheaply. Paths outside the directory, dotfiles
 * and missing files are all a plain 404.
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};
const FALLBACK_TYPE = 'application/octet-stream';

export class StaticFiles {
  readonly #root: string;

  constructor(root: string) {
    this.#root = resolve(root);
  }

  async serve(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' }).end('Method not allowed\n');
      return;
    }
    const found = await this.#find(pathname);
    if (!found) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found\n');
      return;
    }
    const { path, stats } = found;
    const etag = `W/"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`;
    const headers = {
      'content-type': CONTENT_TYPES[extname(path).toLowerCase()] ?? FALLBACK_TYPE,
      'cache-control': 'no-cache',
      etag,
      'last-modified': stats.mtime.toUTCString(),
      'x-content-type-options': 'nosniff',
    };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers).end();
      return;
    }
    res.writeHead(200, { ...headers, 'content-length': String(stats.size) });
    if (req.method === 'HEAD') res.end();
    else await pipeline(createReadStream(path), res);
  }

  /** The file a URL path names, if it exists inside the root and is not hidden. */
  async #find(pathname: string): Promise<{ path: string; stats: Stats } | undefined> {
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return undefined;
    }
    if (decoded.includes('\0') || decoded.split('/').some((part) => part.startsWith('.'))) return undefined;
    let path = join(this.#root, decoded);
    if (path !== this.#root && !path.startsWith(this.#root + sep)) return undefined;
    let stats = await stat(path).catch(() => undefined);
    if (stats?.isDirectory()) {
      path = join(path, 'index.html');
      stats = await stat(path).catch(() => undefined);
    }
    return stats?.isFile() ? { path, stats } : undefined;
  }
}
