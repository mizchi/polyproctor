# watch-online-mc 2026-12-10

10 quarantined flakes (rates 0.1, 0.15, 0.25, 0.3, 0.5), 1000 runs in a row, 200 replicates. Each run, each test's code changes with probability 0.1; with the break rate, one test breaks (half with its flake's reason, half with a new one) until the watch fails it or for 20 runs. alpha 0.01, up to 10 attempts a run. Delay: runs from the break to the run the watch fails (1 = its first run).

| breaks per run | correction | false alarms by run 100 | false alarms by run 300 | false alarms by run 1000 | any false alarm in 1000 runs | FDR | breaks | caught | delay median | delay p90 | same reason: median, p90, in its first run | new reason: median, p90, in its first run | early in its period: median, p90, in its first run | extra attempts per run | slots | last level | median level | spent per period |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|---:|---:|---:|---:|---:|
| 0 | none | 0.225 | 0.585 | 1.83 | 0.635 | 0.635 | 0 | - | - | - | - | - | - | 0.409 | - | - | - | - |
| 0 | bonferroni | 0.005 | 0.03 | 0.155 | 0.095 | 0.095 | 0 | - | - | - | - | - | - | 0.41 | - | - | - | - |
| 0 | spend | 0 | 0 | 0 | 0 | 0 | 0 | - | - | - | - | - | - | 0.41 | 260.9 | 1.6e-6 | 3.2e-6 | - |
| 0 | lond | 0 | 0 | 0 | 0 | 0 | 0 | - | - | - | - | - | - | 0.41 | 260.9 | 1.6e-6 | 3.2e-6 | - |
| 0.02 | none | 0.135 | 0.53 | 2.03 | 0.75 | 0.0857 | 20.6 | 1 | 1 | 1 | 1, 2, 88% | 1, 1, 100% | 1, 1, 96% | 0.487 | - | - | - | - |
| 0.02 | bonferroni | 0.005 | 0.035 | 0.24 | 0.125 | 0.0098 | 20.6 | 1 | 1 | 2 | 1, 2, 75% | 1, 1, 100% | 1, 2, 89% | 0.531 | - | - | - | - |
| 0.02 | spend | 0 | 0 | 0 | 0 | 0 | 20.5 | 1 | 1 | 3 | 2, 4, 23% | 1, 1, 100% | 1, 2, 76% | 0.658 | 284.3 | 1.5e-6 | 3.0e-6 | - |
| 0.02 | lond | 0 | 0 | 0 | 0 | 0 | 20.6 | 1 | 1 | 3 | 2, 3, 39% | 1, 1, 100% | 1, 2, 77% | 0.617 | 284.2 | 3.1e-5 | 3.3e-5 | - |
| 0.1 | none | 0.215 | 0.55 | 1.865 | 0.65 | 0.0182 | 99.7 | 1 | 1 | 1 | 1, 2, 89% | 1, 1, 100% | 1, 1, 95% | 0.8 | - | - | - | - |
| 0.1 | bonferroni | 0.02 | 0.03 | 0.14 | 0.1 | 0.0014 | 99.6 | 1 | 1 | 2 | 1, 2, 75% | 1, 1, 100% | 1, 2, 87% | 0.996 | - | - | - | - |
| 0.1 | spend | 0 | 0 | 0 | 0 | 0 | 99.1 | 1 | 1 | 3 | 2, 4, 19% | 1, 1, 100% | 1, 2, 70% | 1.612 | 383.3 | 1.1e-6 | 2.2e-6 | - |
| 0.1 | lond | 0 | 0 | 0 | 0 | 0 | 99.4 | 1 | 1 | 2 | 2, 3, 47% | 1, 1, 100% | 1, 2, 75% | 1.287 | 381.3 | 1.1e-4 | 1.1e-4 | - |
