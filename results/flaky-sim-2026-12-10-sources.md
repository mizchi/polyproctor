# flaky-sim 2026-12-10

55 runs per arm; py: stale cache from run 15; node: deadline fixed from run 25; node: cart broken in runs 30-34; rust: RESTOCK broken in runs 35-39; node: a harmless change from run 42; web: menu broken in runs 46-50.

## Runs

Failed by flakes: runs with a FAILED verdict of a test the code did not break at the time.

| arm | failed by flakes | without retries, failed by flakes | failed runs outside the breaks | retry attempts | past the suites' retries | retries of quarantined tests | exonerated | of those, not enough to tell | sources per test | quarantined, on new code | flake evidence | total time |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| quarantine | 1 | 41 | 1 | 52 | 3 | 7 | 44 | 0 | 2.37 | 14 | 67 | 162.9s |
| quarantine-suite | 0 | 46 | 0 | 48 | 2 | 6 | 56 | 0 | 2.89 | 13 | 76 | 154s |
| retries | 10 | 38 | 7 | 130 | 0 | 89 | 0 | 0 | 2.37 | 13 | 69 | 215.3s |

quarantine: failed by flakes: web: opens the menu (runs 5)

quarantine-suite: failed by flakes: none

retries: failed by flakes: web: opens the menu (runs 16, 31, 44); py: test_totals_items (runs 22, 23, 28, 29, 37, 52); node: reserves the last items under load (runs 39)

## The breaks

Runs the break failed (a FAILED verdict of a broken test), of the runs it lasted; first caught: 1 = its first run.

| break | runs | tests | arm | quarantined at its start | runs it failed | first caught |
|---|---|---|---|---|---:|---:|
| node | 30–34 | node: reserves the last items under load | quarantine | node: reserves the last items under load | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | quarantine-suite | node: reserves the last items under load | 5 / 5 | 1 |
| node | 30–34 | node: reserves the last items under load | retries | node: reserves the last items under load | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice | quarantine | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice | quarantine-suite | no | 5 / 5 | 1 |
| rust | 35–39 | rust: tests > restock_adds, rust: restock_twice | retries | no | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine | web: opens the menu | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | quarantine-suite | web: opens the menu | 5 / 5 | 1 |
| web | 46–50 | web: opens the menu | retries | web: opens the menu | 5 / 5 | 1 |

## The watch's alarms

