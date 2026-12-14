/**
 * A minimal router: method + path pattern (`/api/books/:sku`) -> handler. Handlers get a
 * `RequestContext` and return a `Reply`; `server.ts` does the HTTP side.
 */
import type { IncomingHttpHeaders } from 'node:http';
import { BadRequestError } from './errors.ts';

export interface RequestContext {
  url: URL;
  /** Path parameters, URL-decoded. */
  params: Readonly<Record<string, string>>;
  headers: IncomingHttpHeaders;
  /** The parsed JSON body; `undefined` when the request has none. */
  body(): Promise<unknown>;
}

export type Reply =
  | { kind: 'json'; status: number; headers?: Record<string, string>; body: unknown }
  | { kind: 'text'; status: number; headers?: Record<string, string>; body: string }
  | { kind: 'stream'; status: number; headers?: Record<string, string>; contentType: string; body: Iterable<string> };

export type Handler = (ctx: RequestContext) => Reply | Promise<Reply>;

export function json(status: number, body: unknown, headers?: Record<string, string>): Reply {
  return { kind: 'json', status, headers, body };
}

export function text(status: number, body: string): Reply {
  return { kind: 'text', status, body };
}

/** A body written chunk by chunk as `body` is iterated (with backpressure). */
export function stream(status: number, contentType: string, body: Iterable<string>, headers?: Record<string, string>): Reply {
  return { kind: 'stream', status, contentType, body, headers };
}

export type RouteMatch =
  | { kind: 'found'; handler: Handler; params: Record<string, string> }
  | { kind: 'method-not-allowed'; allow: string[] }
  | { kind: 'not-found' };

interface Route {
  method: string;
  segments: string[];
  handler: Handler;
}

export class Router {
  readonly #routes: Route[] = [];

  /** Registers a handler; segments starting with `:` capture a path parameter. */
  add(method: string, pattern: string, handler: Handler): this {
    this.#routes.push({ method, segments: pattern.split('/').slice(1), handler });
    return this;
  }

  match(method: string, pathname: string): RouteMatch {
    const parts = pathname.split('/').slice(1);
    const allow = new Set<string>();
    for (const route of this.#routes) {
      const params = matchSegments(route.segments, parts);
      if (!params) continue;
      if (route.method === method) return { kind: 'found', handler: route.handler, params };
      allow.add(route.method);
    }
    return allow.size > 0 ? { kind: 'method-not-allowed', allow: [...allow] } : { kind: 'not-found' };
  }
}

function matchSegments(pattern: string[], parts: string[]): Record<string, string> | undefined {
  if (pattern.length !== parts.length) return undefined;
  const params: Record<string, string> = {};
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i].startsWith(':')) {
      if (parts[i] === '') return undefined;
      params[pattern[i].slice(1)] = decode(parts[i]);
    } else if (pattern[i] !== parts[i]) {
      return undefined;
    }
  }
  return params;
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new BadRequestError('bad_path', `Malformed percent-encoding in "${segment}"`);
  }
}
