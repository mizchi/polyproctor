# pricing

The bookshop's pricing engine (Rust): `pricing quote` reads a quote request (JSON) on stdin and
prints the quote on stdout. The rules are `../contracts/pricing-rules.md`, the wire format
`../contracts/README.md`.

```sh
cargo build
echo '{"region":"US-CA","currency":"USD","date":"2026-12-14","items":[{"sku":"bk-011","category":"fiction","unitPriceCents":1999,"qty":2}],"coupons":["SAVE10"],"shippingCents":599}' \
  | target/debug/pricing quote
cargo test
```

| exit | stdout | when |
|---:|---|---|
| 0 | the quote, one line of JSON | priced |
| 2 | `{"error": "..."}` | the request is malformed or breaks a validation rule |
| 64 | (usage on stderr) | not `pricing quote` |
| 1 | (message on stderr) | reading stdin or writing stdout failed |

## Layout

- `src/money.rs`: half-to-even `mul_div_half_even`, largest-remainder `allocate`
- `src/request.rs`: wire format (`WireRequest`) and validation (`QuoteRequest`, `RequestError`)
- `src/discount.rs`: bulk, the coupons, combination rules, rejection reasons
- `src/tax.rs`: the rate table; `src/quote.rs`: the quote and its totals
- `src/date.rs`, `src/region.rs`, `src/category.rs`: the small domain types
- `tests/golden.rs`: one test per `../contracts/quotes/*.json` (also read by the api's pricing client tests)
- `tests/cli.rs`: the real binary; `tests/props.rs`: invariants over seeded random requests

## Where the rules are silent

- `FICTION2` takes half of the listed unit price; bulk does not lower it. Units of equal price keep
  request order, which only decides the line a discount lands on.
- A line coupon with nothing to apply to is `not-eligible`: `FICTION2` needs two fiction units,
  `WINTER25` a children line. A discount that comes out as 0 (a free book) still counts as applied.
- A date before a coupon's first valid day is `expired` (the rules have no "not yet valid").
- A coupon failing several checks gets the first of `unknown`, `expired`, `not-combinable`,
  `not-eligible`. Only an applied percent coupon blocks a later one: an expired `OLD5` leaves
  `SAVE10` free to apply.
- Codes are case-sensitive (`save10` is `unknown`). Later copies of a code are dropped without a
  rejection.
- Validation reports the first problem. `date` must be a day that exists; `sku` must not be empty;
  `coupons` and `shippingCents` may also be `null`; unknown fields are ignored. The merchandise
  subtotal and shipping may each be at most 10^15 minor units, so every amount in a quote stays
  below 2^53 and JavaScript reads it exactly.
