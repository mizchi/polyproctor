# Test selection and fail-first beyond JS, on fixtures/flaky (2026-12-11)

A full run of flaky-py, flaky-rust, flaky-moonbit, flaky-ocaml, flaky-go, flaky-web, flaky-node recorded the map. Per mutant: the selection (with the rules for blocks no coverage measures and for a test file by its blocks, and before them), and the tests it breaks (failed every attempt in each of 2 runs of its suite). Missed: a broken test the selection leaves out.

| mutant | selected | before the rules | breaks | missed | missed before |
|---|---:|---:|---|---|---|
| py: a price | 6/6 | 6/6 | tests/test_shop.py > test_totals_items | - | - |
| py: lookup of an unknown sku | 3/6 | 3/6 | tests/test_shop.py > TestEmpty > test_unknown_item | - | - |
| py: the catalog reversed | 1/6 | 1/6 | tests/test_net.py > test_fetches_the_catalog | - | - |
| py: a comment | 0/6 | 0/6 | - | - | - |
| rust: RESTOCK (a const) | 2/5 | 2/5 | tests/stock.rs > restock_twice<br>src/lib.rs > tests > restock_adds | - | tests/stock.rs > restock_twice |
| rust: restock | 2/5 | 3/5 | src/lib.rs > tests > restock_adds<br>tests/stock.rs > restock_twice | - | - |
| rust: a take loses b | 2/5 | 4/5 | tests/stock.rs > stock_survives_concurrent_updates | - | - |
| rust: a comment | 0/5 | 2/5 | - | - | - |
| moonbit: RESTOCK (a const) | 1/3 | 0/3 | src/stock_test.mbt > restock adds | - | src/stock_test.mbt > restock adds |
| moonbit: restock | 1/3 | 1/3 | src/stock_test.mbt > restock adds | - | - |
| moonbit: a take loses b | 2/3 | 2/3 | src/stock_test.mbt > survives concurrent updates | - | - |
| ocaml: restock_by (a value) | 2/3 | 1/3 | test/test_stock.ml > restock adds | - | test/test_stock.ml > restock adds |
| ocaml: restock | 2/3 | 2/3 | test/test_stock.ml > restock adds | - | - |
| ocaml: a take loses b | 2/3 | 2/3 | - | - | - |
| ocaml: a comment | 1/3 | 1/3 | - | - | - |
| go: RestockBy (a const) | 1/3 | 0/3 | stock_test.go > TestRestockAdds | - | stock_test.go > TestRestockAdds |
| go: Restock | 1/3 | 1/3 | stock_test.go > TestRestockAdds | - | - |
| go: a take loses b | 2/3 | 2/3 | stock_test.go > TestSurvivesConcurrentUpdates | - | - |
| go: a comment | 0/3 | 0/3 | - | - | - |
| web: the menu stays hidden | 1/4 | 1/4 | e2e/menu.spec.ts > opens the menu | - | - |
| web: the button label | 3/4 | 3/4 | - | - | - |
| node: reserve takes one more | 1/3 | 1/3 | tests/cart.test.mjs | - | - |
| node: total ignores qty | 2/3 | 2/3 | tests/cart.test.mjs<br>tests/price.test.mjs | - | - |
| py test: a total | 1/6 | 4/6 | tests/test_shop.py > test_totals_items | - | - |
| py test: a method of a class | 1/6 | 4/6 | tests/test_shop.py > TestEmpty > test_total_of_nothing | - | - |
| py test: a comment | 0/6 | 4/6 | - | - | - |
| rust test: a unit test | 1/5 | 2/5 | src/lib.rs > tests > restock_adds | - | - |
| rust test: an integration test | 1/5 | 3/5 | tests/stock.rs > takes_nothing | - | - |
| moonbit test: takes nothing | 1/3 | 3/3 | src/stock_test.mbt > takes nothing | - | - |
| ocaml test: takes nothing | 2/3 | 3/3 | test/test_stock.ml > takes nothing | - | - |
| go test: takes nothing | 1/3 | 3/3 | stock_test.go > TestTakesNothing | - | - |
| web test: the title | 2/4 | 3/4 | e2e/title.spec.ts > has a title | - | - |

## Fail-first, offline (9 mutants whose selection runs a passing test beside a failing one)

The time until the first failing test ends, as a share of the selected tests' time, on one worker, the history learned from the other mutants (leave-one-out). Lower is sooner.

| policy | mean | py: a price | py: lookup of an unknown sku | rust: a take loses b | moonbit: a take loses b | ocaml: restock_by (a value) | ocaml: restock | go: a take loses b | ocaml test: takes nothing | web test: the title |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| longest first | 0.899 | 0.63 | 0.75 | 0.70 | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| shortest first | 0.417 | 0.52 | 0.52 | 1.00 | 0.48 | 0.06 | 0.06 | 0.47 | 0.50 | 0.14 |
| kind | 0.417 | 0.52 | 0.52 | 1.00 | 0.48 | 0.06 | 0.06 | 0.47 | 0.50 | 0.14 |
| test | 0.437 | 0.70 | 0.52 | 1.00 | 0.48 | 0.06 | 0.06 | 0.47 | 0.50 | 0.14 |
| file | 0.437 | 0.70 | 0.52 | 1.00 | 0.48 | 0.06 | 0.06 | 0.47 | 0.50 | 0.14 |
| line | 0.437 | 0.70 | 0.52 | 1.00 | 0.48 | 0.06 | 0.06 | 0.47 | 0.50 | 0.14 |
| oracle | 0.316 | 0.16 | 0.27 | 0.70 | 0.48 | 0.06 | 0.06 | 0.47 | 0.50 | 0.14 |

