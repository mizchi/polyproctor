# analytics

Sales analytics over the api's order export (`GET /api/export/orders.jsonl`, the shape of
`../contracts/order.schema.json`). Python 3.13, standard library only.

```sh
PYTHONPATH=src python3 -m bookshop_analytics report --orders ../contracts/orders.sample.jsonl --out out/ [--currency USD]
PYTHONPATH=src python3 -m bookshop_analytics validate ../contracts/orders.sample.jsonl
PYTHONPATH=src python3 -m pytest -q
```

`report` writes `summary.md` and CSV tables (revenue by month, week, day, category and region; products;
co-purchase pairs; cohort retention; forecast backtest and forecast; anomalies).

| module | what |
|---|---|
| `schema.py` | validator for the JSON Schema subset of the contracts (unknown keywords are an error) |
| `orders.py` | JSONL loading, schema and consistency checks, `Order` / `Item` |
| `money.py`, `fx.py` | minor units, formatting, largest-remainder allocation; fixed-rate conversion, half to even |
| `revenue.py` | which orders count, and revenue by period, category and region |
| `products.py` | best sellers, co-purchase support / confidence / lift |
| `cohorts.py` | first-order cohorts, retention matrix, repeat purchase rate |
| `forecast.py` | moving average, exponential smoothing, seasonal naive, rolling-origin backtest (MAPE, sMAPE) |
| `anomalies.py` | unusual days by z-score (global or trailing window) and by IQR fences |
| `report.py`, `__main__.py` | the report and the command line |

## Rules

- Revenue is net merchandise sales, `subtotal - discount` (no tax, no shipping), booked when the order is
  placed. `cancelled` and `refunded` orders count as zero; every analysis uses the same orders.
- Each order is converted to the reporting currency at the fixed planning rates (USD 1, EUR 0.92, GBP 0.79,
  JPY 150 per USD) and rounded half to even once, so every breakdown adds up to the total exactly. Lines get
  a share of their order by largest remainder, as in `../contracts/pricing-rules.md`.
- Days are UTC days, weeks ISO weeks (`2025-W01`), months calendar months; gaps are filled with zero.
- A line that fails the schema or the arithmetic (items = subtotal, total = subtotal - discount + tax +
  shipping, discount <= subtotal, the region's currency, one line per sku, unique `orderId`) is left out
  and listed; `validate` exits 1.
- The package ships a copy of `order.schema.json`; `tests/test_contract.py` keeps it equal to the contract.

`tests/test_performance.py` holds a wall-clock budget and can fail on a loaded machine; all other tests are
deterministic.
