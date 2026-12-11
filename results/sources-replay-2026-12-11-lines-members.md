# sources-replay --edits 2026-12-11

Real edits to each file whose blocks are read (JS/TS, Python, Rust, MoonBit, OCaml) in a suite's inputs, on paper: the mean share of the suite's tests whose digest changes (new code for them), by file and by line. comment: a comment in its first block of code; code: a statement in one block (each block of code in turn); function: a new function nothing calls; import: a new import at its top. covered: a file some test's coverage names (read by the blocks each test ran); other: its test files and shared files, which no coverage names (read whole, without comments).

| config | suite | tests | file | edit | edits | by file | by line | edits by line that change no test |
|---|---|---:|---|---|---:|---:|---:|---:|
| pts.generic.json | node-test | 12 | covered | comment | 5 | 0.333 | 0 | 5 |
| pts.generic.json | node-test | 12 | covered | code | 16 | 0.349 | 0.344 | 0 |
| pts.generic.json | node-test | 12 | covered | function | 5 | 0.333 | 0 | 5 |
| pts.generic.json | node-test | 12 | covered | import | 5 | 0.333 | 0.333 | 0 |
| pts.generic.json | node-test | 12 | other | comment | 6 | 0.167 | 0 | 6 |
| pts.generic.json | node-test | 12 | other | code | 13 | 0.199 | 0.096 | 0 |
| pts.generic.json | node-test | 12 | other | function | 6 | 0.167 | 0.167 | 0 |
| pts.generic.json | node-test | 12 | other | import | 6 | 0.167 | 0.167 | 0 |
| pts.generic.json | shop-e2e | 5 | covered | comment | 5 | 1 | 0 | 5 |
| pts.generic.json | shop-e2e | 5 | covered | code | 20 | 1 | 0.97 | 0 |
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
| pts.flaky.json | flaky-py | 6 | covered | comment | 4 | 1 | 0 | 4 |
| pts.flaky.json | flaky-py | 6 | covered | code | 17 | 1 | 0.539 | 0 |
| pts.flaky.json | flaky-py | 6 | covered | function | 4 | 1 | 0 | 4 |
| pts.flaky.json | flaky-py | 6 | covered | import | 4 | 1 | 1 | 0 |
| pts.flaky.json | flaky-rust | 5 | covered | comment | 2 | 0.8 | 0 | 2 |
| pts.flaky.json | flaky-rust | 5 | covered | code | 14 | 0.886 | 0.443 | 0 |
| pts.flaky.json | flaky-rust | 5 | covered | function | 2 | 0.8 | 0 | 2 |
| pts.flaky.json | flaky-rust | 5 | covered | import | 2 | 0.8 | 0.8 | 0 |
| pts.flaky.json | flaky-web | 4 | covered | comment | 1 | 1 | 0 | 1 |
| pts.flaky.json | flaky-web | 4 | covered | code | 3 | 1 | 0.75 | 0 |
| pts.flaky.json | flaky-web | 4 | covered | function | 1 | 1 | 0 | 1 |
| pts.flaky.json | flaky-web | 4 | covered | import | 1 | 1 | 1 | 0 |
| pts.flaky.json | flaky-web | 4 | other | comment | 4 | 0.75 | 0 | 4 |
| pts.flaky.json | flaky-web | 4 | other | code | 6 | 0.667 | 0.5 | 0 |
| pts.flaky.json | flaky-web | 4 | other | function | 4 | 0.75 | 0.75 | 0 |
| pts.flaky.json | flaky-web | 4 | other | import | 4 | 0.75 | 0.75 | 0 |
| pts.flaky.json | flaky-moonbit | 3 | covered | comment | 1 | 1 | 0 | 1 |
| pts.flaky.json | flaky-moonbit | 3 | covered | code | 4 | 1 | 0.5 | 0 |
| pts.flaky.json | flaky-moonbit | 3 | covered | function | 1 | 1 | 0 | 1 |
| pts.flaky.json | flaky-moonbit | 3 | other | comment | 1 | 1 | 0 | 1 |
| pts.flaky.json | flaky-moonbit | 3 | other | code | 3 | 1 | 0.333 | 0 |
| pts.flaky.json | flaky-moonbit | 3 | other | function | 1 | 1 | 1 | 0 |
| pts.flaky.json | flaky-ocaml | 3 | covered | comment | 1 | 1 | 0 | 1 |
| pts.flaky.json | flaky-ocaml | 3 | covered | code | 4 | 1 | 0.5 | 0 |
| pts.flaky.json | flaky-ocaml | 3 | covered | function | 1 | 1 | 0 | 1 |
| pts.flaky.json | flaky-ocaml | 3 | covered | import | 1 | 1 | 1 | 0 |
| pts.flaky.json | flaky-ocaml | 3 | other | comment | 2 | 1 | 0 | 2 |
| pts.flaky.json | flaky-ocaml | 3 | other | code | 10 | 1 | 0.8 | 0 |
| pts.flaky.json | flaky-ocaml | 3 | other | function | 2 | 1 | 1 | 0 |
| pts.flaky.json | flaky-ocaml | 3 | other | import | 2 | 1 | 1 | 0 |
| pts.flaky.json | flaky-go | 3 | covered | comment | 1 | 1 | 0 | 1 |
| pts.flaky.json | flaky-go | 3 | covered | code | 6 | 1 | 0.667 | 0 |
| pts.flaky.json | flaky-go | 3 | covered | function | 1 | 1 | 0 | 1 |
| pts.flaky.json | flaky-go | 3 | covered | import | 1 | 1 | 1 | 0 |
| pts.flaky.json | flaky-go | 3 | other | comment | 1 | 1 | 0 | 1 |
| pts.flaky.json | flaky-go | 3 | other | code | 5 | 1 | 0.6 | 0 |
| pts.flaky.json | flaky-go | 3 | other | function | 1 | 1 | 1 | 0 |
| pts.flaky.json | flaky-go | 3 | other | import | 1 | 1 | 1 | 0 |
