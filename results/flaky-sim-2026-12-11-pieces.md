# flaky-sim 2026-12-11

55 runs per arm; py: stale cache from run 15; node: deadline fixed from run 25; node: cart broken in runs 30-34; rust: RESTOCK broken in runs 35-39; moonbit: RESTOCK broken in runs 35-39; ocaml: restock_by broken in runs 35-39; go: RestockBy broken in runs 35-39; node: a harmless change from run 42; web: menu broken in runs 46-50.

## Runs

Failed by flakes: runs with a FAILED verdict of a test the code did not break at the time.

| arm | failed by flakes | without retries, failed by flakes | failed runs outside the breaks | retry attempts | past the suites' retries | retries of quarantined tests | exonerated | of those, not enough to tell | sources per test | quarantined, on new code | flake evidence | total time |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| quarantine | 1 | 49 | 1 | 96 | 9 | 13 | 78 | 0 | 1.53 | 11 | 108 | 199.9s |
| retries | 4 | 49 | 3 | 213 | 0 | 127 | 0 | 0 | 1.53 | 11 | 118 | 232s |

quarantine: failed by flakes: node: debounces the search input (runs 3)

retries: failed by flakes: py: test_totals_items (runs 16, 20); ocaml: survives concurrent updates (runs 35); py: test_looks_up_a_price (runs 53)

## The breaks

Runs the break failed (a FAILED verdict of a broken test), of the runs it lasted; first caught: 1 = its first run.

| break | runs | tests | arm | quarantined at its start | runs it failed | first caught |
|---|---|---|---|---|---:|---:|
| node | 30–34 | node: reserves the last items under load | quarantine | node: reserves the last items under load | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | retries | node: reserves the last items under load | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice, moonbit: restock adds, ocaml: restock adds, go: TestRestockAdds | quarantine | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice, moonbit: restock adds, ocaml: restock adds, go: TestRestockAdds | retries | no | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine | web: opens the menu | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | retries | web: opens the menu | 5 / 5 | 1 |

## The watch's alarms

| arm | run | test | a real break | attempts | note |
|---|---:|---|---|---:|---|
| quarantine | 30 | node: reserves the last items under load | yes (its run 1) | 8 | quarantined since #3, but 8 attempts failed in a row on code it has not passed on: the flake (at most 33% per attempt, from 6/31) would fail the 7 after the one that opened the watch with p = 4.5e-4, under 5.5e-4 (watch #1, LOND: 0.01 × γ(1) × 1, 0 breaks alarmed before it) |
| quarantine | 31 | node: reserves the last items under load | yes (its run 2) | 1 | quarantined since #3, but 9 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 32 | node: reserves the last items under load | yes (its run 3) | 1 | quarantined since #3, but 10 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 33 | node: reserves the last items under load | yes (its run 4) | 1 | quarantined since #3, but 11 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 34 | node: reserves the last items under load | yes (its run 5) | 1 | quarantined since #3, but 12 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 46 | web: opens the menu | yes (its run 1) | 7 | quarantined since #2, but 7 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 61% per attempt, from 14/30; with a new reason at most 9%, from 1 reason) would fail the 6 after the one that opened the watch with p = 2.5e-5, under 2.4e-4 (watch #2, LOND: 0.01 × γ(2) × 2, 1 break alarmed before it) |
| quarantine | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #2, but 8 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with, and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #2, but 9 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #2, but 10 attempts failed in a row on code it has not passed on, 7 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #2, but 11 attempts failed in a row on code it has not passed on, 8 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |

## Detection (offline, retries arm)

Runs from the onset to the first quarantine (1 = the onset run); - = never.

| detector | activate | node: reserves the last items under load | node: debounces the search input | py: test_fetches_the_catalog | py: test_looks_up_a_price | py: test_totals_items | rust: stock_survives_concurrent_updates | web: opens the menu | moonbit: survives concurrent updates | ocaml: survives concurrent updates | go: TestSurvivesConcurrentUpdates | recall | precision | false positives |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| retries only | 2 | 3 | 8 | 21 | 4 | 4 | 5 | 7 | 22 | 3 | 18 | 1.00 | 1.00 | - |
| first attempts across runs | 2 | 3 | 8 | 21 | 4 | 3 | 5 | 7 | 22 | 3 | 18 | 1.00 | 1.00 | - |
| both (pts) | 2 | 3 | 8 | 21 | 4 | 2 | 5 | 7 | 22 | 3 | 18 | 1.00 | 1.00 | - |
| retries only | 3 | 12 | 14 | 22 | 7 | 5 | 10 | 12 | 26 | 4 | 28 | 1.00 | 1.00 | - |
| first attempts across runs | 3 | 12 | 14 | 22 | 7 | 4 | 10 | 12 | 26 | 4 | 28 | 1.00 | 1.00 | - |
| both (pts) | 3 | 12 | 14 | 22 | 7 | 4 | 10 | 12 | 26 | 4 | 28 | 1.00 | 1.00 | - |

