/**
 * Errors that carry their HTTP meaning. Anything thrown from a handler that is not an `AppError`
 * becomes a 500 with a generic message (see `server.ts`).
 */

/** One problem with a request or a document; `path` is a JSON pointer (`/items/0/qty`) or a field name. */
export interface Issue {
  path: string;
  message: string;
}

/** Base class: `status` is the HTTP status, `code` a stable identifier clients can switch on. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = new.target.name;
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** 400 with the list of problems found in the request. */
export class ValidationError extends AppError {
  constructor(issues: Issue[]) {
    super(400, 'invalid_request', issues.map((i) => `${i.path}: ${i.message}`).join('; '), issues);
  }
}

/** 400 for a request that is not even well-formed (bad JSON, bad URL encoding). */
export class BadRequestError extends AppError {
  constructor(code: string, message: string) {
    super(400, code, message);
  }
}

export class UnauthorizedError extends AppError {
  constructor(code: string, message: string) {
    super(401, code, message);
  }
}

export class NotFoundError extends AppError {
  constructor(code: string, message: string) {
    super(404, code, message);
  }
}

export class MethodNotAllowedError extends AppError {
  readonly allow: readonly string[];

  constructor(allow: readonly string[]) {
    super(405, 'method_not_allowed', `Allowed: ${allow.join(', ')}`);
    this.allow = allow;
  }
}

/** 409: the request is valid but conflicts with the current state (stock, order status, empty cart). */
export class ConflictError extends AppError {
  constructor(code: string, message: string, details?: unknown) {
    super(409, code, message, details);
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(limitBytes: number) {
    super(413, 'payload_too_large', `Request bodies are limited to ${limitBytes} bytes`);
  }
}

export class UnsupportedMediaTypeError extends AppError {
  constructor(contentType: string) {
    super(415, 'unsupported_media_type', `Expected application/json, got ${contentType || 'nothing'}`);
  }
}

/** 422: a downstream service understood the request and refused it (the pricing CLI's exit code 2). */
export class UnprocessableError extends AppError {
  constructor(code: string, message: string) {
    super(422, code, message);
  }
}

/** 502/503/504: a dependency failed, is not configured, or did not answer in time. */
export class UpstreamError extends AppError {
  constructor(status: 502 | 503 | 504, code: string, message: string) {
    super(status, code, message);
  }
}
