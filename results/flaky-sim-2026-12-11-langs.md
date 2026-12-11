# flaky-sim 2026-12-11

55 runs per arm; py: stale cache from run 15; node: deadline fixed from run 25; node: cart broken in runs 30-34; rust: RESTOCK broken in runs 35-39; moonbit: RESTOCK broken in runs 35-39; ocaml: restock_by broken in runs 35-39; node: a harmless change from run 42; web: menu broken in runs 46-50.

## Runs

Failed by flakes: runs with a FAILED verdict of a test the code did not break at the time.

| arm | failed by flakes | without retries, failed by flakes | failed runs outside the breaks | retry attempts | past the suites' retries | retries of quarantined tests | exonerated | of those, not enough to tell | sources per test | quarantined, on new code | flake evidence | total time |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| quarantine | 0 | 49 | 0 | 92 | 2 | 5 | 71 | 0 | 1.7 | 7 | 105 | 181.8s |
| quarantine-files | 3 | 45 | 3 | 80 | 8 | 14 | 66 | 0 | 2.3 | 13 | 88 | 168.4s |
| retries | 9 | 46 | 5 | 167 | 0 | 93 | 0 | 0 | 1.67 | 12 | 88 | 218.2s |

quarantine: failed by flakes: none

quarantine-files: failed by flakes: node: debounces the search input (runs 6); web: opens the menu (runs 7); py: test_totals_items (runs 19)

retries: failed by flakes: moonbit: survives concurrent updates (runs 12); py: test_totals_items (runs 29, 40, 41, 42, 49, 50); py: test_looks_up_a_price (runs 35, 38)

## The breaks

Runs the break failed (a FAILED verdict of a broken test), of the runs it lasted; first caught: 1 = its first run.

| break | runs | tests | arm | quarantined at its start | runs it failed | first caught |
|---|---|---|---|---|---:|---:|
| node | 30–34 | node: reserves the last items under load | quarantine | no | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | quarantine-files | node: reserves the last items under load | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | retries | node: reserves the last items under load | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice, moonbit: restock adds, ocaml: restock adds | quarantine | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice, moonbit: restock adds, ocaml: restock adds | quarantine-files | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice, moonbit: restock adds, ocaml: restock adds | retries | no | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine | web: opens the menu | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine-files | web: opens the menu | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | retries | web: opens the menu | 5 / 5 | 1 |

## The watch's alarms

| arm | run | test | a real break | attempts | note |
|---|---:|---|---|---:|---|
| quarantine | 46 | web: opens the menu | yes (its run 1) | 5 | quarantined since #7, but 5 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 41% per attempt, from 8/30; with a new reason at most 9%, from 1 reason) would fail the 4 after the one that opened the watch with p = 6.5e-5, under 1.2e-4 (watch #2, LOND: 0.01 × γ(2) × 1, 0 breaks alarmed before it) |
| quarantine | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #7, but 6 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #7, but 7 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with, and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #7, but 8 attempts failed in a row on code it has not passed on, 7 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #7, but 9 attempts failed in a row on code it has not passed on, 8 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed), and watch #2 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 30 | node: reserves the last items under load | yes (its run 1) | 8 | quarantined since #8, but 8 attempts failed in a row on code it has not passed on: the flake (at most 30% per attempt, from 5/31) would fail the 7 after the one that opened the watch with p = 2.0e-4, under 5.5e-4 (watch #1, LOND: 0.01 × γ(1) × 1, 0 breaks alarmed before it) |
| quarantine-files | 31 | node: reserves the last items under load | yes (its run 2) | 1 | quarantined since #8, but 9 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 32 | node: reserves the last items under load | yes (its run 3) | 1 | quarantined since #8, but 10 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 33 | node: reserves the last items under load | yes (its run 4) | 1 | quarantined since #8, but 11 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 34 | node: reserves the last items under load | yes (its run 5) | 1 | quarantined since #8, but 12 attempts failed in a row on code it has not passed on, and watch #1 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 46 | web: opens the menu | yes (its run 1) | 6 | quarantined since #7, but 6 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 34% per attempt, from 6/30; with a new reason at most 9%, from 1 reason) would fail the 5 after the one that opened the watch with p = 2.1e-5, under 1.7e-4 (watch #4, LOND: 0.01 × γ(4) × 2, 1 break alarmed before it) |
| quarantine-files | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #7, but 7 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with, and watch #4 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #7, but 8 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with, and watch #4 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #7, but 9 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with, and watch #4 raised an alarm on this code: a known break, not watched again |
| quarantine-files | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #7, but 10 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with, and watch #4 raised an alarm on this code: a known break, not watched again |

## Detection (offline, retries arm)

