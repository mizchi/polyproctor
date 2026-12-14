"""Product performance: best sellers and books bought together.

Both analyses run on :class:`~bookshop_analytics.revenue.Sale` records, so
they count the same orders as revenue does, and a product's revenue is its
lines' share of the order revenue in the reporting currency.

Rankings are deterministic: every sort ends in the sku, and association
measures are compared as exact fractions, so two pairs with the same lift
always come out in sku order rather than in an order decided by float noise.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from enum import StrEnum
from fractions import Fraction
from itertools import combinations

from .revenue import Sale


@dataclass(frozen=True, slots=True)
class ProductSales:
    """Sales of one sku. Title and category are as of its latest sale."""

    sku: str
    title: str
    category: str
    orders: int
    units: int
    revenue: int  # minor units of the reporting currency


class Rank(StrEnum):
    """What to rank best sellers by."""

    UNITS = "units"
    REVENUE = "revenue"


def product_sales(sales: Iterable[Sale]) -> list[ProductSales]:
    """Per-sku totals, in sku order."""
    latest: dict[str, tuple[str, str]] = {}
    totals: dict[str, list[int]] = {}
    for sale in sorted(sales, key=lambda s: (s.order.placed_at, s.order.order_id)):
        for item, revenue in zip(sale.order.items, sale.line_revenue, strict=True):
            latest[item.sku] = (item.title, item.category)
            bucket = totals.setdefault(item.sku, [0, 0, 0])
            bucket[0] += 1  # an order has at most one line per sku
            bucket[1] += item.qty
            bucket[2] += revenue
    return [ProductSales(sku, *latest[sku], *totals[sku]) for sku in sorted(totals)]


_RANK_KEYS: dict[Rank, Callable[[ProductSales], tuple[int, int, str]]] = {
    Rank.UNITS: lambda p: (-p.units, -p.revenue, p.sku),
    Rank.REVENUE: lambda p: (-p.revenue, -p.units, p.sku),
}


def top_sellers(sales: Iterable[Sale], by: Rank = Rank.UNITS, limit: int | None = 10) -> list[ProductSales]:
    """The ``limit`` best-selling skus (all of them with ``None``).

    By units, ties go to the higher revenue; by revenue, ties go to more
    units; remaining ties are broken by sku.
    """
    if limit is not None and limit < 0:
        raise ValueError("limit must be non-negative")
    return sorted(product_sales(sales), key=_RANK_KEYS[Rank(by)])[:limit]


@dataclass(frozen=True, slots=True)
class PairStats:
    """Association between two skus bought in the same order (``a < b``).

    With ``N`` orders, ``n(x)`` the orders containing ``x`` and ``n(a, b)``
    those containing both:

    * ``support = n(a, b) / N``
    * ``confidence_ab = n(a, b) / n(a)`` (how often a buyer of ``a`` also takes ``b``)
    * ``confidence_ba = n(a, b) / n(b)``
    * ``lift = n(a, b) * N / (n(a) * n(b))``: above 1 the pair is bought
      together more often than if the books sold independently.
    """

    a: str
    b: str
    orders: int
    support: Fraction
    confidence_ab: Fraction
    confidence_ba: Fraction
    lift: Fraction


def co_purchase_pairs(sales: Sequence[Sale], *, min_orders: int = 2, limit: int | None = None) -> list[PairStats]:
    """Pairs bought together in at least ``min_orders`` orders.

    Sorted by lift (highest first), then by the number of orders, then by sku.
    A ``min_orders`` of 2 or more keeps one-off coincidences, whose lift is
    huge for rarely sold books, out of the list.
    """
    if min_orders < 1:
        raise ValueError("min_orders must be at least 1")
    item_orders: Counter[str] = Counter()
    pair_orders: Counter[tuple[str, str]] = Counter()
    for sale in sales:
        basket = sorted({item.sku for item in sale.order.items})
        item_orders.update(basket)
        pair_orders.update(combinations(basket, 2))
    n = len(sales)
    pairs = [
        PairStats(
            a=a,
            b=b,
            orders=count,
            support=Fraction(count, n),
            confidence_ab=Fraction(count, item_orders[a]),
            confidence_ba=Fraction(count, item_orders[b]),
            lift=Fraction(count * n, item_orders[a] * item_orders[b]),
        )
        for (a, b), count in pair_orders.items()
        if count >= min_orders
    ]
    pairs.sort(key=lambda p: (-p.lift, -p.orders, p.a, p.b))
    return pairs if limit is None else pairs[:limit]
