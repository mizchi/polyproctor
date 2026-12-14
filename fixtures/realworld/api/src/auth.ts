/**
 * Authentication: scrypt password hashes and HMAC-SHA256 signed bearer tokens.
 *
 * A token is `<payload>.<signature>`, both base64url; the payload is the JSON of `TokenClaims`.
 * Tokens are stateless, so they cannot be revoked before they expire; keep the TTL short.
 */
import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { Database } from './db.ts';
import { UnauthorizedError } from './errors.ts';
import { formatCustomerId } from './ids.ts';
import { systemClock } from './time.ts';
import type { Clock } from './time.ts';

export interface ScryptParams {
  /** CPU/memory cost, a power of two. */
  N: number;
  r: number;
  p: number;
}

/** OWASP's minimum for scrypt (N=2^14, r=8, p=1): about 16 MiB and tens of milliseconds per hash. */
export const DEFAULT_SCRYPT: ScryptParams = { N: 16384, r: 8, p: 1 };

const KEY_BYTES = 32;
const SALT_BYTES = 16;
const HASH_FORMAT = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/;

function deriveKey(password: string, salt: Buffer, params: ScryptParams, keyBytes: number): Promise<Buffer> {
  const maxmem = 256 * params.N * params.r + 1024 * 1024;
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyBytes, { ...params, maxmem }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/** Hashes a password as `scrypt$N$r$p$<salt>$<key>`; the parameters travel with the hash. */
export async function hashPassword(password: string, params: ScryptParams = DEFAULT_SCRYPT): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await deriveKey(password, salt, params, KEY_BYTES);
  return `scrypt$${params.N}$${params.r}$${params.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

/** Checks a password against a stored hash in constant time. A malformed hash is an error. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const m = HASH_FORMAT.exec(stored);
  if (!m) throw new Error('malformed password hash');
  const expected = Buffer.from(m[5], 'base64url');
  const key = await deriveKey(password, Buffer.from(m[4], 'base64url'), { N: Number(m[1]), r: Number(m[2]), p: Number(m[3]) }, expected.length);
  return timingSafeEqual(key, expected);
}

/** What a token says: user id, customer id, issued-at and expiry in epoch seconds. */
export interface TokenClaims {
  sub: number;
  cus: string;
  iat: number;
  exp: number;
}

export interface IssuedToken {
  token: string;
  /** RFC 3339. */
  expiresAt: string;
}

export class TokenSigner {
  readonly #key: Buffer;
  readonly #ttlSeconds: number;
  readonly #clock: Clock;

  constructor(options: { secret: string; ttlSeconds: number; clock?: Clock }) {
    if (options.secret.length < 8) throw new RangeError('token secret must be at least 8 characters');
    this.#key = Buffer.from(options.secret, 'utf8');
    this.#ttlSeconds = options.ttlSeconds;
    this.#clock = options.clock ?? systemClock;
  }

  issue(userId: number, customerId: string): IssuedToken {
    const iat = Math.floor(this.#clock() / 1000);
    const claims: TokenClaims = { sub: userId, cus: customerId, iat, exp: iat + this.#ttlSeconds };
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return { token: `${payload}.${this.#sign(payload).toString('base64url')}`, expiresAt: new Date(claims.exp * 1000).toISOString() };
  }

  /**
   * The claims of a token this signer issued. Throws 401 `invalid_token` for anything malformed or
   * signed with another key, and 401 `token_expired` from the second `exp` on.
   */
  verify(token: string): TokenClaims {
    const parts = token.split('.');
    if (parts.length !== 2) throw invalidToken();
    const [payload, signature] = parts;
    const given = Buffer.from(signature, 'base64url');
    const expected = this.#sign(payload);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw invalidToken();
    let claims: unknown;
    try {
      claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      throw invalidToken();
    }
    if (!isClaims(claims)) throw invalidToken();
    if (Math.floor(this.#clock() / 1000) >= claims.exp) throw new UnauthorizedError('token_expired', 'The login has expired, log in again');
    return claims;
  }

  #sign(payload: string): Buffer {
    return createHmac('sha256', this.#key).update(payload).digest();
  }
}

function invalidToken(): UnauthorizedError {
  return new UnauthorizedError('invalid_token', 'The login token is not valid');
}

function isClaims(v: unknown): v is TokenClaims {
  if (typeof v !== 'object' || v === null) return false;
  const c = v as Record<string, unknown>;
  return Number.isSafeInteger(c.sub) && typeof c.cus === 'string' && Number.isSafeInteger(c.iat) && Number.isSafeInteger(c.exp);
}

/** The user behind a request. */
export interface Customer {
  userId: number;
  customerId: string;
  email: string;
  name: string;
}

export interface LoginResult extends IssuedToken {
  customer: { id: string; email: string; name: string };
}

export class AuthService {
  readonly #db: Database;
  readonly #tokens: TokenSigner;
  /** Verified against when the email is unknown, so both failures take the same time. */
  #decoyHash: Promise<string> | undefined;

  constructor(options: { db: Database; tokens: TokenSigner }) {
    this.#db = options.db;
    this.#tokens = options.tokens;
  }

  /** Checks email and password; 401 `invalid_credentials` without saying which one was wrong. */
  async login(email: string, password: string): Promise<LoginResult> {
    const user = this.#db.findUserByEmail(email.trim().toLowerCase());
    this.#decoyHash ??= hashPassword(randomBytes(16).toString('hex'));
    const ok = await verifyPassword(password, user?.passwordHash ?? (await this.#decoyHash));
    if (!user || !ok) throw new UnauthorizedError('invalid_credentials', 'Wrong email or password');
    const customerId = formatCustomerId(user.id);
    return { ...this.#tokens.issue(user.id, customerId), customer: { id: customerId, email: user.email, name: user.name } };
  }

  /** The customer of an `Authorization: Bearer <token>` header; 401 when missing or invalid. */
  authenticate(authorization: string | undefined): Customer {
    const m = /^Bearer\s+(\S+)$/i.exec(authorization ?? '');
    if (!m) throw new UnauthorizedError('login_required', 'Log in first (Authorization: Bearer <token>)');
    const claims = this.#tokens.verify(m[1]);
    const user = this.#db.findUserById(claims.sub);
    if (!user || formatCustomerId(user.id) !== claims.cus) throw invalidToken();
    return { userId: user.id, customerId: claims.cus, email: user.email, name: user.name };
  }
}
