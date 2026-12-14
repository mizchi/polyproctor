# Bookshop contracts

The formats the components of the bookshop share. Each component tests its side of them.

| file | written by | read by |
|---|---|---|
| `catalog.json` | `gen.mjs` | api (its seed), e2e |
| `orders.sample.jsonl`, `order.schema.json` | `gen.mjs` (api's export writes the same shape) | api (export tests), analytics |
| `quotes/*.json` | pricing (its golden tests) | pricing, api (pricing client tests) |
| `pricing-rules.md` | - | pricing, api, e2e |

`node gen.mjs` writes `catalog.json` and `orders.sample.jsonl` again (deterministic).

## Money

Amounts are integers in the currency's minor unit (cents; yen for JPY), in fields ending `Cents`.
A region's currency: `US-*` USD, `DE` and `FR` EUR, `GB` GBP, `JP` JPY.

## Quote (api -> pricing CLI)

`pricing quote` reads a request on stdin and writes the quote on stdout (exit 0). A request it cannot
price: exit 2 and `{"error": "..."}` on stdout.

```json
{
  "region": "US-CA",
  "currency": "USD",
  "date": "2026-12-14",
  "items": [{ "sku": "bk-001", "category": "fiction", "unitPriceCents": 1999, "qty": 2 }],
  "coupons": ["SAVE10"],
  "shippingCents": 599
}
```

```json
{
  "currency": "USD",
  "lines": [{ "sku": "bk-001", "qty": 2, "unitPriceCents": 1999, "subtotalCents": 3998, "discountCents": 400, "taxCents": 261, "totalCents": 3859 }],
  "subtotalCents": 3998,
  "discountCents": 400,
  "taxCents": 261,
  "shippingCents": 599,
  "totalCents": 4458,
  "appliedCoupons": ["SAVE10"],
  "rejectedCoupons": [{ "code": "OLD5", "reason": "expired" }]
}
```

The rules (coupons, bulk discount, tax, rounding) are in `pricing-rules.md`. A golden case,
`quotes/<name>.json`, is `{ "request": ..., "quote": ... }`.

## Shipping estimate (api -> shipping service)

`POST /estimate`, `GET /healthz` (`ok`).

```json
{ "destination": "US-CA", "date": "2026-12-14", "items": [{ "sku": "bk-001", "weightGrams": 450, "qty": 2 }] }
```

```json
{
  "destination": "US-CA",
  "currency": "USD",
  "boxes": 1,
  "weightGrams": 1100,
  "options": [
    { "service": "standard", "carrier": "PostNet", "costCents": 599, "businessDays": 4, "etaDate": "2026-12-18" },
    { "service": "express", "carrier": "SwiftAir", "costCents": 1499, "businessDays": 1, "etaDate": "2026-12-15" }
  ]
}
```

A request it cannot serve: 400 and `{"error": "..."}`. The service prints
`shipping listening on http://127.0.0.1:<port>` once it listens (env `PORT`, 0: any).

## Orders export (api -> analytics)

`GET /api/export/orders.jsonl`: an order per line, the shape of `order.schema.json` (a subset of
JSON Schema: type, required, properties, items, enum, pattern, minimum, format date-time).
