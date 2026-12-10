# flaky-sim 2026-12-10

55 runs per arm; py: stale cache from run 15; node: deadline fixed from run 25; node: cart broken in runs 30-34; rust: RESTOCK broken in runs 35-39; node: a harmless change from run 42; web: menu broken in runs 46-50.

## Runs

Failed by flakes: runs with a FAILED verdict of a test the code did not break at the time.

| arm | failed by flakes | without retries, failed by flakes | failed runs outside the breaks | retry attempts | past the suites' retries | retries of quarantined tests | exonerated | of those, not enough to tell | sources per test | quarantined, on new code | flake evidence | total time |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| quarantine | 1 | 42 | 1 | 96 | 38 | 58 | 64 | 0 | 2.37 | 13 | 78 | 251s |
| quarantine-bonferroni | 0 | 37 | 0 | 54 | 4 | 9 | 47 | 0 | 2.37 | 12 | 70 | 157.6s |
| retries | 7 | 41 | 6 | 126 | 0 | 86 | 0 | 0 | 2.37 | 12 | 66 | 212.2s |

quarantine: failed by flakes: py: test_looks_up_a_price (runs 16)

quarantine-bonferroni: failed by flakes: none

retries: failed by flakes: py: test_totals_items (runs 20, 43, 51, 54); web: opens the menu (runs 20, 34, 40); rust: stock_survives_concurrent_updates (runs 23)

## The breaks

Runs the break failed (a FAILED verdict of a broken test), of the runs it lasted; first caught: 1 = its first run.

| break | runs | tests | arm | quarantined at its start | runs it failed | first caught |
|---|---|---|---|---|---:|---:|
| node | 30–34 | node: reserves the last items under load | quarantine | node: reserves the last items under load | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | quarantine-bonferroni | node: reserves the last items under load | 5 / 5 | 1 |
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
| quarantine | 30 | node: reserves the last items under load | yes (its run 1) | 8 | quarantined since #13, but 8 attempts failed in a row on code it has not passed on: the flake (at most 30% per attempt, from 5/31) would fail the 7 after the one that opened the watch with p = 2.0e-4, under 5.5e-4 (watch #1, LOND: 0.01 × γ(1) × 1, 0 alarms before it) |
| quarantine | 31 | node: reserves the last items under load | yes (its run 2) | 8 | quarantined since #13, but 16 attempts failed in a row on code it has not passed on: the flake (at most 30% per attempt, from 5/31) would fail the 7 after the one that opened the watch with p = 2.0e-4, under 2.4e-4 (watch #2, LOND: 0.01 × γ(2) × 2, 1 alarm before it) |
| quarantine | 32 | node: reserves the last items under load | yes (its run 3) | 8 | quarantined since #13, but 24 attempts failed in a row on code it has not passed on: the flake (at most 30% per attempt, from 5/31) would fail the 7 after the one that opened the watch with p = 2.0e-4, under 3.0e-4 (watch #3, LOND: 0.01 × γ(3) × 3, 2 alarms before it) |
| quarantine | 33 | node: reserves the last items under load | yes (its run 4) | 8 | quarantined since #13, but 32 attempts failed in a row on code it has not passed on: the flake (at most 30% per attempt, from 5/31) would fail the 7 after the one that opened the watch with p = 2.0e-4, under 3.4e-4 (watch #4, LOND: 0.01 × γ(4) × 4, 3 alarms before it) |
| quarantine | 34 | node: reserves the last items under load | yes (its run 5) | 8 | quarantined since #13, but 40 attempts failed in a row on code it has not passed on: the flake (at most 30% per attempt, from 5/31) would fail the 7 after the one that opened the watch with p = 2.0e-4, under 3.6e-4 (watch #5, LOND: 0.01 × γ(5) × 5, 4 alarms before it) |
| quarantine | 46 | web: opens the menu | yes (its run 1) | 5 | quarantined since #5, but 5 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would fail the 4 after the one that opened the watch with p = 6.0e-5, under 3.7e-4 (watch #6, LOND: 0.01 × γ(6) × 6, 5 alarms before it) |
| quarantine | 47 | web: opens the menu | yes (its run 2) | 5 | quarantined since #5, but 10 attempts failed in a row on code it has not passed on, 7 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would fail the 4 after the one that opened the watch with p = 3.5e-4, under 3.8e-4 (watch #7, LOND: 0.01 × γ(7) × 7, 6 alarms before it) |
| quarantine | 48 | web: opens the menu | yes (its run 3) | 5 | quarantined since #5, but 15 attempts failed in a row on code it has not passed on, 11 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would fail the 4 after the one that opened the watch with p = 6.0e-5, under 3.9e-4 (watch #8, LOND: 0.01 × γ(8) × 8, 7 alarms before it) |
| quarantine | 49 | web: opens the menu | yes (its run 4) | 6 | quarantined since #5, but 21 attempts failed in a row on code it has not passed on, 15 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would fail the 5 after the one that opened the watch with p = 1.8e-4, under 3.9e-4 (watch #9, LOND: 0.01 × γ(9) × 9, 8 alarms before it) |
| quarantine | 50 | web: opens the menu | yes (its run 5) | 7 | quarantined since #5, but 28 attempts failed in a row on code it has not passed on, 19 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 52% per attempt, from 11/30; with a new reason at most 9%, from 1 reason) would fail the 6 after the one that opened the watch with p = 9.5e-5, under 4.0e-4 (watch #10, LOND: 0.01 × γ(10) × 10, 9 alarms before it) |
| quarantine-bonferroni | 30 | node: reserves the last items under load | yes (its run 1) | 6 | quarantined since #28, but 6 attempts failed in a row on code it has not passed on: the flake (at most 31% per attempt, from 6/33) would fail them with p = 9.7e-4, under 1.4e-3 (0.01 over 7 quarantined tests) |
| quarantine-bonferroni | 31 | node: reserves the last items under load | yes (its run 2) | 1 | quarantined since #28, but 7 attempts failed in a row on code it has not passed on: the flake (at most 31% per attempt, from 6/33) would fail them with p = 3.1e-4, under 1.4e-3 (0.01 over 7 quarantined tests) |
| quarantine-bonferroni | 32 | node: reserves the last items under load | yes (its run 3) | 1 | quarantined since #28, but 8 attempts failed in a row on code it has not passed on: the flake (at most 31% per attempt, from 6/33) would fail them with p = 9.6e-5, under 1.4e-3 (0.01 over 7 quarantined tests) |
| quarantine-bonferroni | 33 | node: reserves the last items under load | yes (its run 4) | 1 | quarantined since #28, but 9 attempts failed in a row on code it has not passed on: the flake (at most 31% per attempt, from 6/33) would fail them with p = 3.0e-5, under 1.4e-3 (0.01 over 7 quarantined tests) |
| quarantine-bonferroni | 34 | node: reserves the last items under load | yes (its run 5) | 1 | quarantined since #28, but 10 attempts failed in a row on code it has not passed on: the flake (at most 31% per attempt, from 6/33) would fail them with p = 9.6e-6, under 1.4e-3 (0.01 over 7 quarantined tests) |
| quarantine-bonferroni | 46 | web: opens the menu | yes (its run 1) | 4 | quarantined since #18, but 4 attempts failed in a row on code it has not passed on, 2 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 57% per attempt, from 13/31; with a new reason at most 9%, from 1 reason) would fail them with p = 2.4e-3, under 2.5e-3 (0.01 over 4 quarantined tests) |
| quarantine-bonferroni | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #18, but 5 attempts failed in a row on code it has not passed on, 3 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 57% per attempt, from 13/31; with a new reason at most 9%, from 1 reason) would fail them with p = 2.1e-4, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine-bonferroni | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #18, but 6 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 57% per attempt, from 13/31; with a new reason at most 9%, from 1 reason) would fail them with p = 1.8e-5, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine-bonferroni | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #18, but 7 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with: the flake (at most 57% per attempt, from 13/31; with a new reason at most 9%, from 1 reason) would fail them with p = 1.0e-5, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine-bonferroni | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #18, but 8 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 57% per attempt, from 13/31; with a new reason at most 9%, from 1 reason) would fail them with p = 8.7e-7, under 2.0e-3 (0.01 over 5 quarantined tests) |

