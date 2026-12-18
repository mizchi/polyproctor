# shard-compare 2026-12-18 (proctor.generic.json, 3 reps)

The sharded run takes as long as its slowest shard (median over reps). Each shard alone on this machine.
Wall: the whole ppr process. Run: the run's own clock (what the plans estimate). Error: the slowest planned shard over the slowest run, less 1.

| n | split | sharded wall | sharded run | planned slowest | error | per shard run (median) | per shard estimate | digest |
|---:|---|---:|---:|---:|---:|---|---|---|
| 2 | count | 6.66s | 6.26s | 6.50s | 4% | 6.26s, 4.23s | 6.50s, 3.68s | 77effa174119 |
| 2 | work | 6.00s | 5.72s | 5.00s | -13% | 5.56s, 5.72s | 4.90s, 5.03s | 0f13f01f859b |
| 2 | bound | 6.46s | 6.08s | 5.10s | -16% | 6.08s, 5.55s | 5.06s, 4.97s | 6b7d6a6d741b |
| 3 | count | 5.92s | 5.62s | 5.40s | -4% | 5.62s, 2.76s, 2.99s | 5.42s, 3.01s, 2.93s | e0c1eb81094b |
| 3 | work | 4.29s | 3.97s | 3.70s | -7% | 3.87s, 3.71s, 3.88s | 3.67s, 3.74s, 3.54s | 1eb9a66ee98e |
| 3 | bound | 4.17s | 3.87s | 3.90s | 1% | 3.87s, 3.40s, 3.61s | 3.89s, 3.65s, 3.54s | 3347123919f4 |
| 4 | count | 4.92s | 4.72s | 4.80s | 2% | 4.72s, 3.43s, 2.96s, 1.47s | 4.76s, 2.96s, 2.78s, 1.66s | a142d35d40f4 |
| 4 | work | 3.63s | 3.49s | 3.60s | 3% | 3.49s, 2.76s, 2.87s, 3.04s | 3.58s, 3.42s, 2.87s, 2.88s | 961ccde35213 |
| 4 | bound | 3.61s | 3.47s | 3.60s | 4% | 3.47s, 2.75s, 2.81s, 3.05s | 3.58s, 3.42s, 2.87s, 2.88s | 961ccde35213 |
