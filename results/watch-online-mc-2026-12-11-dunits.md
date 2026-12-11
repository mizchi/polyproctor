# watch-online-mc 2026-12-11 (runs at once)

10 quarantined flakes, 1000 rounds of c runs at once on the same code (each on a copy of the results database as the round began, merged after it), 50 replicates. alpha 0.01, up to 10 attempts a run. Used: the shares of alpha the watches used (a watch c runs went on with, c times), of the stream's 1 (no period) or of each period's 1; over the ledger: used minus what the rows account for (gamma of their slots, or the period's shares), the largest over periods and replicates (> 0: spent and not accounted for). Delays in rounds. D by: how LOND counts its discoveries (watches: each alarm row; breaks: a test on its code once). FDR: false alarms among the alarms, per replicate; by breaks: false breaks (a test on a version of its code) among the breaks alarmed on.

| breaks per round | c | correction | merge | D by | false alarms per 1000 runs | any false alarm | FDR | FDR by breaks | false breaks | D at the end: alarm rows, breaks | caught | same reason: median, p90, in its first round | median level | used (mean) | used (max) | over the ledger (max) | found spent twice per round |
|---:|---:|---|---|---|---:|---:|---:|---:|---:|---|---:|---|---:|---:|---:|---:|---:|
| 0.02 | 4 | lond | repair | watches | 0 | 0 | 0 | 0 | 0 | 61.2, 20.4 | 1 | 2, 2, 33% | 1.4e-5 | 0.2678 | 0.3176 | -0.0201 | 0.5826 |
| 0.02 | 4 | lond | repair | breaks | 0 | 0 | 0 | 0 | 0 | 58.3, 20.3 | 1 | 2, 2, 24% | 4.9e-6 | 0.2678 | 0.3176 | -0.0201 | 0.5856 |
| 0.02 | 4 | lond | lanes | watches | 0 | 0 | 0 | 0 | 0 | 81.2, 20.4 | 1 | 2, 2, 40% | 2.9e-5 | 0.3127 | 0.316 | 0 | 0 |
| 0.02 | 4 | lond | lanes | breaks | 0 | 0 | 0 | 0 | 0 | 81, 20.4 | 1 | 2, 2, 31% | 7.9e-6 | 0.3127 | 0.316 | 0 | 0 |
| 0.02 | 4 | lond / 1000 runs | repair | watches | 0 | 0 | 0 | 0 | 0 | 62.4, 18.8 | 0.933 | 2, 17, 41% | 9.9e-5 | 0.9943 | 1.0556 | 0 | 0.7247 |
| 0.02 | 4 | lond / 1000 runs | repair | breaks | 0 | 0 | 0 | 0 | 0 | 60.6, 18.8 | 0.931 | 2, 18, 36% | 5.4e-5 | 0.9943 | 1.0556 | 0 | 0.7293 |
| 0.02 | 4 | lond / 1000 runs | lanes | watches | 0 | 0 | 0 | 0 | 0 | 79.8, 20.4 | 1 | 1, 2, 59% | 2.3e-4 | 0.9732 | 0.9925 | 0 | 0 |
| 0.02 | 4 | lond / 1000 runs | lanes | breaks | 0 | 0 | 0 | 0 | 0 | 80.3, 20.4 | 1 | 1, 2, 50% | 8.4e-5 | 0.9732 | 0.9925 | 0 | 0 |
