# sources-replay --edits 2026-12-11

Real edits to each JS/TS file in a suite's inputs, on paper: the mean share of the suite's tests whose digest changes (new code for them), by file and by line. comment: a comment in its first block of code; code: a statement in one block (each block of code in turn); function: a new function nothing calls; import: a new import at its top. covered: a file some test's coverage names (read by the blocks each test ran); other: its test files and shared files, which no coverage names (read whole, without comments).

| config | suite | tests | file | edit | edits | by file | by line | edits by line that change no test |
|---|---|---:|---|---|---:|---:|---:|---:|
| pts.generic.json | node-test | 12 | covered | comment | 5 | 0.333 | 0 | 5 |
| pts.generic.json | node-test | 12 | covered | code | 10 | 0.358 | 0.35 | 0 |
| pts.generic.json | node-test | 12 | covered | function | 5 | 0.333 | 0 | 5 |
| pts.generic.json | node-test | 12 | covered | import | 5 | 0.333 | 0.333 | 0 |
| pts.generic.json | node-test | 12 | other | comment | 6 | 0.167 | 0 | 6 |
| pts.generic.json | node-test | 12 | other | code | 10 | 0.183 | 0.1 | 0 |
| pts.generic.json | node-test | 12 | other | function | 6 | 0.167 | 0.167 | 0 |
| pts.generic.json | node-test | 12 | other | import | 6 | 0.167 | 0.167 | 0 |
| pts.generic.json | shop-e2e | 5 | covered | comment | 5 | 1 | 0 | 5 |
| pts.generic.json | shop-e2e | 5 | covered | code | 14 | 1 | 0.957 | 0 |
| pts.generic.json | shop-e2e | 5 | covered | function | 5 | 1 | 0 | 5 |
| pts.generic.json | shop-e2e | 5 | covered | import | 5 | 1 | 1 | 0 |
| pts.generic.json | shop-e2e | 5 | other | comment | 6 | 0.667 | 0 | 6 |
| pts.generic.json | shop-e2e | 5 | other | code | 9 | 0.644 | 0.556 | 0 |
| pts.generic.json | shop-e2e | 5 | other | function | 6 | 0.667 | 0.667 | 0 |
| pts.generic.json | shop-e2e | 5 | other | import | 6 | 0.667 | 0.667 | 0 |
| pts.flaky.json | flaky-node | 12 | covered | comment | 2 | 0.5 | 0 | 2 |
| pts.flaky.json | flaky-node | 12 | covered | code | 5 | 0.567 | 0.4 | 0 |
| pts.flaky.json | flaky-node | 12 | covered | function | 2 | 0.5 | 0 | 2 |
| pts.flaky.json | flaky-node | 12 | covered | import | 2 | 0.5 | 0.5 | 0 |
| pts.flaky.json | flaky-node | 12 | other | comment | 3 | 0.333 | 0 | 3 |
| pts.flaky.json | flaky-node | 12 | other | code | 9 | 0.333 | 0.13 | 0 |
| pts.flaky.json | flaky-node | 12 | other | function | 3 | 0.333 | 0.333 | 0 |
| pts.flaky.json | flaky-node | 12 | other | import | 3 | 0.333 | 0.333 | 0 |
