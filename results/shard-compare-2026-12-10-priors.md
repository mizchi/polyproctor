# shard-compare 2026-12-10 (pts.generic.json, 3 reps), on the priors: no learned history yet (every unit of a suite costs the same)

The sharded run takes as long as its slowest shard (median over reps). Each shard alone on this machine.

| n | split | sharded run | per shard (median) | planned slowest | digest |
|---:|---|---:|---|---:|---|
| 2 | count | 7.79s | 7.79s, 4.42s | 6.80s | 94e20d1f4b8f |
| 2 | work | 6.68s | 6.37s, 6.68s | 6.70s | c8102be97187 |
| 2 | bound | 6.71s | 6.20s, 6.71s | 6.70s | c8102be97187 |
| 3 | count | 6.10s | 6.10s, 3.10s, 3.21s | 5.20s | 58bfd456c713 |
| 3 | work | 5.50s | 5.50s, 2.99s, 4.73s | 5.30s | b0c0a593e77d |
| 3 | bound | 5.25s | 5.25s, 2.93s, 3.60s | 5.10s | 5ce0e4b539c9 |
| 4 | count | 5.14s | 5.14s, 3.43s, 2.82s, 1.51s | 4.30s | 37f2e35daf5a |
| 4 | work | 5.03s | 3.77s, 2.97s, 2.87s, 5.03s | 4.50s | 84d6f8bb06e0 |
| 4 | bound | 4.82s | 2.57s, 2.88s, 3.00s, 4.82s | 4.40s | 8cdb7fb87e34 |
