#!/usr/bin/env node
// A stand-in for the Rust `pricing quote` CLI in the api tests. It speaks the same protocol
// (request on stdin, quote on stdout, exit 2 with {"error"}) but its "rules" are deliberately
// simple; the real rules are tested in the pricing crate.
//
// FAKE_PRICING_MODE:
//   compute (default)  SAVE10 takes 10% off every line (rounded half up), other coupons are
//                      rejected as unknown; tax is a flat 5% of what is left; exit 2 for an
//                      unknown region or no items.
//   golden             answer the golden case in FAKE_PRICING_GOLDEN ({request, quote} or
//                      {request, error}); exit 3 if stdin is not that case's request.
//   reject             exit 2 with {"error": "unsupported region"}.
//   malformed          print something that is not JSON.
//   inconsistent       a quote whose totals do not add up.
//   crash              exit 1 with a message on stderr.
//   hang               never answer.
// FAKE_PRICING_RECORD: also write the raw request to this file.
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const REGIONS = { 'US-CA': 'USD', 'US-NY': 'USD', 'US-OR': 'USD', 'US-TX': 'USD', DE: 'EUR', FR: 'EUR', GB: 'GBP', JP: 'JPY' };
const mode = process.env.FAKE_PRICING_MODE ?? 'compute';

if (process.argv[2] !== 'quote') {
  process.stderr.write('usage: fake-pricing quote\n');
  process.exit(64);
}

if (mode === 'hang') {
  setInterval(() => {}, 60_000);
} else {
  const input = readFileSync(0, 'utf8');
  if (process.env.FAKE_PRICING_RECORD) writeFileSync(process.env.FAKE_PRICING_RECORD, input);
  answer(JSON.parse(input));
}

function answer(request) {
  switch (mode) {
    case 'compute':
      return compute(request);
    case 'golden':
      return golden(request);
    case 'reject':
      return reject('unsupported region');
    case 'malformed':
      process.stdout.write('quote: {currency: USD');
      return;
    case 'inconsistent': {
      const quote = computeQuote(request);
      quote.totalCents += 1;
      return print(quote);
    }
    case 'crash':
      process.stderr.write('thread main panicked at src/quote.rs:42: index out of bounds\n');
      process.exit(1);
      return;
    default:
      process.stderr.write(`unknown FAKE_PRICING_MODE ${mode}\n`);
      process.exit(64);
  }
}

function print(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function reject(error) {
  print({ error });
  process.exitCode = 2;
}

function compute(request) {
  if (REGIONS[request.region] !== request.currency) return reject(`unknown region ${request.region}`);
  if (!Array.isArray(request.items) || request.items.length === 0) return reject('no items');
  print(computeQuote(request));
}

function computeQuote(request) {
  const coupons = [...new Set(request.coupons ?? [])];
  const save10 = coupons.includes('SAVE10');
  const lines = request.items.map((i) => {
    const subtotalCents = i.unitPriceCents * i.qty;
    const discountCents = save10 ? Math.round(subtotalCents / 10) : 0;
    const taxCents = Math.round((subtotalCents - discountCents) * 0.05);
    return { sku: i.sku, qty: i.qty, unitPriceCents: i.unitPriceCents, subtotalCents, discountCents, taxCents, totalCents: subtotalCents - discountCents + taxCents };
  });
  const sum = (field) => lines.reduce((s, l) => s + l[field], 0);
  const shippingCents = request.shippingCents ?? 0;
  return {
    currency: request.currency,
    lines,
    subtotalCents: sum('subtotalCents'),
    discountCents: sum('discountCents'),
    taxCents: sum('taxCents'),
    shippingCents,
    totalCents: sum('totalCents') + shippingCents,
    appliedCoupons: save10 ? ['SAVE10'] : [],
    rejectedCoupons: coupons.filter((c) => c !== 'SAVE10').map((code) => ({ code, reason: 'unknown' })),
  };
}

// The CLI's defaults, so a golden request that leaves them out matches one that spells them out.
function withDefaults(request) {
  return { coupons: [], shippingCents: 0, ...request };
}

function golden(request) {
  const golden = JSON.parse(readFileSync(process.env.FAKE_PRICING_GOLDEN, 'utf8'));
  if (!isDeepStrictEqual(withDefaults(request), withDefaults(golden.request))) {
    process.stderr.write(`request differs from the golden case\n  got:      ${JSON.stringify(request)}\n  expected: ${JSON.stringify(golden.request)}\n`);
    process.exit(3);
  }
  if ('error' in golden) return reject(golden.error);
  print(golden.quote);
}
