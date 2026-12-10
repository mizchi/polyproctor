## every batch of the planned runs (300 batches, 45 runs)

| crowd (model demand / cores) | batches | duration, actual / replayed (median) | CPU, measured / model (median) | start-up, actual / model (median) |
|---|---:|---:|---:|---:|
| <= 0.8 | 48 | 1.00 | 0.99 | 1.08 |
| 0.8 - 1.0 | 151 | 1.03 | 1.00 | 1.20 |
| 1.0 - 1.2 | 44 | 1.05 | 1.00 | 1.31 |
| > 1.2 | 57 | 1.00 | 0.97 | 2.95 |

| suite | batches | duration, actual / replayed (median) | [min, max] | CPU, measured / model (median) | start-up, actual / model (median) |
|---|---:|---:|---|---:|---:|
| vitest | 48 | 0.97 | [0.81, 1.08] | 0.90 | 3.66 |
| playwright | 84 | 1.00 | [0.79, 1.44] | 1.02 | 1.16 |
| e2e | 69 | 1.09 | [0.89, 1.59] | 1.05 | 1.26 |
| pytest | 48 | 1.03 | [0.93, 1.17] | 1.00 | 1.10 |
| go | 51 | 1.03 | [0.89, 1.24] | 0.96 | 0.63 |

## the makespan error, split at the batch that ended last (means: the four parts add up to the error)

| bench | runs | makespan, actual - replayed | its start, actual - replayed | its duration, actual - replayed | another batch ends the replay | wall time after it |
|---|---:|---:|---:|---:|---:|---:|
| runs-2026-12-08-interference | 15 | +0.1s | -0.0s | +0.0s | +0.0s | +0.0s |
| runs-2026-12-08-self-rate | 15 | +0.7s | +0.2s | +0.5s | -0.0s | +0.0s |
| runs-2026-12-08-self-rate-n | 15 | +0.8s | +0.4s | +0.4s | -0.0s | +0.0s |
| all | 45 | +0.5s | +0.2s | +0.3s | -0.0s | +0.0s |