## Why each was selected

- py: a price: tests/test_net.py: test_fetches_the_catalog: fixtures/flaky/py/shop.py:6; tests/test_net.py: test_catalog_is_sorted: fixtures/flaky/py/shop.py:6; tests/test_shop.py: test_looks_up_a_price: fixtures/flaky/py/shop.py:6; tests/test_shop.py: test_totals_items: fixtures/flaky/py/shop.py:6; tests/test_shop.py: TestEmpty > test_total_of_nothing: fixtures/flaky/py/shop.py:6; tests/test_shop.py: TestEmpty > test_unknown_item: fixtures/flaky/py/shop.py:6
- py: lookup of an unknown sku: tests/test_shop.py: test_looks_up_a_price: fixtures/flaky/py/shop.py:10; tests/test_shop.py: test_totals_items: fixtures/flaky/py/shop.py:10; tests/test_shop.py: TestEmpty > test_unknown_item: fixtures/flaky/py/shop.py:10
- py: the catalog reversed: tests/test_net.py: test_fetches_the_catalog: fixtures/flaky/py/shop.py:21
- py: a comment: nothing
- rust: RESTOCK (a const): src/lib.rs: tests > restock_adds: test file changed: fixtures/flaky/rust/src/lib.rs:7; tests/stock.rs: restock_twice: fixtures/flaky/rust/src/lib.rs:7
- rust: restock: src/lib.rs: tests > restock_adds: test file changed: fixtures/flaky/rust/src/lib.rs:10; tests/stock.rs: restock_twice: fixtures/flaky/rust/src/lib.rs:10
- rust: a take loses b: tests/stock.rs: stock_survives_concurrent_updates: fixtures/flaky/rust/src/lib.rs:26; tests/stock.rs: takes_nothing: fixtures/flaky/rust/src/lib.rs:26
- rust: a comment: nothing
- moonbit: RESTOCK (a const): src/stock_test.mbt: restock adds: fixtures/flaky/moonbit/src/stock.mbt:5
- moonbit: restock: src/stock_test.mbt: restock adds: fixtures/flaky/moonbit/src/stock.mbt:9
- moonbit: a take loses b: src/stock_test.mbt: survives concurrent updates: fixtures/flaky/moonbit/src/stock.mbt:24; src/stock_test.mbt: takes nothing: fixtures/flaky/moonbit/src/stock.mbt:24
- ocaml: restock_by (a value): test/test_stock.ml: restock adds: fixtures/flaky/ocaml/lib/stock.ml:4; test/test_stock.ml: survives concurrent updates: failed last time
- ocaml: restock: test/test_stock.ml: restock adds: fixtures/flaky/ocaml/lib/stock.ml:6; test/test_stock.ml: survives concurrent updates: failed last time
- ocaml: a take loses b: test/test_stock.ml: survives concurrent updates: failed last time; test/test_stock.ml: takes nothing: fixtures/flaky/ocaml/lib/stock.ml:14
- ocaml: a comment: test/test_stock.ml: survives concurrent updates: failed last time
- go: RestockBy (a const): stock_test.go: TestRestockAdds: fixtures/flaky/go/stock.go:8
- go: Restock: stock_test.go: TestRestockAdds: fixtures/flaky/go/stock.go:12
- go: a take loses b: stock_test.go: TestSurvivesConcurrentUpdates: fixtures/flaky/go/stock.go:25; stock_test.go: TestTakesNothing: fixtures/flaky/go/stock.go:25
- go: a comment: nothing
- web: the menu stays hidden: e2e/menu.spec.ts: opens the menu: failed last time
- web: the button label: e2e/menu.spec.ts: shows the opening hours: fixtures/flaky/web/menu.mjs:5; e2e/menu.spec.ts: opens the menu: failed last time; e2e/title.spec.ts: waits for the menu button: fixtures/flaky/web/menu.mjs:5
- node: reserve takes one more: tests/cart.test.mjs: fixtures/flaky/node/src/cart.mjs:7
- node: total ignores qty: tests/cart.test.mjs: fixtures/flaky/node/src/cart.mjs:2; tests/price.test.mjs: fixtures/flaky/node/src/cart.mjs:2
- py test: a total: tests/test_shop.py: test_totals_items: test file changed: fixtures/flaky/py/tests/test_shop.py:9
- py test: a method of a class: tests/test_shop.py: TestEmpty > test_total_of_nothing: test file changed: fixtures/flaky/py/tests/test_shop.py:14
- py test: a comment: nothing
- rust test: a unit test: src/lib.rs: tests > restock_adds: test file changed: fixtures/flaky/rust/src/lib.rs:36
- rust test: an integration test: tests/stock.rs: takes_nothing: test file changed: fixtures/flaky/rust/tests/stock.rs:15
- moonbit test: takes nothing: src/stock_test.mbt: takes nothing: test file changed: fixtures/flaky/moonbit/src/stock_test.mbt:13
- ocaml test: takes nothing: test/test_stock.ml: survives concurrent updates: failed last time; test/test_stock.ml: takes nothing: test file changed: fixtures/flaky/ocaml/test/test_stock.ml:6
- go test: takes nothing: stock_test.go: TestTakesNothing: test file changed: fixtures/flaky/go/stock_test.go:18
- web test: the title: e2e/menu.spec.ts: opens the menu: failed last time; e2e/title.spec.ts: has a title: test file changed: fixtures/flaky/web/e2e/title.spec.ts:5
