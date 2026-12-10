# Scheduling theory and solver tooling for DAGs of moldable, resource-constrained tasks with uncertain durations

Scope: algorithmic core for a language-agnostic dependency-graph solver for polyglot test scheduling (nodes = build steps, service startup, fixtures, test batches, teardown; precedence; mutual exclusion; renewable resources; moldable (m launches x k workers) parallelism; local cores and cloud CI jobs). Research done 2026-12-09. Evidence status: items marked "(fetched)" were read from the primary page or abstract in this session; items marked "(bibliographic)" are classic results cited by DOI from standard bibliographic knowledge and were not re-read in this session; items marked "(search snippet)" come only from a search-engine summary and should be checked before quoting exact numbers. Classical results (before 2015) and recent work (2018-2026) are labeled.

## 1. DAG list scheduling: Graham, HLFET / critical path, HEFT, CPOP, PEFT, lookahead, work stealing, and when online greedy is near-optimal

### Takeaway
Any greedy ("never idle while a task is ready") list schedule on m identical cores is within 2 - 1/m of optimal even with precedence and without knowing durations, and Graham's proof gives a per-instance certificate C <= W/m + (1 - 1/m)L. Critical-path priority (HLFET / upward rank) is the standard tie-breaker. HEFT, CPOP and PEFT matter only once machines differ, as with local cores versus cloud runners with queue wait and artifact transfer. For identical cores they reduce to critical-path list scheduling.

