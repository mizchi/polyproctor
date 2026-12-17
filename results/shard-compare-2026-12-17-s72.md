# shard-compare 2026-12-17 (proctor.generic.json, 3 reps)

The sharded run takes as long as its slowest shard (median over reps). Each shard alone on this machine.
Wall: the whole ppr process. Run: the run's own clock (what the plans estimate). Error: the slowest planned shard over the slowest run, less 1.

| n | split | sharded wall | sharded run | planned slowest | error | per shard run (median) | per shard estimate | digest |
|---:|---|---:|---:|---:|---:|---|---|---|
| 2 | count | 7.29s | 6.74s | 6.40s | -5% | 6.74s, 4.07s | 6.42s, 3.65s | 77effa174119 |
| 2 | work | 6.03s | 5.70s | 5.20s | -9% | 5.70s, 4.98s | 5.22s, 4.50s | 435c18935724 |
| 2 | bound | 5.47s | 5.09s | 5.00s | -2% | 4.97s, 5.08s | 5.00s, 4.78s | b41aa62f8c28 |
| 3 | count | 6.24s | 5.94s | 5.60s | -6% | 5.94s, 3.24s, 3.08s | 5.55s, 2.85s, 2.85s | e0c1eb81094b |
| 3 | work | 4.23s | 3.94s | 3.60s | -9% | 3.93s, 3.24s, 3.89s | 3.37s, 3.64s, 3.60s | b3651b05c04a |
| 3 | bound | 4.26s | 3.98s | 3.70s | -7% | 3.98s, 3.24s, 3.29s | 3.53s, 3.72s, 3.49s | acfaaed8f662 |
| 4 | count | 6.00s | 5.76s | 4.70s | -18% | 5.76s, 2.96s, 2.69s, 1.27s | 4.69s, 2.79s, 2.59s, 1.60s | a142d35d40f4 |
| 4 | work | 3.68s | 3.49s | 3.40s | -3% | 3.49s, 2.53s, 2.92s, 2.78s | 2.93s, 3.39s, 3.06s, 2.74s | c97088b66a6e |
| 4 | bound | 3.67s | 3.47s | 3.40s | -2% | 3.47s, 2.54s, 3.03s, 2.74s | 2.93s, 3.39s, 3.06s, 2.74s | c97088b66a6e |
