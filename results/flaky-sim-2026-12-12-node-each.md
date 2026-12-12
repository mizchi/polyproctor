# flaky-sim 2026-12-12

55 runs per arm; py: stale cache from run 15; node: deadline fixed from run 25; node: cart broken in runs 30-34; rust: RESTOCK broken in runs 35-39; moonbit: RESTOCK broken in runs 35-39; ocaml: restock_by broken in runs 35-39; go: RestockBy broken in runs 35-39; node: a harmless change from run 42; web: menu broken in runs 46-50.

## Runs

Failed by flakes: runs with a FAILED verdict of a test the code did not break at the time.

| arm | failed by flakes | without retries, failed by flakes | failed runs outside the breaks | retry attempts | past the suites' retries | retries of quarantined tests | exonerated | of those, not enough to tell | sources per test | quarantined, on new code | flake evidence | total time |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| quarantine | 1 | 48 | 1 | 100 | 2 | 4 | 65 | 0 | 1.42 | 6 | 95 | 207.5s |
| retries | 7 | 47 | 6 | 197 | 0 | 89 | 0 | 0 | 1.42 | 1 | 95 | 238.5s |

quarantine: failed by flakes: py: test_totals_items (runs 22)

retries: failed by flakes: web: opens the menu (runs 1, 10, 14); node: reserves the last items under load (runs 6); ocaml: survives concurrent updates (runs 21); py: test_totals_items (runs 28, 36)

## The breaks

Runs the break failed (a FAILED verdict of a broken test), of the runs it lasted; first caught: 1 = its first run.

| break | runs | tests | arm | quarantined at its start | runs it failed | first caught |
|---|---|---|---|---|---:|---:|
| node | 30–34 | node: reserves the last items under load | quarantine | no | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | retries | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice, moonbit: restock adds, ocaml: restock adds, go: TestRestockAdds | quarantine | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice, moonbit: restock adds, ocaml: restock adds, go: TestRestockAdds | retries | no | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine | web: opens the menu | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | retries | no | 5 / 5 | 1 |

## The watch's alarms

| arm | run | test | a real break | attempts | note |
|---|---:|---|---|---:|---|
| quarantine | 46 | web: opens the menu | yes (its run 1) | 5 | quarantined since #6, but 5 attempts failed in a row on code it has not passed on, 3 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 55% per attempt, from 12/30; with a new reason at most 9%, from 1 reason) would fail the 4 after the one that opened the watch with p = 4.0e-4, under 5.5e-4 (watch #1, LOND: 0.01 × γ(1) × 1, 0 breaks alarmed before it) |
| quarantine | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #6, but 6 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #6, but 7 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #6, but 8 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #6, but 9 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #1 raised an alarm on this code: a known break, not watched again |

## Detection (offline, retries arm)

Runs from the onset to the first quarantine (1 = the onset run); - = never.

| detector | activate | node: reserves the last items under load | node: debounces the search input | py: test_fetches_the_catalog | py: test_looks_up_a_price | py: test_totals_items | rust: stock_survives_concurrent_updates | web: opens the menu | moonbit: survives concurrent updates | ocaml: survives concurrent updates | go: TestSurvivesConcurrentUpdates | recall | precision | false positives |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| retries only | 2 | 5 | 23 | 22 | 7 | 2 | 10 | 11 | 20 | 12 | 5 | 1.00 | 1.00 | - |
| first attempts across runs | 2 | 5 | 23 | 22 | 7 | 3 | 10 | 9 | 20 | 12 | 5 | 1.00 | 1.00 | - |
| both (pts) | 2 | 5 | 23 | 22 | 7 | 2 | 10 | 9 | 20 | 12 | 5 | 1.00 | 1.00 | - |
| retries only | 3 | 13 | - | 29 | 10 | 8 | 22 | 12 | 25 | 14 | 17 | 0.90 | 1.00 | - |
| first attempts across runs | 3 | 6 | - | 29 | 10 | 8 | 22 | 10 | 25 | 14 | 17 | 0.90 | 1.00 | - |
| both (pts) | 3 | 6 | - | 29 | 10 | 8 | 22 | 10 | 25 | 14 | 17 | 0.90 | 1.00 | - |

## Quarantine (quarantine arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 22– |
| web: opens the menu | flaky | 6– |
| go: TestSurvivesConcurrentUpdates | flaky | 10–20, 32– |
| py: test_looks_up_a_price | flaky | 16–54 |
| moonbit: survives concurrent updates | flaky | 2–36, 43– |
| rust: stock_survives_concurrent_updates | flaky | 16–28, 32–48 |
| ocaml: survives concurrent updates | flaky | 15–25, 33– |
| py: test_fetches_the_catalog | flaky | 17–27, 43– |
| node: reserves the last items under load | flaky | 50– |
| node: debounces the search input | flaky | 13–34 |

The fixed debounce test came out at run 34 (10 runs after the fix at run 25).

## Changepoints (quarantine arm)

| test | at run | found at run | before → after | sources changed |
|---|---:|---:|---|---|
| node: reserves the last items under load | 30 | 33 | 0.01 → 0.91 | yes |
| node: reserves the last items under load | 35 | 47 | 0.91 → 0.11 | yes |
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
| node: reserves the last items under load | yes | 2 | 1-29 clean 0/29; 30-34 broken 5/5; 35-55 flaky 2/21 |
| rust: tests > restock_adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| rust: restock_twice | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| moonbit: restock adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| ocaml: restock adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| go: TestRestockAdds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| web: opens the menu | yes | 17 | 1-55 flaky 22/55 |

## Cause lines (retries arm)

The lines the flaky test's failing attempts ran more than its passing ones (Ochiai, src/causes.ts), over its attempts with coverage per test in the arm's DB as the runs end; truth.json's cause line and its rank (1 = first).

| test | attempts failing / passing | cause (truth) | rank | first lines (score, failing, passing) |
|---|---:|---|---:|---|
| node: reserves the last items under load | 27 / 47 | `const seen = Math.random() < 0.15 ? ▸stock - 1 : stock;` | 3 | `if (qty > stock) ▸throw new Error(`only ${stock} left`);` 1.00 27/0<br>`const seen = stock - 1;` 0.74 15/0<br>`const seen = Math.random() < 0.15 ? ▸stock - 1 : stock;` 0.67 12/0 |
| node: debounces the search input | 2 / 44 | none (timing: the same lines either way) |  | `export const DEADLINE_MS = 12;` 0.36 2/13 |
| py: test_fetches_the_catalog | 4 / 52 | `raise TimeoutError("catalog service did not answer within 2s")` | 1 | `raise TimeoutError("catalog service did not answer within 2s")` 1.00 4/0 |
| py: test_looks_up_a_price | 19 / 39 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 19/0 |
| py: test_totals_items | 21 / 39 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 21/0 |
| rust: stock_survives_concurrent_updates | 9 / 53 | `stock - a` | - | - |
| web: opens the menu | 40 / 47 | none (timing: the same lines either way) |  | - |
| moonbit: survives concurrent updates | 13 / 53 | `stock - a` | 1 | `stock - a` 1.00 13/0 |
| ocaml: survives concurrent updates | 14 / 54 | `let concurrent_take stock a b = if race () < 2 then ▸stock - a else stock - a - b` | 1 | `let concurrent_take stock a b = if race () < 2 then ▸stock - a else stock - a - b` 1.00 14/0 |
| go: TestSurvivesConcurrentUpdates | 12 / 53 | `return stock - a` | 1 | `return stock - a` 1.00 12/0 |
