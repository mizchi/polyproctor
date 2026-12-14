import random
from decimal import Decimal

import pytest

from bookshop_analytics.fx import DEFAULT_RATES, RateTable
from bookshop_analytics.money import UnknownCurrencyError, allocate, format_major, format_money


@pytest.mark.parametrize(
    ("amount", "source", "target", "expected"),
    [
        (1999, "USD", "JPY", 2998),  # 2998.5: a tie, to even
        (2001, "USD", "JPY", 3002),  # 3001.5: a tie, to even
        (1839, "EUR", "USD", 1999),  # 1998.913...
        (1000, "GBP", "EUR", 1165),  # 1164.556...
        (-1999, "USD", "JPY", -2998),
    ],
    ids=["tie-down", "tie-up", "eur-to-usd", "cross-rate", "negative"],
)
def test_convert_rounds_half_to_even(amount, source, target, expected):
    assert DEFAULT_RATES.convert(amount, source, target) == expected


def test_conversion_rejects_unknown_currencies_and_bad_tables():
    assert DEFAULT_RATES.convert(123, "GBP", "GBP") == 123
    with pytest.raises(UnknownCurrencyError):
        DEFAULT_RATES.convert(100, "USD", "CHF")
    with pytest.raises(UnknownCurrencyError):
        DEFAULT_RATES.convert(100, "XXX", "XXX")
    with pytest.raises(ValueError, match="quote USD at 1"):
        RateTable({"USD": Decimal("1.1"), "EUR": Decimal("1")})


@pytest.mark.parametrize(
    ("amount", "weights", "expected"),
    [
        (100, [1, 1, 1], [34, 33, 33]),  # equal remainders: the earlier line wins
        (-5, [1, 1], [-3, -2]),
        (0, [0, 0], [0, 0]),
    ],
)
def test_allocate_by_largest_remainder(amount, weights, expected):
    assert allocate(amount, weights) == expected


def test_allocate_always_sums_to_the_amount_and_stays_close_to_the_share():
    rng = random.Random(7)
    for _ in range(2000):
        weights = [rng.randint(0, 50_000) for _ in range(rng.randint(1, 6))]
        weights[0] += 1
        amount = rng.randint(-100_000, 100_000)
        parts = allocate(amount, weights)
        assert sum(parts) == amount
        for part, weight in zip(parts, weights, strict=True):
            assert abs(part - amount * weight / sum(weights)) < 1
    with pytest.raises(ValueError):
        allocate(5, [0, 0])


def test_formatting_uses_the_currency_minor_unit():
    assert format_major(123450, "USD") == "1234.50"
    assert format_major(-3, "JPY") == "-3"
    assert format_money(123456789, "EUR") == "1,234,567.89 EUR"
    assert format_money(1500, "JPY") == "1,500 JPY"
