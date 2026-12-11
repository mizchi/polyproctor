# Test selection and fail-first beyond JS, on fixtures/flaky (2026-12-11)

A full run of flaky-py, flaky-rust, flaky-moonbit, flaky-ocaml, flaky-go, flaky-web, flaky-node recorded the map. Per mutant: the selection (with the rule for blocks no coverage measures, and before it), and the tests it breaks (failed every attempt in each of 2 runs of its suite). Missed: a broken test the selection leaves out.

| mutant | selected | before the rule | breaks | missed | missed before |
|---|---:|---:|---|---|---|
| py: a price | 6/6 | 6/6 | tests/test_shop.py > test_totals_items | - | - |
| py: lookup of an unknown sku | 3/6 | 3/6 | tests/test_shop.py > TestEmpty > test_unknown_item | - | - |
| py: the catalog reversed | 1/6 | 1/6 | tests/test_net.py > test_fetches_the_catalog | - | - |
| py: a comment | 0/6 | 0/6 | - | - | - |
| rust: RESTOCK (a const) | 3/5 | 2/5 | src/lib.rs > tests > restock_adds<br>tests/stock.rs > restock_twice | - | tests/stock.rs > restock_twice |
| rust: restock | 3/5 | 3/5 | src/lib.rs > tests > restock_adds<br>tests/stock.rs > restock_twice | - | - |
| rust: a take loses b | 4/5 | 4/5 | tests/stock.rs > stock_survives_concurrent_updates | - | - |
| rust: a comment | 2/5 | 2/5 | - | - | - |
| moonbit: RESTOCK (a const) | 1/3 | 0/3 | src/stock_test.mbt > restock adds | - | src/stock_test.mbt > restock adds |
| moonbit: restock | 1/3 | 1/3 | src/stock_test.mbt > restock adds | - | - |
| moonbit: a take loses b | 2/3 | 2/3 | src/stock_test.mbt > survives concurrent updates | - | - |
| ocaml: restock_by (a value) | 1/3 | 0/3 | test/test_stock.ml > restock adds | - | test/test_stock.ml > restock adds |
| ocaml: restock | 1/3 | 1/3 | test/test_stock.ml > restock adds | - | - |
| ocaml: a take loses b | 2/3 | 2/3 | - | - | - |
| ocaml: a comment | 0/3 | 0/3 | - | - | - |
| go: RestockBy (a const) | 1/3 | 0/3 | stock_test.go > TestRestockAdds | - | stock_test.go > TestRestockAdds |
| go: Restock | 1/3 | 1/3 | stock_test.go > TestRestockAdds | - | - |
| go: a take loses b | 2/3 | 2/3 | stock_test.go > TestSurvivesConcurrentUpdates | - | - |
| go: a comment | 0/3 | 0/3 | - | - | - |
| web: the menu stays hidden | 1/4 | 1/4 | e2e/menu.spec.ts > opens the menu | - | - |
| web: the button label | 2/4 | 2/4 | - | - | - |
| node: reserve takes one more | 1/3 | 1/3 | tests/cart.test.mjs | - | - |
| node: total ignores qty | 2/3 | 2/3 | tests/cart.test.mjs<br>tests/price.test.mjs | - | - |

## Fail-first, offline (7 mutants whose selection runs a passing test beside a failing one)

The time until the first failing test ends, as a share of the selected tests' time, on one worker, the history learned from the other mutants (leave-one-out). Lower is sooner.

| policy | mean | py: a price | py: lookup of an unknown sku | rust: RESTOCK (a const) | rust: restock | rust: a take loses b | moonbit: a take loses b | go: a take loses b |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| longest first | 0.929 | 0.50 | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| shortest first | 0.678 | 0.71 | 0.21 | 1.00 | 1.00 | 1.00 | 0.49 | 0.32 |
| kind | 0.678 | 0.71 | 0.21 | 1.00 | 1.00 | 1.00 | 0.49 | 0.32 |
| test | 0.726 | 0.71 | 0.55 | 1.00 | 1.00 | 1.00 | 0.49 | 0.32 |
| file | 0.726 | 0.71 | 0.55 | 1.00 | 1.00 | 1.00 | 0.49 | 0.32 |
| line | 0.726 | 0.71 | 0.55 | 1.00 | 1.00 | 1.00 | 0.49 | 0.32 |
| oracle | 0.607 | 0.22 | 0.21 | 1.00 | 1.00 | 1.00 | 0.49 | 0.32 |

