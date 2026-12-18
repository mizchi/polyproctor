# shard-compare 2026-12-18 (proctor.generic.json, 3 reps)

The sharded run takes as long as its slowest shard (median over reps). Each shard alone on this machine.
Wall: the whole ppr process. Run: the run's own clock (what the plans estimate). Error: the slowest planned shard over the slowest run, less 1.

| n | split | sharded wall | sharded run | planned slowest | error | per shard run (median) | per shard estimate | digest |
|---:|---|---:|---:|---:|---:|---|---|---|
| 2 | count | 6.86s | 6.40s | 6.10s | -5% | 6.40s, 3.75s | 6.10s, 3.47s | 77effa174119 |
| 2 | work | 5.25s | 4.91s | 4.90s | -0% | 4.76s, 4.91s | 4.89s, 4.43s | 3bd07d82ac8c |
| 2 | bound | 5.48s | 5.24s | 4.60s | -12% | 4.56s, 5.24s | 4.58s, 4.48s | 5533b66dbd86 |
| 3 | count | 5.50s | 5.27s | 5.20s | -1% | 5.27s, 2.97s, 3.24s | 5.17s, 2.75s, 2.55s | e0c1eb81094b |
| 3 | work | 4.08s | 3.78s | 3.30s | -13% | 3.52s, 3.26s, 3.78s | 3.32s, 3.23s, 3.12s | c208083099c1 |
| 3 | bound | 3.97s | 3.70s | 3.30s | -11% | 3.38s, 3.27s, 3.70s | 3.32s, 3.23s, 3.12s | c208083099c1 |
| 4 | count | 5.16s | 4.89s | 4.40s | -10% | 4.89s, 2.89s, 2.69s, 1.28s | 4.42s, 2.69s, 2.24s, 1.44s | a142d35d40f4 |
| 4 | work | 3.53s | 3.39s | 3.30s | -3% | 3.39s, 2.96s, 2.73s, 2.54s | 3.28s, 2.92s, 2.41s, 2.48s | a9d97f9b601d |
| 4 | bound | 3.49s | 3.33s | 3.30s | -1% | 3.33s, 2.94s, 2.90s, 2.57s | 3.28s, 2.92s, 2.41s, 2.48s | a9d97f9b601d |
