# watch-mc 2026-12-10

100000 episodes per test: a change that does not touch the test lands while it is quarantined. Histories from .pts/flaky-sim/quarantine.db; alpha 0.01, up to 6 attempts a run.

| test | true p | failed / attempts on known code | flake bound | new-reason bound | false alarms per episode | extra attempts per episode | extra attempts when its first attempt failed | inconclusive runs per episode | a break, same reason | a break, new reason |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| node: reserves the last items under load | 0.15 | 6/53 | 0.204 | 0.08 | 3.6e-3 | 0.173 | 1.15 | 0 | 3 attempts, run 1 | 2 attempts, run 1 |
| py: test_fetches_the_catalog | 0.1 | 6/57 | 0.191 | 0.075 | 9.6e-4 | 0.11 | 1.1 | 0 | 3 attempts, run 1 | 2 attempts, run 1 |
| py: test_looks_up_a_price | 0.3 | 12/59 | 0.302 | 0.072 | 8.0e-3 | 0.417 | 1.39 | 0 | 4 attempts, run 1 | 2 attempts, run 1 |
| py: test_totals_items | 0.51 | 20/58 | 0.452 | 0.074 | 1.7e-2 | 1.007 | 1.97 | 0 | 6 attempts, run 1 | 2 attempts, run 1 |
| rust: stock_survives_concurrent_updates | 0.15 | 9/63 | 0.23 | 0.068 | 4.5e-4 | 0.176 | 1.17 | 0 | 4 attempts, run 1 | 2 attempts, run 1 |
| web: opens the menu | 0.25 | 18/52 | 0.46 | 0.082 | 2.9e-4 | 0.337 | 1.34 | 0 | 6 attempts, run 1 | 2 attempts, run 1 |
