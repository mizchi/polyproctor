"""Customer cohorts and retention.

A customer joins the cohort of the UTC month of their first order that counts
as revenue (an order cancelled or refunded does not make anyone a customer).
They are *active* in a later month if they placed at least one such order in
it. Month offset 0 is the joining month, so its retention is always 100%.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

from .revenue import Sale


def _month_index(sale: Sale) -> int:
    placed = sale.order.placed_at
    return placed.year * 12 + placed.month - 1


def _month_label(index: int) -> str:
    year, month0 = divmod(index, 12)
    return f"{year}-{month0 + 1:02d}"


@dataclass(frozen=True, slots=True)
class Cohort:
    """Customers who first bought in ``month``, and how many bought again later.

    ``active[k]`` is the number of them who bought in the ``k``-th month after
    ``month``; the row runs to the last month with data.
    """

    month: str
    customers: int
    active: tuple[int, ...]

    @property
    def retention(self) -> tuple[float, ...]:
        """``active`` as fractions of the cohort."""
        return tuple(n / self.customers for n in self.active)


def retention_matrix(sales: Iterable[Sale]) -> list[Cohort]:
    """One cohort per month in which someone bought for the first time, oldest first."""
    months_by_customer: dict[str, set[int]] = {}
    for sale in sales:
        months_by_customer.setdefault(sale.order.customer_id, set()).add(_month_index(sale))
    if not months_by_customer:
        return []
    last = max(max(months) for months in months_by_customer.values())
    rows: dict[int, list[int]] = {}
    sizes: dict[int, int] = {}
    for months in months_by_customer.values():
        first = min(months)
        row = rows.setdefault(first, [0] * (last - first + 1))
        sizes[first] = sizes.get(first, 0) + 1
        for month in months:
            row[month - first] += 1
    return [Cohort(_month_label(first), sizes[first], tuple(rows[first])) for first in sorted(rows)]


@dataclass(frozen=True, slots=True)
class RepeatPurchase:
    """How many customers came back after their first order."""

    customers: int
    repeat_customers: int  # customers with two or more orders

    @property
    def rate(self) -> float:
        """Share of customers with two or more orders; 0 with no customers."""
        return self.repeat_customers / self.customers if self.customers else 0.0


def repeat_purchase(sales: Iterable[Sale]) -> RepeatPurchase:
    """Count the customers with at least two orders that count as revenue."""
    orders_by_customer: dict[str, int] = {}
    for sale in sales:
        orders_by_customer[sale.order.customer_id] = orders_by_customer.get(sale.order.customer_id, 0) + 1
    repeat = sum(1 for count in orders_by_customer.values() if count >= 2)
    return RepeatPurchase(len(orders_by_customer), repeat)
