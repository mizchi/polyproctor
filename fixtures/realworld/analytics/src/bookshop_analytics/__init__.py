"""Sales analytics for the bookshop.

Reads the api's order export (JSON Lines, one order per line in the shape of
``contracts/order.schema.json``) and turns it into revenue, product, cohort,
forecast and anomaly reports. Standard library only.

Run ``python -m bookshop_analytics --help`` for the command line.
"""

__version__ = "1.4.0"
