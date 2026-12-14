import csv
from decimal import Decimal

from bookshop_analytics.orders import LoadResult, Rejection
from bookshop_analytics.report import build_report, render_summary, write_report

FILES = [
    "summary.md",
    "revenue_by_month.csv",
    "revenue_by_week.csv",
    "revenue_by_day.csv",
    "revenue_by_category.csv",
    "revenue_by_region.csv",
    "products.csv",
    "copurchase_pairs.csv",
    "cohort_retention.csv",
    "forecast_backtest.csv",
    "forecast.csv",
    "anomalies.csv",
]


def _rows(path):
    with open(path, encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle))


def test_written_tables_reconcile_with_the_summary(sample, tmp_path):
    report = build_report(sample)
    written = write_report(report, tmp_path / "out")
    assert [p.name for p in written] == FILES
    for name in (
        "revenue_by_month.csv",
        "revenue_by_week.csv",
        "revenue_by_day.csv",
        "revenue_by_category.csv",
        "revenue_by_region.csv",
        "products.csv",
    ):
        assert sum(Decimal(row["revenue"]) for row in _rows(tmp_path / "out" / name)) == Decimal("41495.46"), name
    cohorts = _rows(tmp_path / "out" / "cohort_retention.csv")
    assert (cohorts[0]["m0"], cohorts[-1]["m0"], cohorts[-1]["m1"]) == ("1.0000", "1.0000", "")
    summary = (tmp_path / "out" / "summary.md").read_text(encoding="utf-8")
    assert "| net revenue | 41,495.46 USD |" in summary
    assert "| orders cancelled (excluded) | 80 |" in summary
    assert "Next 7 days by exponential smoothing (alpha=0.1):" in summary


def test_jpy_report_has_whole_yen_converted_per_order(sample, tmp_path):
    write_report(build_report(sample, currency="JPY"), tmp_path)
    # Converted per order, then added up: one yen more than converting the USD total (1803396).
    assert _rows(tmp_path / "revenue_by_region.csv")[0] == {
        "region": "US-CA",
        "orders": "139",
        "units": "447",
        "revenue": "1803397",
    }
    assert all(row["revenue"].isdigit() for row in _rows(tmp_path / "products.csv"))
    assert "| net revenue | 6,224,302 JPY |" in (tmp_path / "summary.md").read_text(encoding="utf-8")


def test_small_export_with_rejections_still_reports(order):
    loaded = LoadResult(
        orders=(order(order_id="ord_000001"), order(order_id="ord_000002", status="cancelled")),
        rejections=(Rejection(3, "ord_000003", ("duplicate orderId",)),),
    )
    report = build_report(loaded)
    assert (len(report.sales), report.net_revenue, report.forecast.model) == (1, 3998, None)
    summary = render_summary(report)
    assert "Not enough history (fewer than 35 days)." in summary
    assert "- line 3 (ord_000003): duplicate orderId" in summary
