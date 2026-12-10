# flaky-sim 2026-12-10

55 runs per arm; py: stale cache from run 15; node: deadline fixed from run 25; node: cart broken in runs 30-34; rust: RESTOCK broken in runs 35-39; node: a harmless change from run 42; web: menu broken in runs 46-50.

## Runs

Failed by flakes: runs with a FAILED verdict of a test the code did not break at the time.

| arm | failed by flakes | without retries, failed by flakes | failed runs outside the breaks | retry attempts | past the suites' retries | retries of quarantined tests | exonerated | of those, not enough to tell | total time |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| quarantine | 0 | 46 | 0 | 49 | 2 | 5 | 62 | 0 | 143.6s |
| quarantine-nowatch | 1 | 43 | 1 | 39 | 0 | 0 | 78 | 0 | 139.8s |
| retries | 11 | 45 | 6 | 142 | 0 | 93 | 0 | 0 | 211.7s |

quarantine: failed by flakes: none

quarantine-nowatch: failed by flakes: py: test_totals_items (runs 15)

retries: failed by flakes: web: opens the menu (runs 2, 31); py: test_looks_up_a_price (runs 23); py: test_totals_items (runs 30, 39, 43, 46, 49, 51, 53, 55)

## The breaks

Runs the break failed (a FAILED verdict of a broken test), of the runs it lasted; first caught: 1 = its first run.

| break | runs | tests | arm | quarantined at its start | runs it failed | first caught |
|---|---|---|---|---|---:|---:|
| node | 30–34 | node: reserves the last items under load | quarantine | node: reserves the last items under load | 5 / 5 | 1 |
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
| quarantine | 30 | node: reserves the last items under load | yes (its run 1) | 5 | quarantined since #15, but 5 attempts failed in a row on code it has not passed on: the flake (at most 32% per attempt, from 6/32) would do that with p = 3.5e-3 |
| quarantine | 31 | node: reserves the last items under load | yes (its run 2) | 1 | quarantined since #15, but 6 attempts failed in a row on code it has not passed on: the flake (at most 32% per attempt, from 6/32) would do that with p = 1.1e-3 |
| quarantine | 32 | node: reserves the last items under load | yes (its run 3) | 1 | quarantined since #15, but 7 attempts failed in a row on code it has not passed on: the flake (at most 32% per attempt, from 6/32) would do that with p = 3.7e-4 |
| quarantine | 33 | node: reserves the last items under load | yes (its run 4) | 1 | quarantined since #15, but 8 attempts failed in a row on code it has not passed on: the flake (at most 32% per attempt, from 6/32) would do that with p = 1.2e-4 |
| quarantine | 34 | node: reserves the last items under load | yes (its run 5) | 1 | quarantined since #15, but 9 attempts failed in a row on code it has not passed on: the flake (at most 32% per attempt, from 6/32) would do that with p = 3.9e-5 |
| quarantine | 46 | web: opens the menu | yes (its run 1) | 2 | quarantined since #5, but 2 attempts failed in a row on code it has not passed on, 2 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would do that with p = 8.1e-3 |
| quarantine | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #5, but 3 attempts failed in a row on code it has not passed on, 3 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would do that with p = 7.3e-4 |
| quarantine | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #5, but 4 attempts failed in a row on code it has not passed on, 3 with a reason it has not failed with: the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would do that with p = 3.8e-4 |
| quarantine | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #5, but 5 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would do that with p = 3.4e-5 |
| quarantine | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #5, but 6 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would do that with p = 3.0e-6 |

## Detection (offline, retries arm)

Runs from the onset to the first quarantine (1 = the onset run); - = never.

| detector | activate | node: reserves the last items under load | node: debounces the search input | py: test_fetches_the_catalog | py: test_looks_up_a_price | py: test_totals_items | rust: stock_survives_concurrent_updates | web: opens the menu | recall | precision | false positives |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| retries only | 2 | 15 | 10 | 17 | 5 | 3 | 52 | 7 | 1.00 | 1.00 | - |
| first attempts across runs | 2 | 15 | 10 | 17 | 5 | 3 | 52 | 4 | 1.00 | 1.00 | - |
| both (pts) | 2 | 15 | 10 | 17 | 5 | 3 | 52 | 4 | 1.00 | 1.00 | - |
| retries only | 3 | 17 | 14 | 18 | 10 | 6 | - | 9 | 0.86 | 1.00 | - |
| first attempts across runs | 3 | 17 | 14 | 18 | 9 | 6 | - | 7 | 0.86 | 1.00 | - |
| both (pts) | 3 | 17 | 14 | 18 | 9 | 6 | - | 7 | 0.86 | 1.00 | - |

## Quarantine (quarantine arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 17– |
| web: opens the menu | flaky | 5– |
| node: reserves the last items under load | flaky | 15– |
| py: test_looks_up_a_price | flaky | 18–29, 35– |
| py: test_fetches_the_catalog | flaky | 5–15, 39– |
| rust: stock_survives_concurrent_updates | flaky | 25–35, 53– |
| node: debounces the search input | flaky | 9–26 |

The fixed debounce test came out at run 26 (2 runs after the fix at run 25).

## Changepoints (quarantine arm)

| test | at run | found at run | before → after | sources changed |
|---|---:|---:|---|---|
| py: test_totals_items | 16 | 23 | 0.02 → 0.69 | no |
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
| web: opens the menu | yes | 22 | 1-55 flaky 27/55 |
