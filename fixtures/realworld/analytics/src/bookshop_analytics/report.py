"""The sales report: every analysis over one export, as Markdown and CSV.

:func:`build_report` runs the analyses and :func:`write_report` writes
``summary.md`` (for people) and one CSV per table (for spreadsheets and the
finance warehouse). Amounts in CSV files are plain decimals in major units of
the reporting currency (``1234.50``; ``1234`` for JPY); fractions such as
support or retention are decimals with four places.

Nothing in the output depends on when or where the report runs, so two runs
over the same export produce byte-identical files.
"""

from __future__ import annotations

import csv
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from fractions import Fraction
from pathlib import Path

from .anomalies import Anomaly, iqr_anomalies, zscore_anomalies
from .cohorts import Cohort, RepeatPurchase, repeat_purchase, retention_matrix
from .forecast import (
    BacktestResult,
    Forecaster,
    MovingAverage,
    SeasonalNaive,
    SimpleExponentialSmoothing,
    backtest,
    best_model,
)
from .fx import DEFAULT_RATES, RateTable
from .money import format_major, format_money
from .orders import LoadResult, Rejection
from .products import PairStats, ProductSales, Rank, co_purchase_pairs, top_sellers
from .revenue import (
    Bucket,
    Period,
    Sale,
    by_category,
    by_period,
    by_region,
    collect_sales,
    counts_as_revenue,
    daily_series,
    total_revenue,
)

#: Days forecast ahead, and the horizon of each backtest fold.
FORECAST_HORIZON = 7
#: Backtest folds: one per week over the last half year.
BACKTEST_FOLDS = 26
#: Fewest days of history a model is fitted on.
MIN_HISTORY = 28
#: Candidate models; the one with the lowest backtest sMAPE makes the forecast.
MODELS: tuple[Forecaster, ...] = (
    MovingAverage(7),
    MovingAverage(28),
    SimpleExponentialSmoothing(0.1),
    SimpleExponentialSmoothing(0.3),
    SeasonalNaive(7),
)
#: Anomalies: z-score against the trailing four weeks, and Tukey's "far out" fences.
ANOMALY_WINDOW = 28
ANOMALY_THRESHOLD = 3.0
ANOMALY_IQR_K = 3.0
#: Co-purchase pairs need this many orders to be reported.
MIN_PAIR_ORDERS = 3


@dataclass(frozen=True, slots=True)
class Forecast:
    """Backtest of every candidate model, and the forecast of the best one."""

    backtests: list[BacktestResult]
    model: str | None
    days: list[tuple[date, float]]


@dataclass(frozen=True, slots=True)
class Report:
    """Results of every analysis, in the reporting ``currency``."""

    currency: str
    orders_loaded: int
    rejections: tuple[Rejection, ...]
    excluded: dict[str, int]  # orders left out of revenue, per status
    sales: tuple[Sale, ...]
    by_month: list[Bucket]
    by_week: list[Bucket]
    by_day: list[Bucket]
    by_category: list[Bucket]
    by_region: list[Bucket]
    products: list[ProductSales]  # every sku, ranked by revenue
    top_by_units: list[ProductSales]
    pairs: list[PairStats]
    cohorts: list[Cohort]
    repeat: RepeatPurchase
    forecast: Forecast
    anomalies: list[Anomaly]

    @property
    def net_revenue(self) -> int:
        """Net revenue of all sales, minor units of ``currency``."""
        return total_revenue(self.sales)

    @property
    def units(self) -> int:
        """Books sold."""
        return sum(sale.order.units for sale in self.sales)


def forecast_daily(series: Sequence[tuple[date, int]]) -> Forecast:
    """Backtest :data:`MODELS` on the last :data:`BACKTEST_FOLDS` weeks and forecast with the best."""
    values = [float(value) for _, value in series]
    if len(values) < MIN_HISTORY + FORECAST_HORIZON:
        return Forecast([], None, [])
    initial = max(MIN_HISTORY, len(values) - FORECAST_HORIZON * BACKTEST_FOLDS)
    results = [
        backtest(values, model, initial=initial, horizon=FORECAST_HORIZON, step=FORECAST_HORIZON) for model in MODELS
    ]
    best = best_model(results)
    model = next(m for m in MODELS if m.name == best.model)
    last_day = series[-1][0]
    days = [
        (last_day + timedelta(days=ahead), value)
        for ahead, value in enumerate(model.forecast(values, FORECAST_HORIZON), start=1)
    ]
    return Forecast(results, best.model, days)


