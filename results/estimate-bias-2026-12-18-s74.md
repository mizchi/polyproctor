# estimate-bias 2026-12-18-s74 (proctor.generic.json)

Estimate over the run's time, less 1 (negative: optimistic). Warm learning runs -3.3% (last 4: -2.5%), the fixed plan +2.6%; lost cores 0.14; mean run 9.35s.

| run | learns | estimate | run | error | wall | lost cores | plan CPU | used CPU | shapes |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | yes | 12.07s | 10.12s | +19% | 10.35s | 0.11 | 48.0 | 34.4 | node-test=1x1 shop-e2e=1x4 vitest=1x3 pytest=1x1 cargo=1x1 go=1x2 |
| 2 | yes | 9.08s | 9.46s | -4% | 9.88s | 0.12 | 35.1 | 34.9 | node-test=1x2 shop-e2e=1x4 vitest=1x2 pytest=3x1 cargo=1x1 go=3x1 |
| 3 | yes | 9.16s | 9.36s | -2% | 9.69s | 0.10 | 35.4 | 34.5 | node-test=1x1 shop-e2e=1x4 vitest=1x2 pytest=3x1 cargo=1x1 go=1x4 |
| 4 | yes | 9.02s | 9.74s | -7% | 10.15s | 0.20 | 35.0 | 35.5 | node-test=1x3 shop-e2e=1x1 vitest=1x4 pytest=3x1 cargo=1x1 go=1x3 |
| 5 | yes | 9.35s | 10.17s | -8% | 10.70s | 0.26 | 35.3 | 35.1 | node-test=1x1 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=1x1 go=3x1 |
| 6 | yes | 9.60s | 9.50s | +1% | 9.96s | 0.13 | 36.1 | 35.4 | node-test=1x2 shop-e2e=1x4 vitest=1x3 pytest=2x1 cargo=2x2 go=3x1 |
| 7 | yes | 9.34s | 9.69s | -4% | 10.02s | 0.14 | 35.6 | 35.4 | node-test=1x1 shop-e2e=1x4 vitest=1x2 pytest=4x1 cargo=1x1 go=1x3 |
| 8 | yes | 9.22s | 9.14s | +1% | 9.44s | 0.14 | 34.7 | 33.8 | node-test=1x1 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=1x2 |
| 9 | no | 9.03s | 8.87s | +2% | 9.24s | 0.10 | 34.2 | 33.1 | node-test=1x4 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=1x2 |
| 10 | no | 9.03s | 8.65s | +4% | 9.00s | 0.09 | 34.2 | 32.7 | node-test=1x4 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=1x2 |
| 11 | no | 9.03s | 8.87s | +2% | 9.21s | 0.11 | 34.2 | 33.0 | node-test=1x4 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=1x2 |
