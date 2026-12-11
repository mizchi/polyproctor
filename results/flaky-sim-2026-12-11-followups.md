# flaky-sim 2026-12-11

55 runs per arm; py: stale cache from run 15; node: deadline fixed from run 25; node: cart broken in runs 30-34; rust: RESTOCK broken in runs 35-39; moonbit: RESTOCK broken in runs 35-39; ocaml: restock_by broken in runs 35-39; go: RestockBy broken in runs 35-39; node: a harmless change from run 42; web: menu broken in runs 46-50.

## Runs

Failed by flakes: runs with a FAILED verdict of a test the code did not break at the time.

| arm | failed by flakes | without retries, failed by flakes | failed runs outside the breaks | retry attempts | past the suites' retries | retries of quarantined tests | exonerated | of those, not enough to tell | sources per test | quarantined, on new code | flake evidence | total time |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| quarantine | 1 | 49 | 0 | 93 | 8 | 12 | 78 | 0 | 1.53 | 11 | 105 | 200.3s |
| quarantine-files | 3 | 49 | 3 | 104 | 7 | 11 | 64 | 0 | 2.28 | 15 | 97 | 200.9s |
| quarantine-norelabel | 4 | 50 | 3 | 108 | 2 | 4 | 65 | 0 | 1.58 | 6 | 103 | 203.1s |
| retries | 5 | 52 | 4 | 208 | 0 | 124 | 0 | 0 | 1.53 | 11 | 112 | 239.7s |

quarantine: failed by flakes: ocaml: survives concurrent updates (runs 49)

quarantine-files: failed by flakes: moonbit: survives concurrent updates (runs 6); web: opens the menu (runs 9); go: TestSurvivesConcurrentUpdates (runs 51)

quarantine-norelabel: failed by flakes: go: TestSurvivesConcurrentUpdates (runs 1, 4); py: test_totals_items (runs 15); py: test_looks_up_a_price (runs 47)

retries: failed by flakes: web: opens the menu (runs 5); ocaml: survives concurrent updates (runs 32); py: test_totals_items (runs 32, 41, 42, 55)

## The breaks

Runs the break failed (a FAILED verdict of a broken test), of the runs it lasted; first caught: 1 = its first run.

| break | runs | tests | arm | quarantined at its start | runs it failed | first caught |
|---|---|---|---|---|---:|---:|
| node | 30–34 | node: reserves the last items under load | quarantine | node: reserves the last items under load | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | quarantine-files | node: reserves the last items under load | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | quarantine-norelabel | no | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | retries | node: reserves the last items under load | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice, moonbit: restock adds, ocaml: restock adds, go: TestRestockAdds | quarantine | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice, moonbit: restock adds, ocaml: restock adds, go: TestRestockAdds | quarantine-files | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice, moonbit: restock adds, ocaml: restock adds, go: TestRestockAdds | quarantine-norelabel | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice, moonbit: restock adds, ocaml: restock adds, go: TestRestockAdds | retries | no | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine | web: opens the menu | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine-files | web: opens the menu | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine-norelabel | web: opens the menu | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | retries | web: opens the menu | 5 / 5 | 1 |

## The watch's alarms

