# AGENTS.md

polyproctor (the `ppr` command) runs a project's test suites, in any language, as one planned run.
This file says where things are and what "done" means; the documents it points to say the rest.

## What passing means

`npm run check` is green, and nothing less. It runs, cheapest first, and stops at the first that fails:

| step | what | time (4 cores) |
|---|---|---|
| lint | `oxlint --deny-warnings` | 0.1s |
| typecheck | `tsrs -p .` | 0.2s |
| tsc | `tsc --noEmit -p .` (also: only syntax Node can strip) | 0.6s |
| test | the tests through ppr itself, likeliest to fail first, stopping at the first failure (`--order fail-first --bail`) | 60–80s |

Its last line names the steps that passed, failed and did not run. `npm run check -- --full` also runs
the same tests under plain `node --test` (some 70s more), which does not depend on ppr working.
One file: `node --test test/<name>.test.ts`.

## Where things are

| to find | look in |
|---|---|
| every file, one line each | [docs/files.md](docs/files.md) |
| the CLI: commands, flags, exit codes | the head of `src/cli.ts`, [docs/commands.md](docs/commands.md) |
| what was measured and changed, by section (§N) | [docs/results.md](docs/results.md) |
| what does not work yet | [docs/limits.md](docs/limits.md), and the GitHub issues labelled `limits` |
| how it plans, and why | [docs/concepts.md](docs/concepts.md), [docs/model.md](docs/model.md), [docs/optimizations.md](docs/optimizations.md) |
| how it is used in a project | [examples/](examples/README.md), [README.md](README.md) (and [README.ja.md](README.ja.md)) |

## How changes are made here

- Node 24+ runs the TypeScript as it is, by stripping the types: only syntax that can be erased (no
  parameter properties, `enum`, `namespace`). `tsc` checks this (`erasableSyntaxOnly`).
- A change that fixes or measures something gets a section in docs/results.md: what it was before
  and after (measured), the cause, the fix, what it costs, what it still does not do, and the tests.
  README.md and README.ja.md change together. A limit that moves changes docs/limits.md and its issue.
- A test makes its directories with `tempDir` (test/tmp.ts) and leaves nothing behind in /tmp, nor
  a process running.
- Stop only the processes you started, by pid. Not by name (`pkill node`): ppr's reaper is a
  process, and so may be the tool you run in.
- ppr's state lives in `.proctor/` (history, coverage map, results database, runs); it is not
  committed. A run of `npm test` learns from it and records into it.
- Mutation tests: `npm run mutation` (Node 24) changes the code of the changes since origin/main
  one place at a time and runs the tests that reach it, in Vitest (mutation/; docs/results.md §102).
  A mutant that survives asks for a test that catches it. Accept one (`npx mutator accept <key>
  --reason <text>`, into mutator.accepted.json) only when no input can tell it from the code, and
  say why. CI reports them; it is not a gate.

## Passing checks honestly

- Make a failing check pass by fixing what it checks. Do not skip, delete or weaken a test, loosen an
  assertion or a threshold, silence a warning or a lint rule, or accept a regenerated expected output
  to get a pass, unless the person asked for that change.
- When an expected output must change, read the difference and say why each change is right.
- If the check still fails, stop and report which check fails, its output, and what you tried. Do not
  report a partial or skipped run as a pass: `npm run check`'s last line says what did not run.
- For a new or changed test, confirm that it can fail: break the behavior once, watch the test fail,
  then restore it.
- Here that rules out: `test.skip`, `todo` or a leftover `only`; raising `retries` in
  `proctor.self.json`; `--pass-with-no-tests`; an `oxlint-disable` comment or dropping
  `--deny-warnings`; `@ts-ignore`, `@ts-expect-error` or `as any` on a new type error; a CI step with
  `continue-on-error` or removed; rerunning until it is green. A test that fails now and then is
  reported as flaky (`ppr flaky`), not retried away.
