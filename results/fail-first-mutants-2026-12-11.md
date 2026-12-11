# Fail-first against mutants of fixtures/shop (2026-12-11)

45 mutants (24 of them more edits of the lines other mutants change, or of two more lines of the page), 28 fail a test, 21 of those select a test that passes beside the failing ones (where the order can matter).

## Offline: the selected tests on one worker

The time until the first failing test ends, as a share of all the selected tests' recorded time, mean over the contested mutants. Leave-one-out: the history from every other mutant. Stream: each mutant once in a random order, the history from the ones before it (mean over 200 orders).

All the selected tests: 21 mutants. The e2e tests alone (their runner beside the unit tests'): 15 mutants where an e2e test fails and another selected e2e test passes.

| order | all, leave-one-out | all, stream | e2e alone, leave-one-out | e2e alone, stream |
|---|---:|---:|---:|---:|
| alphabetical | 0.251 | 0.251 | 0.579 | 0.579 |
| longest first | 0.650 | 0.650 | 0.512 | 0.512 |
| shortest first | 0.173 | 0.173 | 0.511 | 0.511 |
| kind | 0.173 | 0.173 | 0.511 | 0.511 |
| test | 0.233 | 0.209 | 0.467 | 0.472 |
| file | 0.266 | 0.236 | 0.532 | 0.512 |
| line | 0.087 | 0.167 | 0.282 | 0.419 |
| oracle | 0.077 | 0.077 | 0.203 | 0.203 |

All the selected tests, leave-one-out:

| mutant | selected | fails | alphabetical | longest first | shortest first | kind | test | file | line | oracle |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| price: qty ignored | 7 | 3 | 0.00 | 0.58 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: tax rounds up | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: free shipping from above 5000 | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: a line inserted in tax | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| coupon: HALF is 40% | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| format: 1 items | 5 | 2 | 0.00 | 0.33 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| cart: imports swapped | 7 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| cart: count counts lines | 6 | 2 | 0.00 | 0.48 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| address: email kept as typed | 6 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| page: empty cart message | 5 | 2 | 0.27 | 0.27 | 0.32 | 0.32 | 0.73 | 0.83 | 0.17 | 0.17 |
| page: coupon error not shown | 5 | 1 | 1.00 | 1.00 | 0.15 | 0.15 | 0.73 | 1.00 | 0.15 | 0.15 |
| page html: button label | 5 | 3 | 0.27 | 0.27 | 0.15 | 0.15 | 0.15 | 0.15 | 0.15 | 0.15 |
| price: qty doubled | 7 | 5 | 0.00 | 0.58 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: free shipping from 7000 | 8 | 2 | 0.00 | 0.48 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| format: space after the sign | 6 | 3 | 0.00 | 0.48 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| page: empty cart message with a period | 5 | 2 | 0.27 | 0.27 | 0.32 | 0.32 | 0.83 | 0.83 | 0.17 | 0.17 |
| page: coupon error in capitals | 5 | 1 | 1.00 | 1.00 | 0.15 | 0.15 | 1.00 | 1.00 | 0.15 | 0.15 |
| page: count as pieces | 5 | 2 | 0.27 | 0.27 | 0.73 | 0.73 | 0.41 | 0.41 | 0.21 | 0.21 |
| page: count of lines | 5 | 1 | 0.65 | 0.48 | 0.73 | 0.73 | 0.41 | 0.41 | 0.21 | 0.21 |
| page: total shows the subtotal | 5 | 2 | 0.65 | 0.48 | 0.52 | 0.52 | 0.21 | 0.21 | 0.19 | 0.19 |
| page: total plus shipping again | 5 | 1 | 0.85 | 0.68 | 0.52 | 0.52 | 0.41 | 0.73 | 0.41 | 0.19 |

The e2e tests alone, leave-one-out:

| mutant | e2e selected | e2e fails | alphabetical | longest first | shortest first | kind | test | file | line | oracle |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| price: qty ignored | 4 | 1 | 0.58 | 0.58 | 0.67 | 0.67 | 0.25 | 0.25 | 0.25 | 0.25 |
| format: 1 items | 4 | 1 | 0.33 | 0.33 | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 | 0.33 |
| cart: count counts lines | 5 | 1 | 0.65 | 0.48 | 0.73 | 0.73 | 0.21 | 0.21 | 0.21 | 0.21 |
| page: empty cart message | 5 | 2 | 0.27 | 0.27 | 0.32 | 0.32 | 0.73 | 0.83 | 0.17 | 0.17 |
| page: coupon error not shown | 5 | 1 | 1.00 | 1.00 | 0.15 | 0.15 | 0.73 | 1.00 | 0.15 | 0.15 |
| page html: button label | 5 | 3 | 0.27 | 0.27 | 0.15 | 0.15 | 0.15 | 0.15 | 0.15 | 0.15 |
| price: qty doubled | 4 | 2 | 0.58 | 0.58 | 0.42 | 0.42 | 0.25 | 0.25 | 0.25 | 0.23 |
| price: free shipping from 7000 | 5 | 1 | 0.65 | 0.48 | 0.73 | 0.73 | 0.21 | 0.21 | 0.21 | 0.21 |
| format: space after the sign | 5 | 2 | 0.65 | 0.48 | 0.52 | 0.52 | 0.21 | 0.48 | 0.48 | 0.19 |
| page: empty cart message with a period | 5 | 2 | 0.27 | 0.27 | 0.32 | 0.32 | 0.83 | 0.83 | 0.17 | 0.17 |
| page: coupon error in capitals | 5 | 1 | 1.00 | 1.00 | 0.15 | 0.15 | 1.00 | 1.00 | 0.15 | 0.15 |
| page: count as pieces | 5 | 2 | 0.27 | 0.27 | 0.73 | 0.73 | 0.41 | 0.41 | 0.21 | 0.21 |
| page: count of lines | 5 | 1 | 0.65 | 0.48 | 0.73 | 0.73 | 0.41 | 0.41 | 0.21 | 0.21 |
| page: total shows the subtotal | 5 | 2 | 0.65 | 0.48 | 0.52 | 0.52 | 0.21 | 0.21 | 0.19 | 0.19 |
| page: total plus shipping again | 5 | 1 | 0.85 | 0.68 | 0.52 | 0.52 | 0.41 | 0.73 | 0.41 | 0.19 |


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
| page: empty cart message with a period | 5 | shop-e2e > e2e/cart.spec.ts > shows an empty cart<br>shop-e2e > e2e/cart.spec.ts > removes an item |
| page: coupon error in capitals | 5 | shop-e2e > e2e/coupon.spec.ts > an unknown coupon is refused |
| page: count as pieces | 5 | shop-e2e > e2e/cart.spec.ts > removes an item<br>shop-e2e > e2e/checkout.spec.ts > totals two kinds of item with tax and free shipping |
| page: count of lines | 5 | shop-e2e > e2e/checkout.spec.ts > totals two kinds of item with tax and free shipping |
| page: count, template literal (same) | 5 | - |
| page: total shows the subtotal | 5 | shop-e2e > e2e/checkout.spec.ts > totals two kinds of item with tax and free shipping<br>shop-e2e > e2e/coupon.spec.ts > a coupon lowers the total |
| page: total plus shipping again | 5 | shop-e2e > e2e/coupon.spec.ts > a coupon lowers the total |
| page: total by index (same) | 5 | - |
