# estimate-bias 2026-12-18-s73 (proctor.generic.json)

Estimate over the run's time, less 1 (negative: optimistic). Warm learning runs -2.6% (last 4: -1.3%), the fixed plan -5.5%; lost cores 0.14; mean run 9.19s.

| run | learns | estimate | run | error | wall | lost cores | plan CPU | used CPU | shapes |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | yes | 12.07s | 10.24s | +18% | 10.47s | 0.08 | 48.0 | 33.5 | node-test=1x1 shop-e2e=1x4 vitest=1x3 pytest=1x1 cargo=1x1 go=1x2 |
| 2 | yes | 8.63s | 9.23s | -7% | 9.77s | 0.09 | 33.8 | 34.1 | node-test=1x2 shop-e2e=1x4 vitest=1x3 pytest=2x1 cargo=1x1 go=1x2 |
| 3 | yes | 8.91s | 9.29s | -4% | 9.76s | 0.20 | 34.7 | 34.1 | node-test=1x3 shop-e2e=1x1 vitest=1x4 pytest=3x1 cargo=1x1 go=1x3 |
| 4 | yes | 9.12s | 9.31s | -2% | 9.72s | 0.16 | 34.9 | 34.5 | node-test=1x1 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x2 go=1x2 |
| 5 | yes | 9.22s | 8.94s | +3% | 9.30s | 0.11 | 35.0 | 33.5 | node-test=1x2 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=2x2 |
| 6 | yes | 8.85s | 9.25s | -4% | 9.61s | 0.14 | 34.0 | 34.1 | node-test=1x1 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=4x1 |
| 7 | yes | 8.94s | 9.12s | -2% | 9.51s | 0.12 | 34.2 | 33.4 | node-test=1x3 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=4x1 |
| 8 | yes | 8.75s | 8.94s | -2% | 9.32s | 0.12 | 33.7 | 33.4 | node-test=1x3 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=4x1 |
| 9 | no | 8.76s | 9.22s | -5% | 9.59s | 0.21 | 33.6 | 33.5 | node-test=1x1 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=4x1 |
| 10 | no | 8.76s | 9.19s | -5% | 9.54s | 0.19 | 33.6 | 33.2 | node-test=1x1 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=4x1 |
| 11 | no | 8.76s | 9.39s | -7% | 9.73s | 0.17 | 33.6 | 34.8 | node-test=1x1 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=4x1 |
