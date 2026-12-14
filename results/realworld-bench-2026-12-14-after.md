# pts on the bookshop (2026-12-14)

fixtures/realworld (Rust, Go, TypeScript, Python, Playwright), 5 rounds after 1 warmup, the variants in turn; wall time of the whole command.

| variant | median | min | max | failed runs |
|---|---:|---:|---:|---:|
| native-seq | 8.9s | 8.5s | 10.5s | 0 |
| native-par | 6.1s | 5.7s | 7.9s | 1 |
| pts-par | 6.4s | 6.3s | 8.5s | 0 |
| pts-opt | 6.8s | 6.6s | 7.4s | 0 |
| pts-opt-cov | 9.1s | 8.5s | 10.1s | 0 |

| native step (median) | pricing | shipping | api | analytics | e2e |
|---|---:|---:|---:|---:|---:|
| native-seq | 0.4s | 0.8s | 1.9s | 1.9s | 3.9s |
| native-par | 1.4s | 2.1s | 3.8s | 4.0s | 6.0s |
