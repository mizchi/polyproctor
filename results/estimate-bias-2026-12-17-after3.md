# estimate-bias 2026-12-17-after3 (proctor.generic.json)

Estimate over the run's time, less 1 (negative: optimistic). Warm learning runs -3.4% (last 4: -3.4%), the fixed plan -8.2%; lost cores 0.20; mean run 10.62s.

| run | learns | estimate | run | error | wall | lost cores | plan CPU | used CPU | shapes |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | yes | 12.07s | 11.69s | +3% | 11.95s | 0.15 | 48.0 | 38.7 | node-test=1x1 shop-e2e=1x4 vitest=1x3 pytest=1x1 cargo=1x1 go=1x2 |
| 2 | yes | 10.91s | 12.11s | -10% | 12.53s | 0.15 | 38.7 | 39.1 | node-test=1x1 shop-e2e=1x2 vitest=1x3 pytest=1x1 cargo=2x1 go=1x1 |
| 3 | yes | 11.23s | 10.90s | +3% | 11.50s | 0.23 | 40.3 | 36.0 | node-test=1x2 shop-e2e=1x1 vitest=1x2 pytest=1x1 cargo=2x1 go=1x1 |
| 4 | yes | 10.13s | 10.49s | -3% | 11.24s | 0.24 | 37.0 | 36.7 | node-test=1x1 shop-e2e=1x2 vitest=1x2 pytest=3x1 cargo=1x1 go=2x2 |
| 5 | yes | 10.49s | 10.53s | -0% | 11.07s | 0.20 | 36.7 | 37.6 | node-test=1x3 shop-e2e=1x2 vitest=1x2 pytest=4x1 cargo=1x1 go=1x3 |
| 6 | yes | 10.24s | 10.56s | -3% | 11.11s | 0.12 | 36.0 | 35.5 | node-test=1x2 shop-e2e=1x2 vitest=1x2 pytest=2x1 cargo=1x1 go=1x1 |
| 7 | yes | 9.45s | 9.61s | -2% | 10.54s | 0.16 | 34.2 | 35.5 | node-test=1x3 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=1x1 go=2x2 |
| 8 | yes | 9.53s | 10.43s | -9% | 11.34s | 0.29 | 35.3 | 36.3 | node-test=1x3 shop-e2e=1x1 vitest=1x2 pytest=4x1 cargo=1x1 go=2x2 |
| 9 | no | 9.65s | 10.35s | -7% | 11.19s | 0.21 | 35.1 | 37.3 | node-test=1x3 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=1x1 go=2x2 |
| 10 | no | 9.65s | 10.96s | -12% | 11.96s | 0.20 | 35.1 | 38.5 | node-test=1x3 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=1x1 go=2x2 |
| 11 | no | 9.65s | 10.27s | -6% | 11.12s | 0.27 | 35.1 | 36.5 | node-test=1x3 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=1x1 go=2x2 |