## Why each was selected

- py: a price: tests/test_net.py: test_fetches_the_catalog: fixtures/flaky/py/shop.py:6; tests/test_net.py: test_catalog_is_sorted: fixtures/flaky/py/shop.py:6; tests/test_shop.py: test_looks_up_a_price: fixtures/flaky/py/shop.py:6; tests/test_shop.py: test_totals_items: fixtures/flaky/py/shop.py:6; tests/test_shop.py: TestEmpty > test_total_of_nothing: fixtures/flaky/py/shop.py:6; tests/test_shop.py: TestEmpty > test_unknown_item: fixtures/flaky/py/shop.py:6
- py: lookup of an unknown sku: tests/test_shop.py: test_looks_up_a_price: fixtures/flaky/py/shop.py:10; tests/test_shop.py: test_totals_items: fixtures/flaky/py/shop.py:10; tests/test_shop.py: TestEmpty > test_unknown_item: fixtures/flaky/py/shop.py:10
- py: the catalog reversed: tests/test_net.py: test_fetches_the_catalog: fixtures/flaky/py/shop.py:21
- py: a comment: nothing
- rust: RESTOCK (a const): src/lib.rs: test file changed; tests/stock.rs: restock_twice: fixtures/flaky/rust/src/lib.rs:7
- rust: restock: src/lib.rs: test file changed; tests/stock.rs: restock_twice: fixtures/flaky/rust/src/lib.rs:10
- rust: a take loses b: src/lib.rs: test file changed; tests/stock.rs: stock_survives_concurrent_updates: fixtures/flaky/rust/src/lib.rs:26; tests/stock.rs: takes_nothing: fixtures/flaky/rust/src/lib.rs:26
- rust: a comment: src/lib.rs: test file changed
- moonbit: RESTOCK (a const): src/stock_test.mbt: restock adds: fixtures/flaky/moonbit/src/stock.mbt:5
- moonbit: restock: src/stock_test.mbt: restock adds: fixtures/flaky/moonbit/src/stock.mbt:9
- moonbit: a take loses b: src/stock_test.mbt: survives concurrent updates: fixtures/flaky/moonbit/src/stock.mbt:24; src/stock_test.mbt: takes nothing: fixtures/flaky/moonbit/src/stock.mbt:24
- ocaml: restock_by (a value): test/test_stock.ml: restock adds: fixtures/flaky/ocaml/lib/stock.ml:4
- ocaml: restock: test/test_stock.ml: restock adds: fixtures/flaky/ocaml/lib/stock.ml:6
- ocaml: a take loses b: test/test_stock.ml: survives concurrent updates: fixtures/flaky/ocaml/lib/stock.ml:14; test/test_stock.ml: takes nothing: fixtures/flaky/ocaml/lib/stock.ml:14
- ocaml: a comment: nothing
- go: RestockBy (a const): stock_test.go: TestRestockAdds: fixtures/flaky/go/stock.go:8
- go: Restock: stock_test.go: TestRestockAdds: fixtures/flaky/go/stock.go:12
- go: a take loses b: stock_test.go: TestSurvivesConcurrentUpdates: fixtures/flaky/go/stock.go:25; stock_test.go: TestTakesNothing: fixtures/flaky/go/stock.go:25
- go: a comment: nothing
- web: the menu stays hidden: e2e/menu.spec.ts: opens the menu: fixtures/flaky/web/menu.mjs:11
- web: the button label: e2e/menu.spec.ts: opens the menu: fixtures/flaky/web/menu.mjs:5; e2e/title.spec.ts: waits for the menu button: fixtures/flaky/web/menu.mjs:5
- node: reserve takes one more: tests/cart.test.mjs: fixtures/flaky/node/src/cart.mjs:7
- node: total ignores qty: tests/cart.test.mjs: fixtures/flaky/node/src/cart.mjs:2; tests/price.test.mjs: fixtures/flaky/node/src/cart.mjs:2
