# estimate-bias 2026-12-18-s75 (proctor.generic.json)

Estimate over the run's time, less 1 (negative: optimistic). Warm learning runs -5.8% (last 4: -5.9%), the fixed plan -12.0%; lost cores 0.16; mean run 10.21s.

| run | learns | estimate | run | error | wall | lost cores | plan CPU | used CPU | shapes |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | yes | 12.07s | 10.86s | +11% | 11.11s | 0.13 | 48.0 | 35.9 | node-test=1x1 shop-e2e=1x4 vitest=1x3 pytest=1x1 cargo=1x1 go=1x2 |
| 2 | yes | 9.48s | 10.60s | -11% | 11.06s | 0.15 | 36.4 | 37.8 | node-test=1x2 shop-e2e=1x2 vitest=1x2 pytest=3x1 cargo=1x2 go=1x3 |
| 3 | yes | 9.46s | 9.60s | -1% | 10.23s | 0.13 | 36.3 | 35.2 | node-test=1x1 shop-e2e=1x2 vitest=1x2 pytest=2x1 cargo=1x1 go=2x1 |
| 4 | yes | 9.24s | 9.71s | -5% | 10.27s | 0.13 | 35.3 | 35.0 | node-test=1x3 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=1x1 go=2x1 |
| 5 | yes | 9.20s | 10.00s | -8% | 10.56s | 0.14 | 35.5 | 36.3 | node-test=1x3 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=2x2 go=2x2 |
| 6 | yes | 9.69s | 10.51s | -8% | 10.96s | 0.19 | 37.0 | 37.1 | node-test=1x2 shop-e2e=1x1 vitest=1x3 pytest=2x1 cargo=1x1 go=1x2 |
| 7 | yes | 9.46s | 9.96s | -5% | 10.58s | 0.19 | 36.2 | 36.2 | node-test=2x2 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=2x2 go=4x1 |
| 8 | yes | 9.48s | 9.75s | -3% | 10.31s | 0.15 | 36.0 | 36.0 | node-test=1x3 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=1x2 go=2x2 |
| 9 | no | 9.35s | 10.15s | -8% | 10.72s | 0.15 | 35.8 | 37.5 | node-test=1x3 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=1x2 go=2x1 |
| 10 | no | 9.35s | 11.34s | -18% | 12.01s | 0.13 | 35.8 | 41.4 | node-test=1x3 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=1x2 go=2x1 |
| 11 | no | 9.35s | 10.44s | -10% | 11.08s | 0.22 | 35.8 | 37.2 | node-test=1x3 shop-e2e=1x1 vitest=1x2 pytest=2x1 cargo=1x2 go=2x1 |
