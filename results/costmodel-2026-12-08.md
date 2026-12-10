
## runs-2026-12-08-interference

| plan | runs | actual | saved history | relearned | log units | USL f | c per worker | c factored | no c | log + USL + c per worker | Monte Carlo p50 [p10, p90] (runs inside) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| sequential | 3 | 26.9s | 27.6s (+2%) | 27.5s (+2%) | 27.5s (+2%) | 27.2s (+1%) | 27.0s (+0%) | 26.7s (-1%) | 28.5s (+6%) | 26.7s (-1%) | 27.4s (+2%) [26.0, 28.6] (3/3) |
| parallel | 3 | 14.3s | 15.2s (+6%) | 15.2s (+6%) | 15.1s (+6%) | 14.8s (+4%) | 14.6s (+2%) | 15.5s (+9%) | 15.0s (+5%) | 14.3s (-0%) | 15.0s (+5%) [14.2, 16.1] (2/3) |
| vitest 1x3, playwright 2x2, e2e 1x4, pytest 1x1, go 1x3; area, 1C | 3 | 15.9s | 16.3s (+3%) | 16.2s (+2%) | 16.2s (+2%) | 16.1s (+2%) | 15.9s (+0%) | 15.8s (-0%) | 16.8s (+6%) | 15.9s (+0%) | 16.5s (+4%) [15.7, 17.3] (3/3) |
| vitest 1x3, playwright 1x4, e2e 1x4, pytest 1x1, go 1x2; area, 1.5C | 3 | 15.2s | 15.1s (-1%) | 15.0s (-1%) | 15.0s (-1%) | 14.8s (-3%) | 14.7s (-4%) | 14.8s (-3%) | 15.7s (+3%) | 14.5s (-5%) | 15.0s (-1%) [14.3, 15.9] (3/3) |
| first model: vitest 2x1, playwright 1x4, e2e 2x1, pytest 1x1, go 1x1; lpt, 2C | 3 | 14.1s | 14.5s (+3%) | 14.4s (+2%) | 14.4s (+2%) | 14.3s (+2%) | 14.0s (-0%) | 14.8s (+6%) | 15.0s (+7%) | 13.9s (-1%) | 14.2s (+1%) [13.5, 15.0] (3/3) |
| vitest 1x3, playwright 1x4, e2e 1x3, pytest 1x1, go 1x4; lpt, 1C | 3 | 16.6s | 16.8s (+1%) | 16.7s (+1%) | 16.7s (+0%) | 16.4s (-1%) | 16.4s (-1%) | 16.3s (-2%) | 17.3s (+4%) | 16.1s (-3%) | 16.6s (-0%) [15.7, 17.4] (3/3) |
| vitest 1x2, playwright 4x1, e2e 3x1, pytest 1x1, go 1x4; lpt, 1C | 3 | 19.3s | 18.7s (-3%) | 18.6s (-3%) | 18.6s (-3%) | 18.6s (-4%) | 18.1s (-6%) | 18.1s (-6%) | 18.8s (-3%) | 18.1s (-6%) | 18.7s (-3%) [17.9, 19.8] (2/3) |

relearned vs saved: units (median |ratio - 1|) 0.0%; f {"vitest":{"1":0.96,"2":0.97,"4":0.92},"playwright":{"1":0.96,"3":1.01,"4":1},"e2e":{"1":1,"3":1.1,"4":1.21},"pytest":{},"go":{"1":1.01,"2":1,"3":0.99}} vs {"vitest":{"1":0.96,"2":0.97,"4":0.92},"playwright":{"1":0.96,"3":1.01,"4":1},"e2e":{"1":1,"3":1.1,"4":1.21},"pytest":{},"go":{"1":1.01,"2":1,"3":0.99}}
c (presence): relearned {"e2e":{"playwright":1.08},"playwright":{"e2e":1.28}}, saved {"e2e":{"playwright":1.08},"playwright":{"e2e":1.28}}
c per worker: {"e2e":{"playwright":1.02},"playwright":{"e2e":1.132}}; factored a {"vitest":0.039,"playwright":0.044,"e2e":0.016,"pytest":0,"go":0} b {"vitest":0,"playwright":0.77,"e2e":2.19,"pytest":1.44,"go":0.61}
spreads: unit sigma (median) {"vitest":0.154,"playwright":0.106,"e2e":0.096,"pytest":0.119,"go":0.062}, run {"vitest":0.064,"playwright":0.112,"e2e":0.07,"pytest":0.05,"go":0.054}, start-up {"vitest":0.081,"playwright":0.088,"e2e":0.157,"pytest":0.269,"go":0.411}

## runs-2026-12-08-self-rate

