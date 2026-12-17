# estimate-bias 2026-12-17-after4 (proctor.generic.json)

Estimate over the run's time, less 1 (negative: optimistic). Warm learning runs -5.6% (last 4: -4.7%), the fixed plan +0.5%; lost cores 0.16; mean run 10.52s.

| run | learns | estimate | run | error | wall | lost cores | plan CPU | used CPU | shapes |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | yes | 12.07s | 10.70s | +13% | 11.01s | 0.18 | 48.0 | 35.9 | node-test=1x1 shop-e2e=1x4 vitest=1x3 pytest=1x1 cargo=1x1 go=1x2 |
| 2 | yes | 9.54s | 10.30s | -7% | 11.02s | 0.15 | 36.3 | 37.8 | node-test=1x3 shop-e2e=1x4 vitest=1x4 pytest=2x1 cargo=1x2 go=2x2 |
| 3 | yes | 10.09s | 10.33s | -2% | 10.94s | 0.14 | 38.3 | 37.0 | node-test=1x2 shop-e2e=1x1 vitest=1x5 pytest=3x1 cargo=1x1 go=2x2 |
| 4 | yes | 9.90s | 11.10s | -11% | 11.80s | 0.17 | 37.4 | 39.9 | node-test=1x3 shop-e2e=1x1 vitest=5x1 pytest=3x1 cargo=1x1 go=1x3 |
| 5 | yes | 10.78s | 12.42s | -13% | 13.09s | 0.13 | 39.0 | 38.2 | node-test=1x3 shop-e2e=1x2 vitest=1x2 pytest=1x1 cargo=1x1 go=1x1 |
| 6 | yes | 10.53s | 9.53s | +10% | 10.39s | 0.12 | 39.8 | 35.5 | node-test=1x2 shop-e2e=1x1 vitest=1x4 pytest=3x1 cargo=1x1 go=2x2 |
| 7 | yes | 9.48s | 10.29s | -8% | 11.10s | 0.21 | 36.5 | 37.0 | node-test=1x2 shop-e2e=1x1 vitest=1x5 pytest=3x1 cargo=1x1 go=1x3 (failed: vitest tests/unit01.test.ts) |
| 8 | yes | 9.87s | 10.75s | -8% | 11.72s | 0.14 | 37.5 | 39.3 | node-test=1x1 shop-e2e=1x1 vitest=1x3 pytest=3x1 cargo=1x2 go=1x4 |
| 9 | no | 10.19s | 10.51s | -3% | 11.07s | 0.23 | 38.5 | 38.2 | node-test=1x2 shop-e2e=1x1 vitest=1x4 pytest=2x1 cargo=1x1 go=2x2 |
| 10 | no | 10.19s | 10.16s | +0% | 10.78s | 0.15 | 38.5 | 37.3 | node-test=1x2 shop-e2e=1x1 vitest=1x4 pytest=2x1 cargo=1x1 go=2x2 |
| 11 | no | 10.19s | 9.76s | +4% | 10.25s | 0.14 | 38.5 | 36.0 | node-test=1x2 shop-e2e=1x1 vitest=1x4 pytest=2x1 cargo=1x1 go=2x2 |
