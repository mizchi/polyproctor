# estimate-bias 2026-12-17-after5 (proctor.generic.json)

Estimate over the run's time, less 1 (negative: optimistic). Warm learning runs -3.5% (last 4: -5.4%), the fixed plan -3.0%; lost cores 0.21; mean run 9.98s.

| run | learns | estimate | run | error | wall | lost cores | plan CPU | used CPU | shapes |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | yes | 12.07s | 11.52s | +5% | 11.80s | 0.23 | 48.0 | 37.4 | node-test=1x1 shop-e2e=1x4 vitest=1x3 pytest=1x1 cargo=1x1 go=1x2 |
| 2 | yes | 10.05s | 10.60s | -5% | 11.20s | 0.24 | 37.8 | 37.7 | node-test=1x1 shop-e2e=1x4 vitest=1x4 pytest=2x1 cargo=1x2 go=4x1 |
| 3 | yes | 10.18s | 9.81s | +4% | 10.37s | 0.19 | 38.1 | 35.6 | node-test=1x2 shop-e2e=1x1 vitest=1x4 pytest=2x1 cargo=1x2 go=2x2 |
| 4 | yes | 9.61s | 9.77s | -2% | 10.47s | 0.20 | 36.4 | 35.5 | node-test=1x2 shop-e2e=1x1 vitest=1x4 pytest=2x1 cargo=1x2 go=3x1 |
| 5 | yes | 9.46s | 10.05s | -6% | 10.73s | 0.19 | 35.9 | 35.0 | node-test=1x1 shop-e2e=1x1 vitest=1x4 pytest=2x1 cargo=1x1 go=1x2 |
| 6 | yes | 9.39s | 9.53s | -2% | 10.16s | 0.15 | 35.6 | 34.8 | node-test=1x3 shop-e2e=1x1 vitest=1x4 pytest=3x1 cargo=1x1 go=4x1 |
| 7 | yes | 9.64s | 10.86s | -11% | 11.29s | 0.29 | 34.2 | 35.8 | node-test=1x1 shop-e2e=1x1 vitest=1x2 pytest=1x1 cargo=1x1 go=1x1 |
| 8 | yes | 9.57s | 9.84s | -3% | 10.71s | 0.18 | 35.2 | 35.0 | node-test=1x1 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=1x1 go=1x3 |
| 9 | no | 9.49s | 9.74s | -3% | 10.19s | 0.20 | 35.1 | 35.2 | node-test=1x1 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=1x1 go=1x3 |
| 10 | no | 9.49s | 9.53s | -0% | 9.94s | 0.16 | 35.1 | 33.9 | node-test=1x1 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=1x1 go=1x3 |
| 11 | no | 9.49s | 10.09s | -6% | 10.59s | 0.25 | 35.1 | 35.4 | node-test=1x1 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=1x1 go=1x3 |
