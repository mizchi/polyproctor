"""Loading and validating the api's order export.

The export (``GET /api/export/orders.jsonl``) is JSON Lines: one order per
line in the shape of ``order.schema.json``. Each line goes through three
gates before analytics sees it:

1. it must be JSON;
2. it must match the schema (a vendored copy of the contract, see
   :func:`order_schema`);
3. its numbers must add up (:func:`consistency_errors`): the items sum to the
   subtotal, ``total = subtotal - discount + tax + shipping``, the discount
   does not exceed the subtotal, the currency is the region's, and no sku
   appears on two lines.

A line that fails a gate is not fatal: it is set aside as a :class:`Rejection`
with its line number so a bad record in a large export does not hold up the
whole report, and ``validate`` on the command line reports it.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from functools import cache
from importlib import resources
from pathlib import Path
from typing import Any

from .money import REGION_CURRENCY
from .schema import Validator


class Status(StrEnum):
    """Lifecycle of an order, as exported."""

    PLACED = "placed"
    SHIPPED = "shipped"
    DELIVERED = "delivered"
    CANCELLED = "cancelled"
    REFUNDED = "refunded"


@dataclass(frozen=True, slots=True)
class Item:
    """One order line: ``qty`` copies of a book at ``unit_price_cents`` each."""

    sku: str
    title: str
    category: str
    qty: int
    unit_price_cents: int

    @property
    def amount_cents(self) -> int:
        """The line's merchandise amount before any discount."""
        return self.qty * self.unit_price_cents


@dataclass(frozen=True, slots=True)
class Order:
    """An exported order. Amounts are minor units of ``currency``."""

    order_id: str
    customer_id: str
    placed_at: datetime  # timezone-aware, normalised to UTC
    status: Status
    region: str
    currency: str
    items: tuple[Item, ...]
    subtotal_cents: int
    discount_cents: int
    tax_cents: int
    shipping_cents: int
    total_cents: int
    coupons: tuple[str, ...]

    @property
    def net_cents(self) -> int:
        """Merchandise after discounts: what the shop earns on the books."""
        return self.subtotal_cents - self.discount_cents

    @property
    def units(self) -> int:
        """Number of books in the order."""
        return sum(item.qty for item in self.items)


@dataclass(frozen=True, slots=True)
class Rejection:
    """A line of the export that was set aside, and why."""

    line: int
    order_id: str | None
    errors: tuple[str, ...]

    def __str__(self) -> str:
        where = f"line {self.line}" + (f" ({self.order_id})" if self.order_id else "")
        return f"{where}: {'; '.join(self.errors)}"


@dataclass(frozen=True, slots=True)
class LoadResult:
    """The orders that passed every gate, in export order, and the lines that did not."""

    orders: tuple[Order, ...]
    rejections: tuple[Rejection, ...]


@cache
def order_schema() -> dict[str, Any]:
    """The order schema this package was built against.

    A copy of ``contracts/order.schema.json`` ships inside the package so the
    analytics job does not depend on the monorepo layout at run time; a
    contract test keeps the copy identical to the contract.
    """
    text = resources.files(__package__).joinpath("order.schema.json").read_text(encoding="utf-8")
    schema: dict[str, Any] = json.loads(text)
    return schema


@cache
def _validator() -> Validator:
    return Validator(order_schema())


def parse_order(data: Mapping[str, Any]) -> Order:
    """Build an :class:`Order` from a schema-valid export record."""
    return Order(
        order_id=data["orderId"],
        customer_id=data["customerId"],
        placed_at=datetime.fromisoformat(data["placedAt"].upper()).astimezone(UTC),
        status=Status(data["status"]),
        region=data["region"],
        currency=data["currency"],
        items=tuple(
            Item(
                sku=item["sku"],
                title=item["title"],
                category=item["category"],
                qty=int(item["qty"]),
                unit_price_cents=int(item["unitPriceCents"]),
            )
            for item in data["items"]
        ),
        subtotal_cents=int(data["subtotalCents"]),
        discount_cents=int(data["discountCents"]),
        tax_cents=int(data["taxCents"]),
        shipping_cents=int(data["shippingCents"]),
        total_cents=int(data["totalCents"]),
        coupons=tuple(data["coupons"]),
    )


def consistency_errors(order: Order) -> list[str]:
    """Arithmetic and cross-field rules the schema cannot express."""
    errors = []
    items_sum = sum(item.amount_cents for item in order.items)
    if items_sum != order.subtotal_cents:
        errors.append(f"items sum to {items_sum}, subtotalCents is {order.subtotal_cents}")
    if order.discount_cents > order.subtotal_cents:
        errors.append(f"discountCents {order.discount_cents} exceeds subtotalCents {order.subtotal_cents}")
    expected_total = order.net_cents + order.tax_cents + order.shipping_cents
    if expected_total != order.total_cents:
        errors.append(f"totalCents is {order.total_cents}, subtotal - discount + tax + shipping is {expected_total}")
    if REGION_CURRENCY[order.region] != order.currency:
        errors.append(f"region {order.region} charges in {REGION_CURRENCY[order.region]}, not {order.currency}")
    skus = [item.sku for item in order.items]
    duplicates = sorted({sku for sku in skus if skus.count(sku) > 1})
    if duplicates:
        errors.append(f"sku on more than one line: {', '.join(duplicates)}")
    return errors


def read_orders(lines: Iterable[str]) -> LoadResult:
    """Parse and check JSON Lines; blank lines are skipped, line numbers start at 1."""
    orders: list[Order] = []
    rejections: list[Rejection] = []
    seen: set[str] = set()
    for number, line in enumerate(lines, start=1):
        if not line.strip():
            continue
        try:
            data = json.loads(line)
        except json.JSONDecodeError as exc:
            rejections.append(Rejection(number, None, (f"not JSON: {exc.msg}",)))
            continue
        order_id = data.get("orderId") if isinstance(data, dict) else None
        order_id = order_id if isinstance(order_id, str) else None
        schema_errors = _validator().errors(data)
        if schema_errors:
            rejections.append(Rejection(number, order_id, tuple(str(e) for e in schema_errors)))
            continue
        order = parse_order(data)
        errors = consistency_errors(order)
        if order.order_id in seen:
            errors.append("duplicate orderId")
        if errors:
            rejections.append(Rejection(number, order.order_id, tuple(errors)))
            continue
        seen.add(order.order_id)
        orders.append(order)
    return LoadResult(tuple(orders), tuple(rejections))


def load_orders(path: Path | str) -> LoadResult:
    """Read an order export file (UTF-8 JSON Lines)."""
    with open(path, encoding="utf-8") as handle:
        return read_orders(handle)
