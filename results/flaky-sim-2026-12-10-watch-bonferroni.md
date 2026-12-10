# flaky-sim 2026-12-10

55 runs per arm; py: stale cache from run 15; node: deadline fixed from run 25; node: cart broken in runs 30-34; rust: RESTOCK broken in runs 35-39; node: a harmless change from run 42; web: menu broken in runs 46-50.

## Runs

Failed by flakes: runs with a FAILED verdict of a test the code did not break at the time.

| arm | failed by flakes | without retries, failed by flakes | failed runs outside the breaks | retry attempts | past the suites' retries | retries of quarantined tests | exonerated | of those, not enough to tell | total time |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| quarantine | 0 | 46 | 0 | 54 | 1 | 3 | 61 | 0 | 151.6s |
| quarantine-nowatch | 1 | 47 | 1 | 41 | 0 | 0 | 69 | 0 | 139s |
| retries | 6 | 48 | 5 | 137 | 0 | 80 | 0 | 0 | 192.3s |

quarantine: failed by flakes: none

quarantine-nowatch: failed by flakes: py: test_totals_items (runs 16)

retries: failed by flakes: py: test_totals_items (runs 27, 28, 45); web: opens the menu (runs 37, 42); py: test_looks_up_a_price (runs 40)

## The breaks

Runs the break failed (a FAILED verdict of a broken test), of the runs it lasted; first caught: 1 = its first run.

| break | runs | tests | arm | quarantined at its start | runs it failed | first caught |
|---|---|---|---|---|---:|---:|
| node | 30–34 | node: reserves the last items under load | quarantine | no | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | quarantine-nowatch | node: reserves the last items under load | 0 / 5 | - |
| node | 30–34 | node: reserves the last items under load | retries | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice | quarantine | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice | quarantine-nowatch | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice | retries | no | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine | web: opens the menu | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine-nowatch | web: opens the menu | 0 / 5 | - |
| web | 46–50 | web: opens the menu | retries | web: opens the menu | 5 / 5 | 1 |

## The watch's alarms

| arm | run | test | a real break | attempts | note |
|---|---:|---|---|---:|---|
| quarantine | 46 | web: opens the menu | yes (its run 1) | 4 | quarantined since #4, but 4 attempts failed in a row on code it has not passed on, 3 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 41% per attempt, from 8/30; with a new reason at most 9%, from 1 reason) would do that with p = 3.0e-4, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #4, but 5 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 41% per attempt, from 8/30; with a new reason at most 9%, from 1 reason) would do that with p = 2.7e-5, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #4, but 6 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 41% per attempt, from 8/30; with a new reason at most 9%, from 1 reason) would do that with p = 2.4e-6, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #4, but 7 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 41% per attempt, from 8/30; with a new reason at most 9%, from 1 reason) would do that with p = 2.2e-7, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #4, but 8 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with: the flake (at most 41% per attempt, from 8/30; with a new reason at most 9%, from 1 reason) would do that with p = 9.1e-8, under 2.0e-3 (0.01 over 5 quarantined tests) |

## Detection (offline, retries arm)

Runs from the onset to the first quarantine (1 = the onset run); - = never.

| detector | activate | node: reserves the last items under load | node: debounces the search input | py: test_fetches_the_catalog | py: test_looks_up_a_price | py: test_totals_items | rust: stock_survives_concurrent_updates | web: opens the menu | recall | precision | false positives |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| retries only | 2 | 10 | 5 | 9 | 11 | 2 | 10 | 6 | 1.00 | 1.00 | - |
| first attempts across runs | 2 | 10 | 5 | 9 | 11 | 3 | 10 | 6 | 1.00 | 1.00 | - |
| both (pts) | 2 | 10 | 5 | 9 | 11 | 2 | 10 | 6 | 1.00 | 1.00 | - |
| retries only | 3 | 14 | 8 | - | 16 | 4 | 11 | 10 | 0.86 | 1.00 | - |
| first attempts across runs | 3 | 14 | 8 | - | 16 | 4 | 11 | 10 | 0.86 | 1.00 | - |
| both (pts) | 3 | 14 | 8 | - | 16 | 4 | 11 | 10 | 0.86 | 1.00 | - |

## Quarantine (quarantine arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 20– |
| py: test_looks_up_a_price | flaky | 20– |
| web: opens the menu | flaky | 4– |
| node: reserves the last items under load | flaky | 7–17, 35– |
| rust: stock_survives_concurrent_updates | flaky | 8–39, 55– |
| py: test_fetches_the_catalog | flaky | 16–54 |
| node: debounces the search input | flaky | 16–31 |

The fixed debounce test came out at run 31 (7 runs after the fix at run 25).

## Changepoints (quarantine arm)

| test | at run | found at run | before → after | sources changed |
|---|---:|---:|---|---|
| py: test_totals_items | 37 | 55 | 0.2 → 0.82 | no |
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
| web: opens the menu | yes | 15 | 1-55 flaky 20/55 |
