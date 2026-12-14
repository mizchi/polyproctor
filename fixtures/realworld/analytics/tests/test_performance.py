"""Performance budget for the nightly job.

The nightly report runs on a small shared runner with a hard timeout, and the
export grows every month, so a slow-down in parsing or in any analysis has to
show up in review rather than as a missed report.
"""

import json
import time

from bookshop_analytics.orders import read_orders
from bookshop_analytics.report import build_report

ORDERS = 5_000
#: About 2.5 times what parsing, validating and analysing 5,000 orders takes on an idle runner (~0.25 s).
BUDGET_SECONDS = 0.6


# timing-sensitive: this asserts a wall-clock budget (time.perf_counter) with only
# about 2.5x headroom over the idle-machine time. It does not depend on the code alone:
# on a loaded machine (parallel test shards, other jobs on the runner, CPU throttling)
# the same work can take several times longer and the test fails with no code change.
def test_five_thousand_orders_are_analysed_within_budget(synthetic):
    lines = [json.dumps(record) for record in synthetic(ORDERS, seed=99)]
    started = time.perf_counter()
    report = build_report(read_orders(lines))
    elapsed = time.perf_counter() - started
    assert report.orders_loaded == ORDERS
    assert elapsed < BUDGET_SECONDS, f"analysing {ORDERS} orders took {elapsed:.3f}s, budget {BUDGET_SECONDS}s"
