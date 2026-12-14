"""The analytics side of the order export contract (``contracts/``)."""

import json

from bookshop_analytics.orders import Status, order_schema
from bookshop_analytics.schema import Validator


def test_vendored_schema_is_the_contract(contracts_dir):
    contract = json.loads((contracts_dir / "order.schema.json").read_text(encoding="utf-8"))
    assert order_schema() == contract


def test_every_sample_order_matches_the_contract_schema(contracts_dir):
    validator = Validator(json.loads((contracts_dir / "order.schema.json").read_text(encoding="utf-8")))
    lines = (contracts_dir / "orders.sample.jsonl").read_text(encoding="utf-8").splitlines()
    failures = {n: validator.errors(json.loads(line)) for n, line in enumerate(lines, start=1)}
    assert len(lines) == 640
    assert {n: errors for n, errors in failures.items() if errors} == {}


def test_sample_orders_add_up_and_are_in_export_order(sample):
    assert sample.rejections == ()
    ids = [o.order_id for o in sample.orders]
    assert ids == [f"ord_{n:06d}" for n in range(1, 641)]
    assert [o.placed_at for o in sample.orders] == sorted(o.placed_at for o in sample.orders)
    assert {o.status for o in sample.orders} == set(Status)
    # The sample has no DE customers, so EUR comes from FR only.
    assert sorted({o.region for o in sample.orders}) == ["FR", "GB", "JP", "US-CA", "US-NY", "US-OR", "US-TX"]
    assert sorted({o.currency for o in sample.orders}) == ["EUR", "GBP", "JPY", "USD"]


def test_sample_lines_describe_catalog_books(sample, contracts_dir):
    catalog = {book["sku"]: book for book in json.loads((contracts_dir / "catalog.json").read_text(encoding="utf-8"))}
    lines = [item for order in sample.orders for item in order.items]
    assert {item.sku for item in lines} <= catalog.keys()
    assert all(
        (item.title, item.category) == (catalog[item.sku]["title"], catalog[item.sku]["category"]) for item in lines
    )
