from bookshop_analytics.cohorts import Cohort, RepeatPurchase, repeat_purchase, retention_matrix
from bookshop_analytics.revenue import collect_sales


def _sales(order, purchases):
    return collect_sales(
        order(order_id=f"ord_{n:06d}", customer_id=customer, placed_at=placed_at, status=status)
        for n, (customer, placed_at, status) in enumerate(purchases, start=1)
    )


def test_retention_matrix_counts_customers_active_in_each_later_month(order):
    sales = _sales(
        order,
        [
            ("cus_0001", "2026-01-05T10:00:00Z", "delivered"),
            ("cus_0001", "2026-01-20T10:00:00Z", "delivered"),  # same month: still one active customer
            ("cus_0001", "2026-03-02T10:00:00Z", "shipped"),
            ("cus_0002", "2026-01-31T23:59:59Z", "delivered"),
            ("cus_0002", "2026-02-01T00:00:00Z", "placed"),
            ("cus_0003", "2026-02-14T12:00:00Z", "delivered"),
            ("cus_0003", "2026-03-30T12:00:00Z", "delivered"),
        ],
    )
    matrix = retention_matrix(sales)
    assert matrix == [Cohort("2026-01", 2, (2, 1, 1)), Cohort("2026-02", 1, (1, 1))]
    assert matrix[0].retention == (1.0, 0.5, 0.5)


def test_cancelled_or_refunded_orders_make_nobody_a_customer(order):
    sales = _sales(
        order,
        [
            ("cus_0001", "2025-12-01T10:00:00Z", "cancelled"),
            ("cus_0001", "2026-02-01T10:00:00Z", "delivered"),
            ("cus_0002", "2026-02-03T10:00:00Z", "refunded"),
        ],
    )
    assert retention_matrix(sales) == [Cohort("2026-02", 1, (1,))]
    assert retention_matrix([]) == []


def test_repeat_purchase_rate(order):
    sales = _sales(
        order,
        [
            ("cus_0001", "2026-01-05T10:00:00Z", "delivered"),
            ("cus_0001", "2026-01-06T10:00:00Z", "delivered"),
            ("cus_0002", "2026-01-07T10:00:00Z", "delivered"),
            ("cus_0002", "2026-01-08T10:00:00Z", "refunded"),
            ("cus_0003", "2026-01-09T10:00:00Z", "delivered"),
            ("cus_0004", "2026-01-10T10:00:00Z", "delivered"),
        ],
    )
    repeat = repeat_purchase(sales)
    assert repeat == RepeatPurchase(customers=4, repeat_customers=1)
    assert repeat.rate == 0.25
    assert repeat_purchase([]).rate == 0.0