| arm | run | test | a real break | attempts | note |
|---|---:|---|---|---:|---|
| quarantine | 30 | node: reserves the last items under load | yes (its run 1) | 5 | quarantined since #26, but 5 attempts failed in a row on code it has not passed on: the flake (at most 22% per attempt, from 3/31) would do that with p = 5.0e-4, under 1.7e-3 (0.01 over 6 quarantined tests) |
| quarantine | 31 | node: reserves the last items under load | yes (its run 2) | 1 | quarantined since #26, but 6 attempts failed in a row on code it has not passed on: the flake (at most 22% per attempt, from 3/31) would do that with p = 1.1e-4, under 1.7e-3 (0.01 over 6 quarantined tests) |
| quarantine | 32 | node: reserves the last items under load | yes (its run 3) | 1 | quarantined since #26, but 7 attempts failed in a row on code it has not passed on: the flake (at most 22% per attempt, from 3/31) would do that with p = 2.4e-5, under 1.7e-3 (0.01 over 6 quarantined tests) |
| quarantine | 33 | node: reserves the last items under load | yes (its run 4) | 1 | quarantined since #26, but 8 attempts failed in a row on code it has not passed on: the flake (at most 22% per attempt, from 3/31) would do that with p = 5.3e-6, under 1.7e-3 (0.01 over 6 quarantined tests) |
| quarantine | 34 | node: reserves the last items under load | yes (its run 5) | 1 | quarantined since #26, but 9 attempts failed in a row on code it has not passed on: the flake (at most 22% per attempt, from 3/31) would do that with p = 1.2e-6, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine | 46 | web: opens the menu | yes (its run 1) | 4 | quarantined since #5, but 4 attempts failed in a row on code it has not passed on, 3 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 38% per attempt, from 7/30; with a new reason at most 9%, from 1 reason) would do that with p = 2.6e-4, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #5, but 5 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 38% per attempt, from 7/30; with a new reason at most 9%, from 1 reason) would do that with p = 2.3e-5, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #5, but 6 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 38% per attempt, from 7/30; with a new reason at most 9%, from 1 reason) would do that with p = 2.0e-6, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #5, but 7 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 38% per attempt, from 7/30; with a new reason at most 9%, from 1 reason) would do that with p = 1.8e-7, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #5, but 8 attempts failed in a row on code it has not passed on, 7 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 38% per attempt, from 7/30; with a new reason at most 9%, from 1 reason) would do that with p = 1.6e-8, under 2.5e-3 (0.01 over 4 quarantined tests) |
| quarantine-suite | 30 | node: reserves the last items under load | yes (its run 1) | 5 | quarantined since #25, but 5 attempts failed in a row on code it has not passed on: the flake (at most 27% per attempt, from 5/34) would do that with p = 1.5e-3, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine-suite | 31 | node: reserves the last items under load | yes (its run 2) | 1 | quarantined since #25, but 6 attempts failed in a row on code it has not passed on: the flake (at most 27% per attempt, from 5/34) would do that with p = 4.1e-4, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine-suite | 32 | node: reserves the last items under load | yes (its run 3) | 1 | quarantined since #25, but 7 attempts failed in a row on code it has not passed on: the flake (at most 27% per attempt, from 5/34) would do that with p = 1.1e-4, under 2.0e-3 (0.01 over 5 quarantined tests) |
| quarantine-suite | 33 | node: reserves the last items under load | yes (its run 4) | 1 | quarantined since #25, but 8 attempts failed in a row on code it has not passed on: the flake (at most 27% per attempt, from 5/34) would do that with p = 3.1e-5, under 2.5e-3 (0.01 over 4 quarantined tests) |
| quarantine-suite | 34 | node: reserves the last items under load | yes (its run 5) | 1 | quarantined since #25, but 9 attempts failed in a row on code it has not passed on: the flake (at most 27% per attempt, from 5/34) would do that with p = 8.3e-6, under 2.5e-3 (0.01 over 4 quarantined tests) |
| quarantine-suite | 46 | web: opens the menu | yes (its run 1) | 3 | quarantined since #2, but 3 attempts failed in a row on code it has not passed on, 3 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 41% per attempt, from 8/30; with a new reason at most 9%, from 1 reason) would do that with p = 7.3e-4, under 1.7e-3 (0.01 over 6 quarantined tests) |
| quarantine-suite | 47 | web: opens the menu | yes (its run 2) | 1 | quarantined since #2, but 4 attempts failed in a row on code it has not passed on, 4 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 41% per attempt, from 8/30; with a new reason at most 9%, from 1 reason) would do that with p = 6.5e-5, under 1.7e-3 (0.01 over 6 quarantined tests) |
| quarantine-suite | 48 | web: opens the menu | yes (its run 3) | 1 | quarantined since #2, but 5 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 41% per attempt, from 8/30; with a new reason at most 9%, from 1 reason) would do that with p = 5.9e-6, under 1.7e-3 (0.01 over 6 quarantined tests) |
| quarantine-suite | 49 | web: opens the menu | yes (its run 4) | 1 | quarantined since #2, but 6 attempts failed in a row on code it has not passed on, 5 with a reason it has not failed with: the flake (at most 41% per attempt, from 8/30; with a new reason at most 9%, from 1 reason) would do that with p = 2.4e-6, under 1.7e-3 (0.01 over 6 quarantined tests) |
| quarantine-suite | 50 | web: opens the menu | yes (its run 5) | 1 | quarantined since #2, but 7 attempts failed in a row on code it has not passed on, 6 with a reason it has not failed with (Error: expect(locator).toBeVisible() failed): the flake (at most 41% per attempt, from 8/30; with a new reason at most 9%, from 1 reason) would do that with p = 2.2e-7, under 1.7e-3 (0.01 over 6 quarantined tests) |

## Detection (offline, retries arm)

Runs from the onset to the first quarantine (1 = the onset run); - = never.

