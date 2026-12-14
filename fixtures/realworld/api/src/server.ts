/**
 * The HTTP server: `/api/*` and `/healthz` go to the router, everything else to the static files.
 * Here live JSON body parsing (content type, size limit), writing replies, and mapping errors to
 * `{"error": {"code", "message", "details"}}` responses.
 */
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  AppError,
  BadRequestError,
  MethodNotAllowedError,
  NotFoundError,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
} from './errors.ts';
import type { Logger } from './logger.ts';
import type { Reply, RequestContext, Router } from './router.ts';
import type { StaticFiles } from './static-files.ts';

export interface HttpServerOptions {
  router: Router;
  staticFiles: StaticFiles;
  logger: Logger;
  maxBodyBytes: number;
}

export function createHttpServer(options: HttpServerOptions): Server {
  return createServer((req, res) => {
    handle(req, res, options).catch((err: unknown) => {
      if (res.headersSent) {
        options.logger.error('response failed after headers were sent', { url: req.url, error: String(err) });
        res.destroy();
        return;
      }
      write(res, errorReply(err, options.logger), req.method === 'HEAD');
    });
  });
}

function isApiPath(pathname: string): boolean {
  return pathname === '/healthz' || pathname === '/api' || pathname.startsWith('/api/');
}

async function handle(req: IncomingMessage, res: ServerResponse, options: HttpServerOptions): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (!isApiPath(url.pathname)) return options.staticFiles.serve(req, res, url.pathname);

  const method = req.method ?? 'GET';
  const match = options.router.match(method, url.pathname);
  if (match.kind === 'not-found') throw new NotFoundError('not_found', `No route for ${method} ${url.pathname}`);
  if (match.kind === 'method-not-allowed') throw new MethodNotAllowedError(match.allow);
  let body: Promise<unknown> | undefined;
  const ctx: RequestContext = {
    url,
    params: match.params,
    headers: req.headers,
    body: () => (body ??= readJsonBody(req, options.maxBodyBytes)),
  };
  const reply = await match.handler(ctx);
  if (reply.kind === 'stream') {
    res.writeHead(reply.status, { 'content-type': reply.contentType, 'cache-control': 'no-store', ...reply.headers });
    await pipeline(Readable.from(reply.body), res);
  } else {
    write(res, reply, false);
  }
}

function write(res: ServerResponse, reply: Exclude<Reply, { kind: 'stream' }>, headOnly: boolean): void {
  const [contentType, payload] = reply.kind === 'json' ? ['application/json; charset=utf-8', `${JSON.stringify(reply.body)}\n`] : ['text/plain; charset=utf-8', reply.body];
  res.writeHead(reply.status, {
    'content-type': contentType,
    'content-length': String(Buffer.byteLength(payload)),
    'cache-control': 'no-store',
    ...reply.headers,
  });
  res.end(headOnly ? undefined : payload);
}

/**
 * Reads a JSON body of at most `limit` bytes. No body: `undefined`. A body over the limit is
 * read to its end (so the client gets the 413 instead of a reset connection) but not kept.
 */
async function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const hasBody = req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0;
  if (!hasBody) return undefined;
  const contentType = req.headers['content-type'] ?? '';
  if (!/^application\/json\s*(;|$)/i.test(contentType)) {
    req.resume();
    throw new UnsupportedMediaTypeError(contentType);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) throw new PayloadTooLargeError(limit);
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return undefined;
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new BadRequestError('invalid_json', `The body is not valid JSON: ${(err as Error).message}`);
  }
}

function errorReply(err: unknown, logger: Logger): Exclude<Reply, { kind: 'stream' }> {
  if (err instanceof AppError) {
    if (err.status >= 500) logger.error(err.message, { code: err.code, status: err.status });
    const headers = err instanceof MethodNotAllowedError ? { allow: err.allow.join(', ') } : undefined;
    return { kind: 'json', status: err.status, headers, body: { error: { code: err.code, message: err.message, details: err.details } } };
  }
  logger.error('unhandled error', { error: err instanceof Error ? err.stack : String(err) });
  return { kind: 'json', status: 500, body: { error: { code: 'internal_error', message: 'Internal server error' } } };
}