| arm | run | test | a real break | attempts | note |
|---|---:|---|---|---:|---|
| quarantine | 30 | node: reserves the last items under load | yes (its run 1) | 8 | quarantined since #15, but 8 attempts failed in a row on code it has not passed on: the flake (at most 29% per attempt, from 5/32) would fail the 7 after the one that opened the watch with p = 1.6e-4, under 5.5e-4 (watch #1, LOND: 0.01 × γ(1) × 1, 0 breaks alarmed before it) |
| quarantine | 31 | node: reserves the last items under load | yes (its run 2) | 1 | quarantined since #15, but 9 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 32 | node: reserves the last items under load | yes (its run 3) | 1 | quarantined since #15, but 10 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 33 | node: reserves the last items under load | yes (its run 4) | 1 | quarantined since #15, but 11 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 34 | node: reserves the last items under load | yes (its run 5) | 1 | quarantined since #15, but 12 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 46 | web: opens the menu | yes (its run 1) | 6 | quarantined since #4, but 6 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 55% per attempt, from 12/30; with a new reason at most 9%, from 1 reason) would fail the 5 after the one that opened the watch with p = 3.6e-5, under 2.4e-4 (watch #2, LOND: 0.01 × γ(2) × 2, 1 break alarmed before it) |
| quarantine | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #4, but 7 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #4, but 8 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with, and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #4, but 9 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #4, but 10 attempts failed in a row on code it has not passed on, 7 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 30 | node: reserves the last items under load | yes (its run 1) | 7 | quarantined since #26, but 7 attempts failed in a row on code it has not passed on: the flake (at most 25% per attempt, from 4/32) would fail the 6 after the one that opened the watch with p = 2.5e-4, under 5.5e-4 (watch #1, LOND: 0.01 × γ(1) × 1, 0 breaks alarmed before it) |
| quarantine-files | 31 | node: reserves the last items under load | yes (its run 2) | 1 | quarantined since #26, but 8 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 32 | node: reserves the last items under load | yes (its run 3) | 1 | quarantined since #26, but 9 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 33 | node: reserves the last items under load | yes (its run 4) | 1 | quarantined since #26, but 10 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 34 | node: reserves the last items under load | yes (its run 5) | 1 | quarantined since #26, but 11 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 46 | web: opens the menu | yes (its run 1) | 6 | quarantined since #9, but 6 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 58% per attempt, from 13/30; with a new reason at most 9%, from 1 reason) would fail the 5 after the one that opened the watch with p = 3.5e-5, under 2.4e-4 (watch #2, LOND: 0.01 × γ(2) × 2, 1 break alarmed before it) |
| quarantine-files | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #9, but 7 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #9, but 8 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with, and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #9, but 9 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with, and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #9, but 10 attempts failed in a row on code it has not passed on, 7 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine-norelabel | 46 | web: opens the menu | yes (its run 1) | 5 | quarantined since #15, but 5 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 55% per attempt, from 12/30; with a new reason at most 9%, from 1 reason) would fail the 4 after the one that opened the watch with p = 6.5e-5, under 5.5e-4 (watch #1, LOND: 0.01 × γ(1) × 1, 0 breaks alarmed before it) |
| quarantine-norelabel | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #15, but 6 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine-norelabel | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #15, but 7 attempts failed in a row on code it has not passed on, 7 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine-norelabel | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #15, but 8 attempts failed in a row on code it has not passed on, 7 with a reason it has not failed with, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine-norelabel | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #15, but 9 attempts failed in a row on code it has not passed on, 8 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #1 raised an alarm on this code: a known break, not watched again |

## Detection (offline, retries arm)

Runs from the onset to the first quarantine (1 = the onset run); - = never.

| detector | activate | node: reserves the last items under load | node: debounces the search input | py: test_fetches_the_catalog | py: test_looks_up_a_price | py: test_totals_items | rust: stock_survives_concurrent_updates | web: opens the menu | moonbit: survives concurrent updates | ocaml: survives concurrent updates | go: TestSurvivesConcurrentUpdates | recall | precision | false positives |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| retries only | 2 | 27 | 11 | 43 | 7 | 3 | 5 | 8 | 2 | 5 | 7 | 1.00 | 1.00 | - |
| first attempts across runs | 2 | 27 | 11 | 43 | 7 | 3 | 5 | 5 | 3 | 5 | 7 | 1.00 | 1.00 | - |
| both (pts) | 2 | 27 | 11 | 43 | 7 | 3 | 5 | 5 | 2 | 5 | 7 | 1.00 | 1.00 | - |
| first attempts across runs, each test's files' digest | 2 | 27 | 11 | 43 | 7 | 3 | 5 | 5 | 3 | 5 | 7 | 1.00 | 1.00 | - |
| both (pts), each test's files' digest | 2 | 27 | 11 | 43 | 7 | 3 | 5 | 5 | 2 | 5 | 7 | 1.00 | 1.00 | - |
| retries only | 3 | 28 | 12 | 51 | 9 | 6 | 6 | 10 | 6 | 8 | 10 | 1.00 | 1.00 | - |
| first attempts across runs | 3 | 28 | 12 | 51 | 9 | 6 | 6 | 8 | 6 | 8 | 10 | 1.00 | 1.00 | - |
| both (pts) | 3 | 28 | 12 | 51 | 9 | 6 | 6 | 8 | 6 | 8 | 10 | 1.00 | 1.00 | - |
| first attempts across runs, each test's files' digest | 3 | 28 | 12 | 51 | 9 | 6 | 6 | 8 | 6 | 8 | 10 | 1.00 | 1.00 | - |
| both (pts), each test's files' digest | 3 | 28 | 12 | 51 | 9 | 6 | 6 | 8 | 6 | 8 | 10 | 1.00 | 1.00 | - |