def build_report(loaded: LoadResult, currency: str = "USD", rates: RateTable = DEFAULT_RATES) -> Report:
    """Run every analysis over the orders that passed validation."""
    sales = collect_sales(loaded.orders, currency, rates)
    excluded = Counter(order.status.value for order in loaded.orders if not counts_as_revenue(order))
    series = daily_series(sales)
    found = zscore_anomalies(series, threshold=ANOMALY_THRESHOLD, window=ANOMALY_WINDOW)
    found += iqr_anomalies(series, k=ANOMALY_IQR_K)
    found.sort(key=lambda a: (a.day, a.method))
    return Report(
        currency=currency,
        orders_loaded=len(loaded.orders),
        rejections=loaded.rejections,
        excluded=dict(sorted(excluded.items())),
        sales=tuple(sales),
        by_month=by_period(sales, Period.MONTH),
        by_week=by_period(sales, Period.WEEK),
        by_day=by_period(sales, Period.DAY),
        by_category=by_category(sales),
        by_region=by_region(sales),
        products=top_sellers(sales, Rank.REVENUE, limit=None),
        top_by_units=top_sellers(sales, Rank.UNITS, limit=10),
        pairs=co_purchase_pairs(sales, min_orders=MIN_PAIR_ORDERS),
        cohorts=retention_matrix(sales),
        repeat=repeat_purchase(sales),
        forecast=forecast_daily(series),
        anomalies=found,
    )


def _fraction(value: Fraction | float) -> str:
    return f"{float(value):.4f}"


def _percent(value: float) -> str:
    return f"{100 * value:.1f}%"


def _share(part: int, whole: int) -> str:
    return _percent(part / whole) if whole else "-"


def _retention_at(cohort: Cohort, months_later: int) -> str:
    if months_later >= len(cohort.active):
        return "-"
    return _percent(cohort.retention[months_later])


def _table(header: Sequence[str], rows: Sequence[Sequence[object]]) -> list[str]:
    lines = ["| " + " | ".join(header) + " |", "|" + "|".join("---" for _ in header) + "|"]
    lines += ["| " + " | ".join(str(cell) for cell in row) + " |" for row in rows]
    return lines + [""]


def render_summary(report: Report) -> str:
    """``summary.md``: the headline numbers and the top of every table."""

    def money(amount: int) -> str:
        return format_money(amount, report.currency)

    counted = len(report.sales)
    total = report.net_revenue
    lines = [
        "# Sales summary",
        "",
        f"Net merchandise revenue (subtotal - discount; no tax, no shipping) in {report.currency} at the",
        "planning rates. Cancelled and refunded orders are left out. Days are UTC.",
        "",
        "## Headline",
        "",
        *_table(
            ["metric", "value"],
            [
                ["orders loaded", report.orders_loaded],
                ["lines rejected", len(report.rejections)],
                *[[f"orders {status} (excluded)", count] for status, count in report.excluded.items()],
                ["orders counted", counted],
                ["net revenue", money(total)],
                ["average order value", money(round(total / counted)) if counted else "-"],
                ["books sold", report.units],
                ["customers", report.repeat.customers],
                ["repeat purchase rate", _percent(report.repeat.rate)],
            ],
        ),
        "## Revenue by month",
        "",
        *_table(
            ["month", "orders", "units", "revenue"],
            [[b.key, b.orders, b.units, money(b.revenue)] for b in report.by_month],
        ),
    ]
    for title, buckets in (("category", report.by_category), ("region", report.by_region)):
        lines += [
            f"## Revenue by {title}",
            "",
            *_table(
                [title, "orders", "units", "revenue", "share"],
                [[b.key, b.orders, b.units, money(b.revenue), _share(b.revenue, total)] for b in buckets],
            ),
        ]
    for title, ranked in (("revenue", report.products[:10]), ("units", report.top_by_units)):
        lines += [
            f"## Best sellers by {title}",
            "",
            *_table(
                ["#", "sku", "title", "units", "revenue"],
                [[rank, p.sku, p.title, p.units, money(p.revenue)] for rank, p in enumerate(ranked, start=1)],
            ),
        ]
    lines += [
        f"## Bought together (pairs in {MIN_PAIR_ORDERS}+ orders, by lift)",
        "",
        *_table(
            ["a", "b", "orders", "support", "conf a->b", "conf b->a", "lift"],
            [
                [
                    p.a,
                    p.b,
                    p.orders,
                    _fraction(p.support),
                    _fraction(p.confidence_ab),
                    _fraction(p.confidence_ba),
                    f"{float(p.lift):.2f}",
                ]
                for p in report.pairs[:10]
            ],
        ),
        "## Cohorts",
        "",
        "Customers by month of first order, and the share who ordered 1, 2 and 3 months later.",
        "",
        *_table(
            ["cohort", "customers", "+1", "+2", "+3"],
            [[c.month, c.customers, *(_retention_at(c, k) for k in (1, 2, 3))] for c in report.cohorts],
        ),
    ]
    lines += _forecast_section(report) + _anomaly_section(report) + _rejection_section(report)
    return "\n".join(lines).rstrip("\n") + "\n"


