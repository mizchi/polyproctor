# Prior weights of the risk model, offline (2026-12-11)

The time until the first failing test ends, as a share of the selected tests' time, on one worker by p/t; mean over the mutants whose selection runs a passing test beside a failing one (their number in brackets). Leave-one-out / stream (200 random orders). Data: results/fail-first-mutants-2026-12-11.json, results/affected-langs-2026-12-11.json.

| setting | shop, all (21) | shop, e2e alone (15) | languages (9) |
|---|---:|---:|---:|
| shortest first | 0.173 / 0.173 | 0.511 / 0.511 | 0.417 / 0.417 |
| A = 2 at every level (as now) | 0.087 / 0.166 | 0.282 / 0.419 | 0.437 / 0.435 |
| test and file A = 10 | 0.088 / 0.159 | 0.264 / 0.416 | 0.437 / 0.435 |
| test and file A = 50 | 0.077 / 0.139 | 0.318 / 0.429 | 0.417 / 0.425 |
| no test, no file level | 0.078 / 0.125 | 0.355 / 0.433 | 0.417 / 0.425 |
| no test level | 0.087 / 0.166 | 0.314 / 0.454 | 0.437 / 0.435 |
| no file level | 0.087 / 0.150 | 0.280 / 0.392 | 0.437 / 0.435 |
| fitted to the history (empirical Bayes) | 0.088 / 0.161 | 0.369 / 0.453 | 0.437 / 0.435 |

Weights fitted to the whole history: shop test Infinity, file Infinity, line 5; languages test 5, file Infinity, line 10.
