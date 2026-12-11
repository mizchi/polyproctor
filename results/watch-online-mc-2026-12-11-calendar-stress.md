# watch-online-mc 2026-12-11 (runs at a time)

10 quarantined flakes, runs over 360 days one after another, a Poisson number each day: 5 a day on average (steady), from half that to twice it (growth), or quarters of 0.4, 2, 1 and 0.6 times it (lumpy). 200 replicates, alpha 0.1, up to 10 attempts a run. Periods: none, 450 runs (the runs 90 days have on average), or 90 days of time; 0.1 of a period's alpha at its start. Quarters: the 4 whole 90-day stretches from the start. Used: the shares of alpha the watches opened in a quarter took (gamma without a period). Breaks with the flake's reason: delays in runs, and in their first run in the quarters quieter and busier than 5 a day.

| traffic | breaks per run | correction | runs per quarter | used per quarter: mean, max | quarters over 1 | false alarms per quarter | any false alarm in a quarter | FDR | caught | same reason: median, p90, in its first run | in its first run: quiet quarters, busy quarters | median level |
|---|---:|---|---:|---|---:|---:|---:|---:|---:|---|---|---:|
| steady | 0.02 | spend | 450 | 0.07, 0.236 | 0% | 0 | 0 | 0 | 1 | 2, 3, 35% | -, - | 1.6e-5 |
| steady | 0.02 | spend / 450 runs | 450 | 0.996, 1.238 | 41% | 0.0037 | 0.0037 | 0.0005 | 1 | 1, 3, 64% | -, - | 6.3e-4 |
| steady | 0.02 | spend / 90 days | 450 | 0.985, 1 | 0% | 0.01 | 0.0088 | 0.0012 | 1 | 1, 3, 64% | -, - | 6.1e-4 |
| steady | 0.02 | lond | 450 | 0.07, 0.236 | 0% | 0.0013 | 0.0013 | 0.0001 | 1 | 1, 3, 57% | -, - | 3.2e-4 |
| steady | 0.02 | lond / 450 runs | 450 | 0.996, 1.238 | 41% | 0.1263 | 0.0838 | 0.0125 | 1 | 1, 2, 76% | -, - | 2.9e-3 |
| steady | 0.02 | lond / 90 days | 450 | 0.985, 1 | 0% | 0.1263 | 0.0838 | 0.0125 | 1 | 1, 2, 76% | -, - | 2.8e-3 |
| steady | 0.1 | spend | 449 | 0.073, 0.247 | 0% | 0 | 0 | 0 | 1 | 2, 3, 31% | -, - | 1.2e-5 |
| steady | 0.1 | spend / 450 runs | 449 | 0.998, 1.21 | 40% | 0.0088 | 0.0075 | 0.0002 | 1 | 1, 3, 61% | -, - | 4.6e-4 |
| steady | 0.1 | spend / 90 days | 449 | 0.989, 0.999 | 0% | 0.0125 | 0.0112 | 0.0003 | 1 | 1, 3, 60% | -, - | 4.5e-4 |
| steady | 0.1 | lond | 449 | 0.073, 0.246 | 0% | 0.0187 | 0.0138 | 0.0004 | 1 | 1, 2, 69% | -, - | 1.1e-3 |
| steady | 0.1 | lond / 450 runs | 449 | 0.998, 1.21 | 39% | 0.3588 | 0.1938 | 0.0078 | 1 | 1, 2, 85% | -, - | 9.2e-3 |
| steady | 0.1 | lond / 90 days | 449 | 0.989, 0.999 | 0% | 0.365 | 0.1963 | 0.008 | 1 | 1, 2, 84% | -, - | 8.7e-3 |
| growth | 0.02 | spend | 562 | 0.072, 0.22 | 0% | 0 | 0 | 0 | 1 | 2, 4, 33% | 48%, 31% | 1.3e-5 |
| growth | 0.02 | spend / 450 runs | 562 | 1.24, 2.014 | 70% | 0.005 | 0.005 | 0.0005 | 1 | 1, 3, 63% | 63%, 63% | 6.3e-4 |
| growth | 0.02 | spend / 90 days | 562 | 0.988, 0.999 | 0% | 0.0112 | 0.01 | 0.0009 | 1 | 1, 3, 60% | 65%, 59% | 4.5e-4 |
| growth | 0.02 | lond | 562 | 0.072, 0.219 | 0% | 0.0013 | 0.0013 | 0.0001 | 1 | 1, 3, 56% | 58%, 56% | 3.1e-4 |
| growth | 0.02 | lond / 450 runs | 562 | 1.24, 2.011 | 70% | 0.1375 | 0.0887 | 0.011 | 1 | 1, 2, 76% | 73%, 76% | 2.9e-3 |
| growth | 0.02 | lond / 90 days | 562 | 0.988, 0.999 | 0% | 0.11 | 0.065 | 0.0087 | 1 | 1, 2, 76% | 76%, 76% | 2.7e-3 |
| growth | 0.1 | spend | 562 | 0.075, 0.234 | 0% | 0 | 0 | 0 | 1 | 2, 3, 28% | 46%, 26% | 9.5e-6 |
| growth | 0.1 | spend / 450 runs | 562 | 1.246, 2.008 | 71% | 0.0112 | 0.01 | 0.0002 | 1 | 1, 3, 61% | 62%, 61% | 4.6e-4 |
| growth | 0.1 | spend / 90 days | 562 | 0.991, 0.999 | 0% | 0.0125 | 0.01 | 0.0002 | 1 | 1, 3, 58% | 65%, 57% | 3.3e-4 |
| growth | 0.1 | lond | 562 | 0.075, 0.233 | 0% | 0.0213 | 0.0163 | 0.0004 | 1 | 1, 2, 69% | 70%, 69% | 1.1e-3 |
| growth | 0.1 | lond / 450 runs | 562 | 1.246, 2.008 | 71% | 0.415 | 0.2162 | 0.0072 | 1 | 1, 2, 85% | 83%, 85% | 9.2e-3 |
| growth | 0.1 | lond / 90 days | 562 | 0.991, 0.999 | 0% | 0.3762 | 0.2 | 0.0065 | 1 | 1, 2, 84% | 85%, 84% | 8.4e-3 |
| lumpy | 0.02 | spend | 451 | 0.07, 0.199 | 0% | 0 | 0 | 0 | 1 | 2, 3, 35% | 39%, 36% | 1.6e-5 |
| lumpy | 0.02 | spend / 450 runs | 451 | 1, 2.151 | 34% | 0.0037 | 0.0037 | 0.0005 | 1 | 1, 3, 64% | 64%, 64% | 6.3e-4 |
| lumpy | 0.02 | spend / 90 days | 451 | 0.979, 0.999 | 0% | 0.0037 | 0.0037 | 0.0003 | 1 | 1, 3, 62% | 70%, 56% | 4.8e-4 |
| lumpy | 0.02 | lond | 451 | 0.07, 0.198 | 0% | 0.0013 | 0.0013 | 0.0001 | 1 | 1, 3, 57% | 58%, 57% | 3.2e-4 |
| lumpy | 0.02 | lond / 450 runs | 451 | 1, 2.146 | 34% | 0.1263 | 0.0788 | 0.0124 | 1 | 1, 2, 76% | 75%, 76% | 2.9e-3 |
| lumpy | 0.02 | lond / 90 days | 451 | 0.978, 0.999 | 0% | 0.1138 | 0.0663 | 0.0107 | 1 | 1, 2, 76% | 78%, 75% | 2.9e-3 |
| lumpy | 0.1 | spend | 449 | 0.073, 0.212 | 0% | 0 | 0 | 0 | 1 | 2, 3, 31% | 34%, 31% | 1.2e-5 |
| lumpy | 0.1 | spend / 450 runs | 449 | 0.999, 2.156 | 35% | 0.0063 | 0.0063 | 0.0001 | 1 | 1, 3, 61% | 62%, 61% | 4.6e-4 |
| lumpy | 0.1 | spend / 90 days | 449 | 0.983, 0.999 | 0% | 0.0075 | 0.0075 | 0.0002 | 1 | 1, 3, 59% | 68%, 53% | 3.5e-4 |
| lumpy | 0.1 | lond | 449 | 0.073, 0.213 | 0% | 0.0187 | 0.0138 | 0.0004 | 1 | 1, 2, 69% | 70%, 69% | 1.1e-3 |
| lumpy | 0.1 | lond / 450 runs | 449 | 0.999, 2.156 | 35% | 0.3575 | 0.1825 | 0.0078 | 1 | 1, 2, 85% | 84%, 85% | 9.2e-3 |
| lumpy | 0.1 | lond / 90 days | 449 | 0.983, 0.999 | 0% | 0.3362 | 0.18 | 0.0074 | 1 | 1, 2, 84% | 84%, 84% | 8.7e-3 |
