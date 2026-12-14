# Test selection and fail-first beyond JS, on fixtures/flaky (2026-12-14)

A full run of flaky-node recorded the map. Per mutant: the selection (with the rules for blocks no coverage measures and for a test file by its blocks, and before them), and the tests it breaks (failed every attempt in each of 2 runs of its suite). Missed: a broken test the selection leaves out.

| mutant | selected | before the rules | breaks | missed | missed before |
|---|---:|---:|---|---|---|
| node: reserve takes one more | 3/12 | 3/12 | tests/cart.test.mjs > reserves stock<br>tests/cart.test.mjs > reserves the last items under load | - | - |
| node: total ignores qty | 7/12 | 7/12 | tests/cart.test.mjs > totals the cart<br>tests/price.test.mjs > prices 2 items<br>tests/price.test.mjs > prices 3 items<br>tests/price.test.mjs > prices 5 items<br>tests/price.test.mjs > prices 8 items | - | - |

## Fail-first, offline (2 mutants whose selection runs a passing test beside a failing one)

The time until the first failing test ends, as a share of the selected tests' time, on one worker, the history learned from the other mutants (leave-one-out). Lower is sooner.

| policy | mean | node: reserve takes one more | node: total ignores qty |
|---|---:|---:|---:|
| longest first | 0.839 | 0.92 | 0.76 |
| shortest first | 0.065 | 0.08 | 0.05 |
| kind | 0.065 | 0.08 | 0.05 |
| test | 0.065 | 0.08 | 0.05 |
| file | 0.065 | 0.08 | 0.05 |
| line | 0.065 | 0.08 | 0.05 |
| oracle | 0.065 | 0.08 | 0.05 |

## Why each was selected

- node: reserve takes one more: tests/cart.test.mjs: reserves stock: fixtures/flaky/node/src/cart.mjs:7; tests/cart.test.mjs: reserves the last items under load: fixtures/flaky/node/src/cart.mjs:7; tests/debounce.test.mjs: debounces the search input: failed last time
- node: total ignores qty: tests/cart.test.mjs: totals the cart: fixtures/flaky/node/src/cart.mjs:2; tests/debounce.test.mjs: debounces the search input: failed last time; tests/price.test.mjs: prices 1 items: fixtures/flaky/node/src/cart.mjs:2; tests/price.test.mjs: prices 2 items: fixtures/flaky/node/src/cart.mjs:2; tests/price.test.mjs: prices 3 items: fixtures/flaky/node/src/cart.mjs:2; tests/price.test.mjs: prices 5 items: fixtures/flaky/node/src/cart.mjs:2; tests/price.test.mjs: prices 8 items: fixtures/flaky/node/src/cart.mjs:2