def _forecast_section(report: Report) -> list[str]:
    fc = report.forecast
    if not fc.backtests:
        return ["## Forecast", "", f"Not enough history (fewer than {MIN_HISTORY + FORECAST_HORIZON} days).", ""]
    return [
        "## Forecast",
        "",
        f"Daily revenue, backtested from {fc.backtests[0].folds} weekly origins with a {FORECAST_HORIZON}-day"
        " horizon. MAPE leaves out days without sales.",
        "",
        *_table(
            ["model", "MAPE", "sMAPE"],
            [[r.model, "-" if r.mape is None else f"{r.mape:.1f}%", f"{r.smape:.1f}%"] for r in fc.backtests],
        ),
        f"Next {FORECAST_HORIZON} days by {fc.model}:",
        "",
        *_table(["day", "revenue"], [[day.isoformat(), format_money(round(v), report.currency)] for day, v in fc.days]),
    ]


def _anomaly_section(report: Report) -> list[str]:
    counts = Counter(a.method.value for a in report.anomalies)
    lines = [
        "## Unusual days",
        "",
        f"{counts['zscore']} day(s) with |z| >= {ANOMALY_THRESHOLD:g} against the previous {ANOMALY_WINDOW} days;"
        f" {counts['iqr']} day(s) outside Tukey's fences with k = {ANOMALY_IQR_K:g}.",
        "",
    ]
    if not report.anomalies:
        return lines
    highest = sorted(report.anomalies, key=lambda a: (-a.value, a.day, a.method))[:10]
    return [
        *lines,
        "The highest:",
        "",
        *_table(
            ["day", "method", "revenue", "score"],
            [
                [a.day.isoformat(), a.method.value, format_money(a.value, report.currency), f"{a.score:+.1f}"]
                for a in highest
            ],
        ),
    ]


def _rejection_section(report: Report) -> list[str]:
    if not report.rejections:
        return []
    return ["## Rejected lines", "", *[f"- {r}" for r in report.rejections], ""]


def _write_csv(path: Path, header: Sequence[str], rows: Sequence[Sequence[object]]) -> Path:
    with open(path, "w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow(header)
        writer.writerows(rows)
    return path


def write_report(report: Report, out_dir: Path) -> list[Path]:
    """Write ``summary.md`` and the CSV tables into ``out_dir``; return the paths written."""
    out_dir.mkdir(parents=True, exist_ok=True)

    def amount(value: int) -> str:
        return format_major(value, report.currency)

    def buckets(name: str, key: str, rows: Sequence[Bucket]) -> Path:
        return _write_csv(
            out_dir / name,
            [key, "orders", "units", "revenue"],
            [[b.key, b.orders, b.units, amount(b.revenue)] for b in rows],
        )

    summary = out_dir / "summary.md"
    summary.write_text(render_summary(report), encoding="utf-8")
    months = max((len(c.active) for c in report.cohorts), default=0)
    return [
        summary,
        buckets("revenue_by_month.csv", "month", report.by_month),
        buckets("revenue_by_week.csv", "week", report.by_week),
        buckets("revenue_by_day.csv", "day", report.by_day),
        buckets("revenue_by_category.csv", "category", report.by_category),
        buckets("revenue_by_region.csv", "region", report.by_region),
        _write_csv(
            out_dir / "products.csv",
            ["rank", "sku", "title", "category", "orders", "units", "revenue"],
            [
                [rank, p.sku, p.title, p.category, p.orders, p.units, amount(p.revenue)]
                for rank, p in enumerate(report.products, start=1)
            ],
        ),
        _write_csv(
            out_dir / "copurchase_pairs.csv",
            ["sku_a", "sku_b", "orders", "support", "confidence_ab", "confidence_ba", "lift"],
            [
                [
                    p.a,
                    p.b,
                    p.orders,
                    _fraction(p.support),
                    _fraction(p.confidence_ab),
                    _fraction(p.confidence_ba),
                    _fraction(p.lift),
                ]
                for p in report.pairs
            ],
        ),
        _write_csv(
            out_dir / "cohort_retention.csv",
            ["cohort", "customers", *(f"m{k}" for k in range(months))],
            [
                [c.month, c.customers, *(_fraction(r) for r in c.retention), *[""] * (months - len(c.active))]
                for c in report.cohorts
            ],
        ),
        _write_csv(
            out_dir / "forecast_backtest.csv",
            ["model", "folds", "mape", "smape"],
            [
                [r.model, r.folds, "" if r.mape is None else f"{r.mape:.4f}", f"{r.smape:.4f}"]
                for r in report.forecast.backtests
            ],
        ),
        _write_csv(
            out_dir / "forecast.csv",
            ["day", "revenue"],
            [[day.isoformat(), amount(round(value))] for day, value in report.forecast.days],
        ),
        _write_csv(
            out_dir / "anomalies.csv",
            ["day", "method", "revenue", "expected", "score", "direction"],
            [
                [
                    a.day.isoformat(),
                    a.method.value,
                    amount(a.value),
                    amount(round(a.expected)),
                    f"{a.score:.4f}",
                    a.direction,
                ]
                for a in report.anomalies
            ],
        ),
    ]
