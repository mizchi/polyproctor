from datetime import date

import pytest

from bookshop_analytics.revenue import (
    Bucket,
    Period,
    by_category,
    by_period,
    by_region,
    collect_sales,
    period_label,
    total_revenue,
)


def test_cancelled_and_refunded_orders_are_not_revenue(order):
    orders = [
        order(order_id=f"ord_{n:06d}", status=status)
        for n, status in enumerate(["placed", "shipped", "delivered", "cancelled", "refunded"], start=1)
    ]
    assert [s.order.order_id for s in collect_sales(orders)] == ["ord_000001", "ord_000002", "ord_000003"]


def test_revenue_is_net_of_discount_and_leaves_out_tax_and_shipping(order):
    (sale,) = collect_sales([order(lines=[("bk-001", "fiction", 2, 1999)], discount=400, tax=261, shipping=599)])
    assert sale.revenue == 3598
    assert sale.order.total_cents == 4458


@pytest.mark.parametrize(
    ("day", "period", "label"),
    [
        (date(2024, 12, 30), Period.WEEK, "2025-W01"),  # Monday of week 1 of 2025
        (date(2027, 1, 1), Period.WEEK, "2026-W53"),  # 2026 has 53 ISO weeks
    ],
)
def test_period_label(day, period, label):
    assert period_label(day, period) == label


def test_period_series_fill_gaps_with_zero(order):
    sales = collect_sales(
        [
            order(order_id="ord_000001", placed_at="2025-11-30T23:59:59Z", lines=[("bk-001", "fiction", 1, 1000)]),
            order(order_id="ord_000002", placed_at="2026-02-01T00:00:00Z", lines=[("bk-001", "fiction", 3, 1000)]),
        ]
    )
    assert by_period(sales, Period.MONTH) == [
        Bucket("2025-11", 1, 1, 1000),
        Bucket("2025-12", 0, 0, 0),
        Bucket("2026-01", 0, 0, 0),
        Bucket("2026-02", 1, 3, 3000),
    ]
    weeks = by_period(sales, Period.WEEK)
    assert (weeks[0].key, weeks[-1].key, len(weeks)) == ("2025-W48", "2026-W05", 10)


def test_breakdowns_reconcile_exactly_in_the_reporting_currency(order):
    orders = [
        order(
            order_id="ord_000001",
            region="US-NY",
            lines=[("bk-001", "fiction", 1, 1999), ("bk-005", "textbook", 1, 12599)],
        ),
        order(
            order_id="ord_000002",
            region="FR",
            lines=[("bk-001", "fiction", 3, 1563), ("bk-004", "comics", 1, 735)],
            discount=543,
        ),
        order(order_id="ord_000003", region="GB", lines=[("bk-004", "comics", 1, 631)]),
        order(order_id="ord_000004", region="JP", lines=[("bk-005", "textbook", 1, 18900)]),
    ]
    sales = collect_sales(orders, "JPY")
    # 145.98 USD = 21897 JPY; 48.81 EUR = 7958.15 JPY; 6.31 GBP = 1198.10 JPY
    assert [s.revenue for s in sales] == [21897, 7958, 1198, 18900]
    assert total_revenue(sales) == 49953
    # 21897 over 1999:12599 is 2998.5:18898.5, a tie the earlier line wins
    assert sales[0].line_revenue == (2999, 18898)
    assert by_category(sales) == [
        Bucket("textbook", 2, 2, 18898 + 18900),
        Bucket("fiction", 2, 4, 2999 + 6880),
        Bucket("comics", 2, 2, 1078 + 1198),
    ]
    assert [(b.key, b.revenue) for b in by_region(sales)] == [
        ("US-NY", 21897),
        ("JP", 18900),
        ("FR", 7958),
        ("GB", 1198),
    ]
    for breakdown in (by_category(sales), by_region(sales), by_period(sales, Period.DAY)):
        assert sum(b.revenue for b in breakdown) == 49953
