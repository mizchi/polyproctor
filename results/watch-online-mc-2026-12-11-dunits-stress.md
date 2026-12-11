# watch-online-mc 2026-12-11 (runs at once)

10 quarantined flakes, 1000 rounds of c runs at once on the same code (each on a copy of the results database as the round began, merged after it), 50 replicates. alpha 0.1, up to 10 attempts a run. Used: the shares of alpha the watches used (a watch c runs went on with, c times), of the stream's 1 (no period) or of each period's 1; over the ledger: used minus what the rows account for (gamma of their slots, or the period's shares), the largest over periods and replicates (> 0: spent and not accounted for). Delays in rounds. D by: how LOND counts its discoveries (watches: each alarm row; breaks: a test on its code once). FDR: false alarms among the alarms, per replicate; by breaks: false breaks (a test on a version of its code) among the breaks alarmed on.

| breaks per round | c | correction | merge | D by | false alarms per 1000 runs | any false alarm | FDR | FDR by breaks | false breaks | D at the end: alarm rows, breaks | caught | same reason: median, p90, in its first round | median level | used (mean) | used (max) | over the ledger (max) | found spent twice per round |
|---:|---:|---|---|---|---:|---:|---:|---:|---:|---|---:|---|---:|---:|---:|---:|---:|
| 0.1 | 4 | lond | repair | watches | 0.005 | 0.02 | 0 | 0.0002 | 0.02 | 337.3, 98.5 | 1 | 1, 2, 62% | 5.1e-4 | 0.2735 | 0.3106 | -0.0365 | 0.9013 |
| 0.1 | 4 | lond | repair | breaks | 0 | 0 | 0 | 0 | 0 | 317.7, 98.4 | 1 | 2, 2, 49% | 1.5e-4 | 0.2736 | 0.311 | -0.0372 | 0.9223 |
| 0.1 | 4 | lond | lanes | watches | 0.025 | 0.08 | 0.0003 | 0.0011 | 0.1 | 393.2, 98.6 | 1 | 1, 2, 69% | 1.0e-3 | 0.3237 | 0.3264 | 0 | 0 |
| 0.1 | 4 | lond | lanes | breaks | 0 | 0 | 0 | 0 | 0 | 393, 98.4 | 1 | 1, 2, 55% | 2.6e-4 | 0.3238 | 0.3264 | 0 | 0 |
| 0.1 | 4 | lond / 250 runs | repair | watches | 0.37 | 0.68 | 0.0043 | 0.0165 | 1.48 | 328, 89.1 | 0.919 | 1, 17, 59% | 3.2e-3 | 0.9834 | 1.1476 | 0 | 1.7823 |
| 0.1 | 4 | lond / 250 runs | repair | breaks | 0.12 | 0.34 | 0.0014 | 0.0054 | 0.48 | 318.2, 88 | 0.919 | 1, 18, 55% | 1.4e-3 | 0.9834 | 1.1476 | 0 | 1.8014 |
| 0.1 | 4 | lond / 250 runs | lanes | watches | 0.515 | 0.78 | 0.0053 | 0.0203 | 2.06 | 390.6, 100.7 | 1 | 1, 2, 88% | 8.6e-3 | 0.9214 | 0.984 | 0 | 0 |
| 0.1 | 4 | lond / 250 runs | lanes | breaks | 0.145 | 0.42 | 0.0015 | 0.0058 | 0.58 | 388.5, 99.1 | 1 | 1, 2, 81% | 2.8e-3 | 0.9215 | 0.984 | 0 | 0 |
| 0.3 | 4 | lond | repair | watches | 0.025 | 0.1 | 0.0001 | 0.0003 | 0.1 | 1028.4, 295.6 | 1 | 1, 2, 65% | 8.6e-4 | 0.2978 | 0.3939 | -0.0096 | 1.7192 |
| 0.3 | 4 | lond | repair | breaks | 0.005 | 0.02 | 0 | 0.0001 | 0.02 | 977.2, 295 | 1 | 1, 2, 54% | 2.4e-4 | 0.298 | 0.394 | -0.0097 | 1.7736 |
| 0.3 | 4 | lond | lanes | watches | 0.075 | 0.22 | 0.0003 | 0.001 | 0.3 | 1183.3, 296.2 | 1 | 1, 2, 73% | 1.9e-3 | 0.3424 | 0.3447 | 0 | 0 |
| 0.3 | 4 | lond | lanes | breaks | 0.015 | 0.06 | 0.0001 | 0.0002 | 0.06 | 1180.5, 295.3 | 1 | 1, 2, 64% | 4.7e-4 | 0.3424 | 0.3447 | 0 | 0 |
| 0.3 | 4 | lond / 250 runs | repair | watches | 0.595 | 0.86 | 0.0026 | 0.0102 | 2.38 | 860.4, 232.8 | 0.882 | 1, not in 20, 53% | 2.8e-3 | 0.9916 | 1.1559 | 0 | 4.9339 |
| 0.3 | 4 | lond / 250 runs | repair | breaks | 0.12 | 0.38 | 0.0005 | 0.0021 | 0.48 | 829.9, 229.7 | 0.879 | 2, not in 20, 48% | 1.1e-3 | 0.9919 | 1.1559 | 0 | 5.0082 |
| 0.3 | 4 | lond / 250 runs | lanes | watches | 0.98 | 0.94 | 0.0033 | 0.013 | 3.92 | 1176, 300.4 | 1 | 1, 2, 89% | 1.6e-2 | 0.9532 | 0.992 | 0 | 0 |
| 0.3 | 4 | lond / 250 runs | lanes | breaks | 0.23 | 0.58 | 0.0008 | 0.0031 | 0.92 | 1172.1, 297.1 | 1 | 1, 2, 80% | 4.5e-3 | 0.9533 | 0.9902 | 0 | 0 |
