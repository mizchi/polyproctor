from collections import Counter
from datetime import datetime

import pytest

from kitchen.prep import prep_list, read_orders

NOON = datetime(2026, 12, 14, 12, 0)


def test_reads_quantities_by_sku():
    text = "order_id,sku,qty\n1,bento-salmon,2\n2,bento-salmon,1\n2,miso-soup,3\n"
    assert read_orders(text) == Counter({"bento-salmon": 3, "miso-soup": 3})


def test_refuses_bad_quantities():
    with pytest.raises(ValueError, match="bad quantity"):
        read_orders("order_id,sku,qty\n7,onigiri-ume,0\n")


def test_starts_early_enough_for_every_batch():
    [task] = prep_list(Counter({"bento-salmon": 9}), NOON)
    # 9 bentos, 4 at a time: 3 rounds of 12 minutes
    assert task.start == datetime(2026, 12, 14, 11, 24)


def test_an_unknown_item_is_an_error():
    with pytest.raises(KeyError):
        prep_list(Counter({"pizza": 1}), NOON)
