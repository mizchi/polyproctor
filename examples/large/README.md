# Large: a monorepo over several machines

English | [日本語](README.ja.md)

A company's monorepo: many teams, every language the company uses, more tests than one machine runs in the time a pull request may wait. Every CI run fans out over 4 machines.

The monorepo here is generated (`node gen.mjs`), a scale model of one: 686 tests that each burn CPU for a time drawn from a heavy-tailed distribution, as real ones of their size would take. `--scale F` makes them F times slower.

```
packages/<name>/    24 TypeScript packages (node:test): 100 test files, 522 tests. A package imports one or two below it;
                    every test uses packages/testkit
services/<name>/    6 Python services (pytest): 19 files, 91 tests; services/conftest.py puts each one's src/ on the path
go/                 the gateway, one Go module of 8 packages (go test): 13 files, 43 tests
apps/<name>/        3 web apps: storefront, admin, payments
e2e/<app>/          their browser tests (Playwright): 12 files, 30 tests. payments' tests share a sandbox account
proctor.config.json
gen.mjs             writes the above
ci/test.yml         plan, 4 test machines, merge
scripts/simulate-ci.mjs   the same CI on this machine
```

One test is flaky on purpose: `packages/notifications/test/delivery.test.ts` fails 1 time in 4.

## What ppr does here

- **A suite per runner, not per package.** One `ts` suite finds the test files of all 24 packages (`packages/*/test/**/*.test.ts`) and plans them as batches; so do `py` for the services and `go` for the gateway. Adding a package adds no CI job.
- **A split by learned time.** `--shard i/4` runs machine i's share. Every machine computes the split from the same state, so they agree without talking to each other (the run prints the split's digest). The split balances the learned work, then the machines' lower bounds (the longest unit, a suite that cannot split). Before any history, priors split it.
- **The machines' learning, merged.** Each machine learns from its own share: unit times, coverage, verdicts. `ppr state merge` puts the machines' states back into the one they started from, so the next run plans with everything every machine learned. A record one machine changed is taken from it; counters add up; the results databases merge as `ppr db merge` does.
- **Only what a change reaches, also when sharded.** A pull request runs `--affected --shard i/4`: every machine selects from the same coverage map, then splits the selection.
- **A resource with a capacity.** The payments app's browser tests share one sandbox account: `"resources": [{ "name": "payments-sandbox", "capacity": 1 }]`, and the `e2e-payments` suite takes it `per-worker`. ppr never runs two of them at once, and plans the rest around them. The capacity is per machine: a sandbox shared by all machines needs one machine's share of it.

## CI

[ci/test.yml](ci/test.yml) has three jobs:

1. **plan** finds main's latest state (`actions/cache/restore` with `lookup-only`) and passes its key on, so that every machine and the merge restore the same one.
2. **test**, 4 machines (a matrix): `npx ppr run --shard i/4` (`--affected` in a pull request), each uploading its `.proctor/` (its state, and its run).
3. **merge**: `ppr merge` over the machines' runs (one report, JUnit); on main, `ppr state merge` of the machines' states into the base, saved as main's next state. The gate is every machine passing (a quarantined test's failure, exonerated, does not fail its machine).

The cache leaves `.proctor/runs/` out: the runs are in the machines' artifacts, and the state stays small.

## Run it

Needs Go, Python 3.12+ with pytest, and Chromium for Playwright.

```bash
cd examples/large && node gen.mjs
```

```bash
node ../../bin/ppr.mjs run                 # all of it on this machine
```

```bash
node scripts/simulate-ci.mjs               # the CI: 3 runs of 3 machines, one machine after another
```

## What happened when we ran it

On one machine (4 cores): 686 tests in 16.1s (planned 21.9s). The flaky test failed once and passed on its retry: *flaky*, and the run passed.

`scripts/simulate-ci.mjs` with 3 machines (each one alone on this machine's 4 cores, one after another):

| CI run | machine 1 | machine 2 | machine 3 | slowest |
|---|---:|---:|---:|---:|
| main #1: every test, no history (split by priors) | 3.7s | 7.9s | 8.5s | 8.5s |
| main #2: every test, split by what #1 learned | 5.9s | 5.1s | 7.2s | 7.2s |
| PR #3: a change to `packages/pricing`, `--affected` | 1.3s | 1.1s | 0.7s | 1.3s |

- main #1's split, on priors alone, gave machine 1 the Go module and a third of the TypeScript, and the other two the browser tests and the Python services besides: 3.7s against 8.5s.
- After `ppr state merge` of #1's three states (144 units, 686 tests in the coverage map, 686 verdicts), main #2 split by learned work: the slowest machine 15% sooner, the machines within 2.1s of each other.
- PR #3 changed one line of `packages/pricing/src/index.ts`. From the merged coverage map, every machine picked the same 17 of 144 test files (102 tests: pricing's, and those of the packages that use it, directly or through another) and split them 6 / 5 / 6. Python, Go and the browser tests stayed out.
- The machines' times vary by a second from run to run on this machine; the flaky test passes or fails at random.
