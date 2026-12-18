# estimate-bias 2026-12-18-s76 (proctor.generic.json)

Estimate over the run's time, less 1 (negative: optimistic). Warm learning runs -4.7% (last 4: -3.6%), the fixed plan -4.0%; lost cores 0.19; mean run 9.86s.

| run | learns | estimate | run | error | wall | lost cores | plan CPU | used CPU | shapes |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | yes | 12.07s | 10.24s | +18% | 10.48s | 0.12 | 48.0 | 34.0 | node-test=1x1 shop-e2e=1x4 vitest=1x3 pytest=1x1 cargo=1x1 go=1x2 |
| 2 | yes | 8.87s | 9.75s | -9% | 10.14s | 0.29 | 34.3 | 35.0 | node-test=1x4 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=1x3 |
| 3 | yes | 9.32s | 10.09s | -8% | 10.46s | 0.19 | 35.0 | 36.3 | node-test=1x4 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=1x2 |
| 4 | yes | 9.56s | 9.73s | -2% | 10.13s | 0.25 | 36.1 | 35.0 | node-test=1x2 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=1x2 |
| 5 | yes | 9.43s | 10.33s | -9% | 10.73s | 0.15 | 35.3 | 38.1 | node-test=1x2 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=1x2 |
| 6 | yes | 9.99s | 9.89s | +1% | 10.32s | 0.16 | 36.5 | 35.0 | node-test=1x2 shop-e2e=1x4 vitest=1x3 pytest=2x1 cargo=1x1 go=1x2 |
| 7 | yes | 9.39s | 8.85s | +6% | 9.24s | 0.12 | 35.4 | 33.3 | node-test=1x2 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=1x2 |
| 8 | yes | 8.89s | 10.18s | -13% | 10.59s | 0.23 | 34.2 | 36.4 | node-test=1x3 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=4x1 |
| 9 | no | 9.53s | 9.86s | -3% | 10.26s | 0.24 | 35.9 | 35.8 | node-test=1x3 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x2 go=1x2 |
| 10 | no | 9.53s | 10.08s | -5% | 10.47s | 0.18 | 35.9 | 37.3 | node-test=1x3 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x2 go=1x2 |
| 11 | no | 9.53s | 9.85s | -3% | 10.31s | 0.21 | 35.9 | 36.3 | node-test=1x3 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x2 go=1x2 |