### Cited Findings
- **Graham 1966 (classical).** Any list schedule for tasks with precedence on m identical processors has makespan at most (2 - 1/m) times optimal. The proof bounds the schedule by total work over m plus (1 - 1/m) times a chain of tasks: C <= W/m + (1 - 1/m)·L, where W is total work and L is the longest path. The same paper shows "anomalies": adding processors, shortening tasks or relaxing precedence can increase the makespan of a list schedule. — R. L. Graham, "Bounds for certain multiprocessing anomalies", *Bell System Technical Journal* 45(9):1563–1581, 1966 (bibliographic) — [DOI](https://doi.org/10.1002/j.1538-7305.1966.tb01709.x)
- **Graham 1969 (classical).** For independent tasks, LPT (longest processing time first) has ratio 4/3 - 1/(3m), and 7/6 for m = 2. Unsorted list scheduling has ratio 2 - 1/m. — R. L. Graham, "Bounds on multiprocessing timing anomalies", *SIAM J. Appl. Math.* 17(2):416–429, 1969 — [DOI](https://doi.org/10.1137/0117039) (bibliographic); ratios confirmed at [Wikipedia: Multiway number partitioning](https://en.wikipedia.org/wiki/Multiway_number_partitioning) (fetched)
- **HLFET / level priority (classical).** Adam, Chandy and Dickson compared list priorities for DAGs. Priority by "level", the longest path from a task to the exit (HLFET, Highest Level First with Estimated Times), is the classic critical-path rule they evaluated. — T. L. Adam, K. M. Chandy, J. R. Dickson, "A comparison of list schedules for parallel processing systems", *CACM* 17(12), 1974 (bibliographic) — [DOI](https://doi.org/10.1145/361604.361619)
- **Survey (classical).** Kwok and Ahmad's survey and taxonomy of static DAG scheduling separates bounded-number-of-processors (BNP), unbounded-cluster (UNC), task-duplication (TDB) and arbitrary-processor-network (APN) algorithms, and benchmarks representative heuristics. — Y.-K. Kwok, I. Ahmad, "Static scheduling algorithms for allocating directed task graphs to multiprocessors", *ACM Computing Surveys* 31(4):406–471, 1999 (bibliographic) — [DOI](https://doi.org/10.1145/344588.344618)
- **HEFT and CPOP (classical, heterogeneous).**
  - HEFT ranks tasks by upward rank: mean computation cost plus mean communication cost, accumulated recursively up to the exit task. It places each task on the processor that gives the earliest finish time, using insertion into idle gaps. Complexity is O(e·q) for e edges and q processors.
  - CPOP ranks by upward rank plus downward rank, and puts all critical-path tasks on one "critical-path processor".
  - The paper reports HEFT outperforming earlier heterogeneous list schedulers on random and application DAGs.
  - Source: H. Topcuoglu, S. Hariri, M.-Y. Wu, "Performance-effective and low-complexity task scheduling for heterogeneous computing", *IEEE TPDS* 13(3):260–274, 2002 (bibliographic) — [DOI](https://doi.org/10.1109/71.993206)
- **PEFT (2014).** PEFT is a list scheduler for heterogeneous systems that uses an Optimistic Cost Table (OCT) both to rank tasks and to choose processors. The OCT is "optimistic" because it ignores processor availability, and it gives a lookahead effect at no extra asymptotic cost: O(v²·p), the same as HEFT-class algorithms. The authors report better schedule length ratio, efficiency and frequency of best results than leading list schedulers, on random and real application graphs. — H. Arabnejad, J. G. Barbosa, "List Scheduling Algorithm for Heterogeneous Systems by an Optimistic Cost Table", *IEEE TPDS* 25(3):682–694, 2014, DOI 10.1109/TPDS.2013.57 — [repository record](https://repositorio-aberto.up.pt/handle/10216/97674) (search snippet / abstract)
- **MPEFT (2022).** A follow-up to PEFT that targets fully heterogeneous resources, arguing that earlier list methods lean too heavily on the critical path. — [Frontiers in Environmental Science 2022](https://www.frontiersin.org/articles/10.3389/fenvs.2022.996483/full) (search snippet)
- **Lookahead HEFT.** A HEFT variant that chooses a processor by looking at the effect on the task's children's finish times. — L. F. Bittencourt, R. Sakellariou, E. R. M. Madeira, "DAG scheduling using a lookahead variant of the HEFT algorithm", PDP 2010 (bibliographic; not re-read) — [DOI](https://doi.org/10.1109/PDP.2010.56)
- **Work stealing (classical).** Randomized work stealing runs a fully strict multithreaded computation with work T1 and span T∞ on P processors in expected time T1/P + O(T∞), using space at most S1·P. — R. D. Blumofe, C. E. Leiserson, "Scheduling multithreaded computations by work stealing", *JACM* 46(5):720–748, 1999 (bibliographic) — [DOI](https://doi.org/10.1145/324133.324234)
- **Co-scheduling with precedence (recent, 2026).** Weighting co-scheduling decisions by critical-path weight (the maximum work on any path to a leaf) improves strategies on graphs with high parallelism. The benefit fades as graphs become more linear. — Kuchumov, Korkhov, Belloum, Grosso, *J. Computational Science* 99:102915, 2026 — [PDF](https://pure.uva.nl/ws/files/329696557/Competitive_analysis_of_HPC_co-scheduling_strategies_optimizing_for_makespan_fairness_and_efficiency.pdf) (fetched)

### Inferences
- **Greedy is near-optimal when the area term dominates.** Graham's bound needs no duration knowledge; any priority order satisfies it. So an online, non-clairvoyant greedy dispatcher is 2-competitive on identical cores. It is near-optimal whenever W/m >> L, the "parallel slackness" regime that work stealing also exploits. Test graphs with many batches and a short build/service prefix usually sit in this regime. The danger zone is when L, typically the longest e2e suite plus its service startup, is close to W/m. That is where priority order and moldable splitting matter.
- **The bound doubles as a run-time quality check.** After each run, compare the realized C with max(W/m, L) using realized durations. That gives an a-posteriori optimality gap at no cost, and the current tool can report it alongside its planned gap.
- **Identical cores need only critical-path list scheduling.** HEFT and PEFT add nothing there. Use upward rank (longest remaining path, including service startup and teardown) as the priority, with tie-breaks by area or LPT.
- **Mixed local and cloud machines map cleanly onto HEFT/PEFT.**
  - Processors differ in speed.
  - A runner's queue wait plus setup is its processor ready time.
  - Artifact or cache transfer is the edge communication cost.
  - EFT-based processor choice then handles "is it worth sending this to a cloud job?" directly.
  - PEFT's OCT is a cheap lookahead for this case.
- **Graham anomalies matter for re-planning stability.** A learned duration getting shorter can make the greedy plan worse. Re-planning should therefore keep the best-known plan, or check it against a simulation, rather than blindly adopting the newest greedy result.

### Gaps
- I did not re-read the HLFET, Kwok–Ahmad or HEFT papers in this session. Specific empirical percentages from them, such as how close to optimal HLFET came, are deliberately omitted.
- I found no source evaluating HEFT or PEFT specifically for CI or test workloads with queue-wait-dominated "processors".

## 2. Moldable and malleable task scheduling (choosing k per task), with and without precedence; speedup models

### Takeaway
Independent monotone moldable jobs: 3/2 is the best achievable ratio unless P = NP for general moldable jobs, and it is reached efficiently (Mounié–Rapine–Trystram; Jansen–Land, linear in n). Moldable jobs with precedence: the best ratio fell from 3+√5 ≈ 5.24 (2002) to 2.8027 (Jansen & Ohnesorge, Nov 2026, convex model). The practical template in all of these is two phases: choose each task's allotment under an area-versus-time trade-off and a cap of about μ·P processors, then list-schedule. Perotin & Sun (2024) give an online version of this with tight constants (about 2.62 to 4.63) under roofline, communication and Amdahl speedup.

### Cited Findings
- **Turek–Wolf–Yu (classical, independent moldable).** Introduced the reduction from moldable to rigid scheduling by trying candidate allotments and scheduling each with a rigid-task algorithm, giving 2-approximations. — J. Turek, J. Wolf, P. Yu, "Approximate algorithms for scheduling parallelizable tasks", SPAA 1992 (bibliographic; ratio as commonly cited, not re-read) — [DOI](https://doi.org/10.1145/140901.141909)
- **Mounié–Rapine–Trystram (classical, independent monotone moldable).** A 3/2-approximation (3/2+ε in the algorithmic version) for independent monotonic malleable (moldable) tasks, using dual approximation. — G. Mounié, C. Rapine, D. Trystram, "A 3/2-approximation algorithm for scheduling independent monotonic malleable tasks", *SIAM J. Comput.* 37(2):401–412, 2007 (bibliographic) — [DOI](https://doi.org/10.1137/S0097539701385995)
- **Jansen & Land (recent, IPDPS 2018).**
  - A (3/2+ε)-approximation for monotone moldable jobs.
  - Running time is linear in the number of jobs n and polynomial in log m and 1/ε.
  - Without monotony, no polynomial-time algorithm beats 3/2 unless P = NP.
  - Whether an EPTAS-like guarantee better than 3/2 exists was left open.
  - Source: [arXiv 1711.00103](https://arxiv.org/abs/1711.00103) (search snippet of abstract)
- **Later improvements for independent jobs (2023).**
  - Grage, Jansen and Ohnesorge improved the running-time dependence ([arXiv 2303.01414](https://arxiv.org/abs/2303.01414)).
  - Wu, Zhang and Chen (2023) removed the ε and reached exactly 3/2 in O(nm log nm) time.
  - Both are as summarized in the comparison table of "Contiguous Monotone Moldable Job Scheduling" ([arXiv 2611.32688](https://arxiv.org/abs/2611.32688)) (search snippet).
- **Lepère–Trystram–Woeginger (classical, moldable with precedence).**
  - Polynomial-time 3+√5 ≈ 5.236 approximation for arbitrary precedence.
  - Ratio arbitrarily close to (3+√5)/2 ≈ 2.618 for series-parallel or bounded-width precedence.
  - ESA 2001; *IJFCS* 13(4):613–627, 2002.
  - Source: [U. Twente record](https://research.utwente.nl/en/publications/approximation-algorithms-for-scheduling-malleable-tasks-under-pre-2/) (search snippet)
- **Hardness with precedence.** Strongly NP-hard already for m = 3 processors (Du & Leung). — [Kiel tech report 0906](https://macau.uni-kiel.de/servlets/MCRFileNodeServlet/macau_derivate_00002983//tr-0906-bericht.pdf) (search snippet)
- **Jansen & Zhang.** Ratio 3.291919 for malleable tasks with precedence under two natural assumptions (concave speedup). — [Kiel tech report 0906](https://macau.uni-kiel.de/servlets/MCRFileNodeServlet/macau_derivate_00002983//tr-0906-bericht.pdf) (search snippet); also cited as the previous best for concave speedup in [arXiv 2611.25953](https://arxiv.org/abs/2611.25953) (fetched)
- **Chen and Chen & Chu.**
  - Chen & Chu (2013) claim 3.42.
  - Chen's 2018 iterative method gives about 4.4841 after two iterations and approaches 2+√2 ≈ 3.414 as iterations grow.
  - Source: [arXiv 2611.15111, "Speedup-Aware Rounding for Scheduling Malleable Tasks with Precedence Constraints"](https://arxiv.org/abs/2611.15111) (search snippet; not fetched)
- **Jansen & Ohnesorge (very recent, arXiv, 19 Nov 2026).**
  - Model: nonpreemptive moldable jobs with arbitrary precedence on identical processors. Processing time is nonincreasing and work nondecreasing in the processor count, and the duration–work relation is convex once dominated allotments are removed. Concave speedup is a special case.
  - Result: a deterministic polynomial-time 2.8027-approximation for every m, "breaking the factor-three barrier".
  - Prior bests it cites: Jansen & Zhang 3.2919 (concave), and Chen (concurrent) 3.0162 (convex) and 2.9739 (concave).
  - Source: [arXiv 2611.25953](https://arxiv.org/abs/2611.25953) (fetched; preprint, not yet peer-reviewed as far as the page shows)
- **Online moldable DAGs under common speedup models (recent).**
  - Preliminary version: Benoit, Perotin, Robert, Sun, ICPP 2022 ([dblp](https://dblp1.uni-trier.de/rec/conf/icpp/BenoitPRS22.html)).
  - Improved version: Perotin & Sun, "Improved Online Scheduling of Moldable Task Graphs under Common Speedup Models", *ACM TOPC* 11(1), March 2024 ([arXiv 2304.14127](https://arxiv.org/abs/2304.14127), [NSF PAR](https://par.nsf.gov/biblio/10581047)).
  - Competitive ratios (fetched from [ar5iv full text](https://ar5iv.labs.arxiv.org/html/2304.14127)):
    - roofline ≈ 2.62 (2/(3-√5))
    - communication ≈ 3.39 (18/(23-√313))
    - Amdahl ≈ 4.55
    - general ≈ 4.63 (27/(33-√738))
    - The ICPP 2022 ratios were 2.62 / 3.61 / 4.74 / 5.72.
  - Algorithm:
    - For each task, pick the processor count p minimizing t(p)/t_min, subject to area ratio a(p)/a_min <= α, found by binary search.
    - Cap the allotment at ⌈μ·P⌉.
    - Then run online list scheduling.
    - Parameters: μ ≈ 0.382 (roofline), 0.295 (communication), 0.22 (Amdahl), 0.216 (general).
  - Lower bounds:
    - For any online list scheduler with deterministic, local allotment decisions, the lower bounds match these ratios exactly for roofline, communication and Amdahl, and nearly match for the general model.
    - For arbitrary speedup functions, any deterministic online algorithm has a non-constant lower bound that grows with the number of tasks on the longest path.
- **Malleable, non-clairvoyant (classical).**
  - Edmonds's EQUI (split processors equally among live jobs, knowing nothing about speedup curves) is O(1)-competitive for mean response time with resource or speed augmentation, for arbitrary sublinear nondecreasing speedup curves. — [Edmonds, "Scheduling in the dark"](https://www.eecs.yorku.ca/~jeff/research/schedule/arrPostJournal.pdf) (search snippet)
  - For makespan of a single batch, EQUI is only (1+o(1)) ln n / ln ln n competitive. — [arXiv cs/0612088](https://arxiv.org/abs/cs/0612088) (search snippet; authorship not confirmed)

### Inferences
- **Mapping the (m, k) choice.** A suite's choice of m launches × k workers is a moldable allotment p = m·k with a two-dimensional mode. The learned f(n) slowdown raises work with n. As long as t(p) is nonincreasing and work nondecreasing, the suite is a monotone moldable job.
  - Allotments where t goes up are dominated and should be pruned. After pruning and taking the lower convex hull of (time, work), the instance falls in the Jansen–Ohnesorge convex model.
  - Per-launch startup (process spawn, browser launch, transpile) behaves like Amdahl's serial term or the communication model's c·(p-1) term. Perotin–Sun's constants for those models are the relevant guidance.
- **A better-founded replacement for unguided coordinate descent.**
  - Use Perotin–Sun's local allotment rule: minimize time subject to an area-inflation cap α, and cap each task at about 0.2–0.4 of P.
  - Then list-schedule by critical-path priority.
  - Keep coordinate descent over (m, k) as a local-improvement pass evaluated by the simulator.
  - The μ cap formalizes the intuition that one suite should not take all cores when others are waiting.
- **Moldable versus malleable.** Moldable is the right model for test runners: k is fixed at launch in vitest/Playwright/pytest-xdist. "Malleable" (k changing at run time) appears only via the OS sharing cores among oversubscribed workers; see section 4.

### Gaps
- I could not confirm the exact algorithmic details of Mounié–Rapine–Trystram, Turek–Wolf–Yu or Lepère–Trystram–Woeginger in this session. The ratios themselves are consistent across the sources found.
- No empirical study was found that compares these approximation algorithms against simple heuristics on realistic workloads at test-suite scale.
- The two-dimensional (m, k) structure has no direct counterpart in the literature found, where an allotment is a single processor count. Treating it as a mode set is an inference.

## 3. RCPSP / multi-mode RCPSP / (flexible) job shop: methods, lower bounds, and mapping test scheduling onto them

### Takeaway
The generalized problem is a multi-mode RCPSP (MRCPSP) with alternative machines, i.e. a flexible-job-shop hybrid:
- activities = graph nodes
- modes = (m, k) choices and the machine choice
- renewable resources = cores, browser slots, API rate-limit tokens
- non-renewable resource or objective term = cloud spend

The current greedy dispatcher is the parallel schedule-generation scheme (SGS). The two cheapest well-documented upgrades are the serial SGS with forward-backward improvement ("justification"), and CP-SAT with interval/cumulative constraints, which is competitive with the commercial state of the art on project scheduling.

### Cited Findings
- **Notation and classification (classical).** Brucker, Drexl, Möhring, Neumann and Pesch define the PS|prec|Cmax notation and survey models and methods. RCPSP generalizes job shop and is strongly NP-hard. — *EJOR* 112(1):3–41, 1999 (bibliographic) — [DOI](https://doi.org/10.1016/S0377-2217(98)00204-5)
- **PSPLIB benchmark (classical).** Standard single-mode sets j30/j60/j90/j120 and multi-mode sets. — R. Kolisch, A. Sprecher, *EJOR* 96(1):205–216, 1997 (bibliographic) — [DOI](https://doi.org/10.1016/S0377-2217(96)00170-1)
- **Schedule-generation schemes (classical).** The serial SGS generates active schedules, a set that always contains an optimal schedule. The parallel SGS generates non-delay schedules, which may exclude every optimum. — R. Kolisch, "Serial and parallel resource-constrained project scheduling methods revisited: Theory and computation", *EJOR* 90(2):320–333, 1996 (bibliographic) — [DOI](https://doi.org/10.1016/0377-2217(95)00357-6)
- **Heuristic benchmark (classical).** Kolisch & Hartmann compared RCPSP heuristics under equal budgets of generated schedules on PSPLIB. Deviations were measured from optimum (j30) or from the critical-path lower bound (j60, j120). — *EJOR* 174(1):23–37, 2006 (bibliographic; budgets and percentages not re-read) — [DOI](https://doi.org/10.1016/j.ejor.2005.01.065)
- **Forward-backward improvement (classical).** "Justification" shifts activities right, then left, and reliably improves SGS-based heuristics at low cost. — Valls, Ballestín, Quintanilla, "Justification and RCPSP: A technique that pays", *EJOR* 165(2):375–386, 2005 (bibliographic) — [DOI](https://doi.org/10.1016/j.ejor.2004.04.008)
- **Variants survey (recent).** Covers multi-mode, generalized precedence (min/max time lags), stochastic durations, multi-skill, and other variants. — S. Hartmann, D. Briskorn, "An updated survey of variants and extensions of the resource-constrained project scheduling problem", *EJOR* 297(1):1–14, 2022 (bibliographic) — [DOI](https://doi.org/10.1016/j.ejor.2021.05.004)
- **Multi-mode benchmark.** MMLIB (MRCPSP instances and metaheuristic comparison). — V. Van Peteghem, M. Vanhoucke, *EJOR* 235(1), 2014 (bibliographic; not re-read) — [DOI](https://doi.org/10.1016/j.ejor.2013.05.012)
- **Exact CP methods (classical/recent).** Lazy clause generation with explained cumulative propagation is the technique behind strong exact RCPSP results. OR-Tools CP-SAT descends from this SAT + LCG line. — A. Schutt, T. Feydy, P. J. Stuckey, M. G. Wallace, "Explaining the cumulative propagator", *Constraints* 16:250–282, 2011 (bibliographic) — [DOI](https://doi.org/10.1007/s10601-010-9103-2)
- **IBM CP Optimizer (reference).** Scheduling model built on optional interval variables, alternative/span constraints and cumul functions; the reference design that CP-SAT's interval API resembles. — P. Laborie, J. Rogerie, P. Shaw, P. Vilím, "IBM ILOG CP optimizer for scheduling", *Constraints* 23:210–250, 2018 (bibliographic) — [DOI](https://doi.org/10.1007/s10601-018-9281-x)
- **CP-SAT vs CP Optimizer (recent).** Lan & Berkhout ran more than 9,000 machine- and project-scheduling benchmark instances. CP Optimizer performs better on permutation scheduling and large-scale problems; OR-Tools CP-SAT is "highly competitive" on job-shop and project scheduling and is fully open source. — PyJobShop, [arXiv 2502.13483](https://arxiv.org/abs/2502.13483), 2025 (fetched abstract). Note: a search-engine summary of the same paper said the opposite about permutation and large-scale problems. The fetched abstract is the primary source.
- **RCPSP at 300 tasks (recent).**
  - Hexaly's RG300 benchmark: 480 instances × 300 tasks (Debels & Vanhoucke 2007), 1-minute limit, 8-core Ryzen 7 7700, default parameters.
  - Share of instances within 5% of the best known solution: Hexaly 15.0 90%, OR-Tools CP-SAT 9.14 66%, Gurobi 12.0 MILP 0%. Within 1%: 42% / 29% / 0%.
  - Hexaly reports a 2.0% average gap.
  - Gurobi, using several MILP formulations from the literature, did not reach any gap threshold even with a 1-hour limit.
  - Source: [Hexaly, "Hexaly, Gurobi, OR-Tools on the RCPSP"](https://hexaly.com/?p=6427) (fetched). Caveat: this is a vendor benchmark. An earlier version seen in search snippets cited OR-Tools 9.10 with a 3.3% average gap versus Hexaly 1.9%.
- **CP-SAT on PSPLIB (2026).** On PSPLIB J30/J60/J120, monolithic CP-SAT (single search worker) was substantially faster than an RL-driven decomposition method, and objectives were close. — iScheduler, [arXiv 2602.06064](https://arxiv.org/abs/2602.06064) (search snippet)
- **Flexible job shop tooling.** PyJobShop's modeling interface covers flexible job shop and RCPSP with CP-SAT and CP Optimizer backends. — [arXiv 2502.13483](https://arxiv.org/abs/2502.13483) (fetched)
- **Alternative machines in CP-SAT.** Machine choice is modeled as one optional interval per (task, machine) pair, an exactly-one constraint over presence literals, and NoOverlap or Cumulative per machine. — [CP-SAT Primer, advanced modelling](https://d-krupke.github.io/cpsat-primer/advanced_modelling.html) (fetched)

### Inferences
- **Concrete mapping from test-scheduling concepts to MRCPSP.**

  | Test-scheduling concept | MRCPSP / CP model |
  |---|---|
  | Node (build, setup, batch, teardown) | Activity |
  | (m, k) per suite, machine choice | Mode; per mode, duration from the learned model, core demand m·k, browser slots per worker |
  | Service (browser pool, dev server) | Activity whose interval must span from its start to the end of its last consumer. In CP, a span/"hold" interval with end >= consumers' ends. Its startup end is a release time for consumers. |
  | Mutual exclusion (shared DB, port) | Unit-capacity resource or NoOverlap |
  | API rate limit | Renewable resource with capacity in tokens per time slice |
  | Per-worker vs per-batch resources | Demand proportional to k vs constant per launch |
  | Cloud job cost (per-minute billing) | Non-renewable resource with a budget, or a weighted objective term |
  | Queue wait | Machine release time; see section 5 for the stochastic part |

- **Upgrade path for the current greedy list scheduler (a parallel SGS).**
  - (a) Add a serial-SGS pass over the same priority list.
  - (b) Add forward-backward justification.
  - (c) Run multi-start or randomized priority sampling within a time budget.
  - All of this is plain TypeScript, takes milliseconds at hundreds of nodes, and is well-founded by the RCPSP literature.
- **Exact or near-exact plans plus a proven bound.** CP-SAT is the clear open-source choice. MILP (HiGHS, or even Gurobi) is a poor fit for RCPSP primal solutions at 300+ tasks, per the Hexaly data. It remains useful for LP relaxation lower bounds (section 7).

### Gaps
- No public CP-SAT timing numbers were found for 1,000–5,000-activity MRCPSP instances. The only 300-task data point is vendor-run (Hexaly). Expect to benchmark on the project's own graphs.
- Exact Kolisch–Hartmann 2006 deviation figures were not re-read, so none are quoted.
- I did not confirm whether PyJobShop supports multi-mode RCPSP natively; the abstract only says "RCPSP".

## 4. Oversubscription, processor sharing and co-scheduling vs rigid reservation; contention-dependent speed

### Takeaway
Theory explains why "launch everything and let the OS share" beats rigid core reservation. With time-sharing (preemption), the optimum for independent work equals the area/longest-job bound (McNaughton). Under a co-scheduling model with combination-dependent speeds, which is exactly the learned f(n) and c(S,T), the offline preemptive optimum is an LP over task combinations. Any strategy that never preempts a chosen combination is at best 2-competitive against it (Kuchumov et al. 2026). Admission caps are a knob between those regimes, not a correctness requirement.

### Cited Findings
- **McNaughton (classical).** For P|pmtn|Cmax, the optimal makespan is max(max_j p_j, Σ_j p_j / m), achieved in O(n) by wrap-around. — R. McNaughton, "Scheduling with deadlines and loss functions", *Management Science* 6(1):1–12, 1959 (bibliographic) — [DOI](https://doi.org/10.1287/mnsc.6.1.1)
- **Kuchumov, Korkhov, Belloum, Grosso, J. Computational Science 99:102915, 2026 (recent).**
  - Model:
    - Each task i has work b_i.
    - Each feasible combination S_j of concurrently running tasks gives task i a speed a_ij in [0, 1] relative to running alone.
    - Speed may not increase when a task is added to a combination.
    - A schedule is a sequence of (combination, duration) pairs that completes all work. Preemption is allowed.
  - Online setting: speeds are known, work is learned only at completion, and precedence is respected.
  - Strategies analyzed:
    - FCS (fastest combination speed, non-preemptive) has competitive ratio 2. This is best possible among strategies that do not preempt a chosen combination; a dynamic-programming optimum over non-preemptive strategies also has ratio exactly 2.
    - PF (proportional fairness, preemptive) is better on average in simulation, but its worst case is at least FCS's.
    - PE (proportional efficiency, discounts large combinations) has unbounded ratio.
    - CP-weighted variants help when graphs have high parallelism.
  - The optimum is computed by an LP over combinations; with precedence, by enumerating maximal acyclic combination subgraphs.
  - Code: github.com/rkuchumov/coscheduling-models.
  - Note: the abstract says "within 50% of the optimal", while the body states ratio two.
  - Source: [UvA PDF](https://pure.uva.nl/ws/files/329696557/Competitive_analysis_of_HPC_co-scheduling_strategies_optimizing_for_makespan_fairness_and_efficiency.pdf), [DOI](https://doi.org/10.1016/j.jocs.2026.102915) (fetched)
- **Learned slowdown prediction.** Predicting co-location slowdown from hardware performance counters (Random Forest, about 81% accuracy) and using it to pick co-locations reduced makespan by 7% on average and 12% at most, versus the existing resource manager. — [arXiv 2103.09019](https://arxiv.org/abs/2103.09019) (search snippet)
- **Interference-aware scheduling as constraints.** Replaces explicit communication costs with topological and locality constraints for makespan minimization. — Bleuse et al., Euro-Par 2018 — [HAL](https://hal.univ-grenoble-alpes.fr/hal-01884542/document), [DOI](https://doi.org/10.1007/978-3-319-96983-1_15) (search snippet)
- **Real-time systems view.** Models co-runner interference as a slowdown factor on isolated execution time, and distinguishes contention-free from interference-aware scheduling. — [RTSS 2021 co-runner paper](https://intra.engr.ucr.edu/~hyoseung/pdf/rtss2021_corunner.pdf) (search snippet)
- **EQUI processor sharing.** Good for mean response time with sublinear speedup curves, but only (1+o(1)) ln n / ln ln n competitive for batch makespan. — [Edmonds](https://www.eecs.yorku.ca/~jeff/research/schedule/arrPostJournal.pdf), [arXiv cs/0612088](https://arxiv.org/abs/cs/0612088) (search snippets)
- **Resource-dependent processing times.** Processing time depends on how much of a shared resource a job gets; Grigoriev, Sviridenko and Uetz give a constant-factor (3.75) approximation for unrelated machines. — "Machine scheduling with resource dependent processing times", *Math. Programming* 110, 2007 (bibliographic; ratio as recalled, not re-read) — [DOI](https://doi.org/10.1007/s10107-006-0059-3)

### Inferences
- **Why sharing wins on a 4-core VM.** OS time slicing approximates preemptive scheduling. For independent batches, the preemptive optimum equals the area/longest-job bound, so a work-conserving "launch everything" policy is near the lower bound whenever slowdown from co-location is mild (a_ij close to 1). Rigid reservation is a non-preemptive combination strategy. Its worst case is 2× the preemptive optimum, and it wastes cores whenever reserved k exceeds a runner's effective parallelism.
- **The learned factors are this paper's model.** f(n) and c(S,T) are exactly Kuchumov's combination speeds a_ij, so that paper's LP gives a principled lower bound for the current "share" regime.
  - Enumerate combinations restricted to at most a few concurrent suites, or use column generation.
  - Solve with HiGHS (WASM is fine at this size).
- **Admission cap = maximum combination size.** The cap (C, 1.5C, 2C, ∞) bounds the combination size, analogous to PE's β discount. Theory suggests making the cap a learned, per-combination decision (pick the combination with the highest total speed Σ a_ij) rather than a global constant. FCS is exactly "pick the combination with the highest total speed".
- **When to reserve.** Rigid reservation is still needed for capacity-type resources that do not time-share gracefully: browser slots limited by RAM, ports, rate limits, exclusive DBs. Keep those as hard renewable constraints, and treat CPU as a soft, speed-scaling resource.

### Gaps
- I found no paper on CI or test workloads specifically measuring oversubscription versus reservation. The evidence is from HPC co-scheduling and the project's own measurements.
- The 3.75 ratio for Grigoriev–Sviridenko–Uetz and its exact setting were not re-verified.
- No result was found combining moldable allotment, precedence and combination-dependent speed in one approximation guarantee; that combination appears open.

## 5. Stochastic and online scheduling; order statistics of CI fan-out; partitioning tests into shards with per-minute cost

### Takeaway
Exact expected or quantile makespan of a stochastic DAG is intractable in general. The literature's practical answer is policies (priority, preselective or linear preselective), evaluated by sampling, plus re-planning at events. List scheduling is already such a policy, so "re-plan online" means updating priorities and modes at completion events and choosing them by Monte Carlo p50/p90. For shard partitioning, LPT (4/3 - 1/(3k)) and Karmarkar–Karp are the fast heuristics, with CGA/CKK as exact searches for small k. The max over shards plus queue wait makes variance and shard count first-class terms.

### Cited Findings
- **Stochastic scheduling with LP-based priority policies (classical).**
  - The first approximation results for stochastic parallel-machine scheduling, for expected weighted completion time rather than makespan.
  - Uses LP relaxations and LP-based priority policies such as WSEPT; the guarantees depend on the coefficient of variation of the durations.
  - Skutella & Uetz later extended the approach to precedence constraints, with constant-factor approximations.
  - Source: R. H. Möhring, A. S. Schulz, M. Uetz, "Approximation in stochastic scheduling: the power of LP-based priority policies", *JACM* 46(6):924–942, 1999. Summarized in [STACS 2018 paper](https://drops.dagstuhl.de/opus/volltexte/2018/8503/pdf/LIPIcs-STACS-2018-43.pdf) and [arXiv 1801.01105](https://arxiv.org/abs/1801.01105) (search snippets).
- **Stochastic RCPSP (SRCPSP) policy classes.**
  - Preselective policies (Igelmund & Radermacher 1983, *Networks*).
  - Linear preselective policies (Möhring & Stork 2000) — [link](https://unpaywall.org/10.1007%2Fs001860000095).
  - Ashtiani, Leus & Aryanezhad (*J. Scheduling* 2011): pre-processing gives significantly better expected makespan under medium-to-high duration variability — [link](https://unpaywall.org/10.1007%2FS10951-009-0143-7).
  - Creemers (*J. Scheduling* 2015), minimizing expected makespan — [link](https://link.springer.com/10.1007/s10951-015-0421-5).
  - Ballestín & Leus (2009), timely completion with stochastic durations — [PDF](https://www.uv.es/fballesg/research/BallestinLeusPOMJmandado.pdf).
  - (search snippets)
- **Survey of project scheduling under uncertainty.** Covers proactive/robust baselines, reactive re-scheduling and stochastic policies. — W. Herroelen, R. Leus, "Project scheduling under uncertainty: Survey and research potentials", *EJOR* 165(2):289–306, 2005 (bibliographic) — [DOI](https://doi.org/10.1016/j.ejor.2004.04.002)
- **PERT hardness (classical).** Computing the expected makespan (or its distribution) of a PERT network with discrete random durations is #P-hard, which is why Monte Carlo is standard. — J. N. Hagstrom, "Computational complexity of PERT problems", *Networks* 18(2):139–147, 1988 (bibliographic; not re-read) — [DOI](https://doi.org/10.1002/net.3230180206)
- **Exponential durations (classical).** For exponentially distributed durations on identical parallel machines, LEPT (longest expected processing time first) minimizes expected makespan. — Bruno, Downey, Frederickson, *JACM* 28(1), 1981 (bibliographic; not re-read) — [DOI](https://doi.org/10.1145/322234.322242)
- **Multiway number partitioning (shard balancing; fetched from [Wikipedia](https://en.wikipedia.org/wiki/Multiway_number_partitioning)).**
  - LPT ratio is 4/3 - 1/(3k), 7/6 for k = 2.
  - Karmarkar–Karp (largest differencing) has the same worst case but is much better on average; for k = 2 with random inputs, the expected ratio is 1 + 1/n^Θ(log n).
  - Complete Greedy Algorithm (Korf 1998/2009) is exact: an O(k^n) tree search with O(n) space that finds the greedy solution first.
  - Complete Karmarkar–Karp is exact and fastest for k = 2 and 3; CGA is better for k >= 4.
  - PTAS: Hochbaum & Shmoys 1987, with k part of the input.
  - Hybrid exact methods: Schreiber, Korf & Moffitt, *JACM* 2018.
  - Bin-packing reduction: binary search on the makespan.
- **Online with releases (doubling).** Shmoys–Wein–Williamson's technique converts offline algorithms into online ones for jobs arriving over time with a factor-2 loss. Not re-verified this session; see Gaps.

### Inferences
- **Durations as distributions.** Keep a per-node duration model (e.g. log-normal per (suite, mode, machine class), fitted from history). Compute priorities from a moderately pessimistic quantile (p70–p80) of remaining path length, so long-tail nodes start early. Evaluate candidate plans (priority list plus modes) by Monte Carlo through the existing simulator, and report p50/p90 makespan. This is the "policy + sampling" approach of the SRCPSP literature.
- **Online re-planning.** List scheduling is a dynamic policy, so it needs no re-solve to react: at each completion or service-ready event, re-rank ready nodes using observed elapsed times (conditional remaining-time distributions). Heavier re-optimization, such as CP-SAT or LNS, can run in the background with a time budget and be adopted only if its sampled p90 beats the incumbent. This avoids Graham-anomaly churn.
- **Fan-out order statistics.** For n parallel CI shards, makespan = max_i(Q_i + S_i + R_i), with Q_i the queue wait, S_i the runner setup and R_i the shard runtime. The expected maximum grows with n even at constant mean; for i.i.d. Gaussian terms it grows roughly like σ·√(2 ln n), a standard extreme-value approximation that was not sourced in this session. So the optimal shard count is where (W/n) shrinkage stops beating the growth of the tail of the maximum plus the per-shard setup.
- **Shard count under per-minute billing.** Cost ≈ Σ_i ceil(Q_billable_i + S_i + R_i) per job-minute. More shards add n·S and rounding waste. Choose n on the Pareto frontier of (p90 makespan, expected cost), and balance shards with LPT or KK on p50 durations plus a variance-aware tie-break (spread high-variance tests).

### Gaps
- I did not find authoritative 2020–2026 work specifically on p90 or quantile makespan minimization for DAGs with learned duration distributions. The SRCPSP literature mostly targets expected makespan.
- No primary source was retrieved for CI queue-wait distributions; that belongs to a different research track.
- The exact WSEPT ratio in Möhring–Schulz–Uetz was not verified. The search snippet conflated it with the Kawaguchi–Kyan deterministic bound, so no number is quoted.
- The Shmoys–Wein–Williamson online doubling result (*SIAM J. Comput.* 1995) was not fetched, so it is not cited with a URL.

## 6. Solver libraries usable from TypeScript/Node or via subprocess, and their fit for RCPSP

### Takeaway
No production-grade CP scheduling solver runs natively in Node.
- Best quality/effort: OR-Tools CP-SAT via a Python (or C++) subprocess or sidecar.
- In-process WASM: HiGHS (`highs` npm) for LP/MILP relaxations; MiniZinc JS with Gecode for small CP models.
- Experimental: community OR-Tools WASM builds.
- Java-ecosystem alternative: Timefold, a local-search solver.
- Commercial references: IBM CP Optimizer and Hexaly.

### Cited Findings
- **CP-SAT scheduling API** ([CP-SAT Primer](https://d-krupke.github.io/cpsat-primer/advanced_modelling.html), fetched):
  - Interval variables come in four types: plain, fixed-size, optional, and optional fixed-size. Fixed-size intervals are the easiest to optimize; the most expressive are the most expensive.
  - Constraints: `add_no_overlap`, `add_no_overlap_2d`, `add_cumulative` (demands and capacity may be variables), and reservoir constraints (`add_reservoir_constraint`, with optional events via `_with_active`).
  - Alternatives are modeled with optional intervals per resource plus `add_exactly_one`.
  - No-overlap performance was very sensitive to time resolution in CP-SAT 9.3 but much better in 9.8 (e.g. 0.4 s versus more than 15 min at 10,000× resolution in one experiment).
  - OR-Tools 9.15 renamed an argument (`intervals=`).
- **CP-SAT benchmark position.** CP-SAT is competitive with CP Optimizer on project scheduling and job shop across more than 9,000 instances ([arXiv 2502.13483](https://arxiv.org/abs/2502.13483), fetched). On 300-task RCPSP with a 1-minute limit, it reaches within 5% of the best known solution on 66% of instances ([Hexaly benchmark](https://hexaly.com/?p=6427), fetched). An earlier JSSP comparison exists in "Google vs IBM: A Constraint Solving Challenge on the Job-Shop Scheduling Problem" ([arXiv 1909.08247](https://arxiv.org/abs/1909.08247)); its findings were not re-read.
- **OR-Tools in the browser or Node.** There is no official WASM/JS distribution. A community fork, Axelwickm/or-tools-wasm (Apache-2.0), runs OR-Tools multithreaded in the browser and supports building, serializing, validating and solving proto models in-browser ([ecosyste.ms entry](https://awesome.ecosyste.ms/projects/github.com%2FAxelwickm%2For-tools-wasm)). Earlier attempts:
  - A 2020 proof-of-concept built from v7.8 with CMake patches ([or-tools-discuss](https://groups.google.com/g/or-tools-discuss/c/W-Rd4aYrIFo)).
  - Users report repeated build failures. The suggested workaround is to disable third-party solvers and keep only CP-SAT and GLOP ([or-tools-discuss](https://groups.google.com/g/or-tools-discuss/c/ESK9oknRrK8)).
  - (search snippets)
- **HiGHS in JS/TS.**
  - `highs` npm (lovasoa/highs-js): HiGHS compiled to WebAssembly with emscripten, MILP/LP, version 1.8.0 at time of search; the wasm file ships in the package ([npm](https://npmjs.com/package/highs)).
  - `highs-solver` (opvious): native Node.js binding with warm starts and progress events ([npm](https://www.npmjs.com/package/highs-solver)).
  - `@bubblyworld/highs-ts`: WASM with TypeScript bindings, Node and browser, zero dependencies ([jsDelivr](https://www.jsdelivr.com/package/npm/@bubblyworld/highs-ts)).
  - `highs-wasm` (fuglede), a low-level C-API wrapper ([Codeberg](https://codeberg.org/fuglede/highs-wasm)).
  - (search snippets)
- **SCIP compiled to WASM.** A blog write-up exists ([jstrieb](https://jstrieb.github.io/posts/scip-wasm)) (search result title only).
- **MiniZinc JS.**
  - `minizinc` npm (4.4.6) runs in browsers through WebAssembly, or in Node.js using a native MiniZinc install. Browser examples use Gecode; MPL-2.0 ([docs](https://js.minizinc.dev/docs/stable/), [MiniZinc JS interface docs](https://docs.minizinc.dev/en/2.8.7/javascript.html)).
  - The WASM build vendors Chuffed and HiGHS in its CMake prefix path, but browser use of Chuffed was not confirmed.
  - `gecode-js` is the Emscripten build of Gecode ([npm](https://www.npmjs.com/package/gecode-js)).
  - (search snippets)
- **Timefold (OptaPlanner fork).**
  - Java/Kotlin solver with a Project Job Scheduling quickstart and Quarkus REST services ([quickstarts overview](https://docs.timefold.ai/timefold-solver/latest/quickstart/overview), [GitHub](https://github.com/TimefoldAI/timefold-solver), [REST docs](https://docs.timefold.ai/timefold-solver/latest/running-timefold-solver/service/rest-api)).
  - A hosted job-scheduling model is available via REST ([docs](https://docs.timefold.ai/job-scheduling/latest/getting-started-with-job-scheduling)).
  - A third-party fork (SolverForge) states that Timefold discontinued the Python solver ([SolverForge](https://github.com/solverforge/solverforge-quickstarts)); this is unconfirmed by Timefold itself.
  - No multi-mode project-scheduling quickstart was found.
  - (search snippets)
- **PyJobShop.** A Python modeling layer over CP-SAT and CP Optimizer for flexible job shop, RCPSP and related problems ([arXiv 2502.13483](https://arxiv.org/abs/2502.13483), fetched). A natural subprocess target.
- **MILP is unsuitable as a primary RCPSP solver at 300 tasks.** Gurobi 12.0 with literature formulations failed to reach any gap threshold within 1 minute (and within 1 hour) on RG300 ([Hexaly](https://hexaly.com/?p=6427), fetched).
- **IBM CP Optimizer** is the conceptual reference for interval-based scheduling ([Laborie et al. 2018](https://doi.org/10.1007/s10601-018-9281-x), bibliographic). It is commercial.

### Inferences
- **Recommended architecture for a TypeScript tool.**
  - (1) An in-process TypeScript core: the graph model, list scheduler / serial SGS, simulator, Monte Carlo, and Graham/area/resource bounds. Always available, at millisecond latency.
  - (2) An optional sidecar: Python plus `ortools` (or PyJobShop) speaking JSON over stdin/stdout. The TS side builds the model: intervals per (node, mode, machine) as optional intervals, cumulative per resource, NoOverlap per exclusive resource, precedence as linear constraints. The sidecar runs CP-SAT with a time limit, seeded with the greedy schedule as a solution hint, and returns the schedule plus the objective bound for the gap.
  - (3) HiGHS WASM in-process for LP lower bounds: the moldable time-cost-tradeoff LP and the co-scheduling combination LP.
- **Scale.** A test graph after batching has tens to a few hundred schedulable nodes. Modes per node (m × k × machines) are typically under 20. That is 10^3–10^4 optional intervals, a regime where CP-SAT generally gives good solutions within seconds to a minute. This is inferred from the 300-task data point and has not been measured at this mode count.
  - For 1,000–5,000 nodes, use CP-SAT only for windows (rolling horizon) or for the critical subgraph. Otherwise rely on SGS + LNS in TypeScript.
- **Limits of MiniZinc JS + Gecode.** Gecode lacks the nogood learning (LCG) that makes Chuffed and CP-SAT strong on cumulative scheduling. In-browser MiniZinc is therefore useful mainly for prototyping models, not for production-quality RCPSP solving.
- **Timefold fits only a JVM sidecar.** Local search gives no optimality bound, so it does not help with gap reporting.

### Gaps
- I did not verify whether `glpk.js` (GLPK compiled to WASM, github.com/jvail/glpk.js) is maintained, so it is not recommended.
- I did not verify current maintenance status, threading support in Node worker_threads, or performance of Axelwickm/or-tools-wasm.
- I found no published timing for CP-SAT with multi-mode and alternative-resource models at 1,000+ activities.
- I did not verify Chuffed's availability inside the `minizinc` npm WASM bundle.
- The XCSP3 2026 competition proceedings ([arXiv 2611.22420](https://arxiv.org/abs/2611.22420)) may give current CP solver rankings but were not read.

## 7. Provable lower bounds for reporting an optimality gap

### Takeaway
Cheap, valid bounds, from weakest to strongest:
1. critical path with each node at its fastest mode
2. area: Σ minimum work / capacity
3. per-resource energy bounds
4. Graham's certificate for a realized list schedule
5. the moldable time-cost-tradeoff LP, which couples path and area through the allotment choice
6. energetic reasoning / destructive bounds
7. the LP over co-scheduling combinations for the processor-sharing regime
8. the CP-SAT objective bound when the sidecar is used

### Cited Findings
- **Graham.** For any instance, OPT >= max(W/m, L), and a list schedule satisfies C <= W/m + (1 - 1/m)L, so C/OPT <= 2 - 1/m. — [Graham 1966](https://doi.org/10.1002/j.1538-7305.1966.tb01709.x) (bibliographic)
- **Preemptive bound.** max(max p_j, Σ p_j / m) is the exact preemptive optimum for independent jobs, and hence a lower bound for non-preemptive schedules. — [McNaughton 1959](https://doi.org/10.1287/mnsc.6.1.1) (bibliographic)
- **Moldable with precedence.** The two-phase approximation algorithms first fix an allotment by solving a relaxation that trades longest-path length against total work. That relaxation is the (discrete) time-cost tradeoff problem behind Lepère–Trystram–Woeginger and successors. — [LTW 2002](https://research.utwente.nl/en/publications/approximation-algorithms-for-scheduling-malleable-tasks-under-pre-2/) (search snippet). The same structure appears in Perotin–Sun's area-ratio/time-ratio allotment rule ([ar5iv 2304.14127](https://ar5iv.labs.arxiv.org/html/2304.14127), fetched).
- **Co-scheduling LP.** Under combination-dependent speeds, the preemptive optimum is computed by an LP over combinations, and any non-preemptive combination strategy can be up to 2× worse. — [Kuchumov et al. 2026](https://doi.org/10.1016/j.jocs.2026.102915) (fetched)
- **Energetic reasoning (classical).** Bounds the energy that must fall inside each time window, used both to propagate and to derive lower bounds. — P. Baptiste, C. Le Pape, W. Nuijten, *Constraint-Based Scheduling*, Kluwer 2001 (bibliographic) — [DOI](https://doi.org/10.1007/978-1-4615-1479-4)
- **LP bounds for RCPSP (classical).**
  - Mingozzi et al. use an LP over feasible activity subsets ("antichains" that fit resource capacities), solved by column generation. — A. Mingozzi, V. Maniezzo, S. Ricciardelli, L. Bianco, *Management Science* 44(5):714–729, 1998 — [DOI](https://doi.org/10.1287/mnsc.44.5.714)
  - Brucker & Knust combine that LP with constraint propagation as a destructive bound. — *EJOR* 127(2):355–362, 2000 — [DOI](https://doi.org/10.1016/S0377-2217(99)00489-0)
  - (bibliographic)
- **Weak bounds in practice.** Benchmark practice on PSPLIB j60/j120 measures heuristics as deviation from the critical-path lower bound because optima are unknown. This shows the CPM bound can be far from optimal on resource-tight instances. — [Kolisch & Hartmann 2006](https://doi.org/10.1016/j.ejor.2005.01.065) (bibliographic)
- **Proven bounds from CP solvers.** CP solvers built on LCG, such as CP-SAT, prove bounds during search. The RCPSP benchmarks above are reported as gaps to best known or proven values. — [Schutt et al. 2011](https://doi.org/10.1007/s10601-010-9103-2) (bibliographic); [Hexaly benchmark](https://hexaly.com/?p=6427) (fetched)

### Inferences
- **A concrete bound stack for the tool.** LB = max of:
  - (a) critical path with fastest modes, plus service startup release times
  - (b) Σ_v min_mode(work_v) / cores
  - (c) for each renewable resource r: Σ_v min_mode(demand_vr · duration_v) / capacity_r
  - (d) the LP min_x max(path(x), area(x)/m) over convex combinations of each node's non-dominated modes, a time-cost-tradeoff LP solvable with HiGHS WASM in milliseconds at hundreds of nodes
  - (e) when the sidecar runs, CP-SAT's proven objective bound
- **What (d) adds.** It strictly dominates max(a, b) for moldable suites, because the fastest allotment for the path and the cheapest allotment for area cannot both be chosen. It is the moldable analogue of the bound the current tool already computes.
- **Processor-sharing regime.** Under the share-everything model with learned f(n)/c(S,T), the valid comparator is the combination LP's preemptive optimum, not the rigid-model bounds. Otherwise gaps will look artificially small or negative when oversubscription helps.
- **Gaps under stochastic durations.** Report bounds per scenario (Monte Carlo sample) and give the distribution of gap = C_sample / LB_sample. A single gap computed from mean durations understates tail behavior.

### Gaps
- I found no published lower bound tailored to moldable RCPSP with combination-dependent speeds (moldable allotment, resources and interference together). The bound stack above is an inference combining separate results.
- The tightness of the time-cost-tradeoff LP bound on realistic test graphs is unmeasured.
- Destructive-bound implementations (energetic reasoning) are not available as JS libraries as far as I found. They would have to be implemented, or obtained through CP-SAT.
