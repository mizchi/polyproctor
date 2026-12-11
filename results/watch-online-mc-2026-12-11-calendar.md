# watch-online-mc 2026-12-11 (runs at a time)

10 quarantined flakes, runs over 360 days one after another, a Poisson number each day: 5 a day on average (steady), from half that to twice it (growth), or quarters of 0.4, 2, 1 and 0.6 times it (lumpy). 200 replicates, alpha 0.01, up to 10 attempts a run. Periods: none, 450 runs (the runs 90 days have on average), or 90 days of time; 0.1 of a period's alpha at its start. Quarters: the 4 whole 90-day stretches from the start. Used: the shares of alpha the watches opened in a quarter took (gamma without a period). Breaks with the flake's reason: delays in runs, and in their first run in the quarters quieter and busier than 5 a day.

| traffic | breaks per run | correction | runs per quarter | used per quarter: mean, max | quarters over 1 | false alarms per quarter | any false alarm in a quarter | FDR | caught | same reason: median, p90, in its first run | in its first run: quiet quarters, busy quarters | median level |
|---|---:|---|---:|---|---:|---:|---:|---:|---:|---|---|---:|
| steady | 0.02 | spend | 450 | 0.07, 0.236 | 0% | 0 | 0 | 0 | 1 | 2, 4, 19% | -, - | 1.6e-6 |
| steady | 0.02 | spend / 450 runs | 450 | 0.996, 1.238 | 41% | 0 | 0 | 0 | 1 | 2, 3, 43% | -, - | 6.3e-5 |
| steady | 0.02 | spend / 90 days | 450 | 0.985, 0.999 | 0% | 0 | 0 | 0 | 1 | 2, 3, 43% | -, - | 6.1e-5 |
| steady | 0.02 | lond | 450 | 0.07, 0.236 | 0% | 0 | 0 | 0 | 1 | 2, 3, 39% | -, - | 3.2e-5 |
| steady | 0.02 | lond / 450 runs | 450 | 0.996, 1.238 | 41% | 0.0013 | 0.0013 | 0.0001 | 1 | 1, 3, 57% | -, - | 2.9e-4 |
| steady | 0.02 | lond / 90 days | 450 | 0.985, 1 | 0% | 0.0037 | 0.0025 | 0.0004 | 1 | 1, 3, 56% | -, - | 2.8e-4 |
| growth | 0.02 | spend | 562 | 0.072, 0.22 | 0% | 0 | 0 | 0 | 0.999 | 2, 4, 17% | 28%, 16% | 1.3e-6 |
| growth | 0.02 | spend / 450 runs | 562 | 1.24, 2.014 | 70% | 0 | 0 | 0 | 1 | 2, 3, 43% | 41%, 43% | 6.3e-5 |
| growth | 0.02 | spend / 90 days | 562 | 0.988, 0.999 | 0% | 0 | 0 | 0 | 1 | 2, 3, 40% | 43%, 40% | 4.5e-5 |
| growth | 0.02 | lond | 562 | 0.072, 0.22 | 0% | 0 | 0 | 0 | 1 | 2, 3, 39% | 39%, 39% | 3.1e-5 |
| growth | 0.02 | lond / 450 runs | 562 | 1.24, 2.014 | 70% | 0.0013 | 0.0013 | 0.0001 | 1 | 1, 3, 56% | 52%, 57% | 2.9e-4 |
| growth | 0.02 | lond / 90 days | 562 | 0.988, 0.999 | 0% | 0.0013 | 0.0013 | 0.0001 | 1 | 1, 3, 55% | 55%, 55% | 2.7e-4 |
| lumpy | 0.02 | spend | 451 | 0.07, 0.199 | 0% | 0 | 0 | 0 | 1 | 2, 4, 19% | 20%, 21% | 1.6e-6 |
| lumpy | 0.02 | spend / 450 runs | 451 | 1, 2.157 | 34% | 0 | 0 | 0 | 1 | 2, 3, 43% | 43%, 44% | 6.3e-5 |
| lumpy | 0.02 | spend / 90 days | 451 | 0.979, 0.999 | 0% | 0 | 0 | 0 | 1 | 2, 3, 41% | 48%, 38% | 4.8e-5 |
| lumpy | 0.02 | lond | 451 | 0.07, 0.199 | 0% | 0 | 0 | 0 | 1 | 2, 3, 39% | 40%, 39% | 3.2e-5 |
| lumpy | 0.02 | lond / 450 runs | 451 | 1, 2.151 | 34% | 0.0013 | 0.0013 | 0.0001 | 1 | 1, 3, 57% | 56%, 57% | 2.9e-4 |
| lumpy | 0.02 | lond / 90 days | 451 | 0.979, 0.999 | 0% | 0.0013 | 0.0013 | 0.0001 | 1 | 1, 3, 55% | 57%, 54% | 2.9e-4 |
