# Pricing rules

What `pricing quote` computes. All amounts in minor units; every rounding is half to even
(banker's rounding) to a whole minor unit.

## Validation

- `region` one of `US-CA`, `US-NY`, `US-OR`, `US-TX`, `DE`, `FR`, `GB`, `JP`; `currency` the
  region's (US-* USD, DE/FR EUR, GB GBP, JP JPY). Else error.
- `items`: at least one; `qty` 1..=99; `unitPriceCents` >= 0; `category` one of `fiction`,
  `nonfiction`, `children`, `comics`, `textbook`. Two items with one sku: error.
- `date`: `YYYY-MM-DD`. `shippingCents` >= 0 (default 0). `coupons` default [].

## Discounts, in this order

1. **Bulk** (automatic): a line with qty >= 5 gets 5% off its subtotal.
2. **Line coupons**, on each line's amount after bulk:
   - `FICTION2`: of all fiction units, sorted by unit price descending, every second unit is half
     price (the discount is half of that unit's price, rounded).
   - `WINTER25`: 25% off children lines; valid 2026-12-01..=2027-02-28.
3. **Order percent coupons**, on the amount left after 1 and 2 (at most one of them; a second is
   rejected `not-combinable`):
   - `SAVE10`: 10%; valid 2025-01-01..=2027-12-31.
   - `OLD5`: 5%; valid until 2025-06-30.
4. **Fixed coupons**: `FIVEOFF`: 500 off when the merchandise subtotal (before discounts) is
   >= 2500; USD only (else `not-eligible`); not below 0.

An order-level discount is spread over the lines in proportion to each line's amount at that step,
by largest remainder (ties to the earlier line), so that the lines sum to the order.

A coupon that does not apply: `rejectedCoupons` with reason `unknown`, `expired`, `not-eligible`
(no line it applies to, a minimum not met, another currency) or `not-combinable`. A coupon given
twice counts once. `appliedCoupons` in the order given.

## Tax

Per line, on (line subtotal - line discount), at the region's rate for the line's category, in
thousandths of a percent:

| region | fiction | nonfiction | children | comics | textbook |
|---|---:|---:|---:|---:|---:|
| US-CA | 7250 | 7250 | 7250 | 7250 | 7250 |
| US-NY | 8875 | 8875 | 8875 | 8875 | 8875 |
| US-OR | 0 | 0 | 0 | 0 | 0 |
| US-TX | 6250 | 6250 | 6250 | 6250 | 0 |
| DE | 7000 | 7000 | 7000 | 7000 | 7000 |
| FR | 5500 | 5500 | 5500 | 5500 | 5500 |
| GB | 0 | 0 | 0 | 20000 | 0 |
| JP | 10000 | 10000 | 10000 | 10000 | 10000 |

`tax = round_half_even(taxable * rate / 100000)`. Shipping is not taxed.

## Totals

`line.totalCents = subtotal - discount + tax`; the order's subtotal, discount and tax are the
lines' sums; `totalCents = subtotal - discount + tax + shipping`.
