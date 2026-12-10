# Distributed and cloud test execution at scale: allocation, ordering, selection, test-to-test dependencies, flakiness and cost

Scope note: these notes cover industry systems and academic work as of December 2026, collected to inform a language-agnostic dependency-graph solver for polyglot test runners. Renames and retirements found along the way:
- Launchable is now "CloudBees Smart Tests".
- Datadog "Intelligent Test Runner" is now "Test Impact Analysis". The docs exist under both URL paths.
- Gradle Enterprise is now Develocity. Its docs moved to docs.develocity.ai, and docs.gradle.com/enterprise is marked as legacy.
- Buildkite "Test Analytics" is now "Test Engine".
- Knapsack Pro's `/ruby/queue-mode/` docs page returned HTTP 404 when fetched in Dec 2026.
- The research tools (VMVM, ElectricTest, DTDetector, PolDet, PraDeT) are 2014–2018 Java research prototypes, not maintained products.

## 1. Industry systems: what allocation algorithm each uses (static by timing, dynamic queue/work stealing, by file) and what metadata it needs

### Takeaway
Industry practice falls into three allocation families.
1. **Deterministic slicing** by index, name or count, which needs no metadata: Jest, Vitest, Playwright `--shard`, Bazel shard index, CircleCI `--split-by=name`.
2. **Static bin packing on historical durations**: CircleCI timings, Buildkite bktec, Knapsack Regular mode, Develocity partitions.
3. **Dynamic pull queues**: Shopify ci-queue, Knapsack Queue/Normal mode, CircleCI dynamic splitting, Nx Agents, pytest-xdist `load`/`worksteal`.

Production queues add the same robustness mechanics again and again: leases with timeouts and fencing tokens, re-reservation of lost work, requeue budgets, and fallback modes. The richest constraint vocabularies are capability/requirement matching (Develocity), task-graph and critical-path awareness (Nx), and co-location groups (pytest-xdist). Most tools work at file, class or package granularity. Only a few split slow files down to individual tests.

### Cited Findings

