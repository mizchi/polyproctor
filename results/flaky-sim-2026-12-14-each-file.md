# flaky-sim 2026-12-14

55 runs per arm; py: stale cache from run 15; node: deadline fixed from run 25; node: cart broken in runs 30-34; rust: RESTOCK broken in runs 35-39; moonbit: RESTOCK broken in runs 35-39; ocaml: restock_by broken in runs 35-39; go: RestockBy broken in runs 35-39; node: a harmless change from run 42; web: menu broken in runs 46-50.

## Runs

Failed by flakes: runs with a FAILED verdict of a test the code did not break at the time.

| arm | failed by flakes | without retries, failed by flakes | failed runs outside the breaks | retry attempts | past the suites' retries | retries of quarantined tests | exonerated | of those, not enough to tell | sources per test | quarantined, on new code | flake evidence | total time |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| quarantine | 3 | 51 | 3 | 103 | 10 | 14 | 78 | 0 | 1.42 | 11 | 110 | 226s |
| retries | 8 | 48 | 3 | 213 | 0 | 131 | 0 | 0 | 1.42 | 11 | 118 | 232.4s |

quarantine: failed by flakes: py: test_totals_items (runs 15, 16, 17)

retries: failed by flakes: web: opens the menu (runs 27); py: test_totals_items (runs 35, 46, 47, 49, 50); py: test_looks_up_a_price (runs 42, 55)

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
| quarantine | 30 | node: reserves the last items under load | yes (its run 1) | 10 | quarantined since #4, but 10 attempts failed in a row on code it has not passed on: the flake (at most 40% per attempt, from 8/31) would fail the 9 after the one that opened the watch with p = 2.8e-4, under 5.5e-4 (watch #1, LOND: 0.01 × γ(1) × 1, 0 breaks alarmed before it) |
| quarantine | 31 | node: reserves the last items under load | yes (its run 2) | 1 | quarantined since #4, but 11 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 32 | node: reserves the last items under load | yes (its run 3) | 1 | quarantined since #4, but 12 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 33 | node: reserves the last items under load | yes (its run 4) | 1 | quarantined since #4, but 13 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 34 | node: reserves the last items under load | yes (its run 5) | 1 | quarantined since #4, but 14 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 46 | web: opens the menu | yes (its run 1) | 6 | quarantined since #6, but 6 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would fail the 5 after the one that opened the watch with p = 3.1e-5, under 2.4e-4 (watch #2, LOND: 0.01 × γ(2) × 2, 1 break alarmed before it) |
| quarantine | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #6, but 7 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #6, but 8 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with, and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #6, but 9 attempts failed in a row on code it has not passed on, 7 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #6, but 10 attempts failed in a row on code it has not passed on, 8 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |

## Detection (offline, retries arm)

Runs from the onset to the first quarantine (1 = the onset run); - = never.

| detector | activate | node: reserves the last items under load | node: debounces the search input | py: test_fetches_the_catalog | py: test_looks_up_a_price | py: test_totals_items | rust: stock_survives_concurrent_updates | web: opens the menu | moonbit: survives concurrent updates | ocaml: survives concurrent updates | go: TestSurvivesConcurrentUpdates | recall | precision | false positives |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| retries only | 2 | 8 | 7 | 5 | 13 | 12 | 11 | 8 | 5 | 5 | 7 | 1.00 | 1.00 | - |
| first attempts across runs | 2 | 8 | 7 | 5 | 13 | 12 | 11 | 8 | 5 | 5 | 7 | 1.00 | 1.00 | - |
| both (pts) | 2 | 8 | 7 | 5 | 13 | 12 | 11 | 8 | 5 | 5 | 7 | 1.00 | 1.00 | - |
| retries only | 3 | 16 | 16 | 6 | 14 | 13 | 17 | 9 | 20 | 13 | 8 | 1.00 | 1.00 | - |
| first attempts across runs | 3 | 16 | 16 | 6 | 14 | 13 | 17 | 9 | 20 | 13 | 8 | 1.00 | 1.00 | - |
| both (pts) | 3 | 16 | 16 | 6 | 14 | 13 | 17 | 9 | 20 | 13 | 8 | 1.00 | 1.00 | - |

## Quarantine (quarantine arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 18– |
| py: test_looks_up_a_price | flaky | 20– |
| web: opens the menu | flaky | 6– |
| ocaml: survives concurrent updates | flaky | 8–29, 33– |
| rust: stock_survives_concurrent_updates | flaky | 14– |
| moonbit: survives concurrent updates | flaky | 16–32, 35– |
| go: TestSurvivesConcurrentUpdates | flaky | 14–42, 50– |
| node: reserves the last items under load | flaky | 4–44, 55– |
| py: test_fetches_the_catalog | flaky | 17–35, 42–53 |
| node: debounces the search input | flaky | 9–28 |

The fixed debounce test came out at run 28 (4 runs after the fix at run 25).

## Changepoints (quarantine arm)

| test | at run | found at run | before → after | sources changed |
|---|---:|---:|---|---|
| py: test_totals_items | 15 | 31 | 0.02 → 0.51 | yes |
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
| node: reserves the last items under load | yes | 10 | 1-55 flaky 15/55 |
| rust: tests > restock_adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| rust: restock_twice | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| moonbit: restock adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| ocaml: restock adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| go: TestRestockAdds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| web: opens the menu | yes | 16 | 1-55 flaky 21/55 |

## Cause lines (retries arm)

The lines the flaky test's failing attempts ran more than its passing ones (Ochiai, src/causes.ts), over its attempts with coverage per test in the arm's DB as the runs end, on code that both passed and failed (apart: those on code that only passed or only failed, left out); truth.json's cause line and its rank (1 = first; of one score, the lines the failing attempts' stacks name where they failed come after the rest, and lines of the same score and stack share a rank: + n says how many share it, and − n how many of the cause's score the stack put after it; stack k: k failing attempts' stacks name the line).

| test | attempts failing / passing (apart) | cause (truth) | rank | first lines (score, failing, passing) |
|---|---:|---|---:|---|
| node: reserves the last items under load | 10 / 48 (15) | `const seen = Math.random() < 0.15 ? ▸stock - 1 : stock;` | 1 (−1) | `const seen = Math.random() < 0.15 ? ▸stock - 1 : stock;` 1.00 10/0<br>`if (qty > stock) ▸throw new Error(`only ${stock} left`);` 1.00 10/0 (stack 10) |
| node: debounces the search input | 6 / 21 (31) | none (timing: the same lines either way) |  | - |
| py: test_fetches_the_catalog | 10 / 52 | `raise TimeoutError("catalog service did not answer within 2s")` | 1 | `raise TimeoutError("catalog service did not answer within 2s")` 1.00 10/0 (stack 10) |
| py: test_looks_up_a_price | 20 / 30 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 20/0 |
| py: test_totals_items | 34 / 36 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 34/0 |
| rust: stock_survives_concurrent_updates | 11 / 46 | `stock - a` | 1 | `stock - a` 1.00 11/0 |
| web: opens the menu | 24 / 46 (15) | none (timing: the same lines either way) |  | - |
| moonbit: survives concurrent updates | 12 / 52 | `stock - a` | 1 | `stock - a` 1.00 12/0 |
| ocaml: survives concurrent updates | 9 / 52 | `let concurrent_take stock a b = if race () < 2 then ▸stock - a else stock - a - b` | 1 | `let concurrent_take stock a b = if race () < 2 then ▸stock - a else stock - a - b` 1.00 9/0 |
| go: TestSurvivesConcurrentUpdates | 15 / 53 | `return stock - a` | 1 | `return stock - a` 1.00 15/0 |