## Each test's digest or another (offline, retries arm)

The retries arm's outcomes, with the sources as recorded (each test's, by line) and with the quarantine-suite arm's (the suite's) or the quarantine-files arm's (each test's files, whole) at the same run. On new code: verdicts of quarantined tests on code they had not passed on; failed first: of those, the first attempt failed (the watch retries it).

| digest | flake evidence | on new code | outside the breaks | failed first | outside the breaks |
|---|---:|---:|---:|---:|---:|
| each test's | 112 | 11 | 1 | 10 | 0 |
| each test's files | 112 | 13 | 3 | 10 | 0 |

each test's: on new code outside the breaks: run 25 node: debounces the search input

each test's files: on new code outside the breaks: run 25 node: debounces the search input; run 35 ocaml: survives concurrent updates; run 42 node: reserves the last items under load

## Quarantine (quarantine arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 16– |
| web: opens the menu | flaky | 4– |
| py: test_looks_up_a_price | flaky | 20– |
| go: TestSurvivesConcurrentUpdates | flaky | 6–22, 35– |
| moonbit: survives concurrent updates | flaky | 10–47 |
| rust: stock_survives_concurrent_updates | flaky | 12– |
| node: reserves the last items under load | flaky | 15– |
| ocaml: survives concurrent updates | flaky | 12–34, 49– |
| py: test_fetches_the_catalog | flaky | 15–25, 49– |
| node: debounces the search input | flaky | 7–27 |

## Quarantine (quarantine-files arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 18– |
| web: opens the menu | flaky | 9– |
| go: TestSurvivesConcurrentUpdates | flaky | 4–49, 55– |
| ocaml: survives concurrent updates | flaky | 5–22, 31–47 |
| moonbit: survives concurrent updates | flaky | 9–23, 26– |
| py: test_looks_up_a_price | flaky | 24–34, 41– |
| py: test_fetches_the_catalog | flaky | 3–22, 54– |
| rust: stock_survives_concurrent_updates | flaky | 16–28, 52– |
| node: reserves the last items under load | flaky | 26–44 |
| node: debounces the search input | flaky | 6–24 |

The fixed debounce test came out at run 27 (3 runs after the fix at run 25).

## Changepoints (quarantine arm)

| test | at run | found at run | before → after | sources changed |
|---|---:|---:|---|---|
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
| node: reserves the last items under load | yes | 7 | 1-55 flaky 12/55 |
| rust: tests > restock_adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| rust: restock_twice | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| moonbit: restock adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| ocaml: restock adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| go: TestRestockAdds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| web: opens the menu | yes | 19 | 1-55 flaky 24/55 |

## Cause lines (retries arm)

The lines the flaky test's failing attempts ran more than its passing ones (Ochiai, src/causes.ts), over its attempts with coverage per test in the arm's DB as the runs end; truth.json's cause line and its rank (1 = first).

| test | attempts failing / passing | cause (truth) | rank | first lines (score, failing, passing) |
|---|---:|---|---:|---|
| node: reserves the last items under load | 0 / 0 | none (both ways are on one line (a ?: in cart.mjs), and node --test's coverage is the file's) |  | - |
| node: debounces the search input | 0 / 0 | none (timing: the same lines either way) |  | - |
| py: test_fetches_the_catalog | 3 / 14 | `raise TimeoutError("catalog service did not answer within 2s")` | 1 | `raise TimeoutError("catalog service did not answer within 2s")` 1.00 3/0 |
| py: test_looks_up_a_price | 11 / 39 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 11/0<br>`from shop import fetch_catalog` 0.48 10/30 |
| py: test_totals_items | 43 / 36 | `return PRICES[sku] - 100` | 1 | `return PRICES[sku] - 100` 1.00 43/0 |
| rust: stock_survives_concurrent_updates | 10 / 54 | `stock - a` | 1 | `stock - a` 1.00 10/0 |
| web: opens the menu | 33 / 47 | none (timing: the same lines either way) |  | - |
| moonbit: survives concurrent updates | 11 / 55 | `stock - a` | 1 | `stock - a` 1.00 11/0 |
| ocaml: survives concurrent updates | 17 / 53 | none (both ways are on one line (if ... then ... else in stock.ml): coverage by line cannot tell them apart) |  | - |
| go: TestSurvivesConcurrentUpdates | 14 / 52 | `return stock - a` | 1 | `return stock - a` 1.00 14/0 |
