"""Prices and the catalog. probes/flaky-sim.ts puts a cache in lookup() at some run: it then
returns a stale price 30% of the time (flakiness that a change brings in)."""

import random

PRICES = {"tea": 1200, "cup": 2400, "pot": 4800}


def lookup(sku):
    return PRICES[sku]


def total(items):
    return sum(lookup(s) * q for s, q in items)


def fetch_catalog():
    # the catalog service times out 10% of the time
    if random.random() < 0.1:
        raise TimeoutError("catalog service did not answer within 2s")
    return sorted(PRICES)
