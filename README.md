# polyproctor

English | [日本語](README.ja.md)

A prototype of a language-agnostic test orchestrator. The CLI command is `ppr`.

The detailed documents under [docs/](docs/README.md), [notes/](notes/) and [reports/](reports/) are in Japanese.

## What proctor is

A polyglot repository has a test runner per language: vitest, Playwright Test, node:test, pytest, go test, cargo test, moon test and so on.
CI usually runs them one after another (`a && b && c`) or starts them all at once.
Which tests to run, where to retry, and how to handle flaky tests then differ from runner to runner.

proctor stands **outside** those runners.

- The runners still run the tests.
- proctor decides:
  - which tests to run
  - in what order, in how many launches, and with how many workers
  - how far to rerun the tests that failed
- It reads the runners' output into one model, and merges it into one verdict and one results database.

The contract with a runner is small, as in Bazel's Test Encyclopedia.

- proctor launches a command and reads its exit code and its results.
  - Result formats: TAP, JUnit / xUnit, go test2json, CTRF, and each runner's JSON.
  - Coverage formats: V8, LCOV, go, istanbul, LLVM.
- Any runner works once its `command` and format are in the config ([results.md](docs/results.md) §13).

proctor splits running tests into the questions below, and answers each one.

| Question | proctor's answer | Main files | Record |
|---|---|---|---|
| What to run | Only the tests that reach the code blocks changed since the last run. It keeps each test's coverage together with the file contents at that time (the coverage map), and watches inputs outside coverage through the `inputs` globs | `affected.ts`, `blocks.ts`, `comments.ts`, `coverage.ts` | §14, §28, §34, §36, §42, §45, §46, §47, §48, §49, §50, §51, §52, §53, §54, §55, §56, §57 |
| What is likely to fail | It estimates the chance that a unit fails (risk) from the history of which tests the changed lines, files and tests broke before | `risk.ts` | §15, §38 |
| How to arrange them | It treats a suite as a moldable job and searches, on a simulator, for each suite's number of batches and workers, the priorities and the admission limit. The goal is the makespan. With fail-first, the expected time to a verdict and the expected finish time, failures included | `planner.ts`, `graph.ts`, `search.ts` | §1, §12, §15, §43, §44 |
| How to run them | It launches batches within the core budget and the resources' capacities. Browsers and dev servers start once, as services, and the runners share them. Only the failed tests are rerun, in a new process | `executor.ts`, `services.ts`, `retry.ts`, `adapters.ts` | §4, §17, §42, §58, §59, §60, §61 |
| How to judge | It merges the attempts into passed / failed / flaky / skipped / exonerated (ResultDB v2). A test that passed and failed on the same code is quarantined as flaky and watched while in quarantine. It also points at the lines that cause the flakiness | `verdict.ts`, `resultdb.ts`, `flaky.ts`, `causes.ts` | §17–§27, §35, §37 |
| What to learn for next time | It learns from every run, including `f(n)`, the stretch from concurrent workers | `history.ts`, `cpu.ts` | §2, §5–§11, §43, §44 |

What it learns for next time:

- unit times
- launch costs
- CPU weights
- the stretch from concurrent workers
- interference
- times when failing
- how much units fail together

What proctor does not do:

- It has no way to write tests (assertions, fixtures, browser control). It uses the runners' own.
- It has no build dependency graph (as Bazel does). It sees a test's inputs through coverage and `inputs`.
- For several machines, it outputs a split and runs one machine's share (`shards`, `--shard`). It does not provision machines.

## What happens in one run

The flow of `node bin/ppr.mjs run --config proctor.realworld.json --affected`.
State lives in `.proctor/` beside the config, one directory per config (`.proctor/proctor.realworld/` for `proctor.realworld.json`; `--state DIR` puts it elsewhere).

1. **discover**: list each suite's units (`adapters.ts`). A unit is a test file; in Go, a package.
2. **select**: choose the tests that reach the blocks changed since the last run (`affected.ts`). Each choice carries its reason.
   - Reads: `coverage-map.json`
3. **risk**: estimate the chance that each chosen unit fails (`risk.ts`).
4. **plan**: decide the batches' shapes and order, and estimate them by simulation (`planner.ts`).
   - Outputs: the makespan, a lower bound, the time to a verdict E[V], the finish time E[T]
5. **execute**: run the plan in order (`executor.ts`).
   - Start the services, and launch batches up to the admission limit.
   - Rerun the failed tests while rerunning is worth it (`retry.ts`).
6. **record**: record the results.
   - Times and failures go to `history.json`.
   - Coverage goes to `coverage-map.json`.
   - Attempts go to `results.db`.
   - The run's record goes to `runs/<id>/`: `trace.json` opens in Perfetto.
7. **judge**: give the verdict (`verdict.ts`, `flaky.ts`).
   - Merge the attempts into one verdict per test.
   - Decide whether a quarantined test is exonerated, or fails the run through the watch.
   - Write the results to a reporter (TAP, JUnit, dot, list).
   - Return the exit code.

## How it plans

The model is defined in [docs/model.md](docs/model.md) (E[T] is under 「落ちるときの終わり」, the end when failing).

- A batch takes `T = a + LPT_k({d_u·f(n) + b})`.
  - `a`: the fixed cost of a launch
  - `b`: the isolation cost per unit
  - `d_u`: the unit's time
  - `f(n)`: the stretch when n workers of the same suite run at once
- A batch uses cores by its demand (busy workers × CPU weight).
  - The simulator launches batches up to the admission limit and shares the cores by processor sharing.
- The goal is the makespan.
  - The gap to three lower bounds (area, longest suite, resources) tells whether scheduling can shrink the problem.
- With fail-first, the tests likely to fail run first. It compares the sum of:
  - **E[V]**: the expected time until the first failure is known
  - **E[T]**: the expected finish time, failures included
- The cases of E[T] (§43, §44):
  - It splits the cases where the units likely to fail do fail. The mix is set by ρ, how much they fail together.
    - Failing together: they fail in order of risk.
    - Failing apart: each fails independently.
  - A failing unit takes the failing test's time (up to its timeout) and its retries.
  - Each case is re-simulated in the plan's order. The delay to later batches counts too.

## How to run it

```bash
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
```

- Chromium comes from `$PROCTOR_CHROMIUM`, or else `/opt/pw-browsers/chromium-*/chrome-linux64/chrome`.
- Some fixtures need pytest, Go, Python 3 or cargo (Rust).

```bash
node bin/ppr.mjs plan --config proctor.config.json --strategy optimized   # plan, lower bound, Gantt chart (no run)
```

```bash
node bin/ppr.mjs run --config proctor.config.json                         # run and learn
```

```bash
node bin/ppr.mjs affected --config proctor.realworld.json                 # the tests the changes since the last run touch, and why
```

```bash
node bin/ppr.mjs run --config proctor.realworld.json --affected           # run only those, likeliest to fail first
```

```bash
node bin/ppr.mjs flaky --config proctor.flaky.json                        # flaky tests, quarantine, change points, cause lines
```

```bash
npm run check
```

- `npm run check` is what passing means here ([AGENTS.md](AGENTS.md), §84): lint, typecheck (tsrs), tsc, then the tests through ppr, cheapest first.
  - It stops at the first step that fails, and its last line names the steps that passed, failed and did not run.
  - The tests run likeliest to fail first, and stop at the first that fails for good (`--order fail-first --bail`). `npm run check -- --full` adds `npm run test:node`.
