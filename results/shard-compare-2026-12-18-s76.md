# shard-compare 2026-12-18 (proctor.generic.json, 3 reps)

The sharded run takes as long as its slowest shard (median over reps). Each shard alone on this machine.
Wall: the whole ppr process. Run: the run's own clock (what the plans estimate). Error: the slowest planned shard over the slowest run, less 1.

| n | split | sharded wall | sharded run | planned slowest | error | per shard run (median) | per shard estimate | digest |
|---:|---|---:|---:|---:|---:|---|---|---|
| 2 | count | 7.20s | 6.76s | 6.50s | -4% | 6.76s, 3.92s | 6.52s, 3.65s | 77effa174119 |
| 2 | work | 5.13s | 4.85s | 4.90s | 1% | 4.85s, 4.59s | 4.93s, 4.92s | 0f39b04da977 |
| 2 | bound | 5.49s | 5.17s | 5.00s | -3% | 5.17s, 4.76s | 4.99s, 4.85s | c85697ed377f |
| 3 | count | 5.84s | 5.50s | 5.30s | -4% | 5.50s, 3.21s, 2.96s | 5.30s, 2.85s, 2.93s | e0c1eb81094b |
| 3 | work | 4.23s | 3.96s | 3.70s | -6% | 3.96s, 3.70s, 3.54s | 3.51s, 3.60s, 3.74s | af5ba72157f3 |
| 3 | bound | 4.11s | 3.83s | 3.60s | -6% | 3.83s, 3.74s, 3.12s | 3.44s, 3.64s, 3.56s | aa0f3955d7da |
| 4 | count | 5.14s | 4.89s | 4.80s | -2% | 4.89s, 3.10s, 2.74s, 1.46s | 4.75s, 2.80s, 2.84s, 1.55s | a142d35d40f4 |
| 4 | work | 3.45s | 3.31s | 3.40s | 3% | 3.31s, 2.55s, 2.79s, 2.84s | 3.27s, 2.79s, 3.36s, 2.76s | 311faee7eb00 |
| 4 | bound | 3.49s | 3.37s | 3.40s | 1% | 3.37s, 2.60s, 2.77s, 3.17s | 3.27s, 2.79s, 3.36s, 2.76s | 311faee7eb00 |
