## every batch of the planned runs (85 batches, 15 runs)

| crowd (model demand / cores) | batches | duration, actual / replayed (median) | CPU, measured / model (median) | start-up, actual / model (median) |
|---|---:|---:|---:|---:|
| <= 0.8 | 0 | — | — | — |
| 0.8 - 1.0 | 2 | 1.04 | 1.04 | 1.71 |
| 1.0 - 1.2 | 26 | 1.08 | 1.02 | 1.85 |
| > 1.2 | 57 | 0.99 | 1.00 | 2.68 |

| suite | batches | duration, actual / replayed (median) | [min, max] | CPU, measured / model (median) | start-up, actual / model (median) |
|---|---:|---:|---|---:|---:|
| vitest | 20 | 0.96 | [0.85, 1.04] | 0.92 | 8.45 |
| playwright | 20 | 1.11 | [0.95, 1.30] | 1.02 | 2.02 |
| e2e | 15 | 1.04 | [0.98, 1.17] | 1.02 | 2.24 |
| pytest | 15 | 1.01 | [0.95, 1.08] | 1.00 | — |
| go | 15 | 0.95 | [0.89, 1.17] | 1.01 | — |

## the makespan error, split at the batch that ended last (means: the four parts add up to the error)

| bench | runs | makespan, actual - replayed | its start, actual - replayed | its duration, actual - replayed | another batch ends the replay | wall time after it |
|---|---:|---:|---:|---:|---:|---:|
| runs-2026-12-10-search | 15 | +1.3s | +0.9s | +0.5s | -0.1s | +0.0s |
| all | 15 | +1.3s | +0.9s | +0.5s | -0.1s | +0.0s |
