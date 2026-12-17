# estimate-bias 2026-12-17-before (proctor.generic.json)

Estimate over the run's time, less 1 (negative: optimistic). Warm learning runs -9.5% (last 4: -11.5%), the fixed plan -18.3%; lost cores 0.00; mean run 10.21s.

| run | learns | estimate | run | error | wall | lost cores | plan CPU | used CPU | shapes |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | yes | 12.01s | 10.90s | +10% | 11.13s | - | 48.0 | 35.0 | node-test=1x4 shop-e2e=1x4 vitest=1x4 pytest=1x1 cargo=1x4 go=1x4 |
| 2 | yes | 8.84s | 9.70s | -9% | 10.04s | - | 35.2 | 35.2 | node-test=1x1 shop-e2e=1x1 vitest=1x4 pytest=3x1 cargo=1x1 go=1x2 |
| 3 | yes | 9.02s | 9.97s | -10% | 10.22s | - | 35.9 | 35.2 | node-test=1x1 shop-e2e=1x4 vitest=1x4 pytest=2x1 cargo=1x1 go=1x4 |
| 4 | yes | 9.02s | 9.19s | -2% | 9.54s | - | 35.8 | 34.2 | node-test=1x1 shop-e2e=1x1 vitest=1x4 pytest=2x1 cargo=1x4 go=1x2 |
| 5 | yes | 8.80s | 9.42s | -7% | 9.73s | - | 34.8 | 33.9 | node-test=1x2 shop-e2e=1x1 vitest=1x4 pytest=2x1 cargo=1x4 go=2x2 |
| 6 | yes | 8.77s | 10.32s | -15% | 10.66s | - | 34.9 | 34.3 | node-test=1x1 shop-e2e=1x2 vitest=1x4 pytest=2x1 cargo=1x4 go=1x4 |
| 7 | yes | 8.74s | 9.57s | -9% | 9.87s | - | 34.6 | 34.5 | node-test=1x2 shop-e2e=1x1 vitest=1x4 pytest=4x1 cargo=1x4 go=1x4 |
| 8 | yes | 8.89s | 10.56s | -16% | 10.96s | - | 35.7 | 36.1 | node-test=1x1 shop-e2e=1x1 vitest=1x4 pytest=2x1 cargo=1x4 go=2x2 |
| 9 | no | 9.09s | 10.84s | -16% | 11.27s | - | 36.1 | 36.4 | node-test=1x4 shop-e2e=1x1 vitest=1x3 pytest=3x1 cargo=1x4 go=1x4 |
| 10 | no | 9.09s | 11.43s | -20% | 11.82s | - | 36.1 | 39.0 | node-test=1x4 shop-e2e=1x1 vitest=1x3 pytest=3x1 cargo=1x4 go=1x4 |
| 11 | no | 9.09s | 11.14s | -18% | 11.55s | - | 36.1 | 39.3 | node-test=1x4 shop-e2e=1x1 vitest=1x3 pytest=3x1 cargo=1x4 go=1x4 |
