# flaky-sim 2026-12-11

55 runs per arm; py: stale cache from run 15; node: deadline fixed from run 25; node: cart broken in runs 30-34; rust: RESTOCK broken in runs 35-39; node: a harmless change from run 42; web: menu broken in runs 46-50.

## Runs

Failed by flakes: runs with a FAILED verdict of a test the code did not break at the time.

| arm | failed by flakes | without retries, failed by flakes | failed runs outside the breaks | retry attempts | past the suites' retries | retries of quarantined tests | exonerated | of those, not enough to tell | sources per test | quarantined, on new code | flake evidence | total time |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| quarantine | 0 | 44 | 0 | 53 | 8 | 12 | 60 | 0 | 1.81 | 10 | 79 | 149.8s |
| quarantine-files | 1 | 44 | 1 | 52 | 6 | 10 | 51 | 0 | 2.37 | 12 | 67 | 148.2s |
| retries | 10 | 46 | 7 | 152 | 0 | 104 | 0 | 0 | 1.81 | 11 | 83 | 183.4s |

quarantine: failed by flakes: none

quarantine-files: failed by flakes: node: debounces the search input (runs 4)

retries: failed by flakes: web: opens the menu (runs 12); py: test_totals_items (runs 19, 21, 26, 41, 53); rust: stock_survives_concurrent_updates (runs 30); py: test_fetches_the_catalog (runs 33); py: test_looks_up_a_price (runs 36, 55)

## The breaks

Runs the break failed (a FAILED verdict of a broken test), of the runs it lasted; first caught: 1 = its first run.

| break | runs | tests | arm | quarantined at its start | runs it failed | first caught |
|---|---|---|---|---|---:|---:|
| node | 30–34 | node: reserves the last items under load | quarantine | node: reserves the last items under load | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | quarantine-files | node: reserves the last items under load | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | retries | node: reserves the last items under load | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice | quarantine | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice | quarantine-files | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice | retries | no | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine | web: opens the menu | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine-files | web: opens the menu | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | retries | web: opens the menu | 5 / 5 | 1 |

## The watch's alarms

| arm | run | test | a real break | attempts | note |
|---|---:|---|---|---:|---|
| quarantine | 30 | node: reserves the last items under load | yes (its run 1) | 8 | quarantined since #21, but 8 attempts failed in a row on code it has not passed on: the flake (at most 31% per attempt, from 6/33) would fail the 7 after the one that opened the watch with p = 3.1e-4, under 5.5e-4 (watch #1, LOND: 0.01 × γ(1) × 1, 0 breaks alarmed before it) |
| quarantine | 31 | node: reserves the last items under load | yes (its run 2) | 1 | quarantined since #21, but 9 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 32 | node: reserves the last items under load | yes (its run 3) | 1 | quarantined since #21, but 10 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 33 | node: reserves the last items under load | yes (its run 4) | 1 | quarantined since #21, but 11 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 34 | node: reserves the last items under load | yes (its run 5) | 1 | quarantined since #21, but 12 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine | 46 | web: opens the menu | yes (its run 1) | 6 | quarantined since #4, but 6 attempts failed in a row on code it has not passed on, 3 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 45% per attempt, from 9/30; with a new reason at most 9%, from 1 reason) would fail the 5 after the one that opened the watch with p = 1.5e-4, under 2.4e-4 (watch #2, LOND: 0.01 × γ(2) × 2, 1 break alarmed before it) |
| quarantine | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #4, but 7 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #4, but 8 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with, and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #4, but 9 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with, and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #4, but 10 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 30 | node: reserves the last items under load | yes (its run 1) | 7 | quarantined since #23, but 7 attempts failed in a row on code it has not passed on: the flake (at most 24% per attempt, from 4/33) would fail the 6 after the one that opened the watch with p = 2.1e-4, under 5.5e-4 (watch #1, LOND: 0.01 × γ(1) × 1, 0 breaks alarmed before it) |
| quarantine-files | 31 | node: reserves the last items under load | yes (its run 2) | 1 | quarantined since #23, but 8 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 32 | node: reserves the last items under load | yes (its run 3) | 1 | quarantined since #23, but 9 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 33 | node: reserves the last items under load | yes (its run 4) | 1 | quarantined since #23, but 10 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 34 | node: reserves the last items under load | yes (its run 5) | 1 | quarantined since #23, but 11 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 46 | web: opens the menu | yes (its run 1) | 5 | quarantined since #5, but 5 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 55% per attempt, from 12/30; with a new reason at most 9%, from 1 reason) would fail the 4 after the one that opened the watch with p = 6.0e-5, under 2.4e-4 (watch #2, LOND: 0.01 × γ(2) × 2, 1 break alarmed before it) |
| quarantine-files | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #5, but 6 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #5, but 7 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with, and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #5, but 8 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with, and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #5, but 9 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |

## Detection (offline, retries arm)

Runs from the onset to the first quarantine (1 = the onset run); - = never.

| detector | activate | node: reserves the last items under load | node: debounces the search input | py: test_fetches_the_catalog | py: test_looks_up_a_price | py: test_totals_items | rust: stock_survives_concurrent_updates | web: opens the menu | recall | precision | false positives |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| retries only | 2 | 6 | 2 | 37 | 4 | 9 | 5 | 2 | 1.00 | 1.00 | - |
| first attempts across runs | 2 | 6 | 4 | 33 | 4 | 5 | 5 | 3 | 1.00 | 1.00 | - |
| both (pts) | 2 | 6 | 2 | 33 | 4 | 5 | 5 | 2 | 1.00 | 1.00 | - |
| first attempts across runs, each test's files' digest | 2 | 6 | 4 | 33 | 4 | 5 | 5 | 3 | 1.00 | 1.00 | - |
| both (pts), each test's files' digest | 2 | 6 | 2 | 33 | 4 | 5 | 5 | 2 | 1.00 | 1.00 | - |
| retries only | 3 | 16 | 3 | 40 | 5 | 10 | 8 | 6 | 1.00 | 1.00 | - |
| first attempts across runs | 3 | 16 | 4 | 37 | 5 | 7 | 8 | 6 | 1.00 | 1.00 | - |
| both (pts) | 3 | 16 | 3 | 37 | 5 | 7 | 8 | 6 | 1.00 | 1.00 | - |
| first attempts across runs, each test's files' digest | 3 | 16 | 4 | 37 | 5 | 7 | 8 | 6 | 1.00 | 1.00 | - |
| both (pts), each test's files' digest | 3 | 16 | 3 | 37 | 5 | 7 | 8 | 6 | 1.00 | 1.00 | - |

## Each test's digest or another (offline, retries arm)

The retries arm's outcomes, with the sources as recorded (each test's, by line) and with the quarantine-suite arm's (the suite's) or the quarantine-files arm's (each test's files, whole) at the same run. On new code: verdicts of quarantined tests on code they had not passed on; failed first: of those, the first attempt failed (the watch retries it).

| digest | flake evidence | on new code | outside the breaks | failed first | outside the breaks |
|---|---:|---:|---:|---:|---:|
| each test's | 83 | 11 | 1 | 10 | 0 |
| each test's files | 83 | 12 | 2 | 10 | 0 |

each test's: on new code outside the breaks: run 35 rust: stock_survives_concurrent_updates

each test's files: on new code outside the breaks: run 35 rust: stock_survives_concurrent_updates; run 42 node: reserves the last items under load

## Quarantine (quarantine arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 17– |
| py: test_looks_up_a_price | flaky | 19– |
| rust: stock_survives_concurrent_updates | flaky | 6–26, 36–55 |
| node: reserves the last items under load | flaky | 5–15, 21– |
| web: opens the menu | flaky | 4– |
| py: test_fetches_the_catalog | flaky | 34–44 |
| node: debounces the search input | flaky | 4–23 |

## Quarantine (quarantine-files arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 17– |
| web: opens the menu | flaky | 5– |
| py: test_looks_up_a_price | flaky | 23– |
| node: reserves the last items under load | flaky | 23– |
| rust: stock_survives_concurrent_updates | flaky | 13–29, 51– |
| node: debounces the search input | flaky | 4–33 |
| py: test_fetches_the_catalog | flaky | 24–34 |

The fixed debounce test came out at run - (- runs after the fix at run 25).

## Changepoints (quarantine arm)

| test | at run | found at run | before → after | sources changed |
|---|---:|---:|---|---|
| py: test_totals_items | 16 | 25 | 0.02 → 0.6 | no |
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
| web: opens the menu | yes | 14 | 1-55 flaky 19/55 |
