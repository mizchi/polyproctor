import re
from collections.abc import Callable
from typing import Any

import pytest

from bookshop_analytics.orders import order_schema
from bookshop_analytics.schema import SchemaError, ValidationError, Validator

VALIDATOR = Validator(order_schema())


def _set(path: tuple[Any, ...], value: Any) -> Callable[[dict[str, Any]], None]:
    def mutate(record: dict[str, Any]) -> None:
        target = record
        for key in path[:-1]:
            target = target[key]
        target[path[-1]] = value

    return mutate


def test_valid_record_passes(record):
    assert VALIDATOR.errors(record()) == []


@pytest.mark.parametrize(
    ("mutate", "path", "message"),
    [
        (lambda r: r.pop("totalCents"), "$", "missing required property 'totalCents'"),
        (
            _set(("status",), "lost"),
            "$.status",
            "'lost' is not one of 'placed', 'shipped', 'delivered', 'cancelled', 'refunded'",
        ),
        (_set(("items", 0, "qty"), 0), "$.items[0].qty", "0 is less than the minimum 1"),
        (_set(("items", 0, "qty"), True), "$.items[0].qty", "expected integer, got boolean"),
        (_set(("items",), []), "$.items", "expected at least 1 item(s), got 0"),
        (
            _set(("placedAt",), "2025-02-30T10:00:00Z"),
            "$.placedAt",
            "'2025-02-30T10:00:00Z' is not an RFC 3339 date-time",
        ),
    ],
    ids=["missing-total", "unknown-status", "zero-qty", "boolean-qty", "no-items", "impossible-date"],
)
def test_violation_is_reported_at_its_path(record, mutate, path, message):
    data = record()
    mutate(data)
    assert VALIDATOR.errors(data) == [ValidationError(path, message)]


def test_whole_float_is_an_integer_and_every_violation_is_reported(record):
    data = record(lines=[("bk-001", "fiction", 2, 1999), ("bk-002", "nonfiction", 1, 2699)])
    data["items"][0]["qty"] = 2.0  # JSON "2.0" is an integer in JSON Schema
    data["items"][1]["sku"] = "BK-2"
    data["placedAt"] = "2025-02-07 14:24:45"  # no "T", no offset
    data["coupons"] = ["SAVE10", 5]
    assert [str(e) for e in VALIDATOR.errors(data)] == [
        "$.placedAt: '2025-02-07 14:24:45' is not an RFC 3339 date-time",
        "$.items[1].sku: 'BK-2' does not match '^bk-[0-9]{3}$'",
        "$.coupons[1]: expected string, got integer",
    ]


@pytest.mark.parametrize(
    ("schema", "message"),
    [
        (
            {"type": "object", "properties": {"title": {"type": "string", "maxLength": 80}}},
            "unsupported keyword(s): maxLength",
        ),
        ({"type": "array", "items": {"type": "string", "format": "email"}}, "unsupported format: 'email'"),
    ],
    ids=["keyword", "format"],
)
def test_schema_outside_the_subset_fails_loudly(schema, message):
    with pytest.raises(SchemaError, match=re.escape(message)):
        Validator(schema)
