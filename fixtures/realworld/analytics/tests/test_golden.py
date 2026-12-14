"""Golden numbers on the contract's sample export.

Computed with this package and checked against an independent calculation
(exact rationals, half-even rounding, largest-remainder allocation). If the
sample is regenerated these change on purpose: recompute and recheck them.
"""

from datetime import date
from fractions import Fraction

import pytest

from bookshop_analytics.anomalies import Method
from bookshop_analytics.report import build_report
from bookshop_analytics.revenue import collect_sales, total_revenue


@pytest.fixture(scope="module")
def report(sample):
    return build_report(sample)


def test_headline(report):
    assert report.orders_loaded == 640
    assert report.excluded == {"cancelled": 80, "refunded": 77}
    assert len(report.sales) == 483
    assert report.units == 1601
    assert (report.repeat.customers, report.repeat.repeat_customers) == (140, 112)
    assert sum(c.customers for c in report.cohorts) == 140


@pytest.mark.parametrize(
    ("currency", "net_revenue"),
    [("USD", 4_149_546), ("EUR", 3_817_536), ("GBP", 3_278_126), ("JPY", 6_224_302)],
)
def test_net_revenue_in_each_reporting_currency(sample, currency, net_revenue):
    assert total_revenue(collect_sales(sample.orders, currency)) == net_revenue


def test_revenue_by_region_category_and_month(report):
    assert {b.key: b.revenue for b in report.by_region} == {
        "US-CA": 1_202_264,
        "FR": 630_373,
        "JP": 526_201,
        "US-TX": 519_974,
        "US-OR": 519_740,
        "US-NY": 484_296,
        "GB": 266_698,
    }
    assert [(b.key, b.revenue) for b in report.by_category] == [
        ("textbook", 1_651_735),
        ("nonfiction", 823_102),
        ("comics", 717_263),
        ("fiction", 586_982),
        ("children", 370_464),
    ]
    assert (report.by_month[0].key, report.by_month[-1].key, len(report.by_month)) == ("2025-02", "2026-11", 22)
    best = max(report.by_month, key=lambda b: b.revenue)
    assert (best.key, best.orders, best.units, best.revenue) == ("2026-11", 72, 245, 595_763)


def test_products_pairs_and_unusual_days(report):
    assert [(p.sku, p.units) for p in report.top_by_units[:5]] == [
        ("bk-001", 98),
        ("bk-002", 51),
        ("bk-008", 49),
        ("bk-009", 48),
        ("bk-004", 46),
    ]
    assert [(p.sku, p.revenue) for p in report.products[:3]] == [
        ("bk-005", 493_501),
        ("bk-055", 457_693),
        ("bk-015", 338_979),
    ]
    assert len(report.pairs) == 80
    top = report.pairs[0]
    assert (top.a, top.b, top.orders, top.lift) == ("bk-019", "bk-060", 4, Fraction(161, 26))
    # The generator clamps December 2026 orders to the end of the range: a real outlier.
    last_day = [a for a in report.anomalies if a.day == date(2026, 11, 30)]
    assert {a.method for a in last_day} == {Method.ZSCORE, Method.IQR}
    assert {a.value for a in last_day} == {285_274}
