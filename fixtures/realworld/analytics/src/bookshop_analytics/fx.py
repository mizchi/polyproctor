"""Currency conversion with a fixed rate table.

Finance closes the books at fixed planning rates rather than daily market
rates, so reports are reproducible: the same export always gives the same
numbers. Rates are quoted as units of the currency per one US dollar.

Conversion works on minor units and is exact in :mod:`decimal` until the
single final rounding to a whole minor unit, which is half to even (banker's
rounding), the rounding the pricing service uses everywhere. Converting
EUR to GBP goes through the USD quotes: ``amount / rate(EUR) * rate(GBP)``.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from decimal import ROUND_HALF_EVEN, Decimal
from types import MappingProxyType

from .money import UnknownCurrencyError, minor_unit_digits


@dataclass(frozen=True, slots=True)
class RateTable:
    """Units of each currency per one USD, e.g. ``{"USD": 1, "JPY": 150}``."""

    per_usd: Mapping[str, Decimal]

    def __post_init__(self) -> None:
        if self.per_usd.get("USD") != 1:
            raise ValueError("a rate table must quote USD at 1")
        for currency, rate in self.per_usd.items():
            minor_unit_digits(currency)
            if rate <= 0:
                raise ValueError(f"rate for {currency} must be positive, got {rate}")
        object.__setattr__(self, "per_usd", MappingProxyType(dict(self.per_usd)))

    def rate(self, currency: str) -> Decimal:
        """Units of ``currency`` per USD."""
        try:
            return self.per_usd[currency]
        except KeyError:
            raise UnknownCurrencyError(f"no rate for currency: {currency!r}") from None

    def convert(self, amount: int, source: str, target: str) -> int:
        """Convert ``amount`` minor units of ``source`` to minor units of ``target``.

        >>> DEFAULT_RATES.convert(1999, "USD", "JPY")  # 19.99 USD = 2998.5 JPY
        2998
        """
        if source == target:
            minor_unit_digits(source)
            return amount
        # One division, last: an exact tie such as 2998.5 stays exact and rounds to even.
        numerator = (Decimal(amount) * self.rate(target)).scaleb(minor_unit_digits(target))
        denominator = self.rate(source).scaleb(minor_unit_digits(source))
        return int((numerator / denominator).quantize(Decimal(1), rounding=ROUND_HALF_EVEN))


#: The 2025-2026 planning rates (the rates the sample export was priced with).
DEFAULT_RATES = RateTable({"USD": Decimal("1"), "EUR": Decimal("0.92"), "GBP": Decimal("0.79"), "JPY": Decimal("150")})