| plan | runs | actual | saved history | relearned | log units | USL f | c per worker | c factored | no c | log + USL + c per worker | Monte Carlo p50 [p10, p90] (runs inside) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| sequential | 3 | 26.7s | 27.3s (+2%) | 27.3s (+2%) | 27.3s (+2%) | 27.1s (+1%) | 27.3s (+2%) | 27.1s (+1%) | 27.3s (+2%) | 27.1s (+1%) | 27.2s (+2%) [26.6, 27.8] (2/3) |
| parallel | 3 | 14.3s | 14.2s (-0%) | 14.2s (-0%) | 14.2s (-0%) | 14.1s (-1%) | 14.2s (-0%) | 14.6s (+3%) | 14.2s (-0%) | 14.1s (-1%) | 14.2s (-0%) [13.9, 14.5] (2/3) |
| vitest 1x3, playwright 2x2, e2e 2x2, pytest 1x1, go 1x4; area, 1C | 3 | 16.9s | 15.9s (-6%) | 15.9s (-6%) | 15.9s (-6%) | 16.0s (-5%) | 15.9s (-6%) | 16.4s (-3%) | 15.9s (-6%) | 16.0s (-5%) | 16.0s (-5%) [15.6, 16.5] (0/3) |
| vitest 1x4, playwright 1x2, e2e 1x1, pytest 1x1, go 1x2; lpt, 1.5C | 3 | 14.1s | 13.0s (-8%) | 13.0s (-8%) | 13.0s (-8%) | 13.0s (-8%) | 13.0s (-8%) | 13.0s (-8%) | 13.0s (-8%) | 13.0s (-8%) | 13.1s (-8%) [12.7, 13.4] (0/3) |
| first model: vitest 1x4, playwright 1x1, e2e 1x3, pytest 1x1, go 1x2; lpt, 1.5C | 3 | 15.8s | 14.1s (-10%) | 14.1s (-10%) | 14.1s (-10%) | 14.4s (-8%) | 14.1s (-10%) | 14.3s (-9%) | 14.1s (-10%) | 14.4s (-8%) | 14.2s (-10%) [13.8, 14.6] (0/3) |
| vitest 1x3, playwright 1x4, e2e 1x3, pytest 1x1, go 1x4; lpt, 1C | 3 | 16.1s | 17.1s (+6%) | 17.1s (+6%) | 17.1s (+6%) | 16.7s (+4%) | 17.1s (+6%) | 17.6s (+9%) | 17.1s (+6%) | 16.7s (+4%) | 17.0s (+5%) [16.5, 17.6] (0/3) |
| vitest 1x2, playwright 4x1, e2e 3x1, pytest 1x1, go 1x4; lpt, 1C | 3 | 18.8s | 18.0s (-4%) | 18.0s (-4%) | 18.0s (-4%) | 18.0s (-4%) | 18.0s (-4%) | 18.3s (-3%) | 18.0s (-4%) | 18.0s (-4%) | 18.0s (-4%) [17.6, 18.5] (0/3) |

relearned vs saved: units (median |ratio - 1|) 0.0%; f {"vitest":{"1":0.97,"2":0.96,"4":0.95},"playwright":{"1":0.96,"3":1,"4":1},"e2e":{"1":0.91,"3":1.18,"4":1.14},"pytest":{},"go":{"1":0.97,"2":0.97,"3":1.03}} vs {"vitest":{"1":0.97,"2":0.96,"4":0.95},"playwright":{"1":0.96,"3":1,"4":1},"e2e":{"1":0.91,"3":1.18,"4":1.14},"pytest":{},"go":{"1":0.97,"2":0.97,"3":1.03}}
c (presence): relearned {"e2e":{},"playwright":{}}, saved {"e2e":{},"playwright":{}}
c per worker: {"e2e":{"playwright":1},"playwright":{}}; factored a {"go":0,"vitest":0.035,"playwright":0.012,"e2e":0,"pytest":0} b {"go":0,"vitest":0,"playwright":0.59,"e2e":0,"pytest":4.41}
spreads: unit sigma (median) {"vitest":0.149,"playwright":0.061,"e2e":0.064,"pytest":0.031,"go":0.021}, run {"vitest":0.061,"playwright":0.019,"e2e":0.08,"pytest":0.019,"go":0.018}, start-up {"vitest":0.099,"playwright":0.127,"e2e":0.1,"pytest":0.168,"go":0.389}

## runs-2026-12-08-self-rate-n

