import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { AuthService, hashPassword, TokenSigner, verifyPassword } from '../src/auth.ts';
import { Database } from '../src/db.ts';
import { UnauthorizedError } from '../src/errors.ts';
import { seedUsers } from '../src/seed.ts';
import { ManualClock } from './helpers/fixtures.ts';

const unauthorized = (code: string) => (err: unknown) => err instanceof UnauthorizedError && err.code === code;

describe('passwords', () => {
  it('hashes with a random salt and the parameters, and verifies', async () => {
    const [a, b] = await Promise.all([hashPassword('correct horse'), hashPassword('correct horse')]);
    assert.match(a, /^scrypt\$16384\$8\$1\$[\w-]{22}\$[\w-]{43}$/);
    assert.notEqual(a, b);
    assert.equal(await verifyPassword('correct horse', a), true);
    assert.equal(await verifyPassword('correct horse ', a), false);
    assert.equal(await verifyPassword('', a), false);
  });

  it('verifies with the parameters stored in the hash, and refuses a malformed hash', async () => {
    const cheap = await hashPassword('pw', { N: 1024, r: 8, p: 1 });
    assert.match(cheap, /^scrypt\$1024\$/);
    assert.equal(await verifyPassword('pw', cheap), true);
    await assert.rejects(verifyPassword('pw', 'md5$abc'), /malformed password hash/);
  });
});

describe('TokenSigner', () => {
  const clock = new ManualClock();
  const signer = new TokenSigner({ secret: 'test-secret-1', ttlSeconds: 3600, clock: clock.now });

  it('issues tokens that verify to their claims', () => {
    const { token, expiresAt } = signer.issue(7, 'cus_0007');
    const claims = signer.verify(token);
    assert.equal(claims.sub, 7);
    assert.equal(claims.cus, 'cus_0007');
    assert.equal(claims.exp - claims.iat, 3600);
    assert.equal(expiresAt, '2026-12-14T10:30:00.000Z');
  });

  it('rejects tokens that were tampered with or signed with another key', () => {
    const { token } = signer.issue(7, 'cus_0007');
    const [payload, signature] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ sub: 1, cus: 'cus_0001', iat: 0, exp: 4e9 })).toString('base64url');
    const other = new TokenSigner({ secret: 'test-secret-2', ttlSeconds: 3600, clock: clock.now }).issue(7, 'cus_0007').token;
    const cases = {
      'changed payload': `${forged}.${signature}`,
      'changed signature': `${payload}.${signature.slice(0, -2)}AA`,
      'other key': other,
      'not a token': 'hello',
      'empty signature': `${payload}.`,
    };
    for (const [name, bad] of Object.entries(cases)) assert.throws(() => signer.verify(bad), unauthorized('invalid_token'), name);
  });

  it('accepts a token until the second it expires', () => {
    const local = new ManualClock();
    const short = new TokenSigner({ secret: 'test-secret-1', ttlSeconds: 60, clock: local.now });
    const { token } = short.issue(1, 'cus_0001');
    local.advance(59_999);
    assert.equal(short.verify(token).sub, 1);
    local.advance(1);
    assert.throws(() => short.verify(token), unauthorized('token_expired'));
  });
});

describe('AuthService', () => {
  const clock = new ManualClock();
  const db = new Database();
  const auth = new AuthService({ db, tokens: new TokenSigner({ secret: 'test-secret-1', ttlSeconds: 3600, clock: clock.now }) });
  before(() => seedUsers(db));

  it('logs in a seeded user, whatever the case of the email', async () => {
    const result = await auth.login(' Bob@Example.com ', 'builder123');
    assert.deepEqual(result.customer, { id: 'cus_0002', email: 'bob@example.com', name: 'Bob Brooks' });
    assert.deepEqual(auth.authenticate(`Bearer ${result.token}`), { userId: 2, customerId: 'cus_0002', email: 'bob@example.com', name: 'Bob Brooks' });
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    await assert.rejects(auth.login('alice@example.com', 'wonderlan'), unauthorized('invalid_credentials'));
    await assert.rejects(auth.login('mallory@example.com', 'wonderland'), unauthorized('invalid_credentials'));
  });

  it('requires a bearer token', () => {
    assert.throws(() => auth.authenticate(undefined), unauthorized('login_required'));
    assert.throws(() => auth.authenticate('Basic YWxpY2U6d29uZGVybGFuZA=='), unauthorized('login_required'));
    assert.throws(() => auth.authenticate('Bearer nope'), unauthorized('invalid_token'));
  });
});
