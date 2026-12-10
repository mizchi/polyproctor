# Fail-first against mutants of fixtures/shop (2026-12-10)

45 mutants (24 of them more edits of the lines other mutants change, or of two more lines of the page), 28 fail a test, 21 of those select a test that passes beside the failing ones (where the order can matter).

## Offline: the selected tests on one worker

The time until the first failing test ends, as a share of all the selected tests' recorded time, mean over the contested mutants. Leave-one-out: the history from every other mutant. Stream: each mutant once in a random order, the history from the ones before it (mean over 200 orders).

All the selected tests: 21 mutants. The e2e tests alone (their runner beside the unit tests'): 15 mutants where an e2e test fails and another selected e2e test passes.

| order | all, leave-one-out | all, stream | e2e alone, leave-one-out | e2e alone, stream |
|---|---:|---:|---:|---:|
| alphabetical | 0.248 | 0.248 | 0.573 | 0.573 |
| longest first | 0.647 | 0.647 | 0.506 | 0.506 |
| shortest first | 0.184 | 0.184 | 0.530 | 0.530 |
| kind | 0.184 | 0.184 | 0.530 | 0.530 |
| test | 0.260 | 0.226 | 0.522 | 0.504 |
| file | 0.276 | 0.254 | 0.550 | 0.545 |
| line | 0.098 | 0.179 | 0.300 | 0.444 |
| oracle | 0.079 | 0.079 | 0.205 | 0.205 |

All the selected tests, leave-one-out:

| mutant | selected | fails | alphabetical | longest first | shortest first | kind | test | file | line | oracle |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| price: qty ignored | 7 | 3 | 0.00 | 0.58 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: tax rounds up | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: free shipping from above 5000 | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: a line inserted in tax | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| coupon: HALF is 40% | 8 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| format: 1 items | 5 | 2 | 0.00 | 0.31 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| cart: imports swapped | 7 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| cart: count counts lines | 6 | 2 | 0.00 | 0.48 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| address: email kept as typed | 6 | 1 | 0.00 | 1.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| page: empty cart message | 5 | 2 | 0.26 | 0.26 | 0.17 | 0.17 | 0.83 | 0.83 | 0.17 | 0.17 |
| page: coupon error not shown | 5 | 1 | 1.00 | 1.00 | 0.33 | 0.33 | 1.00 | 1.00 | 0.17 | 0.17 |
| page html: button label | 5 | 3 | 0.26 | 0.26 | 0.33 | 0.33 | 0.33 | 0.33 | 0.33 | 0.17 |
| price: qty doubled | 7 | 5 | 0.00 | 0.58 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| price: free shipping from 7000 | 8 | 2 | 0.00 | 0.48 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| format: space after the sign | 6 | 3 | 0.00 | 0.48 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |
| page: empty cart message with a period | 5 | 2 | 0.26 | 0.26 | 0.17 | 0.17 | 0.83 | 0.83 | 0.17 | 0.17 |
| page: coupon error in capitals | 5 | 1 | 1.00 | 1.00 | 0.33 | 0.33 | 1.00 | 1.00 | 0.17 | 0.17 |
| page: count as pieces | 5 | 2 | 0.26 | 0.26 | 0.74 | 0.74 | 0.41 | 0.41 | 0.22 | 0.22 |
| page: count of lines | 5 | 1 | 0.65 | 0.48 | 0.74 | 0.74 | 0.41 | 0.41 | 0.22 | 0.22 |
| page: total shows the subtotal | 5 | 2 | 0.65 | 0.48 | 0.52 | 0.52 | 0.22 | 0.22 | 0.18 | 0.18 |
| page: total plus shipping again | 5 | 1 | 0.83 | 0.67 | 0.52 | 0.52 | 0.41 | 0.74 | 0.41 | 0.18 |

The e2e tests alone, leave-one-out:

| mutant | e2e selected | e2e fails | alphabetical | longest first | shortest first | kind | test | file | line | oracle |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| price: qty ignored | 4 | 1 | 0.58 | 0.58 | 0.69 | 0.69 | 0.27 | 0.27 | 0.27 | 0.27 |
| format: 1 items | 4 | 1 | 0.31 | 0.31 | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 | 0.31 |
| cart: count counts lines | 5 | 1 | 0.65 | 0.48 | 0.74 | 0.74 | 0.22 | 0.22 | 0.22 | 0.22 |
| page: empty cart message | 5 | 2 | 0.26 | 0.26 | 0.17 | 0.17 | 0.83 | 0.83 | 0.17 | 0.17 |
| page: coupon error not shown | 5 | 1 | 1.00 | 1.00 | 0.33 | 0.33 | 1.00 | 1.00 | 0.17 | 0.17 |
| page html: button label | 5 | 3 | 0.26 | 0.26 | 0.33 | 0.33 | 0.33 | 0.33 | 0.33 | 0.17 |
| price: qty doubled | 4 | 2 | 0.58 | 0.58 | 0.42 | 0.42 | 0.27 | 0.27 | 0.27 | 0.22 |
| price: free shipping from 7000 | 5 | 1 | 0.65 | 0.48 | 0.74 | 0.74 | 0.41 | 0.22 | 0.22 | 0.22 |
| format: space after the sign | 5 | 2 | 0.65 | 0.48 | 0.52 | 0.52 | 0.22 | 0.48 | 0.48 | 0.18 |
| page: empty cart message with a period | 5 | 2 | 0.26 | 0.26 | 0.17 | 0.17 | 0.83 | 0.83 | 0.17 | 0.17 |
| page: coupon error in capitals | 5 | 1 | 1.00 | 1.00 | 0.33 | 0.33 | 1.00 | 1.00 | 0.17 | 0.17 |
| page: count as pieces | 5 | 2 | 0.26 | 0.26 | 0.74 | 0.74 | 0.41 | 0.41 | 0.22 | 0.22 |
| page: count of lines | 5 | 1 | 0.65 | 0.48 | 0.74 | 0.74 | 0.41 | 0.41 | 0.22 | 0.22 |
| page: total shows the subtotal | 5 | 2 | 0.65 | 0.48 | 0.52 | 0.52 | 0.22 | 0.22 | 0.18 | 0.18 |
| page: total plus shipping again | 5 | 1 | 0.83 | 0.67 | 0.52 | 0.52 | 0.41 | 0.74 | 0.41 | 0.18 |

## Real runs: --affected, optimized, makespan vs fail-first

Median of 2 runs each. First failure: when the run first knew a test failed. Expected verdict: the fail-first plan's E[V].

| mutant | first failure (makespan) | first failure (fail-first) | end (makespan) | end (fail-first) | expected verdict | fail-first batches |
|---|---:|---:|---:|---:|---:|---|
| price: qty ignored | 0.28s | 0.30s | 6.75s | 6.81s | 1.72s | node-test: unit/price.test.mjs (0.52) unit/cart.test.mjs (0.32) unit/smoke.test.mjs (0.31)<br>shop-e2e: e2e/checkout.spec.ts (0.40) e2e/coupon.spec.ts (0.33) e2e/cart.spec.ts (0.02) |
| price: tax rounds up | 0.30s | 0.28s | 1.89s | 1.94s | 1.96s | node-test: unit/price.test.mjs (0.39) unit/cart.test.mjs (0.08) unit/smoke.test.mjs (0.04)<br>shop-e2e: e2e/checkout.spec.ts (0.14) e2e/coupon.spec.ts (0.07) e2e/cart.spec.ts (0.03) |
| price: free shipping from above 5000 | 0.27s | 0.27s | 1.97s | 1.93s | 1.87s | node-test: unit/price.test.mjs (0.52) unit/cart.test.mjs (0.09) unit/smoke.test.mjs (0.05)<br>shop-e2e: e2e/checkout.spec.ts (0.42) e2e/coupon.spec.ts (0.08) e2e/cart.spec.ts (0.03) |
| price: negative rate accepted | 0.08s | 0.08s | 0.10s | 0.10s | 1.55s | node-test: unit/price.test.mjs (0.68) |
| price: a line inserted in tax | 0.27s | 0.28s | 2.00s | 1.98s | 1.73s | node-test: unit/price.test.mjs (0.68) unit/cart.test.mjs (0.18) unit/smoke.test.mjs (0.11)<br>shop-e2e: e2e/checkout.spec.ts (0.32) e2e/coupon.spec.ts (0.15) e2e/cart.spec.ts (0.06) |
| coupon: unknown message | 6.32s | 6.29s | 6.40s | 6.38s | 2.05s | shop-e2e: e2e/coupon.spec.ts (0.03) |
| coupon: HALF is 40% | 0.29s | 0.27s | 2.03s | 2.13s | 2.11s | node-test: unit/coupon.test.mjs (0.18) unit/cart.test.mjs (0.07) unit/smoke.test.mjs (0.04)<br>shop-e2e: e2e/coupon.spec.ts (0.20) e2e/checkout.spec.ts (0.12) e2e/cart.spec.ts (0.10) |
| coupon: fixed may go negative | 0.08s | 0.08s | 0.10s | 0.11s | 1.55s | node-test: unit/coupon.test.mjs (0.28) |
| format: no minus sign | 0.08s | 0.08s | 0.10s | 0.10s | 1.55s | node-test: unit/format.test.mjs (0.48) |
| format: 1 items | 0.26s | 0.26s | 6.56s | 6.60s | 2.09s | node-test: unit/format.test.mjs (0.29)<br>shop-e2e: e2e/coupon.spec.ts (0.21) e2e/checkout.spec.ts (0.20) e2e/cart.spec.ts (0.04) |
| cart: imports swapped | 0.26s | 0.25s | 2.05s | 1.97s | 1.95s | node-test: unit/cart.test.mjs (0.42) unit/smoke.test.mjs (0.10)<br>shop-e2e: e2e/checkout.spec.ts (0.38) e2e/coupon.spec.ts (0.15) e2e/cart.spec.ts (0.13) |
| cart: add replaces the quantity | 0.27s | 0.29s | 6.48s | 6.48s | 2.10s | node-test: unit/cart.test.mjs (0.28)<br>shop-e2e: e2e/checkout.spec.ts (0.16) |
| cart: setQty on a missing sku is ignored | 0.08s | 0.08s | 0.10s | 0.10s | 1.55s | node-test: unit/cart.test.mjs (0.42) |
| cart: count counts lines | 0.25s | 0.25s | 6.86s | 6.78s | 2.10s | node-test: unit/cart.test.mjs (0.28)<br>shop-e2e: e2e/checkout.spec.ts (0.16) e2e/cart.spec.ts (0.11) e2e/coupon.spec.ts (0.10) |
| address: email kept as typed | 0.27s | 0.26s | 2.02s | 2.02s | 2.28s | node-test: unit/address.test.mjs (0.05)<br>shop-e2e: e2e/cart.spec.ts (0.22) e2e/checkout.spec.ts (0.22) e2e/coupon.spec.ts (0.22) |
| page: empty cart message | 6.44s | 6.43s | 6.65s | 6.61s | 2.32s | shop-e2e: e2e/cart.spec.ts (0.55) e2e/coupon.spec.ts (0.21) e2e/checkout.spec.ts (0.17) |
| page: coupon error not shown | 6.82s | 6.79s | 6.90s | 6.86s | 2.32s | shop-e2e: e2e/coupon.spec.ts (0.41) e2e/cart.spec.ts (0.18) e2e/checkout.spec.ts (0.17) |
| page: imports a missing module | 6.38s | 6.37s | 12.21s | 12.18s | 2.32s | shop-e2e: e2e/coupon.spec.ts (0.32) e2e/checkout.spec.ts (0.28) e2e/cart.spec.ts (0.27) |
| page html: button label | 31.34s | 31.25s | 31.97s | 31.96s | 2.32s | shop-e2e: e2e/cart.spec.ts (0.05) e2e/checkout.spec.ts (0.05) e2e/coupon.spec.ts (0.05) |
| price: qty doubled | 0.27s | 0.29s | 6.95s | 7.02s | 1.83s | node-test: unit/price.test.mjs (0.49) unit/cart.test.mjs (0.28) unit/smoke.test.mjs (0.01)<br>shop-e2e: e2e/checkout.spec.ts (0.35) e2e/coupon.spec.ts (0.04) e2e/cart.spec.ts (0.02) |
| price: free shipping from 7000 | 0.29s | 0.28s | 6.82s | 6.83s | 1.90s | node-test: unit/price.test.mjs (0.47) unit/cart.test.mjs (0.10) unit/smoke.test.mjs (0.06)<br>shop-e2e: e2e/checkout.spec.ts (0.11) e2e/coupon.spec.ts (0.08) e2e/cart.spec.ts (0.03) |
| format: space after the sign | 0.28s | 0.31s | 7.00s | 7.03s | 1.98s | node-test: unit/format.test.mjs (0.44)<br>shop-e2e: e2e/cart.spec.ts (0.19) e2e/coupon.spec.ts (0.08) e2e/checkout.spec.ts (0.07) |
| page: empty cart message with a period | 6.51s | 6.55s | 6.73s | 6.72s | 2.32s | shop-e2e: e2e/cart.spec.ts (0.50) e2e/coupon.spec.ts (0.21) e2e/checkout.spec.ts (0.17) |
| page: coupon error in capitals | 7.04s | 6.97s | 7.11s | 7.05s | 2.32s | shop-e2e: e2e/coupon.spec.ts (0.38) e2e/cart.spec.ts (0.19) e2e/checkout.spec.ts (0.17) |
| page: count as pieces | 6.58s | 6.60s | 6.76s | 6.78s | 2.32s | shop-e2e: e2e/checkout.spec.ts (0.36) e2e/coupon.spec.ts (0.21) e2e/cart.spec.ts (0.15) |
| page: count of lines | 6.68s | 6.67s | 6.78s | 6.76s | 2.32s | shop-e2e: e2e/cart.spec.ts (0.41) e2e/checkout.spec.ts (0.36) e2e/coupon.spec.ts (0.22) |
| page: total shows the subtotal | 6.73s | 6.69s | 6.90s | 6.87s | 2.32s | shop-e2e: e2e/coupon.spec.ts (0.38) e2e/cart.spec.ts (0.19) e2e/checkout.spec.ts (0.12) |
| page: total plus shipping again | 6.72s | 6.81s | 6.81s | 6.89s | 2.32s | shop-e2e: e2e/checkout.spec.ts (0.41) e2e/coupon.spec.ts (0.38) e2e/cart.spec.ts (0.19) |

Sum over the mutants of the medians: first failure 101.43s (makespan) vs 101.31s (fail-first); end 165.02s vs 165.02s.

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