| plan | runs | actual | saved history | relearned | log units | USL f | c per worker | c factored | no c | log + USL + c per worker | Monte Carlo p50 [p10, p90] (runs inside) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| sequential | 3 | 26.7s | 27.2s (+2%) | 27.2s (+2%) | 27.2s (+2%) | 26.8s (+1%) | 27.2s (+2%) | 26.8s (+0%) | 27.6s (+4%) | 26.8s (+1%) | 27.0s (+1%) [25.7, 28.1] (3/3) |
| parallel | 3 | 14.0s | 14.2s (+1%) | 14.2s (+1%) | 14.2s (+1%) | 14.0s (-0%) | 14.3s (+2%) | 15.1s (+8%) | 14.2s (+1%) | 14.0s (-0%) | 14.4s (+2%) [13.5, 15.1] (3/3) |
| vitest 1x3, playwright 1x3, e2e 1x2, pytest 1x1, go 1x2; area, 1C | 3 | 14.7s | 14.3s (-3%) | 14.3s (-3%) | 14.3s (-3%) | 14.2s (-3%) | 14.3s (-3%) | 14.0s (-4%) | 14.6s (-0%) | 14.2s (-3%) | 14.2s (-3%) [13.4, 15.0] (2/3) |
| vitest 1x4, playwright 1x2, e2e 1x2, pytest 2x1, go 3x1; lpt, 1.5C | 3 | 14.9s | 13.2s (-11%) | 13.2s (-11%) | 13.2s (-11%) | 13.2s (-11%) | 13.6s (-8%) | 13.9s (-6%) | 13.3s (-11%) | 13.4s (-10%) | 13.3s (-10%) [12.6, 14.2] (1/3) |
| first model: vitest 1x1, playwright 3x1, e2e 1x1, pytest 1x1, go 1x1; lpt, 1C | 3 | 13.9s | 13.7s (-1%) | 13.7s (-1%) | 13.7s (-1%) | 13.6s (-2%) | 13.7s (-1%) | 14.1s (+2%) | 14.0s (+1%) | 13.6s (-2%) | 14.0s (+1%) [13.1, 14.8] (3/3) |
| vitest 1x3, playwright 1x4, e2e 1x3, pytest 1x1, go 1x4; lpt, 1C | 3 | 16.3s | 16.4s (+1%) | 16.4s (+1%) | 16.4s (+1%) | 16.3s (-0%) | 16.4s (+1%) | 16.1s (-1%) | 16.7s (+2%) | 16.3s (-0%) | 16.4s (+0%) [15.4, 17.2] (2/3) |
| vitest 1x2, playwright 4x1, e2e 3x1, pytest 1x1, go 1x4; lpt, 1C | 3 | 19.6s | 18.0s (-8%) | 18.0s (-8%) | 18.0s (-8%) | 17.8s (-9%) | 18.0s (-8%) | 17.8s (-9%) | 18.0s (-8%) | 17.8s (-9%) | 18.0s (-8%) [17.1, 18.9] (0/3) |

relearned vs saved: units (median |ratio - 1|) 0.0%; f {"vitest":{"1":1.01,"2":0.99,"4":0.89},"playwright":{"1":0.97,"3":0.96,"4":1.02},"e2e":{"1":0.89,"3":1.04,"4":1.2},"pytest":{},"go":{"1":1,"2":1.01,"3":0.97}} vs {"vitest":{"1":1.01,"2":0.99,"4":0.89},"playwright":{"1":0.97,"3":0.96,"4":1.02},"e2e":{"1":0.89,"3":1.04,"4":1.2},"pytest":{},"go":{"1":1,"2":1.01,"3":0.97}}
c (presence): relearned {"e2e":{},"playwright":{"e2e":1.13}}, saved {"e2e":{},"playwright":{"e2e":1.13}}
c per worker: {"e2e":{"playwright":1},"playwright":{"e2e":1.135}}; factored a {"go":0.009,"vitest":0.037,"playwright":0.097,"e2e":0,"pytest":0} b {"go":0,"vitest":0,"playwright":3.7,"e2e":1.3,"pytest":0}
spreads: unit sigma (median) {"vitest":0.152,"playwright":0.103,"e2e":0.068,"pytest":0.078,"go":0.07}, run {"vitest":0.101,"playwright":0.105,"e2e":0.065,"pytest":0.068,"go":0.044}, start-up {"vitest":0.047,"playwright":0.127,"e2e":0.104,"pytest":0.06,"go":0.285}

## all benches: the planned runs (optimized)

| model | plans | mean error | mean of |error| | worst |
|---|---:|---:|---:|---:|
| saved history | 15 | -3% | 4.6% | -11% |
| relearned | 15 | -3% | 4.5% | -11% |
| log units | 15 | -3% | 4.5% | -11% |
| USL f | 15 | -3% | 4.4% | -11% |
| c per worker | 15 | -4% | 4.5% | -10% |
| c factored | 15 | -3% | 4.7% | -9% |
| no c | 15 | -1% | 5.3% | -11% |
| log + USL + c per worker | 15 | -4% | 4.6% | -10% |
| Monte Carlo p50 | 15 | -3% | 4.4% | -10% |

Monte Carlo: 22 of 45 planned runs inside [p10, p90] (80% expected if the spread were right)
sequential and parallel (6 plans): saved history +2%, relearned +2%, log units +2%, USL f +1%, c per worker +1%, c factored +3%, no c +3%, log + USL + c per worker -0%
