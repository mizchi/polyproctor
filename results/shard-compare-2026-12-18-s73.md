# shard-compare 2026-12-18 (proctor.generic.json, 3 reps)

The sharded run takes as long as its slowest shard (median over reps). Each shard alone on this machine.
Wall: the whole ppr process. Run: the run's own clock (what the plans estimate). Error: the slowest planned shard over the slowest run, less 1.

| n | split | sharded wall | sharded run | planned slowest | error | per shard run (median) | per shard estimate | digest |
|---:|---|---:|---:|---:|---:|---|---|---|
| 2 | count | 7.38s | 6.83s | 6.40s | -6% | 6.83s, 4.26s | 6.39s, 3.61s | 77effa174119 |
| 2 | work | 5.42s | 5.11s | 5.20s | 2% | 5.00s, 5.11s | 4.55s, 5.17s | 4b05b9a81840 |
| 2 | bound | 5.83s | 5.21s | 5.00s | -4% | 5.21s, 4.91s | 4.73s, 4.97s | 1ab0e25e7973 |
| 3 | count | 5.99s | 5.68s | 5.30s | -7% | 5.68s, 3.29s, 3.35s | 5.25s, 2.70s, 3.37s | e0c1eb81094b |
| 3 | work | 4.26s | 4.00s | 3.80s | -5% | 4.00s, 3.03s, 3.81s | 3.81s, 3.83s, 3.54s | 6f7dd9e49173 |
| 3 | bound | 4.47s | 4.18s | 3.80s | -9% | 4.18s, 3.04s, 3.62s | 3.81s, 3.83s, 3.54s | 6f7dd9e49173 |
| 4 | count | 5.49s | 5.24s | 4.70s | -10% | 5.24s, 3.05s, 2.94s, 1.23s | 4.73s, 2.72s, 3.37s, 1.40s | a142d35d40f4 |
| 4 | work | 3.61s | 3.41s | 3.90s | 14% | 3.41s, 2.57s, 3.02s, 3.04s | 3.38s, 3.86s, 3.37s, 2.74s | 1304e4f77e67 |
| 4 | bound | 3.75s | 3.56s | 3.90s | 10% | 3.56s, 2.64s, 2.98s, 3.05s | 3.38s, 3.86s, 3.37s, 2.74s | 1304e4f77e67 |
