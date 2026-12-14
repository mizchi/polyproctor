# pts on the bookshop (2026-12-14)

fixtures/realworld (Rust, Go, TypeScript, Python, Playwright), 5 rounds after 1 warmup, the variants in turn; wall time of the whole command.

| variant | median | min | max | failed runs |
|---|---:|---:|---:|---:|
| native-seq | 9.2s | 9.0s | 9.3s | 0 |
| native-par | 6.4s | 6.1s | 7.0s | 0 |
| pts-par | 7.1s | 6.4s | 8.3s | 0 |
| pts-opt | 7.7s | 7.3s | 7.9s | 0 |
| pts-opt-cov | 11.2s | 10.4s | 11.5s | 2 |

| native step (median) | pricing | shipping | api | analytics | e2e |
|---|---:|---:|---:|---:|---:|
| native-seq | 0.4s | 0.8s | 1.9s | 1.9s | 4.1s |
| native-par | 1.3s | 2.3s | 3.9s | 4.1s | 6.4s |
