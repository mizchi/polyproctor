# Small: one package, two runners

English | [日本語](README.ja.md)

**tipjar** splits a restaurant bill with a tip: a web page (`web/`) over three modules (`src/`). One person or a small team works on it; CI is one job on a GitHub-hosted runner (4 cores).

```
src/            money.js, tip.js, split.js
test/           unit tests (node:test): 9 tests in 3 files
web/            index.html, app.js (imports src/ as it is: no bundler)
e2e/            browser tests (Playwright): 4 tests in 2 files; cov.js records each test's coverage
proctor.config.json
playwright.config.js
ci/test.yml     the GitHub Actions workflow
```

## What ppr does here

Without ppr, CI would run `node --test && npx playwright test`: one after the other, each with its own retries and its own report.

- **Both runners at once, within the cores.** ppr plans the unit tests and the browser tests as batches on 4 cores and starts them together. Playwright waits for nothing but its browser.
- **One browser, one server.** The `browser` service starts Chromium once; every Playwright worker connects to it. The `site` service serves this directory for the pages.
- **Retries that tell flaky from failed.** The runners' retries are off. ppr reruns only the failed tests, in a new process: a test that fails and then passes is *flaky* and does not fail the run; one that fails again is *failed*. Every verdict goes to the results database (`.proctor/results.db`), where `ppr flaky` finds the tests that flake across runs.
- **One report.** `--reporter junit=junit.xml` writes the cases of both runners as one JUnit file.
- **Only the tests a change reaches.** Each run records which lines of `src/` and `web/` every test ran: the unit tests through `node-each.mjs`, the browser tests through `e2e/cov.js` (Chromium's coverage). `ppr run --affected` runs only the tests that ran a changed line, the riskiest first.

## The config

`proctor.config.json` has two suites. The unit tests:

```json
"command": {
  "run": ["node", "{ppr}/src/node-each.mjs", "--concurrency={workers}", "--coverage={out}/coverage", "--grep={grep}", "--", "{units}"],
  "discover": { "glob": "test/**/*.test.js" },
  "format": "tap"
},
"coverage": { "format": "v8", "path": "coverage", "include": ["src/**"], "role": "unit", "inputs": ["src/**", "test/**", "package.json"] }
```

`{ppr}/src/node-each.mjs` runs node:test, one process per test file, with each test's coverage. `inputs` are the files a change to which the coverage would not show (here `package.json`): a change there runs the suite whole.

The browser tests run `playwright` (found in `node_modules/.bin`) with ppr's TAP reporter and `--retries=0`, and wait for the two services. `e2e/cov.js` is what makes their coverage: copy it into a project's e2e directory and import `test` and `expect` from it.

## CI

[ci/test.yml](ci/test.yml): one job. It restores `.proctor/` (this branch's latest, else main's), runs ppr, and saves `.proctor/` again, also when the tests fail (the failures are what flaky tests are found from).

- push to main: `npx ppr run --reporter junit=junit.xml`, every test
- pull request: `npx ppr run --affected --reporter junit=junit.xml`, only what the change reaches

## Run it

```bash
cd examples/small
```

```bash
node ../../bin/ppr.mjs run                # every test; learns times and coverage
```

```bash
node ../../bin/ppr.mjs affected           # what a change since the last run reaches, and why
```

```bash
node ../../bin/ppr.mjs run --affected     # only that, the riskiest first
```

## What happened when we ran it

The first run (cold): both suites at once, 13 tests in 3.0s, the browser's start (1.0s) included. A second one, from a project that installed polyproctor from its tarball: 2.0s.

Then a change that breaks the rounding, in `src/tip.js`:

```diff
-  return Math.ceil(raw / step) * step;
+  return Math.round(raw / step) * step;
```

`ppr run --affected` picked 3 of the 5 test files and 6 of the 13 tests: the two tests of `test/tip.test.js` that ran the changed line (not the third, which throws before it) and the four browser tests, which all compute a tip. `money` and `split` stayed out. The unit test ran first (fail-first) and failed at 0.3s. After one rerun each, 2 tests were *failed* (`rounded up to a step`, `rounding the tip up`) and the run exited 1. The browser test was not retried a third time: ppr worked out that after two failures on this change a flake was 0.05% likely, not worth another 5s.
