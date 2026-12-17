# estimate-bias 2026-12-17-final (proctor.generic.json)

Estimate over the run's time, less 1 (negative: optimistic). Warm learning runs -5.4% (last 4: -4.2%), the fixed plan -0.0%; lost cores 0.15; mean run 9.83s.

| run | learns | estimate | run | error | wall | lost cores | plan CPU | used CPU | shapes |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | yes | 12.07s | 11.16s | +8% | 11.40s | 0.13 | 48.0 | 35.4 | node-test=1x1 shop-e2e=1x4 vitest=1x3 pytest=1x1 cargo=1x1 go=1x2 |
| 2 | yes | 9.31s | 10.36s | -10% | 10.67s | 0.14 | 35.9 | 35.8 | node-test=1x1 shop-e2e=1x1 vitest=1x4 pytest=2x1 cargo=1x1 go=1x2 |
| 3 | yes | 9.42s | 10.24s | -8% | 10.61s | 0.12 | 36.2 | 36.0 | node-test=1x4 shop-e2e=1x1 vitest=1x4 pytest=2x1 cargo=1x1 go=1x2 |
| 4 | yes | 9.42s | 9.68s | -3% | 10.17s | 0.13 | 36.4 | 35.3 | node-test=1x3 shop-e2e=1x1 vitest=1x4 pytest=2x1 cargo=1x1 go=3x1 |
| 5 | yes | 9.41s | 9.40s | +0% | 9.72s | 0.12 | 35.9 | 34.6 | node-test=1x1 shop-e2e=1x1 vitest=1x3 pytest=4x1 cargo=1x4 go=1x2 |
| 6 | yes | 8.96s | 10.58s | -15% | 11.33s | 0.22 | 34.5 | 37.8 | node-test=1x2 shop-e2e=1x3 vitest=1x4 pytest=2x1 cargo=1x1 go=4x1 |
| 7 | yes | 9.74s | 9.80s | -1% | 10.30s | 0.15 | 36.9 | 35.4 | node-test=1x1 shop-e2e=1x3 vitest=1x3 pytest=2x1 cargo=1x2 go=1x3 |
| 8 | yes | 9.81s | 9.92s | -1% | 10.34s | 0.15 | 35.3 | 34.0 | node-test=1x1 shop-e2e=1x2 vitest=1x2 pytest=1x1 cargo=1x1 go=1x1 |
| 9 | no | 9.46s | 9.46s | -0% | 9.97s | 0.17 | 36.1 | 34.3 | node-test=1x2 shop-e2e=1x1 vitest=1x4 pytest=2x1 cargo=1x4 go=1x2 |
| 10 | no | 9.46s | 9.58s | -1% | 10.06s | 0.18 | 36.1 | 35.4 | node-test=1x2 shop-e2e=1x1 vitest=1x4 pytest=2x1 cargo=1x4 go=1x2 |
| 11 | no | 9.46s | 9.33s | +1% | 9.81s | 0.17 | 36.1 | 34.3 | node-test=1x2 shop-e2e=1x1 vitest=1x4 pytest=2x1 cargo=1x4 go=1x2 |
