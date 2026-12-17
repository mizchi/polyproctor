# estimate-bias 2026-12-17-after1 (proctor.generic.json)

Estimate over the run's time, less 1 (negative: optimistic). Warm learning runs -6.4% (last 4: -7.0%), the fixed plan -5.8%; lost cores 0.17; mean run 10.55s.

| run | learns | estimate | run | error | wall | lost cores | plan CPU | used CPU | shapes |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | yes | 12.01s | 11.01s | +9% | 11.25s | 0.27 | 48.0 | 37.2 | node-test=1x4 shop-e2e=1x4 vitest=1x4 pytest=1x1 cargo=1x4 go=1x4 |
| 2 | yes | 10.02s | 10.61s | -6% | 11.03s | 0.12 | 37.3 | 38.5 | node-test=1x2 shop-e2e=1x3 vitest=1x4 pytest=2x1 cargo=1x1 go=1x2 |
| 3 | yes | 10.08s | 10.99s | -8% | 11.29s | 0.13 | 37.7 | 36.3 | node-test=1x2 shop-e2e=1x4 vitest=1x4 pytest=1x1 cargo=1x1 go=1x4 |
| 4 | yes | 10.27s | 10.57s | -3% | 10.92s | 0.11 | 37.6 | 34.8 | node-test=1x2 shop-e2e=1x4 vitest=1x4 pytest=1x1 cargo=1x1 go=1x4 |
| 5 | yes | 9.78s | 8.94s | +9% | 9.41s | 0.10 | 35.9 | 33.5 | node-test=1x2 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=1x2 |
| 6 | yes | 8.65s | 10.10s | -14% | 10.70s | 0.20 | 32.8 | 36.4 | node-test=1x2 shop-e2e=1x1 vitest=1x4 pytest=4x1 cargo=1x2 go=2x1 |
| 7 | yes | 9.21s | 10.45s | -12% | 10.89s | 0.26 | 34.6 | 37.9 | node-test=1x2 shop-e2e=1x1 vitest=1x3 pytest=4x1 cargo=1x1 go=1x4 |
| 8 | yes | 9.87s | 11.10s | -11% | 11.48s | 0.21 | 37.0 | 36.1 | node-test=1x2 shop-e2e=1x2 vitest=1x3 pytest=1x1 cargo=1x1 go=1x4 |
| 9 | no | 10.29s | 10.97s | -6% | 11.31s | 0.21 | 37.9 | 35.8 | node-test=1x3 shop-e2e=1x4 vitest=1x4 pytest=1x1 cargo=1x1 go=1x4 |
| 10 | no | 10.29s | 10.70s | -4% | 10.95s | 0.11 | 37.9 | 35.6 | node-test=1x3 shop-e2e=1x4 vitest=1x4 pytest=1x1 cargo=1x1 go=1x4 |
| 11 | no | 10.29s | 11.09s | -7% | 11.34s | 0.12 | 37.9 | 36.2 | node-test=1x3 shop-e2e=1x4 vitest=1x4 pytest=1x1 cargo=1x1 go=1x4 |