## Quarantine (quarantine arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 20– |
| web: opens the menu | flaky | 2– |
| py: test_looks_up_a_price | flaky | 31– |
| ocaml: survives concurrent updates | flaky | 6–29, 34– |
| go: TestSurvivesConcurrentUpdates | flaky | 13–53 |
| moonbit: survives concurrent updates | flaky | 13–24, 30–40, 44–55 |
| node: reserves the last items under load | flaky | 3–55 |
| rust: stock_survives_concurrent_updates | flaky | 14–38 |
| py: test_fetches_the_catalog | flaky | 22–35, 52– |
| node: debounces the search input | flaky | 3–32 |

The fixed debounce test came out at run 32 (8 runs after the fix at run 25).

## Changepoints (quarantine arm)

| test | at run | found at run | before → after | sources changed |
|---|---:|---:|---|---|
| py: test_totals_items | 20 | 25 | 0.07 → 0.55 | no |
| go: TestRestockAdds | 35 | 37 | 0.01 → 0.91 | yes |
| go: TestRestockAdds | 40 | 52 | 0.91 → 0.02 | yes |
| moonbit: restock adds | 35 | 37 | 0.01 → 0.91 | yes |
| moonbit: restock adds | 40 | 52 | 0.91 → 0.02 | yes |
| ocaml: restock adds | 35 | 37 | 0.01 → 0.91 | yes |
| ocaml: restock adds | 40 | 52 | 0.91 → 0.02 | yes |
| rust: tests > restock_adds | 35 | 37 | 0.01 → 0.91 | yes |
| rust: tests > restock_adds | 40 | 52 | 0.91 → 0.02 | yes |
| rust: restock_twice | 35 | 37 | 0.01 → 0.91 | yes |
| rust: restock_twice | 40 | 52 | 0.91 → 0.02 | yes |

## The broken tests (quarantine arm)

| test | quarantined | evidence | segments |
|---|---|---:|---|
| node: reserves the last items under load | yes | 8 | 1-55 flaky 13/55 |
| rust: tests > restock_adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| rust: restock_twice | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| moonbit: restock adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| ocaml: restock adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| go: TestRestockAdds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| web: opens the menu | yes | 22 | 1-55 flaky 27/55 |

## Cause lines (retries arm)

The lines the flaky test's failing attempts ran more than its passing ones (Ochiai, src/causes.ts), over its attempts with coverage per test in the arm's DB as the runs end; truth.json's cause line and its rank (1 = first).

| test | attempts failing / passing | cause (truth) | rank | first lines (score, failing, passing) |
|---|---:|---|---:|---|
| node: reserves the last items under load | 0 / 0 | none (node --test's coverage is the file's, not the test's; and both ways are on one line (a ?: in cart.mjs), which V8 cannot split: it drops a branch's range when it ran as often as its parent) |  | - |
| node: debounces the search input | 0 / 0 | none (timing: the same lines either way) |  | - |
| py: test_fetches_the_catalog | 6 / 48 | `raise TimeoutError("catalog service did not answer within 2s")` | 1 | `raise TimeoutError("catalog service did not answer within 2s")` 1.00 6/0<br>`from shop import lookup, total` 0.34 6/45<br>`class TestEmpty:` 0.34 6/45 |
| py: test_looks_up_a_price | 21 / 38 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 21/0<br>`from shop import fetch_catalog` 0.61 18/23 |
| py: test_totals_items | 30 / 39 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 30/0 |
| rust: stock_survives_concurrent_updates | 14 / 53 | `stock - a` | 1 | `stock - a` 1.00 14/0 |
| web: opens the menu | 33 / 46 | none (timing: the same lines either way) |  | - |
| moonbit: survives concurrent updates | 7 / 42 | `stock - a` | 1 | `stock - a` 1.00 7/0 |
| ocaml: survives concurrent updates | 25 / 54 | `let concurrent_take stock a b = if race () < 2 then ▸stock - a else stock - a - b` | 1 | `let concurrent_take stock a b = if race () < 2 then ▸stock - a else stock - a - b` 1.00 25/0 |
| go: TestSurvivesConcurrentUpdates | 9 / 49 | `return stock - a` | 1 | `return stock - a` 1.00 9/0 |
