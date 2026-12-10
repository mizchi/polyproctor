# pts against node --test and vitest run (2026-12-10)

fixtures/bench: 40 files of 10 tests (tiny: empty tests; work: each test spins 400k iterations). 3 workers unless the label says otherwise; pts optimized plans for the machine's 4 cores. pts parallel runs the same command as the runner row (one batch of 3 workers); (src/cli.ts) is pts started as TypeScript, the others start from bin/pts.mjs. Median of 10 runs [p25, p75] after 2 warm-up rounds, variants taking turns. Wall time of the whole command.

| scenario | variant | median | [p25, p75] | vs the runner |
|---|---|---:|---|---:|
| node-tiny | node --test | 626ms | [618, 635] | - |
| node-tiny | node --test, pts reporter | 610ms | [601, 632] | -16ms (-3%) |
| node-tiny | node --test, 4 workers | 542ms | [528, 552] | -84ms (-13%) |
| node-tiny | pts parallel (src/cli.ts) | 714ms | [704, 739] | +88ms (14%) |
| node-tiny | pts parallel | 668ms | [664, 672] | +42ms (7%) |
| node-tiny | pts optimized | 594ms | [592, 622] | -32ms (-5%) |
| vitest-tiny | vitest run | 1474ms | [1461, 1526] | - |
| vitest-tiny | vitest run, json report | 1468ms | [1443, 1513] | -7ms (-0%) |
| vitest-tiny | vitest run, 4 workers | 1257ms | [1230, 1284] | -217ms (-15%) |
| vitest-tiny | pts parallel (src/cli.ts) | 1640ms | [1610, 1680] | +166ms (11%) |
| vitest-tiny | pts parallel | 1541ms | [1513, 1566] | +67ms (5%) |
| vitest-tiny | pts optimized | 1297ms | [1288, 1322] | -177ms (-12%) |
| node-work | node --test | 1620ms | [1605, 1647] | - |
| node-work | node --test, pts reporter | 1603ms | [1580, 1617] | -17ms (-1%) |
| node-work | node --test, 4 workers | 1244ms | [1232, 1252] | -376ms (-23%) |
| node-work | pts parallel (src/cli.ts) | 1690ms | [1678, 1720] | +70ms (4%) |
| node-work | pts parallel | 1661ms | [1618, 1685] | +40ms (2%) |
| node-work | pts optimized | 1300ms | [1287, 1332] | -320ms (-20%) |
| vitest-work | vitest run | 2487ms | [2457, 2508] | - |
| vitest-work | vitest run, json report | 2475ms | [2431, 2540] | -12ms (-0%) |
| vitest-work | vitest run, 4 workers | 1958ms | [1922, 1999] | -529ms (-21%) |
| vitest-work | pts parallel (src/cli.ts) | 2595ms | [2562, 2612] | +108ms (4%) |
| vitest-work | pts parallel | 2504ms | [2478, 2524] | +17ms (1%) |
| vitest-work | pts optimized | 2040ms | [1986, 2107] | -446ms (-18%) |
