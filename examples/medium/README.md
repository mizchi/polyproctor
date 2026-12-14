# Medium: a product in four languages

English | [日本語](README.ja.md)

**lunchbox** sells bento for delivery. A few teams work on it: one owns the API and the storefront, one the delivery service, one the kitchen's tools. CI runs on one machine per run (4 cores; a larger runner raises `cores`).

```
contracts/menu.json   the menu: read by the API, the kitchen and (through the API) the storefront
api/                  TypeScript HTTP API (node:test): menu, cart, quotes; serves web/
delivery/             Go service: delivery fee by postcode zone and lunch rush (go test)
kitchen/              Python: the prep list per station from the day's orders (pytest)
web/                  the storefront
e2e/                  browser tests against the whole stack (Playwright)
scripts/stack.mjs     builds and starts delivery, then the API, as `docker compose up` would
proctor.config.json
ci/test.yml           pull requests, main, a weekly flaky report
```

## What ppr does here

Each team's runner stays as it is; ppr runs them as one.

- **Four runners on one machine.** node:test, go test (`{ppr}/src/go-tap.mjs`), pytest (with ppr's plugin, `-p pytest_proctor`) and Playwright are batches of one plan. ppr learns each one's unit times, launch cost and CPU use, and shapes the batches to finish together.
- **The stack once.** The `stack` service runs `scripts/stack.mjs` and waits for its `stack ready at <url>` line; the URL goes to the browser tests as `PROCTOR_BASE_URL`. It starts once per run, however many batches of browser tests there are, and only when they run.
- **Coverage in every language.** Each test's lines: V8 for TypeScript and the storefront, `go test -cover` per test for Go, `sys.monitoring` for Python. A test's coverage also names the files it *read*: `contracts/menu.json` for the API's and the kitchen's tests.
- **What coverage cannot see.** `inputs` lists, per suite, the files that a change to should run the suite whole: the browser tests depend on the API's and the delivery service's sources, which run in other processes, so those are their inputs.
- **Flaky tests across runs.** The results database keeps every verdict. A test that flips on the same code is quarantined: its failures no longer fail a pull request, but ppr keeps watching it and fails the run when it really breaks. Pull requests run on copies of main's database, several at once: `--watch-lane auto` gives each its own share of the watch's false-alarm budget (from `GITHUB_RUN_NUMBER`), and `--watch-period 90d` spends that budget per 90 days.

## CI

[ci/test.yml](ci/test.yml):

- pull request: `ppr run --affected --watch-lane auto --watch-period 90d`, with JUnit and CTRF reports
- push to main: every test; main's runs one at a time (a concurrency group), each saving the state the next starts from
- weekly: `ppr flaky` into the run's summary: the flaky tests with their evidence, quarantine, changepoints and the lines that cause them

## Run it

Needs Go, Python 3.12+ with pytest, and Chromium for Playwright.

```bash
cd examples/medium
```

```bash
node ../../bin/ppr.mjs run
```

```bash
node ../../bin/ppr.mjs affected
```

## What happened when we ran it

The first run: 26 tests in four languages in 4.2s (planned 2.8s; the stack's first build of the Go service is in it). The second: 2.4s.

Two changes, and what `ppr affected` picked for each:

| Change | Picked | Why |
|---|---|---|
| the salmon bento's price in `contracts/menu.json` | 8 of 10 test files: the API's 3 (all 10 tests), the kitchen's 3 (5 of its 7 tests), the browser tests' 2 | the API's and the kitchen's tests that read the file; the browser tests whole, the menu being one of their inputs. The delivery service's tests and the kitchen's two that parse orders without the menu stayed out |
| the lunch rush in `delivery/fee/fee.go` starting at 11:00 | 3 of 10: `fee/fee_test.go` (2 of its 3 tests) and the browser tests' 2 | the two fee tests that ran the changed line; not the zone tests, nor the third fee test; the browser tests whole, the delivery service's sources being their inputs |