- ppr's exit code says which kind of failure it was (§84): 0 passed; 1 a test failed (or none reported anything); 2 a usage or config error, said on one line `error: …` with its fix on the next; 3 ppr's own error, with its stack.
- CI ([.github/workflows/ci.yml](.github/workflows/ci.yml), §84): a pull request runs the tests likeliest to fail first and stops at the first failure; a push to main runs every test to the end. ppr's state (times, coverage map, results database) goes from run to run through actions/cache. It installs its toolchains at once, posts ppr's verdict as the commit status `ppr` the moment the first failure is known for good (`--status github`), and writes the run's KPIs to the job's summary (§85). A re-run ("Re-run failed jobs") goes on from the attempt before it: the units that passed there do not run again (`--resume`, §86).
- `npm test` runs ppr's own tests with ppr ([proctor.self.json](proctor.self.json), §77):
  - It runs every `test/*.test.ts` through node-each, one process per file, with per-test coverage of `src/`.
  - A failed test is retried once and is flaky if it then passes. The run ends with the tests that failed for good, with the first line of why.
  - It keeps the 10 newest runs' directories in `.proctor/proctor.self/runs` (`--keep-runs 10`).
- `npm run test:changed` runs only the tests that the changes since the last run reach (`--affected`).
  - A change to a file under `src/` that no test's coverage names, or to `test/`, `fixtures/`, `scripts/`, `bin/` or the package files, runs the whole suite. A change to the docs runs only test/docs.test.ts, which reads them (§84).
