"""Shared fixtures: the contract files, hand-made orders and seeded synthetic exports."""

from __future__ import annotations

import random
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from bookshop_analytics.money import REGION_CURRENCY
from bookshop_analytics.orders import LoadResult, Order, load_orders, parse_order

CONTRACTS = Path(__file__).resolve().parents[2] / "contracts"

Record = dict[str, Any]
#: (sku, category, qty, unit price in minor units)
Line = tuple[str, str, int, int]


def order_record(
    order_id: str = "ord_000001",
    customer_id: str = "cus_0001",
    placed_at: str = "2026-03-02T10:15:00Z",
    status: str = "delivered",
    region: str = "US-CA",
    lines: list[Line] | None = None,
    discount: int = 0,
    tax: int = 0,
    shipping: int = 0,
) -> Record:
    """A consistent export record; totals are computed from ``lines``."""
    lines = lines if lines is not None else [("bk-001", "fiction", 2, 1999)]
    items = [
        {"sku": sku, "title": f"Title of {sku}", "category": category, "qty": qty, "unitPriceCents": price}
        for sku, category, qty, price in lines
    ]
    subtotal = sum(qty * price for _, _, qty, price in lines)
    return {
        "orderId": order_id,
        "customerId": customer_id,
        "placedAt": placed_at,
        "status": status,
        "region": region,
        "currency": REGION_CURRENCY[region],
        "items": items,
        "subtotalCents": subtotal,
        "discountCents": discount,
        "taxCents": tax,
        "shippingCents": shipping,
        "totalCents": subtotal - discount + tax + shipping,
        "coupons": ["SAVE10"] if discount else [],
    }


def make_order(**fields: Any) -> Order:
    """An :class:`Order` built from :func:`order_record` arguments."""
    return parse_order(order_record(**fields))


CATEGORY_PRICES = {
    "fiction": (899, 2499),
    "nonfiction": (1299, 3499),
    "children": (599, 1899),
    "comics": (799, 2299),
    "textbook": (3999, 12999),
}


def synthetic_records(count: int, seed: int, days: int = 730) -> list[Record]:
    """``count`` valid orders spread over ``days`` days from 2025-01-01, from a seeded generator.

    Books ``bk-007`` and ``bk-042`` are planted as a pair: a third of the
    orders containing one also contain the other.
    """
    rng = random.Random(seed)
    categories = list(CATEGORY_PRICES)
    catalog = [
        (f"bk-{n:03d}", categories[n % 5], rng.randint(*CATEGORY_PRICES[categories[n % 5]])) for n in range(1, 61)
    ]
    regions = sorted(REGION_CURRENCY)
    statuses = ["delivered"] * 5 + ["shipped", "placed", "cancelled", "refunded"]
    start = datetime(2025, 1, 1, tzinfo=UTC)
    records = []
    for n in range(1, count + 1):
        region = rng.choice(regions)
        picked = set(rng.choices(catalog, k=rng.randint(1, 4)))
        skus = {book[0] for book in picked}
        if skus & {"bk-007", "bk-042"} and rng.random() < 1 / 3:
            picked |= {book for book in catalog if book[0] in {"bk-007", "bk-042"}}
        lines = [(sku, category, rng.choice([1, 1, 1, 2, 3]), price) for sku, category, price in sorted(picked)]
        if REGION_CURRENCY[region] == "JPY":
            lines = [(sku, category, qty, price * 3 // 2) for sku, category, qty, price in lines]
        placed = start + timedelta(seconds=rng.randrange(days * 86400))
        subtotal = sum(qty * price for _, _, qty, price in lines)
        records.append(
            order_record(
                order_id=f"ord_{n:06d}",
                customer_id=f"cus_{rng.randint(1, max(1, count // 4)):04d}",
                placed_at=placed.strftime("%Y-%m-%dT%H:%M:%SZ"),
                status=rng.choice(statuses),
                region=region,
                lines=lines,
                discount=subtotal // 10 if rng.random() < 0.2 else 0,
                tax=subtotal * 7 // 100,
                shipping=599,
            )
        )
    return records


@pytest.fixture(scope="session")
def contracts_dir() -> Path:
    return CONTRACTS


@pytest.fixture(scope="session")
def sample() -> LoadResult:
    """The contract's sample export, loaded once."""
    return load_orders(CONTRACTS / "orders.sample.jsonl")


@pytest.fixture
def record() -> Callable[..., Record]:
    return order_record


@pytest.fixture
def order() -> Callable[..., Order]:
    return make_order


@pytest.fixture
def synthetic() -> Callable[..., list[Record]]:
    return synthetic_records
