# flaky-sim 2026-12-10

55 runs per arm; py: stale cache from run 15; node: deadline fixed from run 25; node: cart broken in runs 30-34; rust: RESTOCK broken in runs 35-39; node: a harmless change from run 42; web: menu broken in runs 46-50.

## Runs

Failed by flakes: runs with a FAILED verdict of a test the code did not break at the time.

| arm | failed by flakes | without retries, failed by flakes | failed runs outside the breaks | retry attempts | past the suites' retries | retries of quarantined tests | exonerated | of those, not enough to tell | total time |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| quarantine | 1 | 40 | 1 | 49 | 1 | 4 | 51 | 0 | 144.4s |
| quarantine-nowatch | 1 | 46 | 1 | 39 | 0 | 0 | 82 | 0 | 126.4s |
| retries | 6 | 39 | 4 | 124 | 0 | 79 | 0 | 0 | 200.5s |

quarantine: failed by flakes: rust: stock_survives_concurrent_updates (runs 3)

quarantine-nowatch: failed by flakes: py: test_totals_items (runs 15)

retries: failed by flakes: web: opens the menu (runs 2, 20, 36); py: test_looks_up_a_price (runs 18, 43); rust: stock_survives_concurrent_updates (runs 20); py: test_totals_items (runs 32)

## The breaks

Runs the break failed (a FAILED verdict of a broken test), of the runs it lasted; first caught: 1 = its first run.

| break | runs | tests | arm | quarantined at its start | runs it failed | first caught |
|---|---|---|---|---|---:|---:|
| node | 30–34 | node: reserves the last items under load | quarantine | node: reserves the last items under load | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | quarantine-nowatch | node: reserves the last items under load | 0 / 5 | - |
| node | 30–34 | node: reserves the last items under load | retries | node: reserves the last items under load | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice | quarantine | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice | quarantine-nowatch | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice | retries | no | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine | web: opens the menu | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine-nowatch | web: opens the menu | 0 / 5 | - |
| web | 46–50 | web: opens the menu | retries | web: opens the menu | 5 / 5 | 1 |

## The watch's alarms

| arm | run | test | a real break | attempts | note |
|---|---:|---|---|---:|---|
| quarantine | 30 | node: reserves the last items under load | yes (its run 1) | 4 | quarantined since #18, but 4 attempts failed in a row on code it has not passed on: the flake (at most 30% per attempt, from 5/31) would do that with p = 7.7e-3 |
| quarantine | 31 | node: reserves the last items under load | yes (its run 2) | 1 | quarantined since #18, but 5 attempts failed in a row on code it has not passed on: the flake (at most 30% per attempt, from 5/31) would do that with p = 2.3e-3 |
| quarantine | 32 | node: reserves the last items under load | yes (its run 3) | 1 | quarantined since #18, but 6 attempts failed in a row on code it has not passed on: the flake (at most 30% per attempt, from 5/31) would do that with p = 6.8e-4 |
| quarantine | 33 | node: reserves the last items under load | yes (its run 4) | 1 | quarantined since #18, but 7 attempts failed in a row on code it has not passed on: the flake (at most 30% per attempt, from 5/31) would do that with p = 2.0e-4 |
| quarantine | 34 | node: reserves the last items under load | yes (its run 5) | 1 | quarantined since #18, but 8 attempts failed in a row on code it has not passed on: the flake (at most 30% per attempt, from 5/31) would do that with p = 5.9e-5 |
| quarantine | 46 | web: opens the menu | yes (its run 1) | 2 | quarantined since #5, but 2 attempts failed in a row on code it has not passed on, 2 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 46% per attempt, from 16/47; with a new reason at most 9%, from 1 reason) would do that with p = 8.1e-3 |
| quarantine | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #5, but 3 attempts failed in a row on code it has not passed on, 2 with a reason it has not failed with: the flake (at most 46% per attempt, from 16/47; with a new reason at most 9%, from 1 reason) would do that with p = 3.7e-3 |
| quarantine | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #5, but 4 attempts failed in a row on code it has not passed on, 3 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 46% per attempt, from 16/47; with a new reason at most 9%, from 1 reason) would do that with p = 3.3e-4 |
| quarantine | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #5, but 5 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 46% per attempt, from 16/47; with a new reason at most 9%, from 1 reason) would do that with p = 3.0e-5 |
| quarantine | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #5, but 6 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 46% per attempt, from 16/47; with a new reason at most 9%, from 1 reason) would do that with p = 2.7e-6 |

## Detection (offline, retries arm)

Runs from the onset to the first quarantine (1 = the onset run); - = never.

| detector | activate | node: reserves the last items under load | node: debounces the search input | py: test_fetches_the_catalog | py: test_looks_up_a_price | py: test_totals_items | rust: stock_survives_concurrent_updates | web: opens the menu | recall | precision | false positives |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| retries only | 2 | 10 | 3 | 16 | 24 | 7 | 9 | 12 | 1.00 | 1.00 | - |
| first attempts across runs | 2 | 10 | 3 | 16 | 14 | 7 | 9 | 10 | 1.00 | 1.00 | - |
| both (pts) | 2 | 10 | 3 | 16 | 14 | 7 | 9 | 10 | 1.00 | 1.00 | - |
| retries only | 3 | 12 | 7 | 18 | 27 | 9 | 10 | 17 | 1.00 | 1.00 | - |
| first attempts across runs | 3 | 12 | 7 | 18 | 24 | 9 | 10 | 12 | 1.00 | 1.00 | - |
| both (pts) | 3 | 12 | 7 | 18 | 24 | 9 | 10 | 12 | 1.00 | 1.00 | - |

## Quarantine (quarantine arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 18– |
| py: test_looks_up_a_price | flaky | 19–29, 31– |
| web: opens the menu | flaky | 5– |
| py: test_fetches_the_catalog | flaky | 33– |
| rust: stock_survives_concurrent_updates | flaky | 19–29, 32–42, 51– |
| node: reserves the last items under load | flaky | 18–44 |
| node: debounces the search input | flaky | 11–33 |

The fixed debounce test came out at run 33 (9 runs after the fix at run 25).

## Changepoints (quarantine arm)

| test | at run | found at run | before → after | sources changed |
|---|---:|---:|---|---|
| py: test_totals_items | 17 | 21 | 0.02 → 0.48 | no |
| rust: tests > restock_adds | 35 | 37 | 0.01 → 0.91 | yes |
| rust: tests > restock_adds | 40 | 52 | 0.91 → 0.02 | yes |
| rust: restock_twice | 35 | 37 | 0.01 → 0.91 | yes |
| rust: restock_twice | 40 | 52 | 0.91 → 0.02 | yes |

## The broken tests (quarantine arm)

| test | quarantined | evidence | segments |
|---|---|---:|---|
| node: reserves the last items under load | yes | 6 | 1-55 flaky 11/55 |
| rust: tests > restock_adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| rust: restock_twice | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| web: opens the menu | yes | 18 | 1-55 flaky 23/55 |
