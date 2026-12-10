# flaky-sim 2026-12-10

55 runs per arm; py: stale cache from run 15; node: deadline fixed from run 25; node: cart broken in runs 30-34; rust: RESTOCK broken in runs 35-39; node: a harmless change from run 42; web: menu broken in runs 46-50.

## Runs

Failed by flakes: runs with a FAILED verdict of a test the code did not break at the time.

| arm | failed by flakes | without retries, failed by flakes | failed runs outside the breaks | retry attempts | past the suites' retries | retries of quarantined tests | exonerated | of those, not enough to tell | sources per test | quarantined, on new code | flake evidence | total time |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| quarantine | 0 | 42 | 0 | 55 | 9 | 13 | 54 | 0 | 2.37 | 11 | 73 | 160.8s |
| quarantine-bonferroni | 0 | 44 | 0 | 53 | 1 | 3 | 59 | 0 | 2.37 | 7 | 76 | 153s |
| retries | 7 | 41 | 5 | 120 | 0 | 81 | 0 | 0 | 2.37 | 12 | 61 | 201.1s |

quarantine: failed by flakes: none

quarantine-bonferroni: failed by flakes: none

retries: failed by flakes: py: test_totals_items (runs 15, 23, 24, 37, 43); py: test_looks_up_a_price (runs 39); web: opens the menu (runs 52)

## The breaks

Runs the break failed (a FAILED verdict of a broken test), of the runs it lasted; first caught: 1 = its first run.

| break | runs | tests | arm | quarantined at its start | runs it failed | first caught |
|---|---|---|---|---|---:|---:|
| node | 30–34 | node: reserves the last items under load | quarantine | node: reserves the last items under load | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | quarantine-bonferroni | no | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | retries | node: reserves the last items under load | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice | quarantine | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice | quarantine-bonferroni | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice | retries | no | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine | web: opens the menu | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine-bonferroni | web: opens the menu | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | retries | web: opens the menu | 5 / 5 | 1 |

## The watch's alarms

| arm | run | test | a real break | attempts | note |
|---|---:|---|---|---:|---|
| quarantine | 30 | node: reserves the last items under load | yes (its run 1) | 8 | quarantined since #6, but 8 attempts failed in a row on code it has not passed on: the flake (at most 33% per attempt, from 6/31) would fail the 7 after the one that opened the watch with p = 4.5e-4, under 5.5e-4 (watch #1, LOND: 0.01 × γ(1) × 1, 0 alarms before it) |
| quarantine | 31 | node: reserves the last items under load | yes (its run 2) | 1 | quarantined since #6, but 9 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 32 | node: reserves the last items under load | yes (its run 3) | 1 | quarantined since #6, but 10 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 33 | node: reserves the last items under load | yes (its run 4) | 1 | quarantined since #6, but 11 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 34 | node: reserves the last items under load | yes (its run 5) | 1 | quarantined since #6, but 12 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 46 | web: opens the menu | yes (its run 1) | 7 | quarantined since #2, but 7 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 58% per attempt, from 13/30; with a new reason at most 9%, from 1 reason) would fail the 6 after the one that opened the watch with p = 2.2e-5, under 2.4e-4 (watch #2, LOND: 0.01 × γ(2) × 2, 1 alarm before it) |
| quarantine | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #2, but 8 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #2, but 9 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with, and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #2, but 10 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with, and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #2, but 11 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine-bonferroni | 46 | web: opens the menu | yes (its run 1) | 4 | quarantined since #5, but 4 attempts failed in a row on code it has not passed on, 3 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would fail them with p = 3.5e-4, under 1.7e-3 (0.01 over 6 quarantined tests) |
| quarantine-bonferroni | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #5, but 5 attempts failed in a row on code it has not passed on, 3 with a reason it has not failed with: the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would fail them with p = 1.8e-4, under 1.7e-3 (0.01 over 6 quarantined tests) |
| quarantine-bonferroni | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #5, but 6 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would fail them with p = 1.6e-5, under 1.7e-3 (0.01 over 6 quarantined tests) |
| quarantine-bonferroni | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #5, but 7 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with: the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would fail them with p = 8.3e-6, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine-bonferroni | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #5, but 8 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would fail them with p = 7.3e-7, under 2.0e-3 (0.01 over 5 quarantined tests) |

## Detection (offline, retries arm)

Runs from the onset to the first quarantine (1 = the onset run); - = never.

| detector | activate | node: reserves the last items under load | node: debounces the search input | py: test_fetches_the_catalog | py: test_looks_up_a_price | py: test_totals_items | rust: stock_survives_concurrent_updates | web: opens the menu | recall | precision | false positives |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| retries only | 2 | 26 | 16 | - | 2 | 5 | 4 | 6 | 0.86 | 1.00 | - |
| first attempts across runs | 2 | 26 | 16 | - | 3 | 3 | 4 | 6 | 0.86 | 1.00 | - |
| both (pts) | 2 | 26 | 16 | - | 2 | 3 | 4 | 6 | 0.86 | 1.00 | - |
| retries only | 3 | 29 | - | - | 4 | 12 | 20 | 7 | 0.71 | 1.00 | - |
| first attempts across runs | 3 | 29 | - | - | 4 | 5 | 20 | 7 | 0.71 | 1.00 | - |
| both (pts) | 3 | 29 | - | - | 4 | 5 | 20 | 7 | 0.71 | 1.00 | - |

## Quarantine (quarantine arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 21– |
| web: opens the menu | flaky | 2– |
| py: test_looks_up_a_price | flaky | 16– |
| rust: stock_survives_concurrent_updates | flaky | 18–28, 37–51 |
| node: reserves the last items under load | flaky | 6– |
| py: test_fetches_the_catalog | flaky | 23–38 |
| node: debounces the search input | flaky | 3–14 |

The fixed debounce test came out at run - (- runs after the fix at run 25).

## Changepoints (quarantine arm)

| test | at run | found at run | before → after | sources changed |
|---|---:|---:|---|---|
| py: test_totals_items | 20 | 23 | 0.02 → 0.44 | no |
| rust: tests > restock_adds | 35 | 37 | 0.01 → 0.91 | yes |
| rust: tests > restock_adds | 40 | 52 | 0.91 → 0.02 | yes |
| rust: restock_twice | 35 | 37 | 0.01 → 0.91 | yes |
| rust: restock_twice | 40 | 52 | 0.91 → 0.02 | yes |

## The broken tests (quarantine arm)

| test | quarantined | evidence | segments |
|---|---|---:|---|
| node: reserves the last items under load | yes | 9 | 1-55 flaky 14/55 |
| rust: tests > restock_adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| rust: restock_twice | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| web: opens the menu | yes | 20 | 1-55 flaky 25/55 |