- `npm run test:node` runs the same files with plain `node --test`, for when ppr itself is broken.
- `npm run mutation` runs mutation tests of `src/` with [mutator](https://github.com/mizchi/mutator) (§102): it changes the code one place at a time and runs the tests that reach it, in Vitest ([mutation/vitest.config.ts](mutation/vitest.config.ts) maps `node:test` to Vitest's). With no arguments it takes the changes since origin/main; `-- --include src/risk.ts` takes a whole file. It needs Node 24. A mutant that cannot change what the code does is accepted, with its reason, into [mutator.accepted.json](mutator.accepted.json) (`npx mutator accept <key> --reason <text>`). CI runs it on each push's and pull request's changes, as a report, not a gate.
- `npm run lint` fails on any warning (`oxlint --deny-warnings`), examples included.
- `bin/ppr.mjs` starts fast from `dist/`, which is `src/` compiled to JS. `node src/cli.ts` runs the same CLI.
- [docs/commands.md](docs/commands.md) lists the commands used in the experiments.
  - It includes the probe, bench, replay and simulation commands.

## Using it in a project

```bash
npm install --save-dev polyproctor
```

```bash
npx ppr run --affected
```

**Experimental fail-first tie breaker.** If you use [mutator](https://github.com/mizchi/mutator), run it on the baseline to record which tests detected mutations. For a suite named `js`, let ppr request a report only when a tied file could start sooner.

```sh
npx ppr run --affected --mutator-since js=HEAD
```

Both `plan` and `run` can invoke `mutator select-tests --since HEAD --format json` in the suite's `cwd`. Install mutator there and keep the baseline settings in its configuration. The command runs at most once per suite per invocation. It is skipped when all tied files start together. In `plan --json` and the run's KPI, `mutation.generatedSuites` lists the suites that ran it and `mutation.selectionMs` measures its cost, already included in startup. See [the comparison in §109](docs/results.md#109-開始順が変わりうるときだけ-mutator-を呼ぶ2026-12-23).

To share a report between commands or pass extra mutator flags, generate the JSON yourself after each edit. This example uses a suite with `cwd` set to `.`.

```sh
mkdir -p .proctor
npx mutator select-tests --since HEAD --format json > .proctor/mutator.json &&
  npx ppr run --affected --mutator-selection js=.proctor/mutator.json
```

In `plan` and `run`, fail-first chooses the batches before using the report. Within each batch, detecting files win ties unless the new order would increase the batch's estimated duration. Selection and failure probabilities stay the same. Use one flag per suite. The JSON path is relative to the invocation directory and the test paths inside it are relative to the suite's `cwd`.

To stop at the first confirmed failure, run `npx ppr run --affected --bail --mutator-since js=HEAD`. For a serial run, the default optimizer compares running the leading detectors together with giving each its own batch. It counts the extra launches in the expected time to a verdict. Pass the same flags to `plan` to preview the split.

When running `plan` and `run` on the same edit, add `--mutator-cache` to both to reuse the detecting files if the inputs match. The first lookup adds work. This requires a Git root with a local mutator, `mutator.config.json` and a local snapshot. Dynamic settings, plugins and shared snapshots bypass the cache. Leave the flag off when other inputs such as ignored files can affect the result. See [§112](docs/results.md#112-直列の先行バッチと検出履歴の再利用2026-12-23).

For `schemaVersion: 1`, ppr reads `detections[].file` for positive kill counts. Static selections and empty detections leave the order alone. Older, unversioned reports use `killers`. An unsupported version exits with code 2 before tests run.

Other runners can provide the same ordering signal with `--detections SUITE=FILE`. Use cargo-mutants' `mutants.out/outcomes.json` with its logs, a manifest pairing baseline and mutated `go test -json` logs, or a list of units and positive kill counts. Use one source per suite. [Input formats and examples](docs/results.md#113-rust-と-go-で検出したテストを先に流す2026-12-23).

Use `ppr plan --affected --json --mutator-selection js=.proctor/mutator.json` to inspect the plan before running. Under `mutation`, `matchedUnits` counts selected files with detections and `mixedTies` counts tied groups with both kinds of files. A tie can leave the parallel start order unchanged. Generate the JSON from the previous snapshot before refreshing it. See [the measurements](docs/results.md#103-fail-first-で同点のときに変異の検出履歴を使う2026-12-23).

- It needs Node.js 24 or later.
- It is tested on Linux only (CI on ubuntu-latest). macOS and Windows are not tested.
- It is a 0.x prototype: the config, the flags and the state's format (`.proctor/`) may change from one minor version to the next.
- `ppr --help` lists the commands and the flags (the head of src/cli.ts). `ppr --version` prints the version.
- The package has `dist/` built (`npm pack` builds it: `prepack`), so an install ppr cannot write to runs as it is. `npm install --save-dev github:mizchi/polyproctor` installs main instead, without dist/: ppr builds it at its first start, so there it needs a place it can write.
- The project is the directory of the config (`proctor.config.json` in the current directory by default), or the config's `root`.
- Runners are found the way npm scripts find them: `node_modules/.bin` from the suite's `cwd` upward, then ppr's own.
- In a command, `{root}` is the project and `{ppr}` is ppr's package (its reporters and plugins).
- Keep `.proctor/` between CI runs (actions/cache). With `--shard`, merge the machines' states afterwards with `ppr state merge`.
- If `command.discover` is a command, ppr runs it on each discovery. After adding, removing or renaming tests that change the unit list, regenerate any saved split with `ppr shards 2 --out split.json` (use your shard count). A stale `--shard-plan` exits with code 2 before tests start.

## Examples

[examples/](examples/README.md) has three projects that use ppr. Each has its sources, tests, config, a GitHub Actions workflow, and the results of running it.

| | What | Tests | Shows |
|---|---|---:|---|
| [small](examples/small/README.md) | a tip calculator: node:test and Playwright | 13 | the smallest config, coverage from both, `--affected` |
| [medium](examples/medium/README.md) | a lunch-order app: TypeScript, Go, Python and Playwright | 26 | a contract file every language reads, a started stack, the watch on PRs |
| [large](examples/large/README.md) | a generated monorepo: 24 packages, 6 services, 8 Go packages, 3 apps | 686 | 4 machines, a shared sandbox, `state merge`, a flaky test |

## Config

A config is JSON (`Config` in `src/model.ts`). For example, `proctor.realworld.json`:

```json
{
  "cores": 4,
  "services": [{ "name": "browser", "kind": "browser" }],
  "suites": [
    {
      "name": "api",
      "adapter": "command",
      "cwd": "fixtures/realworld/api",
      "defaultWorkers": 2,
      "retries": 2,
      "command": {
        "run": ["node", "{ppr}/src/node-each.mjs", "--concurrency={workers}", "--coverage={out}/coverage", "--", "{units}"],
        "discover": { "glob": "tests/**/*.test.ts" },
        "format": "tap"
      },
      "coverage": { "format": "v8", "path": "coverage", "include": ["src/**"], "role": "unit", "inputs": ["**", "!**/*.md"] }
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `root` | The project's directory, relative to the config (default: the config's directory). For a config kept elsewhere |
| `cores` | The number of cores it may use (default: the machine's) |
| `services` | Things to start and share: `browser` (Playwright's ws and CDP), `static`, `command` (a regex to wait for, and values to pass on in env) |
| `resources` | Shared resources with a capacity (an API rate limit, devices, ...), counted `per-worker` or `per-batch` |
| `suites[].adapter` | `command` (any runner), or a dedicated adapter (`vitest`, `playwright`, `e2e`, `pytest`, `go`, `cargo`) |
| `suites[].command` | The launch command, with `{units}`, `{workers}`, `{out}`, `{grep}`, `{cwd}`, `{root}` (the config's directory) and `{ppr}` (ppr's package) filled in; also how to find units, the result format, how to select tests, and `gate`: a command that builds or collects once before the batches, so that its error stops them all (§60); inferred for pytest and Playwright commands, `false` turns it off (§61) |
| `suites[].coverage` | The coverage format and location. `perTest`: per test. `role`: unit or e2e. `inputs`: globs of inputs that coverage does not show (data, config); of the files git ignores, only those it names as they are, not by a glob |
| `suites[].services` | Services to wait for |
| `suites[].resources` | Resources it uses |
| `suites[].maxWorkers`, `defaultWorkers` | The upper limit of workers, and the runner's default |
| `suites[].splittable` | Whether it may be split into several launches |
| `suites[].retries` | The most times a failed test is rerun. The runner's own retries are turned off |
| `suites[].testTimeoutMs` | The test timeout. It is the prior for the time when failing |
| `suites[].parallelTests` | Whether to spread one file's tests over workers (Playwright's fullyParallel) |
| `suites[].env` | Env passed to the launch |

## Layout

[docs/files.md](docs/files.md) gives each file's role.

```
src/              proctor itself (the files in the tables above). Runner-specific code is only adapters.ts, and the reporters and plugins that sit next to the runners
bin/ppr.mjs       the fast entry point
test/             unit tests (node:test files, run by ppr itself: proctor.self.json)
fixtures/         samples for each runner. realworld/ is a polyglot bookshop (Rust, Go, TypeScript, Python, Playwright)
probes/           scripts that check things: benches, replays, mutations, simulations
examples/         projects that use ppr (small, medium, large), and simulations of practical cases
results/          raw data and tables of the experiments
docs/             the model, concepts, optimizations, the watch, the experiment record, commands, files
notes/            Playwright and e2e features, a pattern catalog, work on flaky tests
reports/          a survey toward a generic dependency-graph solver (research_notes/ holds its notes per topic)
proctor.*.json    configs: config (4 cores, 5 suites), generic (command adapter only), bench, flaky (7 runners), realworld (the bookshop), self (ppr's own tests)
```

## Findings

The experiment record is [docs/results.md](docs/results.md) (§1–§127). The main points:

- **On one machine bound by CPU, starting everything at once and leaving it to the OS is a strong baseline** (§1, §12).
  - The scheduler helps in three ways:
    - it splits runners that cannot split themselves
    - it protects rigid jobs from overcommitment
    - the gap to the lower bound tells what kind of problem it is
  - The measuring side (recording, replay, diagnostics) helped most.
- **Estimates land within a few percent when learned from measured run-queue waits, solo observations and the suite's concurrent workers** (§6–§11).
  - The most dangerous input was cold-start observations.
  - Planned runs were still 9.5% optimistic (18% for the same plan run again) until §72 found seven reasons: the CPU weight learned from de-crowded times, the cores steal and ppr take, an f(n) out of order that the search used, batches' demand held as a mean, the adapters' launch time, when the sampler read ppr's CPU, and vitest's start-up and per-file costs swinging between states. Now −3.5 to −5.4% and −3 to 0%, and the same plan runs in 9.5s instead of 11.1s. Plans split by learned times across shards went from up to −17% to −2 to −9%.
  - go's test binaries move the goroutine between the runtime's threads, and the thread it leaves waits for a CPU with nothing to do, so the CPU share reads go's progress low (0.47 where it ran at 0.56). §73 de-crowds units that have start times by their CPU density over the density where the batch's threads hardly waited; go's learned times went from −12 to +11% off its times alone, by state, to −2 to +5%, and the 4 shards split by count from −18% to −10%.
  - vitest's JUnit `timestamp` is when the report was written, so its units had no start times. §74 reads them from the JSON reporter, counts a worker busy from its first file to its last (the imports between files included), and takes the density alone from the demand per busy worker when crowded: it stays within a core for suites that run a thread per worker (pytest and vitest 0.98–1.04), while go's goes past it (1.14–1.22). vitest's learned times went from +19% off its times alone to +3 to +5%; go and pytest stayed within −4 to +3%.
  - §74 gave each unit to the free worker that had finished last, so a worker importing the next file could look done, and the CPU of that tick went to the short units of the workers left (+9 to +12% for vitest units under 200ms in those ticks). §75 counts every worker busy while some unit has not begun, then frees them one by one; that tick bias is gone, and units under 200ms are learned about 2% short. In one state the first, heavily crowded run read vitest's demand at 1.14, above a core, so its density alone came from the 0.8–0.9 ticks (0.80) and the base k=3 kept +9%; the plan estimates got worse there (the fixed plan −12%).
  - Crowded hard, vitest's demand reads above a core too: at a share of 0.3 to 0.6 its first runs read 1.14, where its later, short files ran. §76 takes the demand from the less crowded half of a run's crowded ticks and counts a thread per worker up to 1.07, between vitest's first runs (up to 1.06) and go's (from 1.09). Replayed over 15 states, vitest's first-run correction went from +3.9% (up to +21.8%) to +1.3% (up to +8.7%); shard plans were off by 3.3% on average, and planned runs −4.7% (−4.0% for the same plan run again).
- **Selection works without misses when coverage goes down to character ranges within lines, import lines and blocks** (§14, §28, §34, §36).
  - Over 26 commits of the bookshop, it ran 10% of the tests in 51% of the time (§42).
  - What it missed lay outside coverage: comments, data, added helpers, retries of timeouts. Each was fixed.
  - Comments are told apart by their syntax, not by how a line starts (§45). A comment added at the end of a line now runs nothing (840 of 968 such edits ran tests before), and a Rust line that starts with `*` is code again. CSS, HTML, XML, YAML, TOML and shell are read the same way (§66). A comment on a YAML block scalar's own line or in a shell `"$(...)"` is a comment, and a quoted string inside a backquote inside `"..."` no longer reads as a comment (§68). SQL (with a plpgsql function's body), C and C++, make, Dockerfiles, INI and .env files are read too, so a comment-only change to one among a suite's inputs runs nothing; where dialects or tools read a quote differently, the file's comments count as unknown (§69). Java, Kotlin, Scala, Swift, C#, R and Ruby are read by their syntax too (text blocks, templates, raw strings, here-documents), and a Ruby `/` or `%(` that is a literal or an operator as a name is a method or a variable leaves the file unknown; Perl counts every change (§70). Blanks between tokens are no code where the two could not meet as one, next to `()[]{},;`, in JS/TS, Python, Go, Rust, OCaml, Java, Kotlin, C#, R and C/C++ (§110): `f( a , b ) ;` and `f(a,/* c */b);` are the same code, while `a - -b` keeps its blank and a C directive its line. Against oxc, Python's ast and Go's scanner on 11,737 random edits of this repository, the edits read as changed though they were the same fell by 54–69%, with no new miss. The same comparison found that a trailing blank, a blank line or an indent inside a multi-line string (an inline snapshot) selected no test; now it does. Blanks next to marks go too, by each language's tokens (§115): `a+b`, `a + b` and `a/* c */+b` are the same code, while `a - -b`, `1 .x` and Rust's `r #x` keep their blank. Against those tools and the lexers of Rust, OCaml, C/C++ (clang), Java (javac) and Kotlin on 50,812 random edits, the edits read as changed though they were the same went from 7,804 to 365, with no new miss; three misses of the first version, in Rust and OCaml, were fixed. C# and R are compared too (§120), against Roslyn and R's parser on 19,944 random edits: a C# directive's line is read as tokens and opens no `/* */` comment, as Roslyn reads it (a comment added there had read as no change: 26 misses), and R's blanks next to marks go (`x<-a+b`, while `x< -1` keeps its blank). The edits read as changed though they were the same went from 851 to 6, and the misses from 26 to 0. A line comment ends where the language's own reader ends its line (§121): a CR with no `\n` after it ends one in Python, Java, Kotlin, Scala, Swift, C/C++ and LESS (a form feed too in SCSS), so in a file that breaks its lines with CR alone, a change after such a comment selects tests again. Against CPython, javac, kotlinc and clang on 3,000 random edits, the misses went from 299 to 0. Where readers differ on such a break or reject it (YAML, TOML, SQL, INI, .env, MoonBit), the file counts as unknown. So does a file with a comment that holds what the language's reader rejects (§122): a NUL, a control character, a bidi control, a byte that is no UTF-8, a `\r` in a Rust doc comment, a bad `\u` in Java, a `--` in an XML comment. A change that makes the file unreadable selects tests: against the real readers on 2,176 probe files in 29 languages, the misses went from 473 to 0, and on 1,615 random edits from 737 to 0. An HTML comment ends where a browser ends it (at `--!>` too, and `<!-->` is a whole one). In C and C++, a comment that gcc or clang warns about is code (§123): a bidi control or mark, a byte that is no UTF-8, a `/*` in a block comment, a `//` comment that a backslash carries on to the next line. A backslash with blanks before the line break carries it on too, as both read it, and a file with a trigraph `??/` or `??'`, or with a line splice inside a comment's `/*` or `*/`, is unknown. Against gcc and clang under five sets of flags, the misses on 366 probe files went from 134 to 2, and on 284 random edits that make a difference to the build from 217 to 0. In a C or C++ doc comment, only what clang's `-Wdocumentation` reads is code (§124): commands and their arguments, HTML tags, the first character of a block command's paragraph, and what decides which declaration the comment attaches to. The prose stays a comment. Against clang on 7,000 synthetic edits, 3,350 of which change its warnings, the misses went from 1,754 to 0, and 1,032 edits that change none select tests (taking whole doc comments as code would miss 33 and select 2,329 of those). On real files, 0–5% of random edits to the doc comments (a word, a letter or a line added) select tests. With `-fparse-all-comments`, clang reads ordinary comments (`//`, `/* */`) as doc comments too and groups comments differently (a trailing comment and the comment below it that starts in the same column make one group), and a file alone does not tell whether the build passes the flag. So both readings are copied (§125): what either reads is code, and so is what decides whether either reads a group (a comment's third character and its `<`, the column, a blank line, whether a line is a directive's). A miss of §124's reading is fixed too: a variable takes the trailing comment on its own line before the group above it. Against clang on 25,601 synthetic edits, the misses among the 6,749 that change its warnings with the flag went from 2,586 to 1, and among the 5,183 that change them without it from 53 to 1. On real files, 0.1–0.9% of random edits to ordinary comments select tests, while a comment added at the end of the line after a doc comment selected tests in 43–49% of the cases, mostly on function declarations, to which clang attaches no trailing comment. So each C and C++ statement is read for what it declares (§126): only a variable, a member or an enum value takes a trailing comment, and one after a function's declaration or parameters, a typedef or a template's head is prose. Where code follows on the next line, its opening (3 characters) stays code, since `///` would give it to the next declaration. Against clang on two new sets of synthetic edits (6,788 and 3,084), nothing is missed, and the edits that select tests without changing its warnings went from 3,711 to 1,333 and from 1,698 to 546. On real files, a comment added at the end of the line after a doc comment now selects tests in 3.7–5.9% of the cases. A statement that may declare a function or a variable directly initialized (`T *f(T *p)`, `int t(I)`) is read as a function where a parameter's first word is among its own specifiers or is a name the text declares only as a type (a typedef's, a tag's, an alias's), and a macro's `( )` group is read as a specifier that may give the type (`FT_EXPORT( FT_Error ) FT_Foo(...)`), while `M(...);` declares nothing where `M` is a function-like macro defined before it or its group holds no declarator (§127). Against clang on a new set of 4,453 synthetic edits, nothing is missed, and the edits that select tests without changing its warnings went from 1,969 to 1,033. On real files, that share went to 3.6–5.3%.
  - Blocks are cut by the same lexer (§46): a line inside a string no longer begins a block. On the way, a node test file recorded as a file its runner read hid every block from its own tests, so a change to a test's body selected nothing. Now it selects that test. V8's code lines come from the same lexer too (§47): a line of a template literal is code even when it starts like a comment.
  - TS lines that hold only types (`interface`, `type`, overloads) are not code (§48). Node's type stripping and bundlers erase them, so V8 never counts them; before, every test that loaded the file seemed to run them. A change to an interface now selects nothing, nor does one to the types within a line of code (a return type, `as T`, `private`; §49): 200 such edits in the bookshop selected 8254 tests before. A `const enum` is no code line either, but tsc inlines its values where they are used, so a change to one selects every test that loaded the file, as an import does (§50).
  - V8's offsets are those of the code it ran. Code that was transformed or generated (node's `--experimental-transform-types`, a build's output, a bundle, a dev server's TS) is moved back onto its sources through their source maps (§51). Before, a transformed TS file seemed to run functions nobody called and to skip lines that ran. Coarse maps are refined down to the tokens the generated text shares with its sources, index maps are read, and the browser tests' coverage carries the dev server's maps (§52). Of the code a bundle shook out, what runs when called (a function, a class's methods and instance fields) counts as not run; what runs on load (a constant, an enum, a class's head and static members) counts as run, since an edit to it can keep it in. A range that did not run in code the transformer made says nothing of the source its map points to (§53). A script with no map whose text is not the file's (by its length and where its functions' names are) counts the file whole, so a missing map costs extra tests, not missed ones. The first read of transformed files got 15–50% faster with the same results (§54): flat arrays in the mapper, comments dropped from the tokens instead of blanked, one walk of the AST, no regular expression per character for V8's lines, and node-each writes the generated text its hook already has, so it is not transformed again. Records of NODE_V8_COVERAGE are not transformed again either (§55): a hook ppr preloads transforms ES modules for node, by the same call node makes, and keeps the text beside the record. What node runs and records is the same with or without it, and the first read of 9 files went from 248 to 201ms. Nor are require and CommonJS TS (§56): the hook is preloaded by `--require` and also transforms where node's CommonJS loader would (`Module.prototype._compile`), by the name node gives. In 23 cases the output and records of node 22, 24 and 25 are the same with or without the hook, and readV8's transforms went from 50 to 4. Nor are re-exported TS, the CommonJS of a graph required, and workers (§57): node's export lexer still reads the TS, and the module's own `_compile` is a getter that hands node's `_compile` bound to the text, so no frame is added under the module's code. In 31 cases the output and records are the same with or without the hook, and readV8's transforms went from 72 to 0 (2 on node 24).
  - The members of a function called where it is written (a file's code in an IIFE), of an AMD `define` and of an object of methods (`Object.assign(X.prototype, {...})`, `module.exports = {...}`) are blocks too (§68), so a change to a function or method a test never calls is no new code to it.
  - What a test's child processes run is the test's too (§78): node-each hands each test's children a coverage directory of its own (`NODE_V8_COVERAGE`), and a test node-each runs inside node-each gets all its inner tests ran. On ppr's own tests a change to `src/node-each.mjs` or `src/go-tap.mjs` now runs 3 of 30 files, not all.
  - What a test's child processes read is the test's too (§79): node-each preloads a small hook into the node processes a test starts (`NODE_OPTIONS`), which writes down the files they read as they read them, so a child killed or left running still counts. On ppr's own tests a change to `tsconfig.json`, read only by the Playwright runs the gate tests start, now runs 1 of 30 files, not all.
  - A new statement at the top of a JS, TS or Python module runs as the module loads, so it touches every test that loaded the file (§78). Before, one after the last function touched only the tests that ran the lines around it, often none (a change at the end of `src/coverage.ts` ran nothing).
- **Times when failing go into the plan too** (§43, §44).
  - 30s timeouts lined up serially in a k=1 batch are invisible to a plan made from passing times.
  - The expected finish time now includes times when failing, how much units fail together, and retries.
- **Launching the runners from outside adds 1–7%** (§16).
  - Most of it was loading TypeScript. Compiling to JS with oxc-based tools cut it down.
- **go test, cargo test and pytest run through ppr as they run on their own** (§58–§66).
  - The units come from `go list`, `cargo metadata` and pytest's own collection, so build constraints, workspaces, doc tests, `harness = false` and pytest's config are those of the runner.
  - cargo's test binaries run through its target runner, in the directory and with the environment cargo gives them. When each test runs alone (coverage per test), the runner only records them, and ppr runs the tests there.
  - Over 16 examples the tests and their results matched those of the runners run directly. Go and Python took the same time as before; cargo 85–90ms more.
  - They also stop where the runners stop (§59). As in go test -json, a test with no result is skipped and a package that fails with no failed test is a failed point of its own. When a test ends its binary in per-test mode, the package or binary runs whole again. cargo builds every package first and runs nothing if one does not build. pytest stops on a collection error.
  - A project's own cargo runner is found as cargo finds it and stays in the chain. Doc tests get coverage per test, and cargo runs without `sh`.
  - A suite split into batches stops as one run of its runner would (§60). A gate builds (cargo) or collects (pytest) once at the start, and every batch waits for its answer, so one build or collection error stops them all. A single cargo package runs as a plain `cargo test`: about 90ms over cargo test run directly, and faster than before. Doc tests are told apart by name in the profiles, so they run k at a time with coverage per test. The `go` adapter says a failed binary's exit status.
  - pytest and Playwright batches write what they collected themselves and wait for the other batches' answers before their tests run (§61). The gate collects only for the batches not yet started, so when all start together it does not run. Every cargo test gets all the packages cargo test would build, so a workspace's features are those of cargo test. A workspace also runs as one plain cargo test, and `cargo metadata`'s answer is kept, so the gap to cargo test run directly is about 46ms (about 60ms for a workspace). On Linux, the test that ended a binary is the one whose thread called exit.
  - A cargo batch with no gate runs as `cargo test` with nothing of ppr's in between (§62): about 4ms over cargo test run directly (7ms for a workspace). A small preloaded library records each test binary's arguments and environment, and numbers the threads in the order libtest starts the tests, so the test that ended a binary is known through a project's runner too, without a rerun. pytest batches that start later start with the first, collect their own files and wait for their turn, so each file is collected once (about 15% faster over 3 batches). Playwright's gate goes next to any reporter, and `cargo metadata`'s cache looks at file contents.
  - That direct `cargo test` now also covers `harness = false` packages, machines without the preloaded library, retries of selected tests, whole-run coverage and part of a library with doc tests (§63): 74ms against cargo-each's 156ms on a `harness = false` example (cargo test: 65ms). Binaries the target flags pick beyond the batch's units end before `main`, and the thread numbering skips threads `main` starts before libtest. Without `sh`, doc tests are picked by their listed names, not by directory. Later Playwright batches are held too (before global setup, when there is one), as many as fit in memory, about 17% faster over 3 batches; every batch's time leaves out its waits, so held batches and the first one show the same overhead.
  - Selecting doc tests or a binary's own name, a target that shares a unit's crate name, and machines without the preloaded library now run as direct `cargo test` too (§64): 55ms against cargo-each's 98ms with a same-named target (cargo test: 45ms). Gated batches and coverage per test stay on cargo-each: measured, a gated batch gains nothing (49ms against 52ms). Held Playwright batches load their files apart once for all of them (about 14% faster on one core), and Playwright's clock is set back by each wait, so `globalTimeout` does not count it. How many batches are held leaves room for what the running ones are yet to take, and held ones let go of their memory when it runs short.
  - Held Playwright batches with only a `globalTimeout` load their files once (§65): Playwright's timer for it is put off by each wait, 4230 to 3520ms over 3 batches on one core. Only the first batch of a suite clears `test-results`, so no batch clears what another put there. With coverage, the files Rust tests open (seen by the preloaded library) and those Go tests open (go's test log) go into the map as they do for node and pytest, at no measurable cost, and cargo's cause lines are split within lines by LLVM's regions.
  - Playwright's `.last-run.json` is that of the whole run (§66): each batch adds its results, so `--last-failed` reruns what failed in any batch, and not a test that passed on retry. pytest gives the lines a module runs on import only to the tests that import it (792 to 449 test–module pairs on the bookshop's analytics), and a Go test's reads leave out the files it wrote.
  - node:test, Go packages and cargo-each say when each test started (§68): node:test through a hook its reporter hands the test processes, Go from each test's `=== RUN` line (`=== CONT` for a parallel one), cargo-each in libtest's result line. With a process per file, a later file's tests no longer seem to start when the file before ended. OTLP goes as http/protobuf by default (46% of the JSON's size; 18.5ms for 10000 spans), over gRPC too, and through the HTTPS_PROXY / HTTP_PROXY / NO_PROXY proxy. gRPC waits the RetryInfo delay the receiver gives, and an `https://` proxy works for http receivers too (§69). OTLP/HTTP waits the RetryInfo of the receiver's Status too (§71).
- **A run leaves nothing in the temporary directory** (§80–§83).
  - Each batch's process, and the gate's, gets a directory of its own (`PROCTOR_TMP`). ppr's runners (node-each, go-tap, cargo-each, Playwright's gate) make theirs in it, and ppr removes it when the process ends, so a batch killed for its timeout or let go for memory leaves nothing behind either. The tests' and tools' own temporary files are left where they put them.
  - ppr's own tests remove theirs as their process exits. One `npm test` used to leave 135 directories and files (576MB) in `/tmp`; now none.
  - When ppr itself is killed (SIGKILL, SIGTERM, Ctrl-C), a small reaper it starts in a session of its own sees its pipe from ppr end, kills the batches ppr did not see end (with the processes that have their directory in their environment) and removes their directories, within about 60ms (§81). Before, the directories stayed and the batches ran on. The reaper runs out of ppr's process tree, so a kill of the whole tree does not reach it, and ppr starts another if it is killed first; either way the directories are gone within about 10ms (§82). It is not named node, so `pkill node` leaves it to clean up (§83). A reaper killed at the same moment as ppr is made up for by another: as one starts, and every minute while one waits, it kills what is left of ppr processes gone with theirs and removes their directories (§83). It costs about 2ms of ppr's start, and the shell about 0.5ms more.
- **A broken change is known in seconds: the tests it touches run first, and the run stops at the first that fails for good** (§84).
  - `--bail` kills the running batches and starts no more once a test fails after its retries (at once, for a suite with no retries whose runner streams its results).
  - On ppr's own tests (343, 4 cores) with one line of `src/` broken, `--order fail-first --bail` knew the failure at 0.3s and ended at 4.5–5.7s; the full run knew it at 19–54s and ended at 60–68s.
  - Before, fail-first put the one test the change touched near the end (52.5s): files of many tests the change did not touch outranked it by their prior alone, and tests picked for one reason counted as failing apart. Now each test's rate with nothing touching it starts from every test's, tests picked for one reason fail as one, and the units the change touches go first however small their risk.
  - polyproctor's CI runs its tests so on pull requests, and every test to the end on main, with ppr's state carried in the actions cache. `npm run check` is the one definition of green: lint, types, then the tests the same way; its last line says what did not run.
  - A suite that finds no tests, or whose units report none, fails (`--pass-with-no-tests` allows it). Exit codes tell a failed test (1) from a usage error (2, with a fix) and ppr's own error (3). A test checks the docs' links and flags against ppr.
  - These came from a survey of the practices of Anthropic's Rattle repository (mizchi/playground, `2026-12-18-rattle-survey/`).
- **How soon CI says red or green is a KPI, recorded on every run** (§85, [docs/kpi.md](docs/kpi.md)).
  - Each `ppr run` adds a line to `.proctor/<config>/kpi.jsonl`. It holds the run's start, when its first failure was known for good, and its end, each with its estimate. It also holds the change's predicted impact (the units the coverage map says the change touches), the tests that failed, and those the prediction missed. `ppr kpi` sums the lines up for each event and way of running. In CI, `scripts/ci-kpi.mjs` adds the queue and the setup, and writes the table to the job's summary.
  - In polyproctor's last runs before §85, a broken pull request went red 48s after its run was created. 26s of that was setup and 9s was ppr. A draft pull request after §86 went red in 23.2s: 7.0s queue, 11.8s setup, 2.2s ppr's start and 2.3s to the failure for good.
  - A suite with retries now runs its risky units each in a batch of its own, so a failure is final after that unit's retry alone. On ppr's own tests with src/retry.ts broken, `--order fail-first --bail` stopped at 0.9–1.0s instead of 6.5–7.9s. The whole process took 2.4–2.5s instead of 8.3–10.1s.
  - ppr's start went from 1.7–1.9s to 1.4s. The selection had lexed the same change once for every test that ran the file; now it lexes it once.
  - CI installs its toolchains at once. It posts a failure as the commit status `ppr` the moment the failure is final, before the job ends. A TAP failure with no details is reported after 100ms of quiet, instead of when the next line comes.
- **A re-run of the same code runs only what did not pass** (§86).
  - Every run that records writes a checkpoint: the units that passed, with a key for the code. In CI the key is the run, job and commit (a re-run keeps them; `PPR_RESUME_KEY` for other CIs). Locally it is git's HEAD and the contents of the changed files.
  - `ppr run --resume` leaves out the units that passed under the same key and suite config. When everything passed, it runs everything again. `PPR_RESUME=off` runs everything again anyway; in ppr's CI, a re-run with "Enable debug logging" sets it.
  - ppr's own tests with one test broken, run to the end, then re-run after the fix: the re-run took 1.9s instead of 63.1s. A run that `--bail` stops early has finished little: on a draft pull request, "Re-run failed jobs" restored the first attempt's state and left out the 3 units it had passed.
- **A writer that works on part of the project runs the tests that reach its part** (§87).
  - `ppr run --affected --scope src/auth/` keeps, of the tests a change touches, those whose records ran code of the scope (for V8, a function of it: a test that only imports the module does not count) or that a change in the scope touched. The tests left out are named; the others' changes are left to them and to CI.
  - A record of a test that ran while one of its files was being written is stale, and the next `--affected` runs it again. `ppr state import DIR` takes another checkout's or CI's state into a new one.
  - On copies of mizchi/newvcs's server (164 node:test tests), someone else's change and a broken change of one's own selected 54 tests; with the scope, 23 (12.3s against 17.5s, and 84.2s for the full native run). Both caught the one failing test. The 23 was too few: §88 found that §87 took most functions called after a process's first test for loaded only, and with that fixed the scope keeps 53. On its Rust side (1,083 cargo tests, most of which start the `nv` binary), the scope left out only 4 of 516, as almost every test runs code in almost every file.
- **A writer can take a function as its part** (§88).
  - `--scope src/fsck.rs:url_ok` names a function, method, class or module (`Foo::bar`, `Foo.bar`); `--scope FILE:N-M` names lines. It keeps the tests whose records ran those lines, mapped back through the file's recorded snapshot when the file has changed since.
  - On newvcs's Rust side the file scope ran 512 tests in 324.7s; `url_ok` ran 2 (0.4s of tests once built), and both failing tests were among them. On the server, `curlOk` cut 54 tests to 1 (0.9s).
  - V8 leaves a file's own range out of every per-test take after the first, so §87 had counted most called functions as loaded only. Fixed, the tests that reach the server's `src/fsck.ts` went from 44 to 116. A `///` doc comment in JS/TS is no longer counted as a code line.
- **A writer can take a function inside a function as its part** (§89).
  - `--scope src/index.ts:answering.failed` names a closure or nested function with its outer (`outer.inner`, `outer::inner`, `outer > inner`), or by its name alone. The statements that bind a function (`const f = (x) => {`, `def f(`, `let f = |x| {`, `f := func(` and so on) are found in a function's body by indentation. Its lines are those after its head, which runs when the outer does.
  - On newvcs's server, `answering` kept 53 tests and `answering.failed` 1 (1.2s against 18.2s for `--affected` alone), which was the failing test. On its Rust side, `SameToGit::of` reaches 209 tests and its closure `entry` 8; run with both changes, the 8 took 33.1s (27.2s of it startup) and caught the 5 failing tests.
- **ppr's own tests, by file, function and closure** (§90).
  - Two writers on a worktree of ppr with the state of the main checkout: one breaks `mutexOk`, a closure in `simulateGraph`, the other changes the comment lexer. The full run took 46.3s for 396 tests, `--affected` 9.6s for 106, and the scope of the file, the function or the closure 11 tests in about 5s; all caught the one failing test. A break in `textOf` inside `execute` ran 9 tests in 3.7s.
  - It fixed what it found: V8 lines that end in `;` or `,`, or in a TS type, belong to the code before them; a source map is used for the record that has it, not for every record of the URL; a JS/TS closure's lines start at its head, which V8 counts with the closure (`mutexOk` went from 8 tests to 55); what git ignores (a fixture's Cargo.lock, dist/) is an output, not a change, unless `inputs` names it as it is.
- **The easy limits first** (§91).
  - V8 counts a class field's function (`static f =`, `#f =`, `private readonly f: T =`) and a const whose type has `=` in its type parameters with the function, not with the class or module that loads it. An arrow function whose parameters start on the next line (`const f = (`) is an inner function and a function block.
  - A suite with no name, a name twice, an unknown adapter, or a command with no `run` or `format` is a usage error (exit 2); before, four of these ended in ppr's own error (exit 3) and an unknown format in a test failure (exit 1).
  - `--scope` of a helper in a test file the records do not measure keeps what was selected of that file, instead of none of it.
- **The next easy limits** (§92).
  - A record mapped back from dist counts the line that declares a function with the function, though the map puts the function's start inside its parameters (`(k: LineKey) =>` at `k`). The test that starts bin/ppr.mjs reached 321 function blocks and 107 inner functions of src; now 292 and 79.
  - The checkpoint is written each time a batch ends, so a run killed part way (a job's time out, a cancel) leaves the units its ended batches passed for `--resume`.
  - An arrow function whose head starts its parameters (`const f = (a,`) or whose parameters call (`b = f()`) is a function; a function called where it is written (`(() => {…})()`) is not.
- **More easy limits** (§93).
  - A run that fails rewrites its failure commit status at the end with the counts and the first failure (`1 passed, 1 failed in 1.2s; first: a.t at 0.4s`), instead of keeping the first failure's text.
  - `--scope FILE:inner` that names two or more functions says which on stderr, and how to take one (`outer.inner`); it still takes them all.
  - Parameters that call three deep (`b = f(g(h()))`) and a function in parentheses as a value (`f = ((x) => …) as T`) are functions; a function called where it is written is still not.
- **Yet more easy limits** (§94).
  - A suite whose cwd is not there, is not a directory or is not given, and on run a command suite whose runner would not start, is a usage error (exit 2). They ended with `spawn /bin/sh ENOENT` (1), ppr's own error (3), and "reported no test" (1).
  - A method inside a function, of an object or a class (`async get(x) {`), is an inner function under the name of what holds it (`--scope FILE:make.api.get`, `make.Box.open`). ppr has 1375 inner functions where it had 1305, the newvcs copy 287 where it had 252. A generator method after another member (`*gen() {`) no longer goes on the method before it.
  - A function in parentheses followed by `.bind(…)` is a function too.
- **Dogfooding again: break a function, see what finds it** (§95).
  - Eleven one-line breaks of ppr's own functions, each run in full, with `--affected`, with `--affected --scope`, and with `--scope` alone: every narrower run failed the tests the full run failed. The full run took 406 tests (45.6–56.9s); `--affected` took 10–33 (3.1–19.8s).
  - A test whose name has a backslash had no coverage record: the TAP reader did not undo `\\`. A test that ran without coverage of its own is now recorded as such, and `--affected` and `--scope` keep it until a run records its own.
  - Five of the eleven breaks failed no test at all; three of them now have a test that fails.
- **Dogfooding a third time: breaks chosen by rule and at random** (§96).
  - Thirty breaks of ppr's src (20 inside functions, 6 at the top level, 4 pairs of two files), each run in full and with `--affected`. Of the 13 the full run caught (409 tests, 60.2–109.6s), `--affected` (a median of 10 tests, 4.75s) missed three tests of one.
  - Those three tests start node with a `NODE_V8_COVERAGE` of their own, and what that process ran was no test's. Now it is the test's too, when the process ends: the records reach 312 of the 516 lines of `src/node-texts-hook.cjs` (21 before), and nothing is missed.
  - Of the 17 breaks no test caught, seven are equivalent or nearly so; three now have a test that fails. One only makes the run slower (98.1s), and a top-level constant made `--affected` pick 305 tests and take longer than the full run.
- **Dogfooding a fourth time: real fixes undone** (§97).
  - The src of twelve of ppr's own fixes (§87–§96) undone, one at a time, with the tests each fix came with: `--affected` failed every test the full run failed. But it took longer than the full run in nine of the twelve.
  - A fail-first batch put its longest unit of a little risk last, and its estimate and overhead were counted as LPT runs the units, not as the runner takes them in the batch's order. A batch's order is now the best of three for that batch (by risk, the same with long units started in time, longest first), its estimate and overhead follow that order, and `--affected` took 580.6s where it took 710.6s for the twelve.
  - A test file that does not load had no file in one process: its retry ran the whole batch again (20–40 units). It is now the file's failure, and the retry runs that file alone.
- **A time budget: the tests likeliest to fail first** (§98).
  - `ppr run --budget 1m` keeps the run, from ppr's start to the tests' end, within the time given. It takes the units likeliest to fail for their time that fit (−ln(1 − p) over the estimated time, greedily), runs them fail-first and stops when the time is up. That is no failure: the exit code is 0 if what ended passed, and `--budget 1m --resume` runs what was left out or cut next.
  - On the twelve fixes of §97 undone, 20s failed at least one test in each of the twelve and 31 of their 36 failing tests, the first for good at a median 4.3s from ppr's start (the full runs took 50.4–102.8s). 10s failed 20: most of what it missed was in units of 5–10s that lost to shorter ones of the same or a higher risk.
- **A changed line's chance shared among the tests that ran it; of a long unit, its likeliest tests** (§99).
- **More of a changed line's chance to the tests that name its file** (§100).
  - A changed line run by n tests gives each 1 − (1 − p1)^(1/n), with p1 learned run by run. In §97, 0.389 of the tests that alone ran a changed line failed, and 0.002 of those whose lines more than 128 tests ran.
  - `--budget` takes a unit a change touches unevenly as two: its tests likeliest to fail, and the rest, only after them. On the same twelve states, 10s failed 24 of the 36 (§98: 20), and 20s's first failure for good came at a median 3.85s (4.3s). Of the 31.7s test/cargo.test.ts that §98 left out at every budget, each budget ran the one failing test whose changed line no other test ran.
- **The package as npm installs it** (§101).
  - Installed from its tarball into a path with a space, ppr did not start: it took its place from a URL's pathname, `%20` and all. Under node_modules, node-each read a .ts file, which node does not strip there: it chose dist/ by time, and npm unpacks the sources after dist/. Neither happens in the repository's own tests; test/package.test.ts runs ppr from the package as npm lays it out.
  - The package now has dist/ built (`prepack`), a license (MIT), `ppr --help` and `ppr --version`. An install ppr cannot write to runs as it is.
- **Mutation tests of ppr's own code** (§102, §105, §107, §110, §115, §120, §121, §122, §123, §124, §125, §126, §127).
  - mutator runs Vitest, Jest or Bun, not node:test; ppr's tests run in Vitest with `node:test` mapped to it. Running them there found four faults of ppr and its tests, none of the tool: Node 24 names its main thread MainThread, so a test that picked node processes by name found three; Vitest kills its processes, so the tests' temporary directories stayed in /tmp (3,884 of them); Vitest read `@vitest-environment` in a string; and ppr's node:test reporter lost a test's start time when another file's queue events came between the test's result and its start.
  - src/risk.ts went from 83.6% of its mutants found to 98.8% with four new tests, and to 100% with two mutants accepted as not changing anything. Mutants that only a child process reaches (ppr's CLI, which many tests start) are not seen.
  - src/comments.ts went from 51.1% of its mutants found by its own test file to 84.7%, and 85.7% by all the tests (§105). For each mutant no test found, a search looked for a text the mutant reads otherwise than the code; the fewest texts that tell the most mutants apart became tables of 205 texts with their comments and strings marked. 78 mutants were accepted, each with why no text can tell it apart (a memo, the shape of oxc's tree, the text's end). 432 are left, most in Ruby's strings and the table of languages. Reading the chosen texts' results found three wrong readings; running all the tests under load found a test whose 1ms of slack was too little.
  - §107 fixed the three readings and three more found on the way; src/comments.ts's own test file now finds 85.3% of its mutants. §105 had said all three were on the safe side, but two of the six were not. In YAML, the `'` of `x: -'a` was taken for a quote, which closed on the next line's string, so the text in that string from a `#` on read as a comment. In Ruby, `?\C-#` was read up to `?\C`, so its line from that `#` on was a comment. A change there selected no test. Ruby 3.3.6 and PyYAML 6.0.3 read the texts compared as ppr now does.
  - §110's code (the squeeze, a string's edges) brought 4,544 mutants in all. The new code's mutants that a text can tell apart are found by new tests; 31 that none can were accepted with why, and the own test file finds 87.4%. The search also found a miss: the trailing blanks of a MoonBit `#|` line and of a YAML block scalar's last line were taken for layout, not for the string's.
  - §115's code (each language's tokens) brought 4,752 mutants in all. Its mutants that a text can tell apart are found by new tests; 3 that none can were accepted with why, and the own test file finds 88.1%.
  - §120's code (the C# and R tables) and §117's (the blanks in a C macro call) brought 4,947 mutants in all. Their mutants that a text can tell apart are found by new tests; 12 that none can were accepted with why, and the own test file finds 88.6%.
  - §121's code (each language's line comment ends) brought 4,989 mutants in all. Its mutants that a text can tell apart are found by new tests; 4 that none can were accepted with why, and the own test file finds 88.9%.
  - §122's code (comments a reader rejects, HTML's comment ends) brought 5,054 mutants in all. Its mutants that a text can tell apart are found by new tests; 2 that none can were accepted with why, and the own test file finds 89.0%.
  - §123's code (the C and C++ comments gcc and clang warn about, line splices) brought 5,096 mutants in all. The 3 new survivors are found by new tests and no mutant was added to the accepted ones (one accepted mutant's id moved with its line); the own test file finds 89.2%.
  - §124's code (what clang's `-Wdocumentation` reads in C and C++ doc comments) brought 6,454 mutants in all. Its mutants that a text can tell apart are found by new tests, conditions that only made mutants nothing can tell apart were taken out, and 12 that none can were accepted with why; the own test file finds 91.4%.
  - §125's code (clang's two readings, with `-fparse-all-comments` and without it) brought 6,718 mutants in all. Its mutants that a text can tell apart are found by new tests, conditions that only made mutants nothing can tell apart were taken out, and 14 that none can were accepted with why; the own test file finds 91.8%.
  - §126's code (what each C and C++ statement declares) brought 8,079 mutants in all. Its mutants that a text can tell apart are found by new tests, conditions and initial values that only made mutants nothing can tell apart were taken out, and 36 that none can were accepted with why; the own test file finds 93.3%.
  - §127's code (a statement that may declare a function or a variable, and a macro's statement, by the names the text declares) brought 8,387 mutants in all. Its mutants that a text can tell apart are found by new tests (reading them found two unsafe misreadings of the code on the way, `T((x));` and `using N::x;`, now fixed), conditions that only made mutants nothing can tell apart were taken out, and 13 that none can were accepted with why; the own test file finds 93.5%.
