"""Revenue by period, category and region, in one reporting currency.

The rules, agreed with finance:

* **Revenue is net merchandise sales**: ``subtotal - discount``. Tax is left
  out (it is collected for the tax authorities) and so is shipping (it is
  passed through to the carriers).
* **Booked when placed.** An order counts from the moment it is placed, in
  status ``placed``, ``shipped`` or ``delivered``. ``cancelled`` and
  ``refunded`` orders count as zero: the export has no partial refunds, a
  refund returns the whole order. Every other analysis (products, cohorts,
  forecasts, anomalies) uses the same set of orders.
* **Converted per order.** Each order's revenue is converted to the reporting
  currency at the fixed planning rates (:mod:`bookshop_analytics.fx`) and
  rounded half to even once. Breakdowns add up these integers, so every
  breakdown reconciles exactly with every other one and with the total.
* **Lines get a proportional share.** For categories and products, an order's
  converted revenue is spread over its lines in proportion to the line
  amounts, by largest remainder (:func:`bookshop_analytics.money.allocate`),
  the way the pricing service spreads an order-level discount.
* **UTC periods.** Days are UTC calendar days, weeks are ISO 8601 weeks
  (Monday to Sunday, labelled ``2025-W01``), months are calendar months
  (``2025-01``). A period series runs from the first sale to the last and
  includes the periods in between with no sales, as zero.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from enum import StrEnum

from .fx import DEFAULT_RATES, RateTable
from .money import allocate
from .orders import Order, Status

#: Statuses whose orders count as revenue.
REVENUE_STATUSES = frozenset({Status.PLACED, Status.SHIPPED, Status.DELIVERED})


def counts_as_revenue(order: Order) -> bool:
    """Whether ``order`` counts towards revenue (see the module docstring)."""
    return order.status in REVENUE_STATUSES


@dataclass(frozen=True, slots=True)
class Sale:
    """An order that counts as revenue, with its amounts in the reporting currency."""

    order: Order
    revenue: int
    line_revenue: tuple[int, ...]  # one per order line, summing to ``revenue``


def collect_sales(orders: Iterable[Order], currency: str = "USD", rates: RateTable = DEFAULT_RATES) -> list[Sale]:
    """The orders that count as revenue, converted to ``currency``, in input order."""
    result = []
    for order in orders:
        if not counts_as_revenue(order):
            continue
        revenue = rates.convert(order.net_cents, order.currency, currency)
        lines = allocate(revenue, [item.amount_cents for item in order.items])
        result.append(Sale(order, revenue, tuple(lines)))
    return result


class Period(StrEnum):
    """Granularity of a revenue time series."""

    DAY = "day"
    WEEK = "week"
    MONTH = "month"


def period_label(day: date, period: Period) -> str:
    """Label of the period containing ``day``: ``2025-03-07``, ``2025-W10``, ``2025-03``."""
    match period:
        case Period.DAY:
            return day.isoformat()
        case Period.WEEK:
            year, week, _ = day.isocalendar()
            return f"{year}-W{week:02d}"
        case Period.MONTH:
            return f"{day.year}-{day.month:02d}"


def period_labels(first: date, last: date, period: Period) -> list[str]:
    """Labels of every period from the one containing ``first`` to the one containing ``last``."""
    labels: list[str] = []
    day = first
    while day <= last:
        label = period_label(day, period)
        if not labels or labels[-1] != label:
            labels.append(label)
        match period:
            case Period.DAY:
                day += timedelta(days=1)
            case Period.WEEK:
                day += timedelta(days=7 - day.weekday())
            case Period.MONTH:
                day = date(day.year + day.month // 12, day.month % 12 + 1, 1)
    return labels


@dataclass(frozen=True, slots=True)
class Bucket:
    """Sales grouped under one key: a period, a category or a region."""

    key: str
    orders: int
    units: int
    revenue: int  # minor units of the reporting currency


def _sale_day(sale: Sale) -> date:
    return sale.order.placed_at.date()


def by_period(sales: Sequence[Sale], period: Period) -> list[Bucket]:
    """Revenue per period, chronological, with empty periods as zero."""
    if not sales:
        return []
    days = [_sale_day(sale) for sale in sales]
    totals = {label: [0, 0, 0] for label in period_labels(min(days), max(days), period)}
    for sale, day in zip(sales, days, strict=True):
        bucket = totals[period_label(day, period)]
        bucket[0] += 1
        bucket[1] += sale.order.units
        bucket[2] += sale.revenue
    return [Bucket(key, *values) for key, values in totals.items()]


def daily_series(sales: Sequence[Sale]) -> list[tuple[date, int]]:
    """Revenue per UTC day from the first sale to the last, empty days as zero."""
    return [(date.fromisoformat(b.key), b.revenue) for b in by_period(sales, Period.DAY)]


def _ranked(totals: dict[str, list[int]]) -> list[Bucket]:
    buckets = [Bucket(key, *values) for key, values in totals.items()]
    return sorted(buckets, key=lambda b: (-b.revenue, b.key))


def by_category(sales: Iterable[Sale]) -> list[Bucket]:
    """Revenue per book category, highest first (ties by name).

    ``orders`` counts the orders with at least one line in the category.
    """
    totals: dict[str, list[int]] = {}
    for sale in sales:
        seen: set[str] = set()
        for item, revenue in zip(sale.order.items, sale.line_revenue, strict=True):
            bucket = totals.setdefault(item.category, [0, 0, 0])
            if item.category not in seen:
                seen.add(item.category)
                bucket[0] += 1
            bucket[1] += item.qty
            bucket[2] += revenue
    return _ranked(totals)


def by_region(sales: Iterable[Sale]) -> list[Bucket]:
    """Revenue per sales region, highest first (ties by name)."""
    totals: dict[str, list[int]] = {}
    for sale in sales:
        bucket = totals.setdefault(sale.order.region, [0, 0, 0])
        bucket[0] += 1
        bucket[1] += sale.order.units
        bucket[2] += sale.revenue
    return _ranked(totals)


def total_revenue(sales: Iterable[Sale]) -> int:
    """Revenue of all ``sales``, in minor units of the reporting currency."""
    return sum(sale.revenue for sale in sales)
