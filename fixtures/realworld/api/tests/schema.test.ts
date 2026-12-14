import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { compileSchema, isDateTime, UnsupportedSchemaError } from '../src/schema.ts';
import type { JsonSchema } from '../src/schema.ts';
import { ORDER_SCHEMA_PATH, ORDERS_SAMPLE_PATH } from './helpers/fixtures.ts';

describe('compileSchema', () => {
  it('checks types, integers being numbers without a fraction', () => {
    const validate = compileSchema({ type: 'object', properties: { n: { type: 'integer' }, x: { type: 'number' }, s: { type: ['string', 'null'] } } });
    assert.deepEqual(validate({ n: 3, x: 2.5, s: null }), []);
    assert.deepEqual(validate({ n: 3.5, x: Number.NaN, s: 1 }), [
      { path: '/n', message: 'must be integer' },
      { path: '/x', message: 'must be number' },
      { path: '/s', message: 'must be string or null' },
    ]);
    assert.deepEqual(validate([]), [{ path: '', message: 'must be object' }]);
  });

  it('checks required, enum, pattern, minimum and minItems with JSON pointer paths', () => {
    const schema: JsonSchema = {
      type: 'object',
      required: ['id', 'lines'],
      properties: {
        id: { type: 'string', pattern: '^ord_[0-9]{6}$' },
        status: { enum: ['placed', 'shipped'] },
        lines: { type: 'array', minItems: 1, items: { type: 'object', required: ['qty'], properties: { qty: { type: 'integer', minimum: 1 } } } },
        'a/b': { type: 'string' },
      },
    };
    const validate = compileSchema(schema);
    assert.deepEqual(validate({ id: 'ord_000001', status: 'placed', lines: [{ qty: 1 }] }), []);
    assert.deepEqual(validate({ id: 'ord_1', status: 'lost', lines: [{ qty: 0 }, {}], 'a/b': 1 }), [
      { path: '/id', message: 'must match ^ord_[0-9]{6}$' },
      { path: '/status', message: 'must be one of "placed", "shipped"' },
      { path: '/lines/0/qty', message: 'must be >= 1' },
      { path: '/lines/1/qty', message: 'is required' },
      { path: '/a~1b', message: 'must be string' },
    ]);
    assert.deepEqual(validate({ lines: [] }), [
      { path: '/id', message: 'is required' },
      { path: '/lines', message: 'must have at least 1 item(s)' },
    ]);
  });

  it('checks format date-time against RFC 3339', () => {
    for (const ok of ['2026-12-14T09:30:00Z', '2024-02-29T23:59:60Z', '2026-12-14t09:30:00.123+09:00']) assert.ok(isDateTime(ok), ok);
    for (const bad of ['2026-12-14', '2026-12-14 09:30:00Z', '2025-02-29T00:00:00Z', '2026-13-01T00:00:00Z', '2026-12-14T24:00:00Z', '2026-12-14T09:30:00+25:00']) {
      assert.ok(!isDateTime(bad), bad);
    }
    assert.deepEqual(compileSchema({ type: 'string', format: 'date-time' })('yesterday'), [{ path: '', message: 'must be an RFC 3339 date-time' }]);
  });

  it('refuses schemas outside the supported subset', () => {
    assert.throws(() => compileSchema({ type: 'object', additionalProperties: false } as JsonSchema), UnsupportedSchemaError);
    assert.throws(() => compileSchema({ type: 'string', format: 'email' } as unknown as JsonSchema), /unsupported format "email"/);
    assert.throws(() => compileSchema({ type: 'object', properties: { a: { type: 'float' } } } as unknown as JsonSchema), /#\/properties\/a: unknown type "float"/);
  });
});

describe('contracts/order.schema.json', () => {
  const validate = compileSchema(JSON.parse(readFileSync(ORDER_SCHEMA_PATH, 'utf8')) as JsonSchema);
  const sample = readFileSync(ORDERS_SAMPLE_PATH, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);

  it('accepts every order of orders.sample.jsonl', () => {
    assert.equal(sample.length, 640);
    sample.forEach((order, i) => assert.deepEqual(validate(order), [], `line ${i + 1}`));
  });

  it('rejects a broken order with the paths of the problems', () => {
    const order = structuredClone(sample[0]) as { items: Record<string, unknown>[] } & Record<string, unknown>;
    order.customerId = 'cus_58';
    order.placedAt = '2025-02-07 14:24:45';
    order.items[0].qty = 0;
    delete order.coupons;
    assert.deepEqual(validate(order).map((i) => i.path), ['/coupons', '/customerId', '/placedAt', '/items/0/qty']);
  });
});
