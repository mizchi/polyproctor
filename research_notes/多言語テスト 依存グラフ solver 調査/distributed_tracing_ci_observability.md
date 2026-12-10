# Distributed tracing and CI/CD observability as a source of dependency graphs, critical paths and timing data for a language-agnostic test scheduler

Scope note: researched 2026-12-09. Claims below are tied to the URL that supports them. Where a claim comes from my prior knowledge and I did not re-check it in this session, it is marked "(not re-verified this session)". Statements of the form "X does not mention Y" mean the fetched page did not mention it. They do not prove the feature is absent.

## 1. Foundations: Dapper, X-Trace, Pivot Tracing, Canopy, Zipkin, Jaeger, OpenTelemetry (spans, links, propagation via env vars / TRACEPARENT)

### Takeaway
Two families of trace model exist. Span trees (Dapper, then Zipkin/Jaeger/OTel) are easy to consume but are trees: they record fan-in, queues and multiple-parent causality poorly. Event/edge graphs (X-Trace, Canopy's "modeled traces") are DAGs and can put timing and queuing data on the edges. OTel is the practical interchange format. In 2026 it officially supports crossing process boundaries through environment variables (`TRACEPARENT`-style carriers), which is exactly what a wrapper that spawns test runners needs.

### Cited Findings
- **Dapper** (Google Technical Report dapper-2010-1, 2010) is the origin of the span-tree model: a trace is a tree of spans with annotations, it uses sampling, and it propagates context through RPC libraries — [Google Research](https://research.google/pubs/dapper-a-large-scale-distributed-systems-tracing-infrastructure/) (not re-verified this session). Canopy's authors write that "Dapper models traces as trees of spans – segments of computation – which naturally describe executions in Google's RPC-based infrastructure and can be intuitively visualized as a call stack" — [Canopy, SOSP 2017 PDF](https://cs.brown.edu/~jcmace/papers/kaldor2017canopy.pdf).
- **Limits of span trees**, per Canopy: "Zipkin users struggled to instrument execution models not easily described as span trees, such as queues, asynchronous executions, and multiple-parent causality". Changing the trace model also meant revisiting all instrumentation — [Canopy PDF](https://cs.brown.edu/~jcmace/papers/kaldor2017canopy.pdf).
- **X-Trace** (Fonseca et al., NSDI 2007) propagates metadata in-band across layers and protocols and rebuilds a task graph from reports. Its graph is event-based, which allows a DAG rather than only a tree — [USENIX NSDI '07](https://www.usenix.org/conference/nsdi-07/x-trace-pervasive-network-tracing-framework) (not re-verified this session).
- **Pivot Tracing** (Mace, Roelke, Fonseca, SOSP 2015, best paper) adds dynamic instrumentation and a "happened-before join" operator. Tuples are carried in request baggage, so one component's metrics can be grouped by attributes from an earlier component (e.g. HDFS bytes by client app) — [ACM DL](https://dl.acm.org/doi/10.1145/2815400.2815415), [pivottracing.io](http://pivottracing.io/) (not re-verified this session). OTel "Baggage" is the standardized descendant of this idea.
- **Canopy** (Kaldor et al., Meta/Facebook, SOSP 2017):
  - Scale: it "generates and processes 1.3 billion traces per day spanning end-user devices, web servers, and backend services, and backs 129 performance datasets" — [Canopy PDF](https://cs.brown.edu/~jcmace/papers/kaldor2017canopy.pdf); [ACM DOI 10.1145/3132747.3132749](https://dl.acm.org/doi/10.1145/3132747.3132749).
  - Model: raw events are mapped into a common modeled trace of "execution units, blocks, points, and edges". Execution units are roughly threads, blocks are computation segments, points are instants, and edges are causality across processes and machines and between blocks — [Canopy PDF](https://cs.brown.edu/~jcmace/papers/kaldor2017canopy.pdf).
  - Edge annotations: "On edges, annotations let us convey more information about relationships beyond just causal ordering, e.g. timing and queuing information is useful to accurately understand critical path dependencies, a limitation of prior systems" — [Canopy PDF](https://cs.brown.edu/~jcmace/papers/kaldor2017canopy.pdf).
  - Trace building: the builder repairs incomplete elements, infers elements for services without data, and aligns timestamps across hosts using causal edges. Features such as critical-path latency breakdowns are then extracted per trace into datasets — [Canopy PDF](https://cs.brown.edu/~jcmace/papers/kaldor2017canopy.pdf).
- **Zipkin and Jaeger** are open-source span-tree tracers. Each has an offline job that aggregates parent/child service pairs into a dependency graph: [zipkin-dependencies](https://github.com/openzipkin/zipkin-dependencies) and [jaeger spark-dependencies](https://github.com/jaegertracing/spark-dependencies) (not re-verified this session).
- **OTel span links** relate a span to spans other than its parent. They are the standard way to express batch/fan-in causality, for example one span consuming many queued messages — [OTel concepts: traces](https://opentelemetry.io/docs/concepts/signals/traces/#span-links) (not re-verified this session).
- **W3C Trace Context** defines the `traceparent`/`tracestate` header format (`00-<trace-id>-<span-id>-<flags>`) — [W3C TR](https://www.w3.org/TR/trace-context/) (not re-verified this session). pytest-opentelemetry's `--trace-parent` takes exactly this format, e.g. `00-<trace-id>-<span-id>-01` — [pytest-opentelemetry](https://github.com/chrisguidry/pytest-opentelemetry).
- **OTel "Environment Variables as Context Propagation Carriers"**:
  - Purpose: "propagate context and baggage information across process boundaries when network protocols are not applicable" — [OTel spec: env carriers](https://opentelemetry.io/docs/specs/otel/context/env-carriers/).
  - Key names: the propagator chooses them, so W3C gives `TRACEPARENT`/`TRACESTATE` after normalization. Keys are uppercased and non-alphanumeric characters become `_`, matching `^[A-Z_][A-Z0-9_]*$` — [OTel spec: env carriers](https://opentelemetry.io/docs/specs/otel/context/env-carriers/).
  - Spawning children: copy the environment for each child, inject into the copy, extract at child startup, and never mutate the parent's own environment. "Child-process startup is the point where context is extracted" — [OTel spec: env carriers](https://opentelemetry.io/docs/specs/otel/context/env-carriers/).
  - Security: "not appropriate for sensitive information" — [OTel spec: env carriers](https://opentelemetry.io/docs/specs/otel/context/env-carriers/).
- **Stability of the env-carrier spec (sources conflict)**. The live spec page fetched on 2026-12-09 showed status "Stable" — [OTel spec: env carriers](https://opentelemetry.io/docs/specs/otel/context/env-carriers/). The July 2026 OTel news digest says specification v1.59.0 marked it "release candidate" — [Datadog OSS OTel news 2026-07](https://opensource.datadoghq.com/otel-news/2026/07/). Both can be true if it was promoted again after v1.59.0, but I did not confirm which release did that.
- **CI tools already use these carriers**:
  - Buildkite agent: serializes trace context into the job environment as `TRACEPARENT`, `TRACESTATE` (W3C) and `UBER_TRACE_ID` (Jaeger), so build scripts can continue the agent's trace. It exports with OTLP/gRPC when `--opentelemetry-tracing` is set — [Buildkite agent tracing docs](https://buildkite.com/docs/agent/self-hosted/monitoring-and-observability/tracing).
  - Vitest: reads `TRACEPARENT`/`TRACESTATE` from its parent process — [Vitest OTel guide](https://vitest.dev/guide/open-telemetry).

### Inferences
- A scheduler that spawns vitest/pytest/go test as child processes can make every runner's spans children of its own "unit" span. It only needs to inject `TRACEPARENT` into each child's copied environment, which is the pattern the OTel spec recommends. Vitest honors the variable directly. pytest-opentelemetry needs `--trace-parent "$TRACEPARENT"` passed by the adapter.
- A span tree alone is too weak for the solver's model. The scheduler's own records should carry DAG edges, either as OTel links or as a Canopy-like separate edge list with timing and queue annotations, so that fan-in ("suite B waited for service S and for suite A's fixture") can be represented.

### Gaps
- I did not confirm which OTel spec release first marked the env-carrier page "Stable", or whether each language SDK (JS, Python, Go) ships a ready-made env-carrier getter/setter in Dec 2026.
- The X-Trace, Dapper, Pivot Tracing, zipkin-dependencies and spark-dependencies details come from prior knowledge. I did not re-fetch those pages.

## 2. Causal and critical-path analysis from traces and logs (Mystery Machine, CRISP, Bazel, Chrome/Perfetto flows, wPerf, COZ)

### Takeaway
Mature, reusable algorithms exist at every level.
- Log-based: the Mystery Machine infers causal models (happens-before, mutual exclusion, pipeline) and computes critical path and slack.
- Span-based: CRISP computes critical paths from Jaeger traces and aggregates them by percentile; Grafana ships the same algorithm in its trace view.
- Build-graph: Bazel writes a "Critical Path" row into a Chrome-trace profile.
- OS-level: Perfetto computes critical paths over the thread wakeup graph, and wPerf finds the bottleneck "knots" in a wait-for graph.
- What-if: COZ's virtual speedup and Daydream's graph-transformation simulation estimate the payoff of a speedup before anyone does the work.

### Cited Findings
- **The Mystery Machine** (Chow, Meisner, Flinn, Peek, Wenisch; OSDI 2014):
  - It builds a causal model of request execution only from existing component logs. It generates many hypotheses and refutes those the data contradicts, validated on "over 1.3 million requests to Facebook servers" — [USENIX OSDI '14](https://www.usenix.org/conference/osdi14/technical-sessions/presentation/chow); [paper PDF](https://files.usenix.org/s3fs-public/cdn/osdi14-paper-chow.pdf).
  - A "segment" is the interval between two consecutive logged events of the same task. The relations it learns are defined over segments:
    - Happens-before: "A → B if the start event timestamp for B is greater than or equal to the end event timestamp for A in all requests".
    - Mutual exclusion: "A and B are mutually exclusive if their time intervals never overlap".
    - Pipeline: order-preserving data dependency between two tasks.

    Source: [paper PDF](https://files.usenix.org/s3fs-public/cdn/osdi14-paper-chow.pdf).
  - "Mutual exclusion is a static property; e.g., two components A and B that share a lock are mutually exclusive. Dynamically, for a particular request, this relationship becomes a happens-before relationship" — [paper PDF](https://files.usenix.org/s3fs-public/cdn/osdi14-paper-chow.pdf).
  - Analyses: it computes the critical path per trace as the longest path of the dependency graph and aggregates which segments fall on it. Slack is "the amount by which the duration of a segment may increase without increasing the end-to-end latency" — [paper PDF](https://files.usenix.org/s3fs-public/cdn/osdi14-paper-chow.pdf).
  - Closing the loop: slack is predictable from history. The paper proposes "using predicted slack as a scheduling deadline ... in a manner similar to the earliest deadline first real-time scheduling algorithm", giving low priority to connections with considerable slack. It notes "more than 60% of all connections exhibit more than 500 ms of slack" — [paper PDF](https://files.usenix.org/s3fs-public/cdn/osdi14-paper-chow.pdf).
- **CRISP** (Zhang, Ramanathan, Raj, Parwal, Sherwood, Chabbi; Uber and UCSB; USENIX ATC 2022, pp. 655–672):
  - It runs critical-path analysis over large numbers of Jaeger RPC traces, applied to "~40K endpoints" while processing "~200GB" of traces — [USENIX ATC '22](https://www.usenix.org/conference/atc22/presentation/zhang-zhizhou); [PDF](https://sites.cs.ucsb.edu/~sherwood/pubs/ATC-22-CRISP.pdf).
  - Model limitation: "parent spans (a.k.a., caller) do not contain dependence information", so the "dependency relationship needs to be inferred via clock information recorded in the callee span". That inference must handle clock skew to find the "last 'sync' child" — [CRISP PDF](https://sites.cs.ucsb.edu/~sherwood/pubs/ATC-22-CRISP.pdf).
  - Aggregation: critical paths are combined across traces per percentile (P50/P95/P99) and shown as flame graphs, differential flame graphs and heat maps of inclusive/exclusive time on the critical path. The authors warn that "once the exposed latency on the critical path is eliminated, a new critical path may emerge", so optimization must be iterative — [CRISP PDF](https://sites.cs.ucsb.edu/~sherwood/pubs/ATC-22-CRISP.pdf).
  - Artifacts: code on GitHub (uber-research) and on Zenodo — [Zenodo record](https://zenodo.org/records/13956078); [Uber blog](https://www.uber.com/blog/crisp-critical-path-analysis-for-microservice-architectures/).
- **Grafana trace view** highlights the critical path as a darker segment of the span duration bar, following the CRISP algorithm, and offers a "Show critical path only" filter — [Grafana trace integration docs](https://grafana.com/docs/grafana/latest/explore/trace-integration/). I found no evidence that upstream Jaeger UI ships its own critical-path view (search only).
- **Bazel JSON trace profile**:
  - Bazel writes a Chrome-trace-format profile (`traceEvents`, `otherData`, microsecond timestamps), by default `command-$INVOCATION_ID.profile.gz` in the output base.
  - The profile contains a special "Critical Path" row with one block per action on the critical path.
  - `bazel analyze-profile` prints per-phase statistics and a critical-path analysis.

  Source: [Bazel JSON trace profile docs](https://bazel.build/advanced/performance/json-trace-profile).
- **Chrome trace / Perfetto flows**:
  - Perfetto "Flows can be used to link two (or more) events (slices or instants), to mark them as related", using a shared id (`perfetto::Flow::ProcessScoped(id)` / `TerminatingFlow`). The link is drawn as an arrow in the UI — [Perfetto track events](https://perfetto.dev/docs/instrumentation/track-events).
  - Events that start and end on different threads use an explicit `perfetto::Track(id)`. Counters become counter tracks with units — [Perfetto track events](https://perfetto.dev/docs/instrumentation/track-events).
  - The legacy JSON Trace Event Format expresses flows with `ph: "s"/"t"/"f"` (and binding point `bp`), async spans with `b`/`e`, and counters with `C` — [Trace Event Format (Google doc)](https://docs.google.com/document/d/1CvAClvFfyA5R-PhYUmn5OOQtYMH4h6I0nSsKchNAySU/) (not re-verified this session).
- **Perfetto OS-level critical path**: the trace-processor stdlib has `_thread_executing_span_critical_path(utid, ts, dur)`, which runs a bounded traversal of the wakeup graph built from `thread_state.waker_id`. A generic `graphs/critical_path.sql` macro (`_critical_path` over a graph and its roots) and a UI CriticalPath plugin also exist — [Perfetto commit 993282030a](https://flutter.googlesource.com/third_party/perfetto/+/993282030a3b872f281e5077e976372441df4442%5E%21); [commit 8ba183864f](https://flutter.googlesource.com/third_party/perfetto/+/8ba183864fee27353bee22f8f0f14e91eee3a1c4%5E%21); [CriticalPath plugin source](https://flutter.googlesource.com/third_party/perfetto/+/HEAD/ui/src/plugins/dev.perfetto.CriticalPath/index.ts). These are internal (`_`-prefixed) modules, and I found no official user docs.
- **wPerf** (Zhou, Gan, Ma, Wang; Ohio State; OSDI 2018):
  - Goal: find the waiting events that limit throughput. It measures each event's local impact with "cascaded re-distribution" and its global impact with a wait-for graph — [USENIX OSDI '18](https://www.usenix.org/conference/osdi18/presentation/zhou).
  - Definitions: in the wait-for graph "each vertex is a thread and a directed edge from thread A to B means A directly waits for B", and "an I/O device is modeled as a pseudo thread". A knot is "a nonempty set K of vertices such that the reachable set of each vertex in K is exactly set K" — [wPerf PDF](https://www.usenix.org/system/files/osdi18-zhou.pdf).
  - Main theorem: "if the wait-for graph contains any knots, to improve the application's throughput, we must optimize at least one waiting event in each knot". Large knots are refined by trimming low-weight edges until they split — [wPerf PDF](https://www.usenix.org/system/files/osdi18-zhou.pdf).
  - Results: up to 4.83x throughput improvement in the applications studied, about 5.1% recording overhead — [USENIX OSDI '18](https://www.usenix.org/conference/osdi18/presentation/zhou).
- **COZ** (Curtsinger and Berger, SOSP 2015, best paper):
  - It is a causal profiler that predicts the effect of optimizing a line through performance experiments — [GitHub plasma-umass/coz](https://github.com/plasma-umass/coz).
  - Progress points: `COZ_PROGRESS` for throughput, `COZ_BEGIN`/`COZ_END` for latency. It uses Little's Law so it does not track individual transactions. It supports C/C++/Rust, with wrappers for Java/Go/Swift — [GitHub plasma-umass/coz](https://github.com/plasma-umass/coz).
  - "Virtual speedup" speeds a line up virtually by pausing or slowing every other concurrently running thread while that line runs — [ACM DL](https://dl.acm.org/doi/10.1145/2815400.2815409) (mechanism from prior knowledge; not re-verified this session).
- **Daydream** (Zhu, Phanishayee, Pekhimenko; USENIX ATC 2020, pp. 337–352) builds a fine-grained dependency graph from low-level CUPTI traces. It estimates an optimization's payoff by changing the graph and simulating execution, with about 8% average estimation error (15% maximum) in its evaluation — [USENIX ATC '20](https://usenix.org/conference/atc20/presentation/zhu-hongyu); [arXiv 2006.03318](https://arxiv.org/abs/2006.03318).
- **Parallelism-centric what-if analysis** (Yoga and Nagarakatte, PLDI 2019) is "what-if and differential analyses" for task-parallel programs. CRISP cites it as related work (ref [62]) — [CRISP PDF](https://sites.cs.ucsb.edu/~sherwood/pubs/ATC-22-CRISP.pdf).

### Inferences
- **Map onto the scheduler.** The scheduler's executed plan is a DAG of units with dependency edges and resource holds. The longest path and per-node slack (as in the Mystery Machine) come directly from start/end times plus known edges. Unlike CRISP, the scheduler records its own dependencies, so it does not have to infer them from clocks.
- **Mutual exclusion vs happens-before.** The Mystery Machine's distinction matches the scheduler's resource constraints: "suite A and suite B both need the single browser driver" is a static mutual exclusion, which becomes a happens-before edge only after a plan picks an order. The solver should therefore store exclusion/capacity constraints separately from precedence edges and turn them into edges per plan.
- **"Virtual speedup" for a test DAG.** COZ needs pausing tricks only because real programs cannot be edited cheaply. The scheduler already has a simulator, so it can answer "what if unit X were 30% faster" Daydream-style: shrink X's duration in the graph and replay. Like CRISP, it should expect the critical path to move. The answer is the makespan sensitivity per unit.
- **Measuring contention without CPU data.** wPerf's model is a promising fit for interference that run-queue data cannot explain. Treat a shared service (browser, DB, dev server) as a pseudo-thread. Record wait-for edges when a test is blocked on it, for example time inside CDP/WebDriver calls or HTTP calls to the service. A "knot" around a service then marks it as a bottleneck that must get more capacity or be serialized.

### Gaps
- I could not confirm the exact Perfetto stdlib module names and whether they are stable today (only commit history was found). The COZ virtual-speedup mechanism and its reported numbers were not re-read from the paper this session.
- Bazel's Build Event Protocol (BEP) and BuildBuddy's "Timing" tab: my searches returned nothing on whether BEP carries critical-path data directly or whether BuildBuddy only renders the uploaded JSON profile.
- Canopy's own critical-path algorithm (how it handles edges with queuing annotations) was not extracted in detail.

## 3. Discovering dependencies from traces (service graphs, contention from overlapping spans, mining execution traces)

### Takeaway
Production service maps (OTel servicegraph connector / Tempo, Jaeger/Zipkin dependency jobs, Datadog service map) all find test→service edges by pairing client/server or producer/consumer spans within one trace. They add "virtual nodes" for uninstrumented peers such as databases. They do not find test→test edges through shared state; that requires either inference over many runs (Mystery Machine-style refutation) or direct tracking of state access. Datadog already links test spans to the backend traces they cause, which is the test→service relation the scheduler wants.

### Cited Findings
- **OTel Collector servicegraph connector** (the README says it is based on Grafana Tempo's service graph processor):
  - Pairing: it matches `client`→`server` and `producer`→`consumer` span pairs in the same trace. A `client` span with a database name attribute counts as a database request. Unpaired spans wait in an in-memory store (`store.ttl` default 2s, `max_items` 1000).
  - Virtual nodes: for uninstrumented peers it creates them from `virtual_node_peer_attributes`, by default in order `peer.service.name`, `peer.service`, `db.name`, `db.namespace`, `db.system`, `db.system.name`.
  - Metrics: `traces_service_graph_request_total`, `..._failed_total`, client- and server-side latency histograms, and unpaired/dropped counters.
  - Status: alpha and stateful. All spans of a trace must reach the same collector instance.

  Source: [servicegraphconnector README](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/connector/servicegraphconnector/README.md).
- **Datadog Test Optimization**: tests that call services instrumented with Datadog "show the full distributed trace in their test details". Tests are modeled as session → module → suite → test — [Datadog Test Optimization docs](https://docs.datadoghq.com/tests/).
- **Playwright → backend propagation**: Endform's `playwright-opentelemetry` creates a root span per test attempt, with steps and actions as child spans. A fixture injects W3C `traceparent` into browser requests, so instrumented backends nest their spans under the test. Adoption is low (~69 weekly downloads). Alternatives include `@aergonaut/playwright-opentelemetry-reporter`, `autotel-playwright` and `@playwright-labs/reporter-otel` — [Endform blog](https://endform.dev/blog/introducing-playwright-opentelemetry); [socket.dev](https://socket.dev/npm/package/playwright-opentelemetry); [autotel docs](https://jagreehal.github.io/autotel/testing/playwright/).
- **Mystery Machine as a dependency miner**: it learns happens-before, mutual-exclusion and pipeline relations between segments by refuting hypotheses over many traces. Mutual exclusion ("time intervals never overlap") is how a shared lock or resource shows up in timing data alone — [paper PDF](https://files.usenix.org/s3fs-public/cdn/osdi14-paper-chow.pdf).
- **Canopy** infers model elements for services without data and annotates edges with timing and queuing, so partial instrumentation still yields usable dependency structure — [Canopy PDF](https://cs.brown.edu/~jcmace/papers/kaldor2017canopy.pdf).
- **Kiali** builds its topology from Istio service-mesh telemetry metrics rather than from traces — [Kiali topology docs](https://kiali.io/docs/features/topology/) (not re-verified this session).
- **Datadog service map** is derived from APM traces — [Datadog service map](https://docs.datadoghq.com/tracing/services/services_map/) (not re-verified this session).

### Inferences
- **Test→service discovery is cheap with OTel.** Put `TRACEPARENT` into the test process, use a Playwright fixture that injects `traceparent` into browser requests, and run an OTel-instrumented dev service. A servicegraph-style pass then yields edges such as `suite:e2e-checkout → service:api → db:postgres`, plus virtual nodes for uninstrumented peers. These are exactly the "shares a service" edges the scheduler needs for its interference model.
- **Driver-level services need wrapping.** A browser driven over CDP/WebDriver is usually not instrumented, so it will not show up this way. The adapter should wrap driver connections in client spans (`peer.service=chromium-<instance>`) to get virtual nodes.
- **Test→test edges through shared state** (DB rows, files, ports, caches) are invisible to span pairing. Two ways to recover them:
  1. Mystery Machine-style inference: across many randomized co-schedules, look for pairs that slow down or fail only when they overlap or follow each other in a particular order.
  2. Instrument state access as spans with resource attributes (e.g. `db.namespace`, file path or port), then intersect the resource sets of tests that ran concurrently.

  The scheduler currently controls co-scheduling, so it must add randomized exploration, or it will only ever see the overlaps its own plans produce.

### Gaps
- I did not verify the classic network/service dependency-mining papers (Sherlock, SIGCOMM 2007; Orion, OSDI 2008) or test-dependency detectors (DTDetector ISSTA 2014, ElectricTest FSE 2015, PRADET ISSTA 2018, iDFlakies ICST 2019). These are leads for test→test shared-state dependency discovery, and another research track may cover them.
- I found no published system that infers resource contention purely from overlapping OTel spans at service-map level. Vendor maps show call edges and latency, not "slowed because of co-tenant X".

## 4. CI/CD observability: OTel CI/CD semantic conventions (status as of Dec 2026), CI integrations, test-runner integrations

### Takeaway
As of semconv v1.43.0 (mid-2026), the OTel CI/CD conventions (`cicd.*` spans, metrics, attributes, entities) and VCS conventions are **Release Candidate**. The `test.*` attributes are still **Development** and minimal: only `test.suite.name`, `test.suite.run.status`, `test.case.name` and `test.case.result.status`.

The integration landscape:
- GitHub Actions: collector `githubreceiver`, alpha, webhook-driven, deterministic trace and span IDs, plus a queue span.
- Jenkins: OpenTelemetry plugin, which exports OTel config as env vars to child tools.
- Buildkite: native OTLP, injects `TRACEPARENT`.
- GitLab: native support in progress or experimental.
- Honeycomb: `buildevents`, which uses Honeycomb's own API.
- Datadog: Test Optimization, a proprietary model.
- Test runners: Vitest has experimental built-in OTel; pytest has plugins; Playwright has only community reporters.

### Cited Findings
- **Semconv promotion**: semantic conventions v1.43.0 promoted "CI/CD span, metric, log, attribute, and entity conventions ... to release candidate", along with VCS and process conventions. This is reported in the July 2026 OTel news digest — [Datadog OSS OTel news 2026-07](https://opensource.datadoghq.com/otel-news/2026/07/); release notes at [semantic-conventions releases](https://github.com/open-telemetry/semantic-conventions/releases).
- **Conflict**: a cached copy of the CI/CD overview page still read "Development". The current live pages show RC — [OTel CI/CD semconv](https://opentelemetry.io/docs/specs/semconv/cicd/).
- **CI/CD spans** (page status Release Candidate) — [OTel CI/CD spans](https://opentelemetry.io/docs/specs/semconv/cicd/cicd-spans/):
  - Pipeline run span: kind `SERVER`, named `{action} {pipeline}`. Attributes: `cicd.pipeline.result` (required), `cicd.pipeline.action.name` (opt-in: `BUILD`, `RUN`, `SYNC`), and `error.type` when the run fails.
  - Pipeline task run span: kind `INTERNAL`. Required attributes are `cicd.pipeline.task.name`, `cicd.pipeline.task.run.id`, `cicd.pipeline.task.run.result` and `cicd.pipeline.task.run.url.full`.
  - The page does not state the parent/child relation between task-run and pipeline-run spans.
- **`cicd.*` registry**: all 16 attributes are RC — [OTel registry: cicd](https://opentelemetry.io/docs/specs/semconv/registry/attributes/cicd/). They are:
  - `cicd.pipeline.action.name`, `cicd.pipeline.name`, `cicd.pipeline.result`
  - `cicd.pipeline.run.id`, `cicd.pipeline.run.state`, `cicd.pipeline.run.url.full`
  - `cicd.pipeline.task.name`, `cicd.pipeline.task.run.id`, `cicd.pipeline.task.run.result`, `cicd.pipeline.task.run.url.full`, `cicd.pipeline.task.type`
  - `cicd.system.component`
  - `cicd.worker.id`, `cicd.worker.name`, `cicd.worker.state`, `cicd.worker.url.full`
- **Enum values**: from prior knowledge of semconv ≥1.29, not re-verified on the live page today:
  - `cicd.pipeline.run.state`: `pending` / `executing` / `finalizing`
  - `cicd.worker.state`: `available` / `busy` / `offline`
  - `cicd.pipeline.task.type`: `build` / `test` / `deploy`

  Source: [OTel CI/CD metrics](https://opentelemetry.io/docs/specs/semconv/cicd/cicd-metrics/). The metrics page as a whole is "Mixed" stability, per search snippet — [search result: CI/CD metrics page](https://opentelemetry.io/docs/specs/semconv/cicd/cicd-metrics/index.md).
- **`test.*` attributes** (all Development, all strings) — [OTel registry: test](https://opentelemetry.io/docs/specs/semconv/registry/attributes/test/):
  - `test.case.name`, a fully qualified name, e.g. `org.example.TestCase1.test1`
  - `test.case.result.status`: `pass`/`fail`
  - `test.suite.name`
  - `test.suite.run.status`: `success`/`failure`/`skipped`/`aborted`/`timed_out`/`in_progress`
- **Background**: the OTel CI/CD SIG was announced in 2024–2025 — [OTel blog 2025](https://opentelemetry.io/blog/2025/otel-cicd-sig/); [CNCF blog 2024-11-04](https://www.cncf.io/blog/2024/11/04/opentelemetry-is-expanding-into-ci-cd-observability/).
- **GitHub Actions: `githubreceiver`** (collector-contrib, traces and metrics alpha) — [githubreceiver README](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/githubreceiver/README.md):
  - Input: `workflow_run` and `workflow_job` webhooks from a GitHub App, served at `/events`.
  - Deterministic IDs: the trace ID is the first 32 hex characters of SHA-256 over `run_id` + `run_attempt`. The root span hashes the same pair. The job span hashes `check_run_id`. The step span hashes `check_run_id` + step `name:`. A separate **queue span** hashes `check_run_id`.
  - The README states the purpose: "Each Trace and Span ID is deterministic" so tools inside a running step can emit correlated telemetry.
  - Limitations: step names must be unique within a job. Raw event payloads are 5–50 KB.
- **Jenkins OpenTelemetry plugin** — [Jenkins plugin page](https://plugins.jenkins.io/opentelemetry/):
  - It shows jobs and pipelines as distributed traces.
  - An option to "Export OpenTelemetry configuration as environment variables" gives turnkey integration with the OTel Maven extension, the Ansible plugin, pytest-otel (each test as a span) and otel-cli (which wraps a shell command as a trace).
  - Agent instrumentation and remoting instrumentation are optional, and remoting is "not feature complete".
- **Buildkite agent**: native OTLP/gRPC tracing; injects `TRACEPARENT`/`TRACESTATE`/`UBER_TRACE_ID` into job environments; since v3.135.0 can export job logs as OTel log records correlated with the job's trace — [Buildkite tracing docs](https://buildkite.com/docs/agent/self-hosted/monitoring-and-observability/tracing); [Buildkite changelog 386](https://buildkite.com/resources/changelog/386-send-job-logs-to-your-opentelemetry-collector/).
- **GitLab**:
  - A tracking issue said the Verify stage would not deliver OTel CI tracing in calendar 2025 — [gitlab#338943](https://gitlab.com/gitlab-org/gitlab/-/issues/338943).
  - Work since then: a Runner MR adding OTel tracing for CI job execution — [gitlab-runner MR 6518](https://gitlab.com/gitlab-org/gitlab-runner/-/merge_requests/6518); a "CI Job Telemetry" epic with job-payload trace context and a feature flag `ci_job_telemetry` — [epic 20945](https://gitlab.com/groups/gitlab-org/-/epics/20945), [work item 590939](https://gitlab.com/gitlab-org/gitlab/-/work_items/590939); docs for CI/CD pipeline telemetry in GitLab Observability — [GitLab docs](https://docs.gitlab.com/operations/observability/ci_cd/).
  - Status: still experimental or in progress; GA was not confirmed.
- **Honeycomb `buildevents`** — [honeycombio/buildevents](https://github.com/honeycombio/buildevents):
  - The CI build ID is the trace ID. `build` is the root span, `step` a group of commands, and `cmd` wraps one command and keeps its exit code.
  - The step span ID (e.g. a checksum of the step name) and start time pass between processes through env vars or files. Wrapped commands get `HONEYCOMB_TRACE` so instrumented children can attach spans.
  - It sends to the Honeycomb API, not OTLP, and auto-detects Travis, CircleCI, GitLab, Buildkite, Jenkins-X, GCB and Bitbucket.
- **Datadog Test Optimization** — [Datadog Test Optimization](https://docs.datadoghq.com/tests/):
  - Features: Test Impact Analysis, which "intelligently skips tests based on code coverage and git metadata"; Early Flake Detection; Auto Test Retries; microsecond-resolution test start and duration; linking to APM distributed traces.
  - Coverage: .NET, JVM, JavaScript, Python, Ruby, Swift and Go, plus JUnit XML upload and Bazel rules.
  - The page did not mention OpenTelemetry.
- **Vitest** (built-in, experimental) — [Vitest OTel guide](https://vitest.dev/guide/open-telemetry):
  - Configuration: `experimental.openTelemetry.{enabled, sdkPath, browserSdkPath}`. Vitest calls `sdk.shutdown()` after the run.
  - Spans include `vitest.worker.start` (containing `vitest.runtime.traces`) and `vitest.test.runner.test.callback`, under which user spans appear.
  - Propagation: it reads `TRACEPARENT`/`TRACESTATE` from the parent process, and browser mode propagates context from Node to the browser.
  - Caveat: OTel initialization adds startup time to every test unless isolation is off.
- **pytest-opentelemetry** — [chrisguidry/pytest-opentelemetry](https://github.com/chrisguidry/pytest-opentelemetry):
  - Span structure: a `test run` root with a `collection` span, a span per test with `::setup`/`::call`/`::teardown` children, and `<fixture> setup`/`teardown` spans for shared fixtures. Attributes include `pytest.nodeid` and `pytest.param.<name>`.
  - Options: `--trace-parent <traceparent>` and `--trace-per-test`. pytest-xdist workers join one trace automatically. `--export-traces` exports OTLP gRPC to `localhost:4317` by default.
  - The README did not mention reading the `TRACEPARENT` environment variable.
- **Go**: `go test -json` (`cmd/test2json`) emits per-test JSON events with actions including `start`, `run`, `pause`, `cont`, `pass`, `fail`, `skip`, `output` and timestamps. `pause`/`cont` mark `t.Parallel()` tests waiting for and resuming a parallel slot — [cmd/test2json](https://pkg.go.dev/cmd/test2json) (not re-verified this session). I found no built-in OTel tracing in `go test`.
- **Playwright**: the trace viewer records actions, DOM snapshots, network and console into a `trace.zip` for debugging — [Playwright trace viewer](https://playwright.dev/docs/trace-viewer) (not re-verified this session). The reporter API's `TestResult` exposes `startTime`, `duration`, `workerIndex`, `parallelIndex` and `steps` — [Playwright TestResult](https://playwright.dev/docs/api/class-testresult) (not re-verified this session). OTel export exists only through community reporters (see section 3).

### Inferences
- **Recommended attribute set for the scheduler's spans**:
  - Standard: `cicd.pipeline.run.id` / `cicd.pipeline.task.run.id` (GHA job), `cicd.worker.id` (runner), `test.suite.name`, `test.case.name`, `test.case.result.status`.
  - Scheduler-specific: a private namespace such as `sched.unit.id`, `sched.resource.*` and `sched.predicted_duration`.

  The `cicd.*` names are near-stable (RC), but `test.*` may still change, so pin to a semconv version.
- **GitHub Actions trace stitching.** The deterministic IDs in `githubreceiver` let the sibling GHA experiment compute the job span ID from `check_run_id` inside the job. Building `TRACEPARENT=00-<sha256(run_id+attempt…)[:32]>-<job span id>-01` before launching the orchestrator would make its per-unit spans children of the receiver's job span, with no coordination service. The exact suffix and hash inputs must be copied from the receiver source.
- **Queue time is free data.** The receiver's queue span gives runner queue-wait distributions, which feed the pending task "GHA optimizer: queue-wait and setup distributions".

### Gaps
- I did not confirm the exact semconv release date of v1.43.0, or whether any CI/CD attribute reached Stable by December 2026.
- I did not confirm whether `test.*` conventions gained span definitions (e.g. a "test case span"); the registry shows only attributes.
- I did not confirm Datadog's JS framework coverage (Vitest/Playwright/Jest) or whether Datadog ingests OTLP test spans.
- I did not verify otel-cli's specifics (`exec`, `span background`, carrier files) beyond the Jenkins page's mention — [equinix-labs/otel-cli](https://github.com/equinix-labs/otel-cli).
- I did not verify GitHub Actions marketplace actions that export finished workflow runs as OTel traces (e.g. otel-export-trace-action / otel-cicd-action), Elastic's `junit2otlp`, or Grafana-specific CI dashboards.
- I did not verify the Vitest version that introduced OTel support (likely Vitest 4.x).

## 5. How tracing systems represent waiting vs running (off-CPU), contention, and fan-out/fan-in, and what that implies for the scheduler's data model

### Takeaway
Mainstream span models do not separate "waiting" from "running": a span's duration includes both. Systems that need the distinction add structure:
- Canopy annotates edges with queuing and timing.
- wPerf builds explicit wait-for edges, with devices as pseudo-threads.
- Perfetto uses thread states plus waker IDs to build a wakeup graph.
- Go's test2json emits `pause`/`cont` for tests waiting on a parallel slot.
- The GitHub receiver emits a separate queue span.
- OTel CI/CD has a run-state attribute (pending/executing).

Fan-in needs links or explicit edges, because a span has only one parent.

### Cited Findings
- **Span trees and fan-in**: span trees model fan-in and queues poorly; Zipkin users "struggled" with "queues, asynchronous executions, and multiple-parent causality" — [Canopy PDF](https://cs.brown.edu/~jcmace/papers/kaldor2017canopy.pdf).
- **Canopy** puts "timing and queuing information" on edges to understand critical-path dependencies accurately — [Canopy PDF](https://cs.brown.edu/~jcmace/papers/kaldor2017canopy.pdf).
- **CRISP**: Jaeger parent spans carry no "spawn/sync" dependence information, so CRISP must reconstruct fork/join from callee timestamps and correct for clock skew — [CRISP PDF](https://sites.cs.ucsb.edu/~sherwood/pubs/ATC-22-CRISP.pdf).
- **wPerf** models every thread as either executing or blocked waiting for another thread; "an I/O device is modeled as a pseudo thread" — [wPerf PDF](https://www.usenix.org/system/files/osdi18-zhou.pdf).
- **Perfetto** builds its OS-level critical path from `thread_state` intervals (running, runnable, sleeping) linked by `waker_id` into a wakeup graph — [Perfetto commit 8ba183864f](https://flutter.googlesource.com/third_party/perfetto/+/8ba183864fee27353bee22f8f0f14e91eee3a1c4%5E%21).
- **Perfetto flows** link two or more related slices or instants across tracks. Counter tracks carry units — [Perfetto track events](https://perfetto.dev/docs/instrumentation/track-events).
- **GitHub receiver** emits a distinct queue span per job besides the job span and step spans — [githubreceiver README](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/githubreceiver/README.md).
- **OTel CI/CD**: `cicd.pipeline.run.state` and `cicd.worker.state` are RC attributes for run and worker state. Values such as `pending`/`executing` and `available`/`busy` are from prior knowledge and were not re-verified — [OTel registry: cicd](https://opentelemetry.io/docs/specs/semconv/registry/attributes/cicd/).
- **Go test**: `pause`/`cont` actions mark waiting on `t.Parallel()` slots — [cmd/test2json](https://pkg.go.dev/cmd/test2json) (not re-verified this session).
- **Vitest**: worker start-up is its own span (`vitest.worker.start`), which separates fixed setup cost from test-callback time — [Vitest OTel guide](https://vitest.dev/guide/open-telemetry).
- **pytest-opentelemetry** splits each test into setup/call/teardown spans and gives shared fixtures their own spans — [pytest-opentelemetry](https://github.com/chrisguidry/pytest-opentelemetry).
- **Mystery Machine**: mutual exclusion (never overlapping) is a static property that becomes a dynamic happens-before per request — [paper PDF](https://files.usenix.org/s3fs-public/cdn/osdi14-paper-chow.pdf).

### Inferences
Suggested scheduler data model, combining the sources above:
1. **Unit spans with typed phases.** Each scheduled unit gets child intervals `queued` (ready but not started; slack or resource wait), `setup` (worker or browser start, fixtures), `run`, `teardown`. This follows the GHA queue span, Vitest's worker-start span and pytest's setup/call/teardown.
2. **Resource holds as first-class intervals.** Model each shared service, such as a browser instance, DB or port, as a pseudo-thread track (wPerf style, a Perfetto "track" per resource). Each unit emits a `hold(resource)` interval, plus `wait(resource)` intervals whenever it is blocked in a call to that resource. These are wait-for edges unit→resource, and contention appears as several units waiting on the same pseudo-thread.
3. **Edges carry type and timing.** Use OTel span links (or Chrome flow events) for "waited-on" relations with attributes `edge.type ∈ {data, order, exclusion, capacity}` and `edge.wait_ns`. This is Canopy's annotated edge. The parent relation stays "who spawned whom" (orchestrator → adapter → runner).
4. **Static constraints vs per-plan edges.** Keep static exclusion and capacity constraints (Mystery Machine "mutual exclusion") separate from plan-specific precedence edges. Critical path and slack are computed on the plan-specific DAG, and what-if analysis runs on the constraint model.
5. **One format, two views.** Emit OTLP as the canonical, language-agnostic store, which merges with GHA receiver and runner spans. Derive Chrome trace / Perfetto JSON from it for viewing: flows for edges, counter tracks for resource occupancy, and a "Critical Path" track like Bazel's.

### Gaps
- I found no OTel semantic convention for "waiting on resource X" (e.g. a lock-wait or queue-wait span type). The messaging conventions and the CI/CD run-state attribute are the closest. I did not verify whether OTel's profiling signal (Profiles data model added in spec v1.59.0 per [OTel news 2026-07](https://opensource.datadoghq.com/otel-news/2026/07/)) or the eBPF profiler supports off-CPU profiles linked to spans.
- Chrome JSON flow-event details (`bind_id`, `flow_in`/`flow_out` "flow v2") were not re-verified against Perfetto's JSON importer docs.

## 6. Work that closes the loop: traces driving scheduling, capacity or what-if decisions

### Takeaway
Several systems feed trace-derived models back into decisions:
- The Mystery Machine turns slack into an EDF-like scheduling priority.
- Daydream turns a trace-derived dependency graph into a simulator that predicts an optimization's payoff with about 8% average error.
- COZ runs what-if experiments online through virtual speedup.
- CRISP feeds critical paths into anomaly detection and optimization targeting, and warns that the critical path moves after each fix.
- Bazel and Grafana surface critical paths in their tools.

I found no OTel-standard or vendor CI product that automatically reschedules tests from critical-path analysis. Datadog's Test Impact Analysis decides which tests to skip from coverage data, not from timing.

### Cited Findings
- **Mystery Machine**: slack can be predicted from history. Predicted slack can serve as a scheduling deadline, EDF-style, to prioritize low-slack connections. The authors note sampling a user "once every few weeks would therefore be sufficient" — [paper PDF](https://files.usenix.org/s3fs-public/cdn/osdi14-paper-chow.pdf). The abstract says they "propose and validate a scheduling optimization for improving Facebook request latency" — [USENIX OSDI '14](https://www.usenix.org/conference/osdi14/technical-sessions/presentation/chow).
- **CRISP**:
  - It reduced anomaly-detection false positives by up to 50% and sped up training and inference by up to 28x and 67x. It was applied to Uber's whole backend — [USENIX ATC '22](https://www.usenix.org/conference/atc22/presentation/zhang-zhizhou).
  - Differential (P50 vs P95) critical-path flame graphs found the root cause of tail-latency variance — [CRISP PDF](https://sites.cs.ucsb.edu/~sherwood/pubs/ATC-22-CRISP.pdf).
  - The Uber blog notes that speeding up a service on the critical path may not proportionally speed up the whole request, because other work overlaps it — [Uber blog](https://www.uber.com/blog/crisp-critical-path-analysis-for-microservice-architectures/).
- **Daydream**: a trace → dependency graph → simulated what-if loop for DNN training. It evaluated five optimizations across five models with about 8% average and 15% maximum error — [USENIX ATC '20](https://usenix.org/conference/atc20/presentation/zhu-hongyu); [arXiv](https://arxiv.org/abs/2006.03318).
- **COZ** reports the predicted program-level effect of speeding up each line via progress points, before any optimization is implemented — [plasma-umass/coz](https://github.com/plasma-umass/coz).
- **wPerf**: optimizations guided by knot analysis improved throughput up to 4.83x — [USENIX OSDI '18](https://www.usenix.org/conference/osdi18/presentation/zhou).
- **Canopy**: per-trace features such as critical-path breakdowns feed 129 datasets that engineers used to find regressions, e.g. CSS bytes on the page-load critical path — [Canopy PDF](https://cs.brown.edu/~jcmace/papers/kaldor2017canopy.pdf).
- **Bazel** exposes the build's critical path in its profile and in `analyze-profile`, so engineers can target the actions on it — [Bazel JSON trace profile](https://bazel.build/advanced/performance/json-trace-profile).
- **Datadog Test Impact Analysis** skips tests "based on code coverage and git metadata". It decides selection, not ordering or timing — [Datadog Test Optimization](https://docs.datadoghq.com/tests/).
- **Retro** (Mace et al., NSDI 2015) uses workflow-level resource tracing across shared resources to attribute contention between tenants and enforce scheduling or throttling policies — [USENIX NSDI '15](https://www.usenix.org/conference/nsdi15/technical-sessions/presentation/mace) (not re-verified this session).

### Inferences
- **Proposed loop for the scheduler.** The pieces exist; nobody seems to have packaged them for CI.
  1. Emit OTLP spans with phases, resource holds and wait edges (section 5).
  2. Compute critical path and slack per run (Mystery Machine/CRISP style), aggregated by percentile, since runs vary as diurnal services do.
  3. Fit per-unit duration and per-resource interference models.
  4. Run Daydream-style what-if passes in the existing simulator: shrink unit X, add a browser instance, split suite Y. This gives makespan sensitivity, a "virtual speedup" for the DAG.
  5. Feed slack into priorities: start low-slack units first, the EDF analogue.
  6. Iterate, because the critical path moves after each change (CRISP).
- **What-if beats raw critical-path ranking.** With resource contention, a unit on the critical path may not shorten the makespan when sped up if a co-tenant then takes over the shared service. The simulator's makespan delta is more trustworthy than critical-path membership, as CRISP's and Uber's notes on overlap suggest.

### Gaps
- I found no source on CI vendors (GitHub, GitLab, Buildkite, CircleCI) computing pipeline critical paths and using them to auto-reorder or auto-split jobs. Buildkite Test Engine and CircleCI timing-based test splitting exist, but I did not verify them here.
- I did not research trace-driven capacity planning for CI runners, e.g. using `cicd.worker.state` metrics to size pools, beyond the attribute definitions.
- I did not look up distributed variants of causal profiling (COZ-style virtual speedup across processes or machines).