**Google TAP (ICSE-SEIP 2017 paper; data from 2016, so older)**
- On an average day TAP integrates and tests more than 13K code projects, which takes 800K builds and 150 million test runs. — [Memon et al., "Taming Google-Scale Continuous Testing", ICSE-SEIP 2017](https://research.google/pubs/taming-google-scale-continuous-testing/) ([PDF](https://web.eecs.umich.edu/~xwangsd/courses/w23/readings/googletest.pdf))
- TAP cannot test every commit individually; code is committed about once per second. Its "milestone" strategy bundles consecutive commits and cuts a milestone as often as compute allows, typically every 45 minutes at peak. Milestones can hold up to 4.2 million tests, selected by reverse dependencies on changed files. Delays of up to 9 hours were observed from OOMs, machine failures and other infrastructure problems. — [Memon et al. 2017 PDF](https://web.eecs.umich.edu/~xwangsd/courses/w23/readings/googletest.pdf)
- Affected targets are found through the build dependency graph's reverse dependencies. A target affected by several CLs between milestones runs only once, at its latest affecting CL. — [Memon et al. 2017 PDF](https://web.eecs.umich.edu/~xwangsd/courses/w23/readings/googletest.pdf)
- The paper does not describe TAP's internal shard/machine allocation algorithm. Test-level sharding is exposed through Bazel/Blaze `shard_count` (see Bazel below).

**Meta / Facebook (Sandcastle + Predictive Test Selection)**
- Predictive Test Selection (Machalica, Samylkin, Porth, Chandra; ICSE-SEIP 2019) frames selection as learning. A gradient-boosted decision-tree classifier predicts whether a test fails on a given change. It uses change-level features, target-level features (including historical failure rates over the last 7/14/28/56 days) and cross features (such as common path tokens and graph distance). The model is retrained weekly. — [arXiv 1810.05286](https://arxiv.org/abs/1810.05286); [ICSE 2019 SEIP listing](https://2019.icse-conferences.org/details/icse-2019-Software-Engineering-in-Practice/22/Predictive-Test-Selection)
- Reported results: it selects fewer than a third of the tests that build-dependency selection would select, catches over 95% of individual test failures and over 99.9% of faulty changes. — [arXiv 1810.05286](https://arxiv.org/abs/1810.05286); [engineering.fb.com blog](https://engineering.fb.com/developer-tools/predictive-test-selection/)
- Meta uses heuristics and ML to decide which tests run at each CI stage, weighing available time and capacity. — [engineering.fb.com "Fix Fast" (2021)](https://engineering.fb.com/2021/02/17/developer-tools/fix-fast/)
- No primary public document describes Sandcastle's scheduler or allocation algorithm (see Gaps).

**Uber SubmitQueue (EuroSys 2019) and its ICSE 2025 extension**
- SubmitQueue keeps mainline green by speculatively building possible outcomes of pending changes. A "speculation graph" with a logistic-regression model estimates the probability that each build succeeds and runs the most valuable builds in parallel. The model was trained on 70% of the data, validated on 30%, and reached 97% accuracy. — [Ananthanarayanan et al., "Keeping Master Green at Scale", EuroSys 2019 (PDF)](https://lethain.com/static/blog/2019/eurosys19uber.pdf)
- A conflict analyzer builds a conflict graph. Two changes conflict if the sets of build targets they affect intersect, computed via target hashes against HEAD. Only 7.9% of iOS-monorepo changes altered the build graph over five months, so the cheap intersection test usually suffices. Independent changes can land in parallel. — [EuroSys 2019 PDF](https://lethain.com/static/blog/2019/eurosys19uber.pdf)
- With 2 concurrent, potentially conflicting changes there is a 5% chance of a real conflict. With 16 it rises to 40%. — [EuroSys 2019 PDF](https://lethain.com/static/blog/2019/eurosys19uber.pdf)
- Uber later noted that the original model assumed one build decides a change's fate and that changes land in arrival order. — [Uber blog "Slashing CI costs at Uber"](https://www.uber.com/en-UG/blog/slashing-ci-costs-at-uber)
- "CI at Scale: Lean, Green, and Fast" (Juloori et al., ICSE 2025) adds three things: ML build-time prediction (so short changes are not blocked behind long conflicting ones), a probabilistic model that tells short builds from long ones for prioritization, and a speculation threshold so only the most likely builds run. Reported results on Go, iOS and Android monorepos: about 53% less CI resource use, 44% less CPU, and 37% lower P95 wait. — [arXiv 2501.03440](https://arxiv.org/abs/2501.03440)

**Microsoft CloudBuild / BuildXL (CloudTest: see Gaps)**
- CloudBuild (ICSE-SEIP 2016) is a distributed, content-cached build and test service. It accepts several build languages as long as they meet a file-IO-based contract. It reports 1.3x–10x speedups for builds and tests and 99% availability, and hundreds of codebases were onboarded. — [Microsoft Research: CloudBuild](https://www.microsoft.com/en-us/research/publication/cloudbuild-microsofts-distributed-and-caching-build-service/)
- BuildXL now runs on CloudBuild infrastructure. Microsoft says codebases that took over 24 hours now build in minutes. — [Engineering@Microsoft blog, 2021](https://devblogs.microsoft.com/engineering-at-microsoft/large-scale-distributed-builds-with-microsoft-build-accelerator/)

**Shopify ci-queue (dynamic Redis queue; Ruby and Python)**
- Rationale from the README: "There are algorithms available to balance perfectly your workers, but in practice your test performance tend to vary, and it's easier to consider tests as work unit in a queue and let workers pop them as fast as possible." A queue is also resilient to losing workers. — [ci-queue README](https://github.com/Shopify/ci-queue)
- How it runs: workers hold a leader election and the leader populates the queue. All workers, the leader included, then reserve tests until the queue is empty. A dead worker's reserved tests go back into the queue. An optional separate `report` process waits for the queue to empty and centralizes errors. Redis must use `allkeys-lru` eviction. — [ci-queue README](https://github.com/Shopify/ci-queue)
- Lease mechanics (`reserve_lost.lua`):
  - Running tests sit in a sorted set scored by reservation time.
  - Any test whose score is older than `now - timeout` and is not yet processed gets re-reserved. The reservation takes a new monotonically increasing lease id (`incr lease_counter`) and records owner and lease hashes.
  - A "lease guard" stops non-owner acknowledgements from removing a re-leased test. Stale processed entries are cleaned up.
  - — [ci-queue redis/reserve_lost.lua](https://github.com/Shopify/ci-queue/blob/main/redis/reserve_lost.lua)
- Defaults in the Ruby configuration: `timeout: 30` (seconds), `max_requeues: 0`, `requeue_tolerance: 0`, `redis_ttl: 8h`. Options also include `max_missed_heartbeat_seconds`, `heartbeat_max_test_duration`, `grind_count` and `export_flaky_tests_file`. The global requeue budget is `ceil(tests_count * requeue_tolerance)`. — [ci-queue ruby/lib/ci/queue/configuration.rb](https://github.com/Shopify/ci-queue/blob/main/ruby/lib/ci/queue/configuration.rb)
- Worker-health circuit breakers are `--max-consecutive-failures` and `--max-consecutive-requeues`. The requeue count is local to each worker and resets on any non-requeued result. Streamed lazy loading (`--lazy-load`, batch size 5000 by default) lets the leader stream test names into Redis. A `bisect` command takes a recorded test-order log and a `--failing-test` and isolates the leaky (order-dependent) culprit. — [ci-queue ruby/README.md](https://github.com/Shopify/ci-queue/blob/main/ruby/README.md)

**Knapsack Pro**
- "Regular Mode" makes a static split from per-file timing data up front. "Queue Mode" splits tests dynamically: nodes pull test files from a shared queue so all nodes finish at about the same time. — [Knapsack Pro RSpec setup (2021)](https://docs.knapsackpro.com/2021/setting-up-knapsack-pro-in-rspec-project); [Linux Journal article](https://www.linuxjournal.com/content/how-save-time-running-automated-tests-parallel-ci-machines)
- The current overview calls the dynamic mode "Normal Mode". Clients repeatedly fetch "a batch of tests to execute" from the API "as long as there are more tests in the API queue", and splits are based on "the test execution time of your previous CI runs". Retrying a spot node that was shut down replays the same tests first and then keeps consuming the queue. On network failure the client retries and then falls back to a split "based on test file names". The page gives no batch size or queue ordering. — [Knapsack Pro docs overview](https://docs.knapsackpro.com/overview/)
- `KNAPSACK_PRO_FIXED_QUEUE_SPLIT=false` (the default) builds a fresh dynamic split on retry. With `true`, a retried node gets the same subset it ran before. — [knapsack-pro-cypress README](https://github.com/native-finance/knapsack-pro-cypress)

**CircleCI**
- `circleci tests split --split-by` accepts `name` (default, alphabetical), `filesize` or `timings`. With `timings`, "The most recent timings data is always used". Timings come from uploaded JUnit XML, which needs a `time` and a `file` attribute. Containers are indexed by `$CIRCLE_NODE_TOTAL` and `$CIRCLE_NODE_INDEX`. Excess parallel tasks queue when runners are insufficient. — [CircleCI: Test splitting and parallelism](https://circleci.com/docs/guides/optimize/parallelism-faster-jobs/)
- Newer `circleci testsuite` dynamic splitting (Cloud only) works like this:
  - Tests are sorted by historical duration, longest first.
  - The first node to become ready gets a full batch, as in static splitting. Later nodes get progressively smaller batches "so all nodes finish at the same time", and remainders are spread evenly.
  - It learns "the gap between reported and real runtime over time", meaning fixed costs such as runner startup and hooks that JUnit times leave out.
  - It is recommended when nodes start at different times or JUnit times omit fixed costs.
  - It costs extra credits.
  - — [CircleCI: Use dynamic test splitting](https://circleci.com/docs/guides/test/use-dynamic-test-splitting)

**Buildkite Test Engine Client (bktec)**
- bktec bin-packs on historical timing so "all parallel workers finish in the same amount of time". The packing heuristic is not named. The estimate statistic is configurable (mean, median or p90), as is the number of recent samples.
- Files longer than 70% of the optimal per-worker time (total estimate divided by parallelism) are split into individual examples. Splitting everything would add per-test startup overhead.
- With no timing data, every test is estimated at 1000 ms. With partial data, the median of known timings is used.
- Failed tests are retried individually in the same job. Muted tests still report but do not fail the build.
- The worked example assumes 60 s of overhead per worker, and Buildkite suggests a parallelism that finishes in about 2 minutes of work.
- — [Buildkite blog: Beyond basic test splitting](https://buildkite.com/resources/blog/beyond-basic-test-splitting-buildkite-s-approach-to-test-suite-parallelization/)
- bktec v3 uses selector-based (test-level) splitting by default for all supported runners, while v2 keeps file-based splitting. For go test, splitting is by package. Pants is unsupported because Pants decides which tests run. — [Buildkite bktec configuring docs](https://buildkite.com/docs/test-engine/bktec/configuring); [bktec on pkg.go.dev](https://pkg.go.dev/github.com/buildkite/test-engine-client/v2)

**Gradle Develocity Test Distribution and Predictive Test Selection**
- Test Distribution uses historical durations "to create balanced partitions of similar expected execution times". Partitions are built from test classes and each runs in its own JVM. Partition size can be capped (`forkEvery`), and the longest test class bounds the achievable speedup. — [Develocity Test Distribution manual](https://docs.develocity.ai/test-distribution/)
- Executors:
  - Local executors default to `maxParallelForks`/`forkCount`. Remote executors are limited by `maxRemoteExecutors`.
  - Local executors usually answer first, so "the longest running tests are usually assigned to them". `remoteExecutionPreferred` reverses this and falls back to local after `waitTimeout`, which defaults to 30 s. With no local executors, the build fails after the timeout.
  - If an agent disconnects, the plugin "reschedules the affected test partition on another local or remote executor".
  - — [Develocity Test Distribution manual](https://docs.develocity.ai/test-distribution/)
- Capability matching and isolation requirements:
  - An agent qualifies only if its pool's capabilities satisfy every requirement, and an implicit `jdk=VERSION` requirement is added.
  - All declared task inputs are transferred to agents. Two partitions writing the same output file fails the task.
  - Tests must be independent at class level and "not mutate any shared static state".
  - Retries (`maxRetries`, `maxFailures`) apply per partition, in the same JVM.
  - — [Develocity Test Distribution manual](https://docs.develocity.ai/test-distribution/)
- Agents can autoscale on demand (since 2021.2). — [Develocity 2026.1 admin docs](https://docs.gradle.com/develocity/2026.1/administration/build-acceleration/test-distribution/)
- Predictive Test Selection offers Standard (default), Conservative and Fast profiles that set the selection threshold, plus a simulator to compare them. — [Develocity PTS manual](https://docs.gradle.com/develocity/predictive-test-selection)

**Launchable / CloudBees Smart Tests; Datadog Test Impact Analysis**
- The subset API requires an optimization target: `--confidence` (for example 90%), `--time` (for example 30m) or `--target` (for example 50% of tests). Running subsets several times is suggested to reach full coverage. A model that is still learning returns `isBrainless: true`. — [CloudBees Smart Tests: requesting a subset](https://docs.cloudbees.com/docs/cloudbees-smart-tests/latest/features/predictive-test-selection/requesting-and-running-a-subset-of-tests); [Smart Tests subset concept](https://docs.cloudbees.com/docs/cloudbees-smart-tests/latest/concepts/subset); [Launchable is now CloudBees Smart Tests](https://cloudbees.com/capabilities/cloudbees-smart-tests)
- Datadog TIA skips tests using per-test code coverage from previous commits. Tests marked "unskippable" (a pytest mark, a JS file docblock, a Java suite tag) always run, because coverage misses dependencies on fixture files, external services or shared state. About 0.04% of tests may run even when skippable. A commit message containing `ITR:NoSkip` disables skipping. — [Datadog TIA: How it works](https://docs.datadoghq.com/tests/test_impact_analysis/how_it_works/)

**Nx Agents / Nx Cloud distributed task execution**
- "Each worker gets new work whenever it has room for it, instead of a batch fixed at the start of the run". "Task order and the critical path come from the task graph, so long chains start first".
- Each task's duration and CPU/memory profile come from previous runs.
- Worker templates (`small`/`medium`/`large`) are chosen from the remaining stored task time after cache hits. The example thresholds are 33% and 66%.
- When a worker fails during setup, other workers pick up its tasks. Flaky tasks are rerun on a different worker.
- — [Nx: Distribute task execution](https://nx.dev/docs/features/ci-features/distribute-task-execution)
- The "Atomizer" generates one CI target per spec file (`e2e-ci--path/to/file`) for the Playwright, Cypress, Jest, Vitest and Gradle plugins, so a single suite is not a bottleneck task. Nx advises keeping the unsplit target for local runs. — [Nx: Split e2e tasks](https://nx.dev/docs/features/ci-features/split-e2e-tasks)

**Bazel (local or Remote Build Execution)**
- With `shard_count`, "the test runner is launched once per shard". The runner receives `TEST_TOTAL_SHARDS` and `TEST_SHARD_INDEX` (0-based) and must touch `TEST_SHARD_STATUS_FILE`, or Bazel fails the sharded test.
- Test `size` maps to default timeouts (small 60 s, medium 300 s, large 900 s, enormous 3600 s; medium if unspecified) and to assumed peak resource use. Tests get at least one CPU, and the `cpu:n` tag requests more.
- The `exclusive` tag means "run no other test at the same time". `external` disables caching.
- Tests must be hermetic and use a private `TEST_TMPDIR`.
- — [Bazel Test Encyclopedia](https://bazel.build/reference/test-encyclopedia)
- Sharding multiplies with `--runs_per_test` and `--flaky_test_attempts`. For example, shard_count 3 × 100 runs × 5 attempts gives up to 1500 results. — [EngFlow docs: test report](https://docs.engflow.com/web_ui/invocation_details/test-report.html)
- Bazel typically caps sharding at 50 shards unless `--test_sharding_strategy=forced=N` is used (third-party report). — [MongoDB JIRA SERVER-133956](https://jira.mongodb.org/browse/SERVER-133956)

**JS runners: Playwright, Vitest, Jest**
- Playwright sharding (`--shard=x/y`):
  - With `fullyParallel: true`, individual tests are split across shards. Otherwise splitting is at file level, and uneven files cause imbalance.
  - Skipped tests are not counted when balancing. Only parallelizable tests can be sharded.
  - Each shard writes a `blob` report, combined with `npx playwright merge-reports`. Merging reports from different OSes needs an explicit config.
  - No duration-based shard balancing is documented.
  - — [Playwright: Sharding](https://playwright.dev/docs/test-sharding)
- Playwright in-machine parallelism:
  - Files run in parallel by default, and tests within a file run in order in one worker. There is "no guarantee about the order of test execution across the files".
  - Each worker is an OS process with its own browser. "Workers are always shutdown after a test failure to guarantee pristine environment for following tests". A restarted worker keeps its `parallelIndex` and gets a new `workerIndex`.
  - In serial mode, a failure skips the remaining tests and "All tests in a group are retried together".
  - Named **test locks** (`{ lock: 'user-settings' }`, or an array such as `['database','external-api']`) make "tests sharing a lock name never run at the same time". In default or serial mode the lock is held for the whole file. The page gives no version for this feature.
  - — [Playwright: Parallelism](https://playwright.dev/docs/test-parallel)
- Vitest "splits your _test files_, not your test cases, into shards" (1000 files with `--shard=1/4` gives 250 files). It uses a `blob` reporter and `--merge-reports`, and `VITEST_BLOB_LABEL` labels environments. The default pool is `forks`. `isolate: false` and `fileParallelism: false` are available. Sharding also spreads load across several Vite servers on many-CPU hosts. The page does not say how files are assigned to shards. — [Vitest: Improving performance](https://vitest.dev/guide/improving-performance)
- Jest's default `@jest/test-sequencer` sorts tests by path and its `shard()` method slices the sorted list into contiguous ranges, with no hashing (community-hosted build typings). Empty shards have been reported. — [jsdocs.io @jest/test-sequencer](https://www.jsdocs.io/package/@jest/test-sequencer); [jsDelivr @jest/test-sequencer 30.3.0 typings](https://cdn.jsdelivr.net/npm/@jest/test-sequencer@30.3.0/build/index.d.ts); [jest issue 13027](https://github.com/jestjs/jest/issues/13027)

**pytest-xdist**
- `--dist` modes (pytest-xdist distribution docs):
  - `load` (default) "Sends pending tests to any worker that is available, without any guaranteed order". It can be tuned with `--maxschedchunk`.
  - `loadscope` groups by module (functions) or class (methods). "Groups are distributed to available workers as whole units", and class grouping takes priority.
  - `loadfile` guarantees "all tests in a file run in the same worker".
  - `loadgroup` keeps the same `xdist_group` name on one worker. Unmarked tests distribute as in `load`.
  - `worksteal` starts with an even distribution and lets idle workers take part of another worker's queue. It is meant for tests of very different durations, with similar or better fixture reuse.
  - `no` disables distribution.
  - Grouping modes guarantee co-location, not execution order.
  - — [pytest-xdist distribution docs](https://pytest-xdist.readthedocs.io/en/stable/distribution.html)
- Since 3.8.0, `worksteal` supports groups and scopes because its steal operation became atomic, and `--loadscope-reorder` controls reordering. This comes from the changelog via search snippet. — [pytest-xdist changelog](https://pytest-xdist.readthedocs.io/en/stable/changelog.html)

**go test**
- `-p n` sets "the number of programs, such as build commands or test binaries, that can be run in parallel" (default GOMAXPROCS). `-parallel n` caps how many `t.Parallel` tests run at once within one binary. `-shuffle off,on,N` randomizes test order and reports the seed. — [cmd/go testing flags](https://pkg.go.dev/cmd/go#hdr-Testing_flags)

**GitHub Actions matrix + splitting**
- "A matrix will generate a maximum of 256 jobs per workflow run", for both hosted and self-hosted runners. `strategy.max-parallel` caps concurrent matrix jobs. `fail-fast` cancels in-progress and queued jobs when one fails. — [GitHub workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax); [GitHub Actions limits](https://docs.github.com/en/actions/reference/limits)

### Inferences
- The allocation taxonomy the solver should cover:
  - **(a) Deterministic slicing**: index mod k or contiguous slices (Jest, Vitest, Playwright, Bazel shard index). These need no history but balance poorly.
  - **(b) Static LPT-style bin packing on duration estimates**: CircleCI timings, Buildkite, Knapsack Regular, Develocity partitions, and the "earliest-completing machine" greedy in Lam et al. 2020 (§2).
  - **(c) Dynamic pull**: ci-queue, Knapsack Normal, Nx, xdist load/worksteal.
  - **(d) Hybrid**: longest-first ordering with shrinking batch sizes (CircleCI dynamic); splitting only files above a fraction of the target per-worker time (Buildkite's 70% rule); local executors taking the longest items because they respond first (Develocity).
  - For multi-machine CI, (d) looks like the most transferable design. It is essentially LPT plus guided self-scheduling (shrinking chunks) to absorb start-time skew.
- Lease semantics in ci-queue closely match the sibling GHA experiment's coordinator leases: running set scored by reservation time, timeout-based re-reservation, monotonically increasing lease ids as fencing tokens, and owner guards. ci-queue's defaults (30 s timeout, `ceil(n·tolerance)` global requeue budget, consecutive-failure circuit breakers) are a useful baseline to compare against.
- Metadata the tools need:
  - Per-unit historical duration with a chosen statistic (mean, median or p90) and window.
  - A fixed per-batch or per-worker overhead term, which CircleCI learns explicitly and Buildkite models as 60 s.
  - Defaults for unknown units (1000 ms, or the median of known units).
  - Resource and capability profiles (Nx CPU/memory; Develocity capabilities; Bazel size and `cpu:n`).
  - Constraint tags (exclusive, locks, groups).
  - A polyglot solver should keep the same fields per runnable unit.
- Granularity is runner-dependent. Packages for go, files for Vitest and Playwright (unless `fullyParallel`), classes for Develocity, tests for bktec v3 and xdist. The solver therefore needs adapters that report which split levels each runner supports, and the startup cost of each level.
- Common constraint semantics: Bazel `exclusive`, Playwright locks and JUnit `@ResourceLock` (§2) all express mutual exclusion over named resources. xdist `loadgroup`/`loadscope`/`loadfile` and Playwright file-serial express co-location in one process. Develocity requirements express placement eligibility.

### Gaps
- No primary source found for Meta Sandcastle's scheduler architecture or Google TAP's machine-level sharding/allocation algorithm. Only the milestone and selection logic are published.
- No primary public source found for Microsoft CloudTest's scheduling. Only CloudBuild/BuildXL are documented.
- Knapsack Pro's queue ordering (slowest first or not) and per-request batch size are undocumented on current pages, and the dedicated Queue Mode page returned 404.
- Buildkite's exact bin-packing heuristic and CircleCI's batch-size formula and node-failure behaviour are not documented.
- Develocity's partitioning algorithm (handling of unknown tests, partition ordering) is not documented beyond "balanced partitions".
- Vitest's file-to-shard assignment method is not stated on the fetched page.
- Jest's sharding behaviour was confirmed only via community-hosted typings, not official docs.
- The Playwright test locks feature's introduction version could not be determined.

## 2. Research on test-order dependencies, shared-state conflicts and safe parallelization, and how detected dependencies are encoded as constraints

### Takeaway
Test independence is routinely violated. In large studies, about half of flaky tests in Java (iDFlakies) and 59% in Python (Gruber et al.) are order-dependent. Dependency detection has evolved:
- brute-force reordering (DTDetector);
- dynamic heap, file and network data-flow tracking (ElectricTest);
- refined pairwise checks (PraDeT);
- state-pollution diffing (PolDet);
- rerun/reorder frameworks (iDFlakies);
- the polluter/victim/brittle/state-setter/cleaner taxonomy (iFixFlakies).

The research converges on these constraint encodings:
- **ordering**: positive dependency p→d, meaning d must run after p in the same process;
- **anti-ordering**: negative dependency n↛d, meaning n must not precede d in the same process unless a cleaner runs in between;
- **co-location**: tests that share a process or JVM;
- **mutual exclusion**: shared external resources.

Two practical results stand out. Forking or isolating processes removes most parallel flakiness at some speed cost (Candido et al.; VMVM). Dependency-aware scheduling can replicate a cheap dependee on several workers instead of serializing its dependents (ElectricTest).

### Cited Findings

**Prevalence and detection**
- Zhang et al. (ISSTA 2014, "Empirically revisiting the test independence assumption") found 27 papers assuming test independence. Dependent tests affected all five prioritization techniques they evaluated. Their DTDetector detects *manifest* dependencies, meaning dependencies that change an outcome, by running tests in different orders. — [Zhang et al. ISSTA 2014 abstract](https://homes.cs.washington.edu/~mernst/pubs/test-independence-issta2014-abstract.html); [PDF](https://cs.gmu.edu/~winglam/publications/2014/test-independence-issta2014.pdf)
- ElectricTest (Bell, Kaiser, Melski, Dattatreya; ESEC/FSE 2015) detects *data* dependencies between tests. It uses GC-style heap traversal of static state plus filesystem and network monitoring, and reports stack traces at the dependency point. — [ElectricTest PDF (NSF PAR)](https://par.nsf.gov/servlets/purl/10112169)
  - For a suite that normally runs 2 hours, the earlier best-case tool would need over 422 CPU-days, and exhaustive detection over 10,300 years. ElectricTest adds about a 20x slowdown.
  - The dependency chains it finds are short relative to suite size. In jetty, 4,079 of 5,603 test methods depended on some earlier value, but the longest chain was 424 methods. The average longest chain was 976 of 4,069 methods (198 of 960 classes).
  - Its "optimistic greedy" scheduler replicates a short dependee test on every CPU so the long dependents can run in parallel, and filters the duplicate executions from reports. It can also speculatively break simple (primitive-value) dependencies by replaying the value and re-running the pair serially if the value differs.
  - Simulated speedups on 32 cores, averaged over 10 projects, at class/method level: naive dependency-aware chain grouping 4.0x/5.0x; greedy ElectricTest 5.0x/7.0x; unsound parallelization ignoring dependencies 10.0x/19.0x.
  - — [ElectricTest PDF](https://par.nsf.gov/servlets/purl/10112169)
- PraDeT (Gambi, Bell, Zeller; ICST 2018) finds the dependencies that actually cause problems through a systematic, data-driven process. It scales to projects with thousands of tests that existing tools could not analyze in reasonable time, and found 27 previously unknown dependencies. — [CISPA publication record](https://publications.cispa.de/articles/conference_contribution/Practical_Test_Dependency_Detection/24612678/1); [Bell bibliography page (replication package)](https://jonbell-net.pages.dev/bibliography/pradet.html)
- PolDet (Gyori, Shi, Hariri, Marinov; **ISSTA 2015**, not FSE) captures the heap reachable from static fields before and after each test. It compares the two states with common-root isomorphism to flag state-polluting tests. On 26 projects (6,105 tests) it reported 324 polluters, 194 of them relevant, at a geometric-mean overhead of 4.50x. — [PolDet ISSTA 2015 PDF](https://mir.cs.illinois.edu/gyori/pubs/issta15pollution.pdf)
- A later NIO study found PolDet-style detection has high false positives: of 575 automatically found latent polluters, 381 were filtered out after manual inspection. — [Wei et al., non-idempotent-outcome tests (ICSE 2022) PDF](https://cs.gmu.edu/~winglam/publications/2022/WeiETAL22NIO.pdf)
- iDFlakies (Lam, Oei, Shi, Marinov, Xie; ICST 2019) is a Maven framework that reruns tests in modified orders and partially classifies flaky tests as order-dependent (OD) or not (NOD). Its dataset has 422 flaky tests: 50.5% OD and 49.5% NOD. — [iDFlakies PDF](https://cs.gmu.edu/~winglam/publications/2019/LamETAL19iDFlakies.pdf); [NSF PAR record](https://par.nsf.gov/biblio/10101224)
- iFixFlakies (Shi, Lam, Oei, Xie, Marinov; ESEC/FSE 2019) introduced repair of order-dependent tests. Its taxonomy:
  - A *victim* passes alone but fails after a *polluter*.
  - A *brittle* fails alone but passes after a *state-setter*.
  - A *cleaner* run between polluter and victim resets the state.
  - — [iFixFlakies bibtex/venue](https://bibtex.github.io/ESEC-FSE-2019-ShiLOXM.html); [iFixFlakies PDF (NSF PAR)](https://par.nsf.gov/servlets/purl/10111143); [taxonomy as summarized in iPFlakies](https://cs.gmu.edu/%7Ewinglam/publications/2022/WangETAL22iPFlakies.pdf)
- About 91% of OD tests are victims, not brittles. — [iPFlakies (Wang, Chen, Lam, ICSE 2022 companion) PDF](https://cs.gmu.edu/%7Ewinglam/publications/2022/WangETAL22iPFlakies.pdf)
- Python (Gruber et al., ICST 2021): 22,352 PyPI projects and 876,186 tests were studied. Order dependency caused 59% of 7,571 flaky tests, test infrastructure 28%, and network and randomness most of the remaining 13%. — [arXiv 2101.09077](https://arxiv.org/abs/2101.09077)
- iPFlakies reproduced OD tests in only 64% of the test suites Gruber et al. flagged. — [iPFlakies PDF](https://cs.gmu.edu/%7Ewinglam/publications/2022/WangETAL22iPFlakies.pdf)
- System/GUI tests (Gao, Liang, Cohen, Memon, Wang; ICSE 2015, "Making System User Interactive Tests Repeatable: When and What Should We Control?") vary with platform, Java version, application starting state and harness configuration. Across five applications on three OSes, runs of the same tests differed by up to 184 lines of coverage. — [Gao et al. ICSE 2015 abstract](https://www.cs.umd.edu/~atif/pubs/gao-icse15-abstract.html)

**Isolation as an alternative to detection**
- VMVM (Bell & Kaiser; ICSE 2014, ACM SIGSOFT Distinguished Paper) reinitializes only the static state needed to match JVM-per-test-class isolation, instead of restarting the JVM. On 20 Java apps it cut test time by up to 97% (62% on average) versus fork-per-class. Its reduction was 4x greater than a test suite minimization technique, with no loss of fault-finding. — [VMVM paper (core.ac.uk)](https://core.ac.uk/download/161445594.pdf); [Bell bibliography](https://jonbell-net.pages.dev/bibliography/vmvm.html)

**Parallelization safety in practice**
- Cândido, Melo, d'Amorim (ASE 2017) studied 468 popular Java projects. 24% had costly test suites, but only 19.1% of costly projects used parallelization. Developers cited concurrency issues and CI availability as reasons not to. — [Cândido et al. ASE 2017 PDF](https://damorim.github.io/publications/candido-etal-ase17.pdf)
  - Configurations: C0 sequential; C1 sequential classes with parallel methods; C2 parallel classes with sequential methods; C3 parallel classes and methods; FC0/FC1 forked JVMs with sequential/parallel methods.
  - Average speedup of projects' default parallel configurations was 3.53x, with a maximum of 28.8x (Jcabi).
  - Across 15 subjects, averages were: C1 7.6x speedup with 20.3% failing tests; C2 3.5x/11.7%; C3 12.7x/24.3%; FC0 1.9x/2.1%; FC1 4.2x/12.2%.
  - Forked JVMs "manifest very low rates of test flakiness".
  - About 97.5% of parallel failures were null dereferences from races and 1.6% were unsynchronized data-structure access. Likely broken test dependencies were only 0.8% of failures. The authors conclude that "anticipating race conditions to schedule test executions would have higher impact compared to breaking test dependencies".
  - — [Cândido et al. ASE 2017 PDF](https://damorim.github.io/publications/candido-etal-ase17.pdf)
- PASTE (Mondal, Silva, d'Amorim; ICSME 2021), "Soundy Automated Parallelization of Test Execution", reports median speedup 1.59x, best 2.28x, average 1.47x and worst 0.93x. — [PASTE PDF](https://cin.ufpe.br/~damorim/publications/MondalETAL_ICSME21.pdf)

**Dependent-test-aware regression testing (encoding dependencies as constraints)**
- Lam, Shi, Oei, Zhang, Ernst, Xie (ISSTA 2020) implemented 4 prioritization, 6 selection and 2 parallelization algorithms on 11 Java modules with OD tests. — [Lam et al. ISSTA 2020 abstract and links](https://homes.cs.washington.edu/~mernst/pubs/dependent-tests-issta2020-abstract.html); [PDF](https://homes.cs.washington.edu/~mernst/pubs/dependent-tests-issta2020.pdf)
  - P1 schedules test i on machine `i mod k`.
  - P2 "iteratively schedules each test on the machine that is expected to complete the earliest" using prior run times. They used k = 2, 4, 8 and 16.
  - Parallelization breaks OD tests "because the algorithms may schedule an OD test on a different machine than the test(s) that it depends on". P2, which reorders, causes more OD failures than P1: 5% of human-written and 36% of automatically generated OD tests fail.
  - Encoding: a positive dependency ⟨p → d⟩ means d must run after p. A negative dependency ⟨n ↛ d⟩ means n must not run before d. p and n are "dependee" tests.
  - The `enhanceOrder` post-processor reorders or *adds* tests so the constraints hold. For parallelization it adds the missing dependees onto the machine where the OD test is scheduled.
  - Enhanced orders had 65% fewer OD-test failures overall and ran only 1% slower on average.
  - The authors note that a scheduler using the dependencies during assignment "could create faster, more optimized scheduling", and left that to future work.
  - — [Lam et al. ISSTA 2020 PDF](https://homes.cs.washington.edu/~mernst/pubs/dependent-tests-issta2020.pdf)

**Constraint vocabularies in test frameworks (encodings found in tools)**
- JUnit Jupiter `@ResourceLock(key, mode)` takes READ or READ_WRITE (default READ_WRITE). READ_WRITE excludes all other holders of the key, and READ allows other READ holders. `@Isolated` runs a class in isolation from all others. — [JUnit 6.0.1 ResourceLock Javadoc](https://docs.junit.org/6.0.1/api/org.junit.jupiter.api/org/junit/jupiter/api/parallel/ResourceLock.html); [JUnit parallel package summary](https://docs.junit.org/5.13.1/api/org.junit.jupiter.api/org/junit/jupiter/api/parallel/package-summary)
- A reported bug in JUnit 5.7.1: an `@Isolated` test ran in parallel with a `@ResourceLock` test. Current status unconfirmed. — [junit-framework issue 2605](https://github.com/junit-team/junit-framework/issues/2605)
- Playwright named locks, Bazel `exclusive`, and xdist groups/scope/file are described in §1. — [Playwright parallelism](https://playwright.dev/docs/test-parallel); [Bazel Test Encyclopedia](https://bazel.build/reference/test-encyclopedia); [pytest-xdist distribution](https://pytest-xdist.readthedocs.io/en/stable/distribution.html)
- Develocity requires class-level independence and fails on output-file collisions between partitions. This is an implicit write-write conflict check. — [Develocity Test Distribution manual](https://docs.develocity.ai/test-distribution/)

### Inferences
- A solver constraint vocabulary that covers both the research and the tools:
  1. `after(p, d, same_process=true)`, which can be satisfied by duplicating p (ElectricTest, Lam `enhanceOrder`).
  2. `not_before(n, d, same_process)` unless a cleaner c intervenes (iFixFlakies).
  3. `colocate(group)` in one process or worker (xdist loadgroup/loadscope/loadfile, Playwright file-serial, JVM partitions).
  4. `mutex(resource, mode∈{read,write})` across all workers (JUnit ResourceLock, Playwright lock, Bazel exclusive).
  5. `requires(capability)` and resource quantities (Develocity capabilities, Bazel `cpu:n`/size).
  6. `isolate(level∈{process,vm,machine})` with its startup cost (forked JVM, VMVM).
- Process-local dependencies (heap, static state) only matter within one worker process. Cross-machine parallelism does not violate them as long as dependees are co-located or duplicated. External-resource dependencies (DB, files, network ports) need mutex or per-worker resources. Playwright's per-`workerIndex` DB fixture is the canonical pattern.
- Replicating cheap dependees (setup-like tests) is a real optimization and should be in the cost model: duplicated work against a shorter critical path. Lam et al. measured the overhead as small (~1%).
- Detection is expensive (ElectricTest ~20x; PolDet 4.5x; DTDetector infeasible for suites over an hour). In practice dependencies will come from cheap sources:
  - explicit annotations;
  - history mining (a test fails only when co-scheduled with, or after, X);
  - occasional randomized-order runs (`go test -shuffle`, pytest-randomly) and bisection (ci-queue `bisect`).
  - Results should then be stored as learned constraints with confidence.
- Cândido's data suggests that for multi-worker execution in one machine, race and shared-resource conflicts (mutex constraints) matter more than ordering constraints.

### Gaps
- A specific paper titled "OD tests in Maven projects" was not identified separately. iDFlakies (Maven, ICST 2019) and Lam et al. ISSTA 2020 cover Maven OD tests.
- Web/E2E test dependency detection ("Web Test Dependency Detection", arXiv 1905.00357, which appeared in searches) was not read, so no claims are made about it.
- No verified source on automatic detection of cross-process external-resource conflicts (ports, DB rows) for JS/Python/Go runners. The tools found are JVM-centric.
- No source evaluates a dependency-aware *makespan-optimizing* scheduler beyond ElectricTest's simulation and Lam et al.'s post-processing.

## 3. Test prioritization and selection as scheduling objectives (time-to-first-failure, APFD) and their interaction with makespan

### Takeaway
At industry scale, very few test executions find a breakage: 1.23% of TAP executions, and a 99:1 pass:fail ratio per change. Selection (Meta PTS, Develocity PTS, Smart Tests, Datadog TIA) cuts total work much more than prioritization does. Prioritization in parallel settings has its own research line ("parallel test prioritization"), in which cost-aware techniques win. Reordering for prioritization or load balancing increases order-dependent failures. No source found optimizes makespan and time-to-first-failure jointly.

### Cited Findings
- TAP data:
  - Of 5.5 million affected tests over a period, only 63K ever failed.
  - Only 1.23% of executions found a breakage or fix.
  - The PASSED:FAILED ratio per change is 99:1.
  - Targets more than 10 dependency edges from the changed code "hardly ever break".
  - Code modified by more than three developers breaks more often. Developers can be told, for example, "You are 97% likely to cause a breakage because you are editing a Java source file modified by 15 other developers in the last 30 days".
  - — [Memon et al. ICSE-SEIP 2017 PDF](https://web.eecs.umich.edu/~xwangsd/courses/w23/readings/googletest.pdf)
- Elbaum, Rothermel, Penix (FSE 2014) combine regression test selection before submit with prioritization after submit, evaluated on a public Google dataset. Both improved cost-effectiveness in CI. — [Google Research: Elbaum et al. FSE 2014](https://research.google/pubs/techniques-for-improving-regression-testing-in-continuous-integration-development-environments/)
- Meta PTS selects fewer than a third of tests and catches >95% of individual failures and >99.9% of faulty changes (§1). — [arXiv 1810.05286](https://arxiv.org/abs/1810.05286)
- "Parallel Test Prioritization" (Zhou, Chen, Hao; ACM TOSEM 31, 2022) generates one prioritized sequence per computing resource. It adapts 4 sequential techniques into 8 parallel ones, with and without testing time, and evaluates them on 54 open-source and 16 Baidu projects. Cost-aware "additional" parallel prioritization significantly outperformed the others, and more resources improved effectiveness. — [Crossref 10.1145/3471906](https://api.crossref.org/works/10.1145%2F3471906); [DBLP](https://dblp.org/rec/journals/tosem/ZhouCH22)
- Batching (Fallahzadeh, Bavand, Rigby; ESEC/FSE 2023) studies how the number of machines affects feedback time for batch testing. ConstantBatching with batch size 4 used up to 72% fewer machines at the same average feedback time and cut execution by up to 75%. DynamicBatching adapts batch size to queue length. TestCaseBatching lets new builds join a batch mid-run. Data came from a proprietary application and 276M Chrome test outcomes. — [arXiv 2308.13129](https://arxiv.org/abs/2308.13129)
- A 2025 EMSE study (Queen's University) compared selection, prioritization and batching under varying machine counts, using feedback time, machines used, failure detection speed and time saved. Prioritization performed noticeably worse than selection and batching. Details come from the search summary only; the PDF was not read. — [EMSE 2025 PDF](https://mcis.cs.queensu.ca/publications/2025/emse_scale.pdf)
- Prioritization and selection that reorder tests cause more OD-test failures. Prioritization orders caused 23% of human-written and 54% of automatically generated OD tests to fail. — [Lam et al. ISSTA 2020 PDF](https://homes.cs.washington.edu/~mernst/pubs/dependent-tests-issta2020.pdf)
- Apple showed that transition-based prioritization (rerunning recently failing tests first) performs poorly because it automatically prioritizes flaky tests, as summarized by a Chromium CI study. — [Chromium CI false-alerts study, arXiv 2111.03382](https://arxiv.org/pdf/2111.03382); [Kowalczyk et al. ICSE-SEIP 2020 listing](https://2020.icse-conferences.org/details/icse-2020-Software-Engineering-in-Practice/2/Modeling-and-Ranking-Flaky-Tests-at-Apple)
- Hierarchy-aware prioritization points out that APFD-based work ignores setup costs in shared JVMs, and improves both APFDc and time-based metrics (search summary only). — [NSF PAR 10563255](https://par.nsf.gov/servlets/purl/10563255)
- Tool-level objectives:
  - Smart Tests takes `--confidence`, `--time` or `--target` budgets. — [CloudBees Smart Tests subset docs](https://docs.cloudbees.com/docs/cloudbees-smart-tests/latest/features/predictive-test-selection/requesting-and-running-a-subset-of-tests)
  - Develocity PTS uses profile thresholds. — [Develocity PTS manual](https://docs.gradle.com/develocity/predictive-test-selection)
  - CircleCI dynamic splitting orders longest first, a makespan heuristic rather than a fail-first one. — [CircleCI dynamic splitting](https://circleci.com/docs/guides/test/use-dynamic-test-splitting)
  - GitHub `fail-fast` cancels in-progress and queued jobs on the first failure. — [GitHub workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)

### Inferences
- The objectives conflict. Makespan favours longest-processing-time-first (LPT) packing, as in CircleCI dynamic, Buildkite and Lam P2. Time-to-first-failure favours ordering by failure probability per unit time, in the spirit of Smith's weighted-shortest-processing-time rule with weight = P(fail). A solver can expose a scalarized objective (makespan + λ·expected time-to-first-failure), or a lexicographic one: fixed worker count from the makespan bound, then fail-first ordering within each worker queue.
- With fail-fast cancellation (GitHub `fail-fast`, the sibling experiment's run cancellation), expected cost depends on ordering. Putting high P(fail)/duration units early on *every* worker lowers expected billed minutes when failures are likely. Because 99% of runs pass (TAP), this matters mainly on PR iterations with a known-failing history.
- Prioritization inputs must discount flakiness. Otherwise flaky tests dominate fail-first ordering (Apple/Chromium finding). Use a flakiness-adjusted P(real fail), for example from Meta's PFS model (§4).
- Selection is applied before scheduling. A selected subset changes the bin-packing instance, and dependees of selected OD tests must be added back (Lam et al.'s enhanced selection).

### Gaps
- No source found that explicitly optimizes makespan and APFD/time-to-first-failure jointly for parallel test scheduling. The TOSEM 2022 work uses APFD-style metrics per resource, not makespan.
- No published Google or Meta study was found that quantifies a "run likely-to-fail first" ordering's effect on wall-clock makespan in distributed execution.

## 4. Flaky tests and retries in distributed execution (quarantine, rerun policies) and how schedulers account for them

### Takeaway
Flakiness is pervasive: Google reported about 1.5% of all test runs flaky and about 16% of tests with some flakiness. Large organizations model it probabilistically (Meta PFS, Apple flakiness scoring) and quarantine tests above thresholds. Distributed runners retry in three distinct places:
- in place, in the same job or JVM (Buildkite, Develocity);
- on another worker (ci-queue requeue, Nx);
- as a whole group (Playwright serial mode).

Retries are budgeted globally or per worker (ci-queue tolerance and circuit breakers). Resource-dependent flakiness (46.5% of flaky tests in one study) means placement and co-scheduling change failure rates. The only scheduler found that folds rerun cost into the objective is GASearch (expected time under retries).

### Cited Findings
- Google: "a continual rate of about 1.5% of all test runs reporting a 'flaky' result", and "almost 16% of our tests have some level of flakiness". — [Google Testing Blog, "Flaky Tests at Google and How We Mitigate Them", 2016](https://testing.googleblog.com/2016/05/flaky-tests-at-google-and-how-we.html) (figures via search snippet of the post; the fetched page rendered mostly comments)
- In the comments, Google says reruns happen only for tests already marked flaky or on user request. — [same post](https://testing.googleblog.com/2016/05/flaky-tests-at-google-and-how-we.html)
- GASearch cites the same post as evidence that Google developers automatically rerun failing tests to check for flakiness. — [Yuan et al. ICSME 2024 PDF](https://yhcrown.github.io/files/ICSME2024.pdf)
- TAP: "more than 99% of all tests run by the CI system pass or flake". Flakes are filtered as noise before modelling. — [Memon et al. 2017 PDF](https://web.eecs.umich.edu/~xwangsd/courses/w23/readings/googletest.pdf)
- Meta Probabilistic Flakiness Score (2020):
  - Each test has pb, the probability of a "bad state" (a real regression), and pf, the probability of failing in a good state. pf equals the PFS.
  - It is fit with Bayesian inference in Stan from results CI already produces, with no extra runs and in a fraction of a second, yielding a posterior distribution.
  - "A passing test indicates the absence of corresponding regression, while a failure is merely a hint to run the test again". Retries are assumed to run on the same code and world state.
  - Tests that deteriorate or are not fixed in time are marked flaky and become "ineligible for change-based testing".
  - The achievable floor is "well below 1 percent" for unit tests and up to 10% for some end-to-end frameworks.
  - — [engineering.fb.com, Probabilistic Flakiness (Dec 2020)](https://engineering.fb.com/2020/12/10/developer-tools/probabilistic-flakiness/)
- Apple (Kowalczyk et al., ICSE-SEIP 2020) built a flakiness scoring service and ranked flaky tests in two large services, with high accuracy and agreement with humans. A secondary source reports 44% less flakiness. — [ICSE 2020 SEIP listing](https://2020.icse-conferences.org/details/icse-2020-Software-Engineering-in-Practice/2/Modeling-and-Ranking-Flaky-Tests-at-Apple)
- Gruber et al. estimate that 95% confidence that a passing test is not flaky needs on average 170 reruns. — [arXiv 2101.09077](https://arxiv.org/abs/2101.09077)
- Resource-affected flaky tests (RAFT) are tests whose failure rates differ significantly under CPU and memory throttling. In 52 Java, JavaScript and Python projects across 27 resource configurations, 46.5% of flaky tests were RAFTs. — [Silva et al., "The Effects of Computational Resources on Flaky Tests", arXiv 2310.12132](https://arxiv.org/abs/2310.12132); [FSE 2025 journal-first listing](https://conf.researchr.org/details/fse-2025/fse-2025-journal-first/45/The-Effects-of-Computational-Resources-on-Flaky-Tests)
- GASearch (Yuan, Lin, Lam, Shi; ICSME 2024 per PDF filename) uses a genetic algorithm to choose heterogeneous machine configurations, then a greedy allocation.
  - Tests are sorted by descending runtime on their fastest machine, and each goes to the machine that minimizes the fitness.
  - The fitness is α·time + (1−α)·β·price.
  - Flakiness enters through expected time under rerun-until-pass, up to r = 10 runs: `exptime(t,m) = (1 + Σ_{i=1}^{r−1} fr(t,m)^i) · testtime(t,m)`, where fr is the per-machine flaky-failure rate.
  - On 24 modules, optimizing for price alone reached 45% of the GitHub-baseline price and 81% of the "smart" homogeneous baseline. Optimizing for time alone reached 91% and 99% of their running times.
  - — [GASearch paper PDF](https://yhcrown.github.io/files/ICSME2024.pdf); [NSF PAR copy](https://par.nsf.gov/servlets/purl/10611240)
- Retry and quarantine mechanics in tools:
  - ci-queue requeues failures to *another* worker "to ensure the failure is consistent". The budget is `max_requeues` per test and `ceil(n·requeue_tolerance)` globally, with consecutive-requeue and consecutive-failure breakers and a flaky-tests export file. — [ci-queue README](https://github.com/Shopify/ci-queue); [configuration.rb](https://github.com/Shopify/ci-queue/blob/main/ruby/lib/ci/queue/configuration.rb); [ruby README](https://github.com/Shopify/ci-queue/blob/main/ruby/README.md)
  - Buildkite reruns failures individually in the same job, and muted tests do not fail builds. — [Buildkite blog](https://buildkite.com/resources/blog/beyond-basic-test-splitting-buildkite-s-approach-to-test-suite-parallelization/)
  - Develocity retries per partition in the same JVM (`maxRetries`, `maxFailures`). — [Develocity TD manual](https://docs.develocity.ai/test-distribution/)
  - Nx reruns flaky tasks on a different worker. — [Nx DTE docs](https://nx.dev/docs/features/ci-features/distribute-task-execution)
  - Playwright restarts the worker after any failure and retries serial groups as a whole. — [Playwright parallelism](https://playwright.dev/docs/test-parallel)
  - Bazel `--flaky_test_attempts` multiplies results with shards and runs. — [EngFlow test report docs](https://docs.engflow.com/web_ui/invocation_details/test-report.html)
  - Knapsack offers "Retry-only-Failures" per node. — [Knapsack Pro overview](https://docs.knapsackpro.com/overview/)
- Parallel configurations without process isolation raise flaky-failure rates sharply: 20–24% failing tests for C1/C3, against 2.1% for forked JVMs with sequential methods. — [Cândido et al. ASE 2017 PDF](https://damorim.github.io/publications/candido-etal-ase17.pdf)

### Inferences
- The solver should treat a unit's runtime as a random variable that includes retries: E[T] = t·(1 + Σ fr^i), as in GASearch, with fr conditioned on placement (machine size, co-runners). That ties directly to the parent project's learned interference f(n). RAFT evidence suggests throttling and crowding raise fr, so crowding costs both time and reliability.
- Retry placement is a policy dimension:
  - In place is cheapest (no queue round trip) but can repeat environment-induced failures.
  - On another worker distinguishes environment from code (ci-queue).
  - Group retry is required where serial or co-location constraints exist (Playwright).
  - The solver should let adapters declare which placements are legal.
- Quarantine should be modelled as removing a unit from the gating set, where it still runs non-gating and reports (Buildkite mute, Meta "ineligible for change-based testing"). The scheduler can then put quarantined units on spare capacity or at the end, outside the makespan objective.
- A requeue budget proportional to suite size (ci-queue) plus worker circuit breakers prevents retry storms from blowing up makespan and cost. These are worth copying into the distributed coordinator.

### Gaps
- The often-repeated claim that Google reruns failing tests a fixed number of times (for example 10) was seen only in secondary summaries. No primary Google source confirmed a number.
- Meta's numeric PFS threshold for quarantine is not published.
- No primary source details Microsoft's distributed rerun policy. "Root Causing Flaky Tests in a Large-Scale Industrial Setting" (ISSTA 2019) exists, but its content was not retrieved. — [Microsoft Research page](https://www.microsoft.com/en-us/research/publication/root-causing-flaky-tests-in-a-large-scale-industrial-setting/)

## 5. Cost models for cloud CI: per-minute billing, queue wait, startup/setup overhead, and studies that quantify them (2020–2026)

### Takeaway
GitHub Actions bills each job's minutes rounded up to a whole minute. Hosted-runner prices fell 20–39% on 2026-01-01, for example Linux 2-core x64 to $0.006/min. A proposed $0.002/min self-hosted platform charge (announced for March 2026) was postponed, and no new date was found. Peer-reviewed data on GitHub Actions *queue wait* is missing. The available numbers are vendor measurements: median queue above 150 s in a CircleCI benchmark, and p99 runner initialization of 39 s in Depot's data. Peer-reviewed cost studies quantify spend ($504 per year for an average paid-tier repository) and show caching is underused. Several systems model per-worker overhead explicitly: CircleCI learns it, Buildkite assumes 60 s in its example, and Develocity has a 30 s wait timeout with local fallback.

### Cited Findings
- GitHub-hosted per-minute rates (current docs, Dec 2026):
  - Standard: Linux 1-core $0.002; Linux 2-core $0.006; Windows 2-core $0.010; macOS 3/4-core $0.062.
  - Larger Linux x64: 4-core $0.012, 8-core $0.022, 16-core $0.042, 32-core $0.082, 64-core $0.162.
  - Larger Linux arm64: 4-core $0.008, 8-core $0.014, 16-core $0.026, 32-core $0.050, 64-core $0.098.
  - GPU 4-core: $0.052.
  - "GitHub rounds the minutes and partial minutes each job uses up to the nearest whole minute."
  - — [GitHub Docs: Actions runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing)
- Hosted-runner price reductions of up to 39% took effect on 2026-01-01, announced 2025-12-16. Standard hosted usage in public repositories stays free. — [GitHub changelog 2026-01-01](https://github.blog/changelog/2026-01-01-reduced-pricing-for-github-hosted-runners-usage/); [GitHub changelog 2025-12-16](https://github.blog/changelog/2025-12-16-coming-soon-simpler-pricing-and-a-better-experience-for-github-actions/)
- A $0.002/min "Actions cloud platform charge" for self-hosted runners, announced for 2026-03-01, was postponed "to re-evaluate our approach". No new date was found. — [Techzine: GitHub delays paid self-hosting of runners](https://www.techzine.eu/news/devops/137396/github-bends-to-criticism-and-delays-paid-self-hosting-of-runners/); [Socket: GitHub Actions pricing whiplash](https://socket.dev/blog/github-actions-pricing-whiplash); [DevClass, Dec 2025](https://www.devclass.com/development/2025/12/17/github-to-charge-for-self-hosted-runners-from-march-2026/1734518)
- Matrix fan-out is capped at 256 jobs per workflow run. `max-parallel` bounds concurrency. — [GitHub Actions limits](https://docs.github.com/en/actions/reference/limits)
- Bouzenia & Pradel (ICSE 2024) studied 1.3M runs and 3.7M jobs. Testing and building take 91.2% of resources. CI costs an estimated $504 per year for an average paid-tier repository. Caching helps but only 32.9% of paid-tier repositories use it. Simple platform changes, such as disabling scheduled workflows on inactive repositories, would cut 1.1–31.6% of execution time in affected workflows. — [ICSE 2024 listing](https://conf.researchr.org/details/icse-2024/icse-2024-research-track/15/Resource-Usage-and-Optimization-Opportunities-in-Workflows-of-GitHub-Actions); [CISPA record](https://cispa.de/en/research/publications/104333-resource-usage-and-optimization-opportunities-in-workflows-of-github-actions); [artifact repo](https://github.com/sola-st/github-workflow-resource-optimization)
- Queue wait and startup (vendor or incident data, not peer reviewed):
  - In CircleCI's own benchmark, GitHub default runners had median queue times above 153 s, with some waits over 22 minutes. Larger runners had medians above 22 minutes. This is a competitor's benchmark. — [CircleCI blog, Feb 2025](https://circleci.com/blog/ci-cd-at-scale-circleci-vs-github-actions/)
  - Depot measured runner pre-pickup initialization averaging about 3.7 s, p99 39 s and max 121 s. Caching the API schema cut p99 to 9 s. — [Depot blog](https://depot.dev/blog/reducing-queue-time-with-cached-schemas)
  - In a GitHub incident, about 25% of larger-runner jobs started slowly, with a median wait near 2 minutes, due to throttled agent downloads. — [GitHub Status incident](https://www.githubstatus.com/incidents/bfkxf0w61z1n)
- Per-worker overhead in tools:
  - Buildkite's example uses 60 s of overhead per worker and sizes parallelism so workers finish in about 2 minutes. — [Buildkite blog](https://buildkite.com/resources/blog/beyond-basic-test-splitting-buildkite-s-approach-to-test-suite-parallelization/)
  - CircleCI dynamic splitting learns the real-versus-reported runtime gap and charges credits. — [CircleCI dynamic splitting](https://circleci.com/docs/guides/test/use-dynamic-test-splitting)
  - Develocity `waitTimeout` defaults to 30 s before local fallback. — [Develocity TD manual](https://docs.develocity.ai/test-distribution/)
  - Nx sizes workers from remaining task time after cache hits. — [Nx DTE](https://nx.dev/docs/features/ci-features/distribute-task-execution)
- JVM spawning overhead can cancel the gains of more CPUs: C1 (in-JVM) averaged a higher speedup than FC1 (forked). — [Cândido et al. ASE 2017 PDF](https://damorim.github.io/publications/candido-etal-ase17.pdf)
- Price-aware heterogeneous scheduling: GASearch reached 45% of the GitHub-baseline price when optimizing for price (§4). — [GASearch PDF](https://yhcrown.github.io/files/ICSME2024.pdf)
- At organization scale, Uber reported about 53% less CI resource use and 37% lower P95 wait from build-time-aware speculation (§1). — [arXiv 2501.03440](https://arxiv.org/abs/2501.03440)
- Batching can save up to 72% of machines at equal feedback time (§3). — [arXiv 2308.13129](https://arxiv.org/abs/2308.13129)
- Gallaba, Lamothe, McIntosh (ICSE 2022; ACM SIGSOFT Distinguished Paper nominee) analyzed CircleCI operational data from 2012–2020. Specific findings were not retrieved. — [Rebels lab page](https://rebels.cs.uwaterloo.ca/confpaper/2022/05/21/lessons-from-eight-years-of-operational-data-from-a-continuous-integration-service.html)

### Inferences
- Cost model per job: billed = price_per_min(size) × ceil((queue_irrelevant? 0) + setup + Σ work + teardown). Queue wait is not billed on hosted runners, but it adds to latency. Whole-minute rounding per job means many short shards waste up to about 1 minute each. For example, 20 jobs of 2.1 min bill 60 min, not 42. So the optimum job count is lower than a pure makespan model suggests. This supports the sibling experiment's runner size × job count search.
- Price scales roughly linearly with cores on GitHub (Linux x64 at $0.006 for 2 cores up to $0.162 for 64). A larger runner with more in-process workers costs about the same per core-minute as many small jobs, while paying setup and queue wait once. Under-utilized cores (for example because of interference, per the parent project's f(n)) are what make larger runners lose.
- Queue wait and startup are heavy-tailed: CircleCI reports waits over 22 minutes, Depot a p99 of 39 s. Monte-Carlo or quantile (p90/p95) objectives, as in the sibling experiment, fit better than means. A dynamic pull queue (§1) naturally absorbs start-time skew, which is CircleCI's stated reason for dynamic splitting.
- Per-unit selection (§3) and caching (Bouzenia & Pradel) are bigger cost levers than packing quality once packing is reasonable. The solver should therefore accept a selected subset and cache-hit information as inputs, as Nx does.

### Gaps
- No peer-reviewed empirical study of GitHub Actions queue-wait or runner-startup distributions (2020–2026) was found. The available data is vendor benchmarks and incident reports.
- No current authoritative date for the postponed self-hosted runner charge.
- Billing-granularity rules for CircleCI credits, Buildkite and Nx Cloud were not collected.
- Gallaba et al.'s ICSE 2022 quantitative findings (for example queue or wait trends on CircleCI) were not retrieved.