- **Flaky tests are found by passing and failing on the same code, and quarantined** (§18, §21, §28).
  - "The same code" means the code blocks the test ran.
  - Failure reasons are grouped with what changes from run to run masked: numbers, UUIDs, paths in temporary directories, random ids, dates (§67). An older database is regrouped when opened.
- **The false alarms of the watch over quarantined tests are held down at four levels** (§19–§27).
  - Within a run, by Bonferroni.
  - Over a sequence of runs, by e-LOND.
  - Over an operating period, by spending α.
  - Runs side by side are kept apart by lanes, assigned automatically from the CI's run numbers.
- **The lines that cause flakiness come out of comparing the coverage of failing and passing attempts** (§35, §37, §39, §40).
  - The comparison is Ochiai.
  - Branches on one line are split by the parts that ran (for Go, by its coverprofile blocks, §67).
  - Ties are broken by the failure's stack.
  - Timing faults give nothing.

## Limits and next steps

- Everything was measured on one machine. On several machines, where the OS cannot share and setup is heavy, this approach should help more. Splitting over machines (CI shards) was only compared by treating them as one machine (§17).
- The weights of fail-first's stages had opposite effects on different fixtures (§38). They have not been checked on a real sequence of changes.
- It cannot tell a line that is both where a test fails and its cause (a raise in py) from a symptom line.
- The cases of the expected finish time keep how much units fail together as one number, ρ (§44). There is no correlation per pair of units.
- Next, it would:
  - rerun without ending the runner's process.
  - decide whether to keep drivers alive across runs.