Runs from the onset to the first quarantine (1 = the onset run); - = never.

| detector | activate | node: reserves the last items under load | node: debounces the search input | py: test_fetches_the_catalog | py: test_looks_up_a_price | py: test_totals_items | rust: stock_survives_concurrent_updates | web: opens the menu | moonbit: survives concurrent updates | ocaml: survives concurrent updates | recall | precision | false positives |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| retries only | 2 | 18 | 3 | 11 | 8 | 4 | 8 | 5 | 11 | 14 | 1.00 | 1.00 | - |
| first attempts across runs | 2 | 18 | 3 | 11 | 8 | 4 | 8 | 5 | 11 | 14 | 1.00 | 1.00 | - |
| both (pts) | 2 | 18 | 3 | 11 | 8 | 4 | 8 | 5 | 11 | 14 | 1.00 | 1.00 | - |
| first attempts across runs, each test's files' digest | 2 | 18 | 3 | 11 | 8 | 4 | 8 | 5 | 11 | 14 | 1.00 | 1.00 | - |
| both (pts), each test's files' digest | 2 | 18 | 3 | 11 | 8 | 4 | 8 | 5 | 11 | 14 | 1.00 | 1.00 | - |
| retries only | 3 | 22 | 4 | 17 | 9 | 5 | 15 | 33 | 15 | 28 | 1.00 | 1.00 | - |
| first attempts across runs | 3 | 22 | 4 | 17 | 9 | 5 | 15 | 33 | 12 | 28 | 1.00 | 1.00 | - |
| both (pts) | 3 | 22 | 4 | 17 | 9 | 5 | 15 | 33 | 12 | 28 | 1.00 | 1.00 | - |
| first attempts across runs, each test's files' digest | 3 | 22 | 4 | 17 | 9 | 5 | 15 | 33 | 12 | 28 | 1.00 | 1.00 | - |
| both (pts), each test's files' digest | 3 | 22 | 4 | 17 | 9 | 5 | 15 | 33 | 12 | 28 | 1.00 | 1.00 | - |

## Each test's digest or another (offline, retries arm)

The retries arm's outcomes, with the sources as recorded (each test's, by line) and with the quarantine-suite arm's (the suite's) or the quarantine-files arm's (each test's files, whole) at the same run. On new code: verdicts of quarantined tests on code they had not passed on; failed first: of those, the first attempt failed (the watch retries it).

| digest | flake evidence | on new code | outside the breaks | failed first | outside the breaks |
|---|---:|---:|---:|---:|---:|
| each test's | 88 | 12 | 2 | 10 | 0 |
| each test's files | 88 | 14 | 4 | 10 | 0 |

each test's: on new code outside the breaks: run 25 node: debounces the search input; run 35 rust: stock_survives_concurrent_updates

each test's files: on new code outside the breaks: run 15 py: test_fetches_the_catalog; run 25 node: debounces the search input; run 35 rust: stock_survives_concurrent_updates; run 42 node: reserves the last items under load

## Quarantine (quarantine arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 16– |
| web: opens the menu | flaky | 7– |
| py: test_looks_up_a_price | flaky | 28– |
| rust: stock_survives_concurrent_updates | flaky | 8–21, 24–52 |
| moonbit: survives concurrent updates | flaky | 5–34, 39– |
| ocaml: survives concurrent updates | flaky | 11–35, 37–50, 52– |
| node: reserves the last items under load | flaky | 11–21, 38– |
| py: test_fetches_the_catalog | flaky | 12–22, 51– |
| node: debounces the search input | flaky | 6–16, 24–34 |

## Quarantine (quarantine-files arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 21– |
| py: test_looks_up_a_price | flaky | 20– |
| moonbit: survives concurrent updates | flaky | 3– |
| ocaml: survives concurrent updates | flaky | 11– |
| web: opens the menu | flaky | 7– |
| rust: stock_survives_concurrent_updates | flaky | 20–30, 35– |
| node: reserves the last items under load | flaky | 8– |
| py: test_fetches_the_catalog | flaky | 30–40 |
| node: debounces the search input | flaky | 6–16 |

The fixed debounce test came out at run 34 (10 runs after the fix at run 25).

## Changepoints (quarantine arm)

| test | at run | found at run | before → after | sources changed |
|---|---:|---:|---|---|
| py: test_totals_items | 15 | 19 | 0.02 → 0.53 | yes |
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
| node: reserves the last items under load | yes | 5 | 1-55 flaky 10/55 |
| rust: tests > restock_adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| rust: restock_twice | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| moonbit: restock adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| ocaml: restock adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| web: opens the menu | yes | 17 | 1-55 flaky 22/55 |
