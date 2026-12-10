# Fail-first against mutants of fixtures/shop (2026-12-10-cores1)

45 mutants (24 of them more edits of the lines other mutants change, or of two more lines of the page), 28 fail a test, 21 of those select a test that passes beside the failing ones (where the order can matter).

## Offline: the selected tests on one worker

The time until the first failing test ends, as a share of all the selected tests' recorded time, mean over the contested mutants. Leave-one-out: the history from every other mutant. Stream: each mutant once in a random order, the history from the ones before it (mean over 200 orders).

All the selected tests: 21 mutants. The e2e tests alone (their runner beside the unit tests'): 15 mutants where an e2e test fails and another selected e2e test passes.

| order | all, leave-one-out | all, stream | e2e alone, leave-one-out | e2e alone, stream |
|---|---:|---:|---:|---:|
| alphabetical | 0.246 | 0.246 | 0.565 | 0.565 |
| longest first | 0.641 | 0.641 | 0.498 | 0.498 |
| shortest first | 0.178 | 0.178 | 0.523 | 0.523 |
| kind | 0.178 | 0.178 | 0.523 | 0.523 |
| test | 0.233 | 0.213 | 0.468 | 0.478 |
| file | 0.280 | 0.241 | 0.551 | 0.518 |
| line | 0.089 | 0.170 | 0.284 | 0.422 |
| oracle | 0.079 | 0.079 | 0.205 | 0.205 |

All the selected tests, leave-one-out:

| mutant | selected | fails | alphabetical | longest first | shortest first | kind | test | file | line | oracle |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| price: qty ignored | 7 | 3 | 0.00 | 0.56 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: tax rounds up | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: free shipping from above 5000 | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: a line inserted in tax | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| coupon: HALF is 40% | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| format: 1 items | 5 | 2 | 0.00 | 0.31 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| cart: imports swapped | 7 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| cart: count counts lines | 6 | 2 | 0.00 | 0.47 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| address: email kept as typed | 6 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| page: empty cart message | 5 | 2 | 0.26 | 0.26 | 0.33 | 0.33 | 0.83 | 0.83 | 0.17 | 0.17 |
| page: coupon error not shown | 5 | 1 | 1.00 | 1.00 | 0.16 | 0.16 | 1.00 | 1.00 | 0.16 | 0.16 |
| page html: button label | 5 | 3 | 0.26 | 0.26 | 0.16 | 0.16 | 0.16 | 0.16 | 0.16 | 0.16 |
| price: qty doubled | 7 | 5 | 0.00 | 0.56 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: free shipping from 7000 | 8 | 2 | 0.00 | 0.47 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| format: space after the sign | 6 | 3 | 0.00 | 0.47 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| page: empty cart message with a period | 5 | 2 | 0.26 | 0.26 | 0.33 | 0.33 | 0.83 | 0.83 | 0.17 | 0.17 |
| page: coupon error in capitals | 5 | 1 | 1.00 | 1.00 | 0.16 | 0.16 | 1.00 | 1.00 | 0.16 | 0.16 |
| page: count as pieces | 5 | 2 | 0.26 | 0.26 | 0.74 | 0.74 | 0.21 | 0.41 | 0.21 | 0.21 |
| page: count of lines | 5 | 1 | 0.64 | 0.47 | 0.74 | 0.74 | 0.21 | 0.41 | 0.21 | 0.21 |
| page: total shows the subtotal | 5 | 2 | 0.64 | 0.47 | 0.53 | 0.53 | 0.21 | 0.21 | 0.20 | 0.20 |
| page: total plus shipping again | 5 | 1 | 0.84 | 0.67 | 0.53 | 0.53 | 0.41 | 1.00 | 0.41 | 0.20 |

The e2e tests alone, leave-one-out:

| mutant | e2e selected | e2e fails | alphabetical | longest first | shortest first | kind | test | file | line | oracle |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| price: qty ignored | 4 | 1 | 0.56 | 0.56 | 0.69 | 0.69 | 0.25 | 0.25 | 0.25 | 0.25 |
| format: 1 items | 4 | 1 | 0.31 | 0.31 | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 | 0.31 |
| cart: count counts lines | 5 | 1 | 0.64 | 0.47 | 0.74 | 0.74 | 0.21 | 0.21 | 0.21 | 0.21 |
| page: empty cart message | 5 | 2 | 0.26 | 0.26 | 0.33 | 0.33 | 0.83 | 0.83 | 0.17 | 0.17 |
| page: coupon error not shown | 5 | 1 | 1.00 | 1.00 | 0.16 | 0.16 | 1.00 | 1.00 | 0.16 | 0.16 |
| page html: button label | 5 | 3 | 0.26 | 0.26 | 0.16 | 0.16 | 0.16 | 0.16 | 0.16 | 0.16 |
| price: qty doubled | 4 | 2 | 0.56 | 0.56 | 0.44 | 0.44 | 0.25 | 0.25 | 0.25 | 0.24 |
| price: free shipping from 7000 | 5 | 1 | 0.64 | 0.47 | 0.74 | 0.74 | 0.21 | 0.21 | 0.21 | 0.21 |
| format: space after the sign | 5 | 2 | 0.64 | 0.47 | 0.53 | 0.53 | 0.21 | 0.47 | 0.47 | 0.20 |
| page: empty cart message with a period | 5 | 2 | 0.26 | 0.26 | 0.33 | 0.33 | 0.83 | 0.83 | 0.17 | 0.17 |
| page: coupon error in capitals | 5 | 1 | 1.00 | 1.00 | 0.16 | 0.16 | 1.00 | 1.00 | 0.16 | 0.16 |
| page: count as pieces | 5 | 2 | 0.26 | 0.26 | 0.74 | 0.74 | 0.21 | 0.41 | 0.21 | 0.21 |
| page: count of lines | 5 | 1 | 0.64 | 0.47 | 0.74 | 0.74 | 0.21 | 0.41 | 0.21 | 0.21 |
| page: total shows the subtotal | 5 | 2 | 0.64 | 0.47 | 0.53 | 0.53 | 0.21 | 0.21 | 0.20 | 0.20 |
| page: total plus shipping again | 5 | 1 | 0.84 | 0.67 | 0.53 | 0.53 | 0.41 | 1.00 | 0.41 | 0.20 |

## Real runs: --affected, optimized, makespan vs fail-first, planned for 1 core(s)

Median of 2 runs each. First failure: when the run first knew a test failed. Expected verdict: the fail-first plan's E[V].

| mutant | first failure (makespan) | first failure (fail-first) | end (makespan) | end (fail-first) | expected verdict | fail-first batches |
|---|---:|---:|---:|---:|---:|---|
| price: qty ignored | 0.26s | 0.27s | 7.65s | 7.68s | 2.43s | node-test: unit/price.test.mjs (0.52) unit/cart.test.mjs (0.32) unit/smoke.test.mjs (0.31)<br>shop-e2e: e2e/checkout.spec.ts (0.40) e2e/coupon.spec.ts (0.33) e2e/cart.spec.ts (0.02) |
| price: tax rounds up | 0.27s | 0.25s | 2.13s | 2.04s | 3.48s | node-test: unit/price.test.mjs (0.39) unit/cart.test.mjs (0.08) unit/smoke.test.mjs (0.04)<br>shop-e2e: e2e/checkout.spec.ts (0.14) e2e/coupon.spec.ts (0.07) e2e/cart.spec.ts (0.03) |
| price: free shipping from above 5000 | 0.25s | 0.24s | 2.08s | 2.13s | 2.91s | node-test: unit/price.test.mjs (0.52) unit/cart.test.mjs (0.09) unit/smoke.test.mjs (0.05)<br>shop-e2e: e2e/checkout.spec.ts (0.42) e2e/coupon.spec.ts (0.08) e2e/cart.spec.ts (0.03) |
| price: a line inserted in tax | 0.25s | 0.24s | 2.09s | 2.11s | 2.39s | node-test: unit/price.test.mjs (0.68) unit/cart.test.mjs (0.18) unit/smoke.test.mjs (0.11)<br>shop-e2e: e2e/checkout.spec.ts (0.32) e2e/coupon.spec.ts (0.15) e2e/cart.spec.ts (0.06) |
| coupon: HALF is 40% | 0.26s | 0.25s | 2.11s | 2.17s | 4.08s | node-test: unit/coupon.test.mjs (0.18) unit/cart.test.mjs (0.07) unit/smoke.test.mjs (0.04)<br>shop-e2e: e2e/coupon.spec.ts (0.20) e2e/checkout.spec.ts (0.12) e2e/cart.spec.ts (0.10) |
| format: 1 items | 0.25s | 0.22s | 7.51s | 7.35s | 3.07s | node-test: unit/format.test.mjs (0.29)<br>shop-e2e: e2e/coupon.spec.ts (0.21) e2e/checkout.spec.ts (0.20) e2e/cart.spec.ts (0.04) |
| cart: imports swapped | 0.25s | 0.28s | 2.23s | 2.33s | 2.97s | node-test: unit/cart.test.mjs (0.42) unit/smoke.test.mjs (0.10)<br>shop-e2e: e2e/checkout.spec.ts (0.38) e2e/coupon.spec.ts (0.15) e2e/cart.spec.ts (0.13) |
| cart: count counts lines | 0.25s | 0.25s | 7.52s | 7.56s | 3.24s | node-test: unit/cart.test.mjs (0.28)<br>shop-e2e: e2e/checkout.spec.ts (0.16) e2e/cart.spec.ts (0.11) e2e/coupon.spec.ts (0.10) |
| address: email kept as typed | 0.25s | 0.25s | 2.20s | 2.18s | 3.62s | node-test: unit/address.test.mjs (0.05)<br>shop-e2e: e2e/cart.spec.ts (0.22) e2e/checkout.spec.ts (0.22) e2e/coupon.spec.ts (0.22) |
| page: empty cart message | 6.19s | 6.16s | 12.85s | 12.84s | 2.74s | shop-e2e: e2e/cart.spec.ts (0.55) e2e/coupon.spec.ts (0.21) e2e/checkout.spec.ts (0.17) |
| page: coupon error not shown | 7.11s | 7.16s | 7.20s | 7.23s | 2.88s | shop-e2e: e2e/coupon.spec.ts (0.41) e2e/cart.spec.ts (0.18) e2e/checkout.spec.ts (0.17) |
| page html: button label | 31.24s | 31.25s | 92.27s | 92.32s | 3.29s | shop-e2e: e2e/cart.spec.ts (0.05) e2e/checkout.spec.ts (0.05) e2e/coupon.spec.ts (0.05) |
| price: qty doubled | 0.26s | 0.27s | 12.95s | 12.93s | 2.78s | node-test: unit/price.test.mjs (0.49) unit/cart.test.mjs (0.28) unit/smoke.test.mjs (0.01)<br>shop-e2e: e2e/checkout.spec.ts (0.35) e2e/coupon.spec.ts (0.04) e2e/cart.spec.ts (0.02) |
| price: free shipping from 7000 | 0.26s | 0.26s | 7.63s | 7.65s | 3.18s | node-test: unit/price.test.mjs (0.47) unit/cart.test.mjs (0.10) unit/smoke.test.mjs (0.06)<br>shop-e2e: e2e/checkout.spec.ts (0.11) e2e/coupon.spec.ts (0.08) e2e/cart.spec.ts (0.03) |
| format: space after the sign | 0.26s | 0.23s | 12.73s | 12.64s | 2.85s | node-test: unit/format.test.mjs (0.44)<br>shop-e2e: e2e/cart.spec.ts (0.19) e2e/coupon.spec.ts (0.08) e2e/checkout.spec.ts (0.07) |
| page: empty cart message with a period | 6.11s | 6.11s | 12.60s | 12.61s | 2.78s | shop-e2e: e2e/cart.spec.ts (0.50) e2e/coupon.spec.ts (0.21) e2e/checkout.spec.ts (0.17) |
| page: coupon error in capitals | 7.07s | 7.09s | 7.16s | 7.18s | 2.90s | shop-e2e: e2e/coupon.spec.ts (0.38) e2e/cart.spec.ts (0.19) e2e/checkout.spec.ts (0.17) |
| page: count as pieces | 6.47s | 6.44s | 12.95s | 12.96s | 2.91s | shop-e2e: e2e/checkout.spec.ts (0.36) e2e/coupon.spec.ts (0.21) e2e/cart.spec.ts (0.15) |
| page: count of lines | 6.72s | 6.66s | 7.58s | 7.44s | 2.83s | shop-e2e: e2e/cart.spec.ts (0.41) e2e/checkout.spec.ts (0.36) e2e/coupon.spec.ts (0.22) |
| page: total shows the subtotal | 6.82s | 6.83s | 13.04s | 13.13s | 2.91s | shop-e2e: e2e/coupon.spec.ts (0.38) e2e/cart.spec.ts (0.19) e2e/checkout.spec.ts (0.12) |
| page: total plus shipping again | 6.97s | 6.96s | 7.62s | 7.60s | 2.81s | shop-e2e: e2e/checkout.spec.ts (0.41) e2e/coupon.spec.ts (0.38) e2e/cart.spec.ts (0.19) |

Sum over the mutants of the medians: first failure 87.78s (makespan) vs 87.69s (fail-first); end 242.09s vs 242.08s.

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
