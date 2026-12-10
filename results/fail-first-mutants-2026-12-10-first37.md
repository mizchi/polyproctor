# Fail-first against mutants of fixtures/shop (2026-12-10)

37 mutants (16 of them more edits of lines other mutants change), 22 fail a test, 15 of those select a test that passes beside the failing ones (where the order can matter).

## Offline: the selected tests on one worker

The time until the first failing test ends, as a share of all the selected tests' recorded time, mean over the contested mutants. Leave-one-out: the history from every other mutant. Stream: each mutant once in a random order, the history from the ones before it (mean over 200 orders).

| order | leave-one-out | stream |
|---|---:|---:|
| alphabetical | 0.101 | 0.101 |
| longest first | 0.630 | 0.630 |
| shortest first | 0.052 | 0.052 |
| kind | 0.052 | 0.052 |
| test | 0.139 | 0.099 |
| file | 0.079 | 0.085 |
| line | 0.079 | 0.085 |
| oracle | 0.032 | 0.032 |

| mutant | selected | fails | alphabetical | longest first | shortest first | kind | test | file | line | oracle |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| price: qty ignored | 7 | 3 | 0.00 | 0.28 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: tax rounds up | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: free shipping from above 5000 | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: a line inserted in tax | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| coupon: HALF is 40% | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| format: 1 items | 5 | 2 | 0.00 | 0.57 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| cart: imports swapped | 7 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| cart: count counts lines | 6 | 2 | 0.00 | 0.24 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| address: email kept as typed | 6 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| page: empty cart message | 5 | 2 | 0.24 | 0.49 | 0.14 | 0.14 | 0.76 | 0.31 | 0.31 | 0.14 |
| page: coupon error not shown | 5 | 1 | 1.00 | 0.86 | 0.31 | 0.31 | 1.00 | 0.55 | 0.55 | 0.16 |
| page html: button label | 5 | 3 | 0.24 | 0.24 | 0.31 | 0.31 | 0.31 | 0.31 | 0.31 | 0.16 |
| price: qty doubled | 7 | 5 | 0.00 | 0.28 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: free shipping from 7000 | 8 | 2 | 0.00 | 0.24 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| format: space after the sign | 6 | 3 | 0.00 | 0.24 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |


## Mutants

| mutant | selected | failing tests |
|---|---:|---|
| price: qty ignored | 7 | node-test > unit/cart.test.mjs<br>node-test > unit/price.test.mjs<br>shop-e2e > e2e/checkout.spec.ts > totals two kinds of item with tax and free shipping |
| price: tax rounds up | 8 | node-test > unit/price.test.mjs |
| price: free shipping from above 5000 | 8 | node-test > unit/price.test.mjs |
| price: negative rate accepted | 1 | node-test > unit/price.test.mjs |
| price: a line inserted in tax | 8 | node-test > unit/price.test.mjs |
| price: comment only | 0 | - |
| coupon: unknown message | 1 | shop-e2e > e2e/coupon.spec.ts > an unknown coupon is refused |
| coupon: minimum message (no test runs it) | 0 | - |
| coupon: HALF is 40% | 8 | node-test > unit/coupon.test.mjs |
| coupon: fixed may go negative | 1 | node-test > unit/coupon.test.mjs |
| format: no minus sign | 1 | node-test > unit/format.test.mjs |
| format: 1 items | 5 | node-test > unit/format.test.mjs<br>shop-e2e > e2e/cart.spec.ts > removes an item |
| cart: imports swapped | 7 | node-test > unit/cart.test.mjs |
| cart: add replaces the quantity | 2 | node-test > unit/cart.test.mjs<br>shop-e2e > e2e/checkout.spec.ts > totals two kinds of item with tax and free shipping |
| cart: setQty on a missing sku is ignored | 1 | node-test > unit/cart.test.mjs |
| cart: count counts lines | 6 | node-test > unit/cart.test.mjs<br>shop-e2e > e2e/checkout.spec.ts > totals two kinds of item with tax and free shipping |
| address: email kept as typed | 6 | node-test > unit/address.test.mjs |
| page: empty cart message | 5 | shop-e2e > e2e/cart.spec.ts > shows an empty cart<br>shop-e2e > e2e/cart.spec.ts > removes an item |
| page: coupon error not shown | 5 | shop-e2e > e2e/coupon.spec.ts > an unknown coupon is refused |
| page: imports a missing module | 5 | shop-e2e > e2e/cart.spec.ts > shows an empty cart<br>shop-e2e > e2e/cart.spec.ts > removes an item<br>shop-e2e > e2e/checkout.spec.ts > totals two kinds of item with tax and free shipping<br>shop-e2e > e2e/coupon.spec.ts > a coupon lowers the total<br>shop-e2e > e2e/coupon.spec.ts > an unknown coupon is refused |
| page html: button label | 5 | shop-e2e > e2e/cart.spec.ts > removes an item<br>shop-e2e > e2e/checkout.spec.ts > totals two kinds of item with tax and free shipping<br>shop-e2e > e2e/coupon.spec.ts > an unknown coupon is refused |
| price: qty first (same) | 7 | - |
| price: qty doubled | 7 | node-test > unit/cart.test.mjs<br>node-test > unit/price.test.mjs<br>node-test > unit/smoke.test.mjs<br>shop-e2e > e2e/checkout.spec.ts > totals two kinds of item with tax and free shipping<br>shop-e2e > e2e/coupon.spec.ts > a coupon lowers the total |
| price: rate first (same) | 8 | - |
| price: trunc (same here) | 8 | - |
| price: shipping test negated (same) | 8 | - |
| price: free shipping from 7000 | 8 | node-test > unit/price.test.mjs<br>shop-e2e > e2e/checkout.spec.ts > totals two kinds of item with tax and free shipping |
| format: double quotes (same) | 6 | - |
| format: space after the sign | 6 | node-test > unit/format.test.mjs<br>shop-e2e > e2e/checkout.spec.ts > totals two kinds of item with tax and free shipping<br>shop-e2e > e2e/coupon.spec.ts > a coupon lowers the total |
| format: n for 1 (same) | 5 | - |
| cart: count renamed (same) | 5 | - |
| cart: add spelled out (same) | 2 | - |
| address: fields swapped (same) | 6 | - |
| coupon: undefined check (same) | 4 | - |
| coupon: HALF fields swapped (same) | 8 | - |
| page: double quotes (same) | 5 | - |
| page: || for ?? (same) | 5 | - |
