# shard-compare 2026-12-10 (pts.generic.json, 3 reps)

The sharded run takes as long as its slowest shard (median over reps). Each shard alone on this machine.

| n | split | sharded run | per shard (median) | planned slowest | digest |
|---:|---|---:|---|---:|---|
| 2 | count | 6.39s | 6.39s, 4.26s | 6.40s | 94e20d1f4b8f |
| 2 | work | 5.55s | 5.05s, 5.55s | 4.80s | 22d50981d4f9 |
| 2 | bound | 5.44s | 5.16s, 5.44s | 4.80s | 22d50981d4f9 |
| 3 | count | 5.42s | 5.42s, 2.93s, 2.88s | 5.20s | 58bfd456c713 |
| 3 | work | 4.49s | 3.45s, 4.49s, 3.30s | 3.70s | d925d116ea4b |
| 3 | bound | 4.58s | 3.35s, 4.58s, 3.28s | 3.70s | d925d116ea4b |
| 4 | count | 4.83s | 4.83s, 2.96s, 2.56s, 1.45s | 4.60s | 37f2e35daf5a |
| 4 | work | 3.76s | 3.26s, 3.76s, 2.37s, 2.60s | 3.40s | df6f23f21d7b |
| 4 | bound | 3.86s | 3.31s, 3.86s, 2.35s, 2.71s | 3.40s | df6f23f21d7b |
