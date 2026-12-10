# watch-online-mc 2026-12-10

50 quarantined flakes (rates 0.1, 0.15, 0.25, 0.3, 0.5), 1000 runs in a row, 100 replicates. Each run, each test's code changes with probability 0.1; with the break rate, one test breaks (half with its flake's reason, half with a new one) until the watch fails it or for 20 runs. alpha 0.01, up to 10 attempts a run. Delay: runs from the break to the run the watch fails (1 = its first run).

| breaks per run | correction | false alarms by run 100 | false alarms by run 300 | false alarms by run 1000 | any false alarm in 1000 runs | FDR | breaks | caught | delay median | delay p90 | same reason: median, p90, in its first run | new reason: median, p90, in its first run | early in its period: median, p90, in its first run | extra attempts per run | slots | last level | median level | spent per period |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|---:|---:|---:|---:|---:|
| 0 | none | 0.83 | 2.5 | 8.62 | 0.99 | 0.99 | 0 | - | - | - | - | - | - | 2.051 | - | - | - | - |
| 0 | bonferroni | 0.03 | 0.06 | 0.13 | 0.09 | 0.09 | 0 | - | - | - | - | - | - | 2.059 | - | - | - | - |
| 0 | spend | 0 | 0 | 0 | 0 | 0 | 0 | - | - | - | - | - | - | 2.059 | 1306.8 | 3.0e-7 | 6.1e-7 | - |
| 0 | lond | 0 | 0 | 0 | 0 | 0 | 0 | - | - | - | - | - | - | 2.059 | 1306.8 | 3.0e-7 | 6.1e-7 | - |
| 0.02 | none | 0.9 | 2.62 | 8.89 | 1 | 0.295 | 20.4 | 1 | 1 | 1 | 1, 2, 87% | 1, 1, 100% | 1, 1, 94% | 2.123 | - | - | - | - |
| 0.02 | bonferroni | 0 | 0.08 | 0.19 | 0.15 | 0.0096 | 20.4 | 1 | 1 | 2 | 1, 3, 62% | 1, 1, 100% | 1, 2, 79% | 2.204 | - | - | - | - |
| 0.02 | spend | 0 | 0 | 0 | 0 | 0 | 20.4 | 1 | 1 | 3 | 2, 4, 13% | 1, 1, 100% | 1, 3, 59% | 2.328 | 1321.4 | 2.9e-7 | 6.1e-7 | - |
| 0.02 | lond | 0 | 0 | 0 | 0 | 0 | 20.4 | 1 | 1 | 3 | 2, 4, 24% | 1, 1, 100% | 1, 3, 63% | 2.285 | 1321.1 | 6.3e-6 | 7.0e-6 | - |
| 0.1 | none | 0.79 | 2.68 | 9.04 | 0.97 | 0.0816 | 99.9 | 1 | 1 | 1 | 1, 2, 89% | 1, 1, 100% | 1, 1, 95% | 2.429 | - | - | - | - |
| 0.1 | bonferroni | 0.01 | 0.11 | 0.24 | 0.11 | 0.0024 | 99.9 | 1 | 1 | 2 | 1, 3, 63% | 1, 1, 100% | 1, 2, 82% | 2.783 | - | - | - | - |
| 0.1 | spend | 0 | 0 | 0.01 | 0.01 | 0.0001 | 99.8 | 1 | 1 | 3 | 2, 4, 14% | 1, 1, 100% | 1, 3, 67% | 3.395 | 1426.2 | 2.7e-7 | 5.6e-7 | - |
| 0.1 | lond | 0 | 0 | 0.01 | 0.01 | 0.0001 | 99.8 | 1 | 1 | 3 | 2, 3, 38% | 1, 1, 100% | 1, 2, 71% | 3.06 | 1423.7 | 2.7e-5 | 2.9e-5 | - |