- Each section's conclusion and next step are under 「節ごとの結論」 in [docs/results.md](docs/results.md).
- Every limit that remains as of §127, layer by layer with the section that names it, is in [docs/limits.md](docs/limits.md) (273 items).

## Map of documents (in Japanese)

| Document | Contents |
|---|---|
| [docs/README.md](docs/README.md) | Index of docs, and the order to read them |
| [docs/concepts.md](docs/concepts.md) | The concepts, layer by layer |
| [docs/optimizations.md](docs/optimizations.md) | The optimizations and their measured effects (including those that did not work) |
| [docs/model.md](docs/model.md) | The planner's and simulator's model: batch time, demand, history, congestion correction, the end when failing (E[T]), drivers |
| [docs/watch.md](docs/watch.md) | The statistics of the watch over quarantined tests, and their guarantees |
| [docs/kpi.md](docs/kpi.md) | The KPIs: time to red and green (queue, setup, ppr's start, the verdict), estimate errors, the predicted impact's misses and precision; their values as of §86 and targets |
| [docs/results.md](docs/results.md) | The experiment record (§1–§127), in the order done: numbers, tables, paths to raw data |
| [docs/limits.md](docs/limits.md) | The limits that remain as of §127 |
| [docs/commands.md](docs/commands.md) | The commands |
| [docs/files.md](docs/files.md) | The map of files |
| [notes/playwright-and-e2e.md](notes/playwright-and-e2e.md) | Features of Playwright 1.6x and npm `e2e` that were checked |
| [notes/patterns.md](notes/patterns.md) | Remedies per symptom, the matching features of existing tools, simulations of practical cases |
| [notes/flaky-tests.md](notes/flaky-tests.md) | Google's and LUCI's work on flaky tests (with sources) |
| [reports/](<reports/多言語テスト 依存グラフ solver 調査.md>) | A survey of prior implementations and research toward a generic dependency-graph solver, and a design proposal |

Prior art it draws on:

- Bazel's Test Encyclopedia
- Buck2's external test runner (TPX)
- CTest's `COST`
- Nx's Atomizer
- Knapsack Pro
- Shopify's ci-queue
- vitest-pool-fastforks, VMVM
- Google's and Chromium's LUCI (ResultDB, flaky quarantine)

## License

MIT ([LICENSE](LICENSE))
