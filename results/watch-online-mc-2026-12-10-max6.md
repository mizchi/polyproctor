# watch-online-mc 2026-12-10

10 quarantined flakes (rates 0.1, 0.15, 0.25, 0.3, 0.5), 1000 runs in a row, 200 replicates. Each run, each test's code changes with probability 0.1; with the break rate, one test breaks (half with its flake's reason, half with a new one) until the watch fails it or for 20 runs. alpha 0.01, up to 6 attempts a run. Delay: runs from the break to the run the watch fails (1 = its first run).

| breaks per run | correction | false alarms by run 100 | false alarms by run 300 | false alarms by run 1000 | any false alarm in 1000 runs | FDR | breaks | caught | delay median | delay p90 | same reason: median, p90, in its first run | new reason: median, p90, in its first run | early in its period: median, p90, in its first run | extra attempts per run | slots | last level | median level | spent per period |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|---:|---:|---:|---:|---:|
| 0 | none | 0.14 | 0.46 | 1.73 | 0.615 | 0.615 | 0 | - | - | - | - | - | - | 0.405 | - | - | - | - |
| 0 | bonferroni | 0.025 | 0.075 | 0.15 | 0.095 | 0.095 | 0 | - | - | - | - | - | - | 0.406 | - | - | - | - |
| 0 | spend | 0 | 0 | 0 | 0 | 0 | 0 | - | - | - | - | - | - | 0.406 | 260.4 | 1.6e-6 | 3.2e-6 | - |
| 0 | lond | 0 | 0 | 0 | 0 | 0 | 0 | - | - | - | - | - | - | 0.406 | 260.4 | 1.6e-6 | 3.2e-6 | - |
| 0.02 | none | 0.135 | 0.43 | 1.705 | 0.655 | 0.0697 | 20.9 | 1 | 1 | 2 | 1, 2, 68% | 1, 1, 100% | 1, 2, 79% | 0.484 | - | - | - | - |
| 0.02 | bonferroni | 0.005 | 0.045 | 0.135 | 0.095 | 0.0064 | 20.9 | 1 | 1 | 3 | 2, 3, 39% | 1, 1, 100% | 1, 3, 65% | 0.526 | - | - | - | - |
| 0.02 | spend | 0 | 0 | 0 | 0 | 0 | 20.8 | 0.997 | 2 | 5 | 3, 7, 1% | 2, 2, 3% | 2, 5, 25% | 0.648 | 287.3 | 1.4e-6 | 2.9e-6 | - |
| 0.02 | lond | 0 | 0 | 0 | 0 | 0 | 20.8 | 0.998 | 2 | 4 | 3, 6, 2% | 2, 2, 18% | 2, 5, 39% | 0.607 | 286.9 | 3.1e-5 | 3.4e-5 | - |
| 0.1 | none | 0.175 | 0.605 | 1.915 | 0.7 | 0.0186 | 99.3 | 1 | 1 | 2 | 1, 2, 69% | 1, 1, 100% | 1, 2, 85% | 0.783 | - | - | - | - |
| 0.1 | bonferroni | 0.015 | 0.05 | 0.155 | 0.12 | 0.0015 | 99 | 1 | 1 | 3 | 2, 3, 38% | 1, 1, 100% | 1, 3, 68% | 0.973 | - | - | - | - |
| 0.1 | spend | 0 | 0 | 0 | 0 | 0 | 97.6 | 0.997 | 2 | 5 | 3, 7, 1% | 2, 2, 3% | 2, 4, 24% | 1.567 | 388.6 | 1.1e-6 | 2.2e-6 | - |
| 0.1 | lond | 0 | 0 | 0 | 0 | 0 | 98.5 | 0.999 | 1 | 3 | 2, 5, 5% | 1, 1, 100% | 1, 3, 51% | 1.26 | 382.4 | 1.1e-4 | 1.1e-4 | - |
