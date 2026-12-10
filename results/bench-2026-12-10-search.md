| plan | runs | actual (median) | [min, max] | planned estimate | replayed |
|---|---:|---:|---|---:|---:|
| descent: vitest 1x4, playwright 1x2, e2e 1x1, pytest 1x1, go 1x3; lpt, 1.5C | 5 | 14.0s | [13.8s, 14.2s] | 12.9s | 12.9s |
| full search: vitest 1x4, playwright 1x2, e2e 1x1, pytest 1x1, go 1x3; given, 1.5C | 5 | 14.8s | [14.6s, 15.1s] | 12.9s | 12.9s |
| first model: first model: vitest 2x1, playwright 2x1, e2e 1x1, pytest 1x1, go 1x1; lpt, 2C | 5 | 14.3s | [14.0s, 14.7s] | 13.0s | 13.5s |
| parallel: parallel | 5 | 14.1s | [14.0s, 14.6s] | 14.1s | 14.1s |

## descent
strategy optimized: estimated 12.9s on 4 cores
lower bound 12.6s (area: area 12.6s, longest suite playwright 4.2s)
gap to lower bound 2.6%
cores asked (per busy worker): vitest=3.8/4 (1.04) pytest=1.0/1 (1.00) e2e=1.1/1 (1.05) playwright=2.0/2 (1.09) go=2.5/3 (0.99)
shapes: vitest=1x4 playwright=1x2 e2e=1x1 pytest=1x1 go=1x3 (batches x workers), priority=lpt, admit=1.5xC
actual 14.2s
[svc] browser  |────────────────────────────────────────────────────────────────| 14.1s
[svc] web      |────────────────────────────────────────────────────────────────| 14.2s
vitest k=4     |███████████████████████                                         | 5.1s
pytest k=1     |███████████████████████████████████████████                     | 9.4s
e2e k=1        |███████████████████████████████████████████                     | 9.5s
playwright k=2 |                       █████████████████████████████████████████| 9.0s
go k=3         |                                           ██████████████████   | 4.1s
                0                                                          14.2s

## full search
strategy optimized: estimated 12.9s on 4 cores
lower bound 12.6s (area: area 12.6s, longest suite playwright 4.2s)
gap to lower bound 2.2%
cores asked (per busy worker): pytest=1.0/1 (1.00) go=2.5/3 (0.99) playwright=2.0/2 (1.09) e2e=1.1/1 (1.05) vitest=3.8/4 (1.04)
shapes: vitest=1x4 playwright=1x2 e2e=1x1 pytest=1x1 go=1x3 (batches x workers), priority=given, admit=1.5xC
actual 14.9s
[svc] browser  |·───────────────────────────────────────────────────────        | 12.8s
[svc] web      |────────────────────────────────────────────────────────        | 13.0s
pytest k=1     |██████████████████████████████████████████                      | 9.7s
go k=3         |█████████████████                                               | 4.1s
playwright k=2 | ████████████████████████████████████████████████               | 11.1s
e2e k=1        |                 ███████████████████████████████████████        | 8.9s
vitest k=4     |                                                 ███████████████| 3.6s
                0                                                          14.9s

## first model
strategy optimized: estimated 13.0s on 4 cores
lower bound 12.1s (area: area 12.1s, longest suite playwright 3.9s)
gap to lower bound 7.2%
shapes: vitest=2x1 playwright=2x1 e2e=1x1 pytest=1x1 go=1x1 (batches x workers), priority=lpt, admit=2xC
actual 14.0s
[svc] browser    |·───────────────────────────────────────────────────────────────| 13.8s
[svc] web        |────────────────────────────────────────────────────────────────| 13.9s
vitest#2 k=1     |███████████████████████████████████████████████████             | 11.0s
vitest#1 k=1     |████████████████████████████████████████████████                | 10.5s
pytest k=1       |████████████████████████████████████████████████████████████    | 13.1s
go k=1           |███████████████████████████████████████████████████████████     | 12.8s
playwright#1 k=1 | ███████████████████████████████████████████████████████████    | 12.9s
playwright#2 k=1 | ███████████████████████████████████████████████████████████████| 13.7s
e2e k=1          | ████████████████████████████████████████████████████████████   | 13.2s
                  0                                                          14.0s

## parallel
strategy parallel: estimated 14.1s on 4 cores
lower bound 12.6s (area: area 12.6s, longest suite playwright 4.2s)
gap to lower bound 12.2%
cores asked (per busy worker): vitest=3.0/3 (1.04) playwright=2.0/2 (1.09) e2e=1.9/2 (1.05) pytest=1.0/1 (1.00) go=2.5/4 (0.99)
actual 14.5s
[svc] browser  |·────────────────────────────────────────────────────────────── | 14.1s
[svc] web      |─────────────────────────────────────────────────────────────── | 14.3s
vitest k=3     |████████████████████████████████████████████████                | 10.8s
pytest k=1     |████████████████████████████████████████████████████████████████| 14.5s
go k=4         |██████████████████████████████                                  | 6.8s
playwright k=2 | ██████████████████████████████████████████████████████████████ | 14.1s
e2e k=2        | █████████████████████████████████████████████████              | 11.2s
                0                                                          14.5s

bench written to /home/user/playground/2026-12-07-polyglot-test-scheduler/.pts/bench-search-2026-12-10T02-19-19-013Z.json
