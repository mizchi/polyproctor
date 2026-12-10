# watch-online-mc 2026-12-10 (runs at once)

10 quarantined flakes, 1000 rounds of c runs at once on the same code (each on a copy of the results database as the round began, merged after it), 100 replicates. alpha 0.1, up to 10 attempts a run. Used: the shares of alpha the watches used (a watch c runs went on with, c times), of the stream's 1 (no period) or of each period's 1; over the ledger: used minus what the rows account for (gamma of their slots, or the period's shares), the largest over periods and replicates (> 0: spent and not accounted for). Delays in rounds.

| breaks per round | c | correction | merge | false alarms per 1000 runs | any false alarm | FDR | caught | same reason: median, p90, in its first round | median level | used (mean) | used (max) | over the ledger (max) | found spent twice per round |
|---:|---:|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|
| 0.1 | 4 | spend | none | 0 | 0 | 0 | 1 | 2, 2, 30% | 1.1e-5 | 0.659 | 0.8415 | 0.5478 | 0 |
| 0.1 | 4 | spend | repair | 0 | 0 | 0 | 1 | 2, 2, 21% | 2.9e-6 | 0.2739 | 0.4311 | -0.0049 | 0.9712 |
| 0.1 | 4 | spend | lanes | 0 | 0 | 0 | 1 | 2, 2, 24% | 5.2e-6 | 0.3239 | 0.3277 | 0 | 0 |
| 0.1 | 4 | lond | none | 0.018 | 0.07 | 0.0002 | 1 | 1, 2, 63% | 6.4e-4 | 0.648 | 0.8159 | 0.5197 | 0 |
| 0.1 | 4 | lond | repair | 0.01 | 0.04 | 0.0001 | 1 | 1, 2, 61% | 5.2e-4 | 0.2734 | 0.4311 | -0.0049 | 0.9035 |
| 0.1 | 4 | lond | lanes | 0.03 | 0.11 | 0.0003 | 1 | 1, 2, 69% | 1.0e-3 | 0.3238 | 0.3277 | 0 | 0 |
| 0.1 | 4 | spend / 250 runs | none | 0.065 | 0.23 | 0.0007 | 1 | 1, 2, 75% | 1.9e-3 | 2.1717 | 2.9974 | 2.0321 | 0 |
| 0.1 | 4 | spend / 250 runs | repair | 0.022 | 0.09 | 0.0003 | 0.912 | 2, 19, 48% | 5.8e-4 | 0.9846 | 1.1958 | 0 | 1.8587 |
| 0.1 | 4 | spend / 250 runs | lanes | 0.028 | 0.11 | 0.0003 | 1 | 1, 2, 71% | 8.5e-4 | 0.9224 | 0.9868 | 0 | 0 |
| 0.1 | 4 | lond / 250 runs | none | 0.325 | 0.64 | 0.0033 | 1 | 1, 2, 84% | 7.1e-3 | 2.1553 | 2.9974 | 2.0321 | 0 |
| 0.1 | 4 | lond / 250 runs | repair | 0.362 | 0.72 | 0.0041 | 0.919 | 1, 17, 59% | 3.2e-3 | 0.984 | 1.1958 | 0 | 1.7857 |
| 0.1 | 4 | lond / 250 runs | lanes | 0.465 | 0.78 | 0.0047 | 1 | 1, 2, 87% | 8.7e-3 | 0.9222 | 0.9868 | 0 | 0 |
