from datetime import date, timedelta

import pytest

from bookshop_analytics.anomalies import Method, iqr_anomalies, zscore_anomalies

START = date(2026, 1, 1)


def _series(values):
    return [(START + timedelta(days=n), value) for n, value in enumerate(values)]


def test_zscore_flags_a_spike_against_the_whole_series():
    values = [100 + (n % 5) for n in range(60)]
    values[30] = 400
    (spike,) = zscore_anomalies(_series(values))
    assert (spike.day, spike.value, spike.method, spike.direction) == (date(2026, 1, 31), 400, Method.ZSCORE, "high")
    assert spike.expected == pytest.approx(sum(values) / 60)
    assert spike.score > 7


def test_trailing_window_finds_a_spike_the_trend_hides():
    values = [100 + 10 * n for n in range(100)]
    values[80] += 400
    series = _series(values)
    assert zscore_anomalies(series) == []  # the trend's spread swallows the spike
    (spike,) = zscore_anomalies(series, window=14)
    assert spike.day == START + timedelta(days=80)
    assert spike.expected == pytest.approx(900 - 75)


def test_iqr_finds_outliers_that_mask_each_other_for_zscore():
    values = [95, 100, 105, 98, 102] * 4 + [10_000, 9_000, 8_000, 0]
    series = _series(values)
    assert zscore_anomalies(series) == []  # three huge days inflate the deviation they are measured by
    found = iqr_anomalies(series)
    assert [(a.value, a.direction) for a in found] == [(10_000, "high"), (9_000, "high"), (8_000, "high"), (0, "low")]
    low = found[-1]
    assert (low.day, low.expected, low.method) == (START + timedelta(days=23), 100, Method.IQR)
    assert low.score == pytest.approx(-100 / 7)  # Q1 98, Q3 105


def test_flat_or_tiny_series_have_no_anomalies():
    flat = _series([250] * 40)
    assert zscore_anomalies(flat) == zscore_anomalies(flat, window=7) == iqr_anomalies(flat) == []
    assert zscore_anomalies([]) == iqr_anomalies(_series([5])) == []
