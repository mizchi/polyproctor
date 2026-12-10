
## runs-2026-12-10-search

| plan | runs | actual | saved history | relearned | log units | USL f | c per worker | c factored | no c | log + USL + c per worker | Monte Carlo p50 [p10, p90] (runs inside) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| vitest 1x4, playwright 1x2, e2e 1x1, pytest 1x1, go 1x3; lpt, 1.5C | 5 | 14.0s | 12.9s (-8%) | 12.9s (-8%) | 12.9s (-8%) | 13.0s (-8%) | 12.9s (-8%) | 13.0s (-8%) | 12.9s (-8%) | 13.0s (-8%) | 13.0s (-7%) [12.6, 13.5] (0/5) |
| vitest 1x4, playwright 1x2, e2e 1x1, pytest 1x1, go 1x3; given, 1.5C | 5 | 14.8s | 12.9s (-13%) | 12.9s (-13%) | 12.9s (-13%) | 12.9s (-13%) | 12.9s (-13%) | 12.8s (-14%) | 12.9s (-13%) | 12.9s (-13%) | 13.1s (-12%) [12.6, 13.6] (0/5) |
| first model: vitest 2x1, playwright 2x1, e2e 1x1, pytest 1x1, go 1x1; lpt, 2C | 5 | 14.3s | 13.5s (-6%) | 13.5s (-6%) | 13.5s (-6%) | 13.4s (-7%) | 13.5s (-6%) | 14.0s (-2%) | 13.4s (-6%) | 13.4s (-7%) | 13.8s (-4%) [13.3, 14.3] (4/5) |
| parallel | 5 | 14.1s | 14.1s (+0%) | 14.1s (+0%) | 14.1s (+0%) | 13.9s (-1%) | 14.2s (+1%) | 14.6s (+4%) | 14.1s (+0%) | 14.0s (-1%) | 14.2s (+1%) [13.7, 14.8] (5/5) |

relearned vs saved: units (median |ratio - 1|) 0.0%; f {"vitest":{"1":1.02,"2":1.01,"4":0.92},"playwright":{"1":0.99,"3":1.05,"4":1.01},"e2e":{"1":0.86,"3":1.17,"4":1.15},"pytest":{},"go":{"1":0.98,"2":1,"3":0.98}} vs {"vitest":{"1":1.02,"2":1.01,"4":0.92},"playwright":{"1":0.99,"3":1.05,"4":1.01},"e2e":{"1":0.86,"3":1.17,"4":1.15},"pytest":{},"go":{"1":0.98,"2":1,"3":0.98}}
c (presence): relearned {"playwright":{"e2e":1.08},"e2e":{}}, saved {"playwright":{"e2e":1.08},"e2e":{}}
c per worker: {"playwright":{"e2e":1.076},"e2e":{"playwright":1}}; factored a {"vitest":0.034,"playwright":0.023,"e2e":0,"pytest":0.001,"go":0} b {"vitest":0.66,"playwright":1.31,"e2e":0,"pytest":3.03,"go":0}
spreads: unit sigma (median) {"vitest":0.163,"playwright":0.076,"e2e":0.065,"pytest":0.073,"go":0.051}, run {"vitest":0.05,"playwright":0.021,"e2e":0.069,"pytest":0.061,"go":0.046}, start-up {"vitest":0.04,"playwright":0.088,"e2e":0.119,"pytest":0.154,"go":0.292}

## all benches: the planned runs (optimized)

| model | plans | mean error | mean of |error| | worst |
|---|---:|---:|---:|---:|
| saved history | 3 | -9% | 8.8% | -13% |
| relearned | 3 | -9% | 8.8% | -13% |
| log units | 3 | -9% | 8.8% | -13% |
| USL f | 3 | -9% | 9.0% | -13% |
| c per worker | 3 | -9% | 8.8% | -13% |
| c factored | 3 | -8% | 8.0% | -14% |
| no c | 3 | -9% | 9.0% | -13% |
| log + USL + c per worker | 3 | -9% | 9.0% | -13% |
| Monte Carlo p50 | 3 | -7% | 7.5% | -12% |

Monte Carlo: 4 of 15 planned runs inside [p10, p90] (80% expected if the spread were right)
sequential and parallel (1 plans): saved history +0%, relearned +0%, log units +0%, USL f -1%, c per worker +1%, c factored +4%, no c +0%, log + USL + c per worker -1%