## Detection (offline, retries arm)

Runs from the onset to the first quarantine (1 = the onset run); - = never.

| detector | activate | node: reserves the last items under load | node: debounces the search input | py: test_fetches_the_catalog | py: test_looks_up_a_price | py: test_totals_items | rust: stock_survives_concurrent_updates | web: opens the menu | recall | precision | false positives |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| retries only | 2 | 28 | 4 | 21 | 8 | 7 | 19 | 6 | 1.00 | 1.00 | - |
| first attempts across runs | 2 | 28 | 4 | 21 | 8 | 6 | 19 | 6 | 1.00 | 1.00 | - |
| both (pts) | 2 | 28 | 4 | 21 | 8 | 6 | 19 | 6 | 1.00 | 1.00 | - |
| retries only | 3 | 39 | 8 | 31 | 9 | 8 | 38 | 7 | 1.00 | 1.00 | - |
| first attempts across runs | 3 | 39 | 8 | 31 | 9 | 7 | 23 | 7 | 1.00 | 1.00 | - |
| both (pts) | 3 | 39 | 8 | 31 | 9 | 7 | 23 | 7 | 1.00 | 1.00 | - |

## Quarantine (quarantine arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 18– |
| py: test_looks_up_a_price | flaky | 18– |
| web: opens the menu | flaky | 5– |
| rust: stock_survives_concurrent_updates | flaky | 20– |
| py: test_fetches_the_catalog | flaky | 32– |
| node: reserves the last items under load | flaky | 13–51 |
| node: debounces the search input | flaky | 4–31 |

The fixed debounce test came out at run 31 (7 runs after the fix at run 25).

## Changepoints (quarantine arm)

| test | at run | found at run | before → after | sources changed |
|---|---:|---:|---|---|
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
| web: opens the menu | yes | 16 | 1-55 flaky 21/55 |
