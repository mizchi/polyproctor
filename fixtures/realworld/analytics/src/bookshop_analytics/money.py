"""Money in minor units: currencies, formatting and proportional allocation.

Every amount in the order export is an integer in the currency's minor unit
(cents; yen for JPY, which has no minor unit). This module keeps it that way:
nothing here turns money into a float.
"""

from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal

#: Digits after the decimal point of each supported currency (ISO 4217).
MINOR_UNIT_DIGITS: dict[str, int] = {"USD": 2, "EUR": 2, "GBP": 2, "JPY": 0}

#: The currency each sales region charges in (``contracts/README.md``).
REGION_CURRENCY: dict[str, str] = {
    "US-CA": "USD",
    "US-NY": "USD",
    "US-OR": "USD",
    "US-TX": "USD",
    "DE": "EUR",
    "FR": "EUR",
    "GB": "GBP",
    "JP": "JPY",
}


class UnknownCurrencyError(ValueError):
    """A currency code outside :data:`MINOR_UNIT_DIGITS`."""


def minor_unit_digits(currency: str) -> int:
    """Digits after the decimal point for ``currency``, e.g. 2 for USD, 0 for JPY."""
    try:
        return MINOR_UNIT_DIGITS[currency]
    except KeyError:
        raise UnknownCurrencyError(f"unknown currency: {currency!r}") from None


def to_major(amount: int, currency: str) -> Decimal:
    """``amount`` minor units as an exact decimal in major units (1999 USD -> 19.99)."""
    return Decimal(amount).scaleb(-minor_unit_digits(currency))


def format_major(amount: int, currency: str) -> str:
    """Plain decimal string in major units for CSV files: ``"1234.50"``, ``"-3"`` (JPY)."""
    digits = minor_unit_digits(currency)
    return f"{to_major(amount, currency):.{digits}f}"


def format_money(amount: int, currency: str) -> str:
    """Human-readable amount with thousands separators: ``"1,234.50 USD"``."""
    digits = minor_unit_digits(currency)
    return f"{to_major(amount, currency):,.{digits}f} {currency}"


def allocate(amount: int, weights: Sequence[int]) -> list[int]:
    """Split ``amount`` into integer parts proportional to ``weights``.

    Largest remainder method: each part gets the floor of its exact share, and
    the minor units left over go one each to the parts with the largest
    fractional remainders, ties to the earlier part. The parts always sum to
    ``amount``. This is the same rule the pricing service uses to spread an
    order-level discount over the lines (``contracts/pricing-rules.md``).

    Negative amounts are split like positive ones and negated, so allocation
    is symmetric. Weights must be non-negative and, unless ``amount`` is zero,
    not all zero.
    """
    if any(w < 0 for w in weights):
        raise ValueError("weights must be non-negative")
    if amount < 0:
        return [-part for part in allocate(-amount, weights)]
    total_weight = sum(weights)
    if total_weight == 0:
        if amount:
            raise ValueError("cannot allocate a non-zero amount over zero weights")
        return [0] * len(weights)
    shares = [divmod(amount * w, total_weight) for w in weights]
    parts = [quotient for quotient, _ in shares]
    leftover = amount - sum(parts)
    by_remainder = sorted(range(len(weights)), key=lambda i: (-shares[i][1], i))
    for i in by_remainder[:leftover]:
        parts[i] += 1
    return parts
