import json
from datetime import UTC, datetime

import pytest

from bookshop_analytics.orders import Item, Rejection, Status, consistency_errors, parse_order, read_orders


def test_parse_order_builds_typed_order_in_utc(record):
    data = record(placed_at="2026-03-02T09:30:00+09:00", region="JP", lines=[("bk-003", "children", 3, 2400)], tax=720)
    order = parse_order(data)
    assert order.placed_at == datetime(2026, 3, 2, 0, 30, tzinfo=UTC)
    assert order.status is Status.DELIVERED
    assert order.items == (Item("bk-003", "Title of bk-003", "children", 3, 2400),)
    assert (order.currency, order.subtotal_cents, order.net_cents, order.units) == ("JPY", 7200, 7200, 3)


@pytest.mark.parametrize(
    ("field", "value", "error"),
    [
        ("totalCents", 1, "totalCents is 1, subtotal - discount + tax + shipping is 4597"),
        ("subtotalCents", 4000, "items sum to 3998, subtotalCents is 4000"),
        ("discountCents", 5000, "discountCents 5000 exceeds subtotalCents 3998"),
        ("currency", "EUR", "region US-CA charges in USD, not EUR"),
    ],
    ids=["total", "subtotal", "discount", "currency"],
)
def test_inconsistent_order_is_explained(record, field, value, error):
    data = record(shipping=599)
    data[field] = value
    assert error in consistency_errors(parse_order(data))


def test_sku_on_two_lines_is_inconsistent(order):
    split = order(lines=[("bk-001", "fiction", 1, 1999), ("bk-001", "fiction", 1, 1999)])
    assert consistency_errors(split) == ["sku on more than one line: bk-001"]


def test_bad_lines_are_set_aside_with_line_numbers(record):
    broken_total = record(order_id="ord_000003")
    broken_total["totalCents"] += 1
    lines = [
        json.dumps(record(order_id="ord_000001")),
        "",
        '{"orderId": "ord_000002",',
        json.dumps(broken_total),
        json.dumps(record(order_id="ord_000001", customer_id="cus_0002")),
        json.dumps({"orderId": "ord_000005", "status": "placed"}),
        json.dumps(record(order_id="ord_000006")),
    ]
    result = read_orders(lines)
    assert [o.order_id for o in result.orders] == ["ord_000001", "ord_000006"]
    assert [(r.line, r.order_id) for r in result.rejections] == [
        (3, None),
        (4, "ord_000003"),
        (5, "ord_000001"),
        (6, "ord_000005"),
    ]
    assert result.rejections[2] == Rejection(5, "ord_000001", ("duplicate orderId",))
    assert str(result.rejections[0]).startswith("line 3: not JSON")