| detector | activate | node: reserves the last items under load | node: debounces the search input | py: test_fetches_the_catalog | py: test_looks_up_a_price | py: test_totals_items | rust: stock_survives_concurrent_updates | web: opens the menu | recall | precision | false positives |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| retries only | 2 | 8 | 17 | 27 | 3 | 2 | 5 | 3 | 1.00 | 1.00 | - |
| first attempts across runs | 2 | 8 | 17 | 27 | 3 | 3 | 5 | 3 | 1.00 | 1.00 | - |
| both (pts) | 2 | 8 | 17 | 27 | 3 | 2 | 5 | 3 | 1.00 | 1.00 | - |
| first attempts across runs, the suite's digest | 2 | 8 | 17 | 27 | 3 | 3 | 5 | 3 | 1.00 | 1.00 | - |
| both (pts), the suite's digest | 2 | 8 | 17 | 27 | 3 | 2 | 5 | 3 | 1.00 | 1.00 | - |
| retries only | 3 | 11 | 18 | 28 | 6 | 6 | 11 | 5 | 1.00 | 1.00 | - |
| first attempts across runs | 3 | 11 | 18 | 28 | 6 | 6 | 11 | 5 | 1.00 | 1.00 | - |
| both (pts) | 3 | 11 | 18 | 28 | 6 | 6 | 11 | 5 | 1.00 | 1.00 | - |
| first attempts across runs, the suite's digest | 3 | 11 | 18 | 28 | 6 | 6 | 11 | 5 | 1.00 | 1.00 | - |
| both (pts), the suite's digest | 3 | 11 | 18 | 28 | 6 | 6 | 11 | 5 | 1.00 | 1.00 | - |

## Each test's digest or the suite's (offline, retries arm)

The retries arm's outcomes, with the sources as recorded (each test's) and with the quarantine-suite arm's at the same run. On new code: verdicts of quarantined tests on code they had not passed on; failed first: of those, the first attempt failed (the watch retries it).

| digest | flake evidence | on new code | outside the breaks | failed first | outside the breaks |
|---|---:|---:|---:|---:|---:|
| each test's | 69 | 13 | 3 | 10 | 0 |
| the suite's | 69 | 14 | 4 | 10 | 0 |

each test's: on new code outside the breaks: run 25 node: debounces the search input; run 35 rust: stock_survives_concurrent_updates; run 42 node: reserves the last items under load

the suite's: on new code outside the breaks: run 25 node: debounces the search input; run 30 node: debounces the search input; run 35 rust: stock_survives_concurrent_updates; run 42 node: reserves the last items under load

## Quarantine (quarantine arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 17– |
| web: opens the menu | flaky | 5– |
| py: test_looks_up_a_price | flaky | 27–49 |
| rust: stock_survives_concurrent_updates | flaky | 8–18, 29–51, 55– |
| node: reserves the last items under load | flaky | 26–44, 53– |
| py: test_fetches_the_catalog | flaky | 2–22, 41–51 |
| node: debounces the search input | flaky | 21–33 |

## Quarantine (quarantine-suite arm)

| test | truth | in–out (runs) |
|---|---|---|
| py: test_totals_items | flaky | 17– |
| py: test_looks_up_a_price | flaky | 25– |
| py: test_fetches_the_catalog | flaky | 18–28, 38– |
| web: opens the menu | flaky | 2– |
| node: reserves the last items under load | flaky | 11–21, 25–50 |
| rust: stock_survives_concurrent_updates | flaky | 13–24, 45–55 |
| node: debounces the search input | flaky | 10–32 |

The fixed debounce test came out at run 33 (9 runs after the fix at run 25).

## Changepoints (quarantine arm)

| test | at run | found at run | before → after | sources changed |
|---|---:|---:|---|---|
| node: reserves the last items under load | 29 | 34 | 0.08 → 0.93 | no |
| node: reserves the last items under load | 35 | 44 | 0.93 → 0.11 | yes |
| rust: tests > restock_adds | 35 | 37 | 0.01 → 0.91 | yes |
| rust: tests > restock_adds | 40 | 52 | 0.91 → 0.02 | yes |
| rust: restock_twice | 35 | 37 | 0.01 → 0.91 | yes |
| rust: restock_twice | 40 | 52 | 0.91 → 0.02 | yes |

## The broken tests (quarantine arm)

| test | quarantined | evidence | segments |
|---|---|---:|---|
| node: reserves the last items under load | yes | 5 | 1-28 flaky 2/28; 29-34 flaky 6/6; 35-55 flaky 2/21 |
| rust: tests > restock_adds | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| rust: restock_twice | no | 0 | 1-34 clean 0/34; 35-39 broken 5/5; 40-55 clean 0/16 |
| web: opens the menu | yes | 17 | 1-55 flaky 22/55 |
