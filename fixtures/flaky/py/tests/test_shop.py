from shop import lookup, total


def test_looks_up_a_price():
    assert lookup("cup") == 2400


def test_totals_items():
    assert total([("tea", 2), ("pot", 1)]) == 7200


class TestEmpty:
    def test_total_of_nothing(self):
        assert total([]) == 0

    def test_unknown_item(self):
        try:
            lookup("spoon")
        except KeyError:
            return
        raise AssertionError("a spoon has no price")
