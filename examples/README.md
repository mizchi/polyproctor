# Examples

English | [日本語](README.ja.md)

Three projects that use ppr, from one package to a monorepo. Each has its sources and tests, its `proctor.config.json`, the GitHub Actions workflow it would use (`ci/test.yml`) and a README that says what ppr does for it. All three ran on this repository's machine (4 cores); the numbers in their READMEs come from those runs.

| | [small](small/) | [medium](medium/) | [large](large/) |
|---|---|---|---|
| The project | a web app in one package: JavaScript, unit tests and browser tests | a product of four services: TypeScript, Go, Python, a storefront | a monorepo: 24 TypeScript packages, 6 Python services, a Go module, 3 web apps (generated) |
| Runners | node:test, Playwright | node:test, go test, pytest, Playwright | node:test, pytest, go test, Playwright (two suites) |
| Tests | 13 | 26 | 686 |
| CI | one job | one job per run, a weekly flaky report | 4 machines per run (`--shard`), a merge job |
| What ppr adds | both runners at once on the cores, one browser for every worker, retries that tell flaky from failed, one JUnit report, only the tests a change reaches | the same over four languages; a stack (Go service + API) started once for the browser tests; data shared between services (`inputs`); the flaky tests' watch over runs at once (`--watch-lane auto`) | a split over the machines by learned times; the machines' learning merged back (`ppr state merge`); a resource with a capacity (a payments sandbox) |

Run one from its directory with this repository's CLI (in a project of your own, `npx ppr` after installing polyproctor):

```bash
cd examples/small && node ../../bin/ppr.mjs run
```

The `ppr` command in a project is the `bin` of the polyproctor package:

```bash
npm install --save-dev github:mizchi/polyproctor
```

## How a project uses ppr

- `proctor.config.json` sits at the project's root. Paths in it (a suite's `cwd`, coverage, `inputs`) are relative to it, and ppr keeps its state beside it, in `.proctor/`: unit times, the coverage map, the results database, the runs.
- A suite names its runner's command. `{ppr}` in it is ppr's own directory, for its helpers: `src/node-each.mjs` (node:test with coverage per test), `src/go-tap.mjs` (go test), `src/pytest_proctor.py` (pytest), `src/playwright-tap-reporter.mjs` (Playwright). The command finds the runner as an npm script does (`node_modules/.bin` up from the suite's directory).
- The runner's own retries stay off (`--retries=0`): ppr retries, and tells a flaky test from a failed one.
- CI keeps `.proctor/` between runs (a cache): what ppr learned in the last run plans the next one.

## Simulations

The `.ts` files here are models, not projects: they run no test runner, only the planner's model or small simulators of their own.

| File | What it shows |
|---|---|
| [single-machine.ts](single-machine.ts) | practical cases on one machine, on the planner's model (assumed durations) |
| [multi-machine.ts](multi-machine.ts) | splitting one Playwright suite over CI machines: count, LPT, a dynamic queue |
| [objectives.ts](objectives.ts) | goals other than the makespan: fail fast, bimodal durations |

```bash
node examples/single-machine.ts
```
