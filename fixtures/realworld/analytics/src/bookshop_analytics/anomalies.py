"""Unusual days in a daily revenue series.

Two detectors with different trade-offs:

* :func:`zscore_anomalies` flags days more than ``threshold`` standard
  deviations from the mean. With ``window`` set, the mean and deviation come
  from the ``window`` days before each day only, which follows trend and
  seasonality; without it, from the whole series. A single huge day inflates
  the deviation it is measured against, so the global version can miss
  outliers in short series.
* :func:`iqr_anomalies` flags days outside Tukey's fences
  ``[Q1 - k * IQR, Q3 + k * IQR]``. Quartiles barely move when a few days are
  extreme, so it is robust to the outliers it looks for.

Both return anomalies in chronological order.
"""

from __future__ import annotations

import statistics
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from enum import StrEnum


class Method(StrEnum):
    """How an anomaly was found."""

    ZSCORE = "zscore"
    IQR = "iqr"


@dataclass(frozen=True, slots=True)
class Anomaly:
    """A day whose revenue stands out.

    ``expected`` is the baseline the day is compared with (the mean for
    z-scores, the median for IQR) and ``score`` how far off it is, signed:
    in standard deviations for z-scores, in IQRs from the median for IQR.
    """

    day: date
    value: int
    expected: float
    score: float
    method: Method

    @property
    def direction(self) -> str:
        """``"high"`` or ``"low"``."""
        return "high" if self.score > 0 else "low"


def zscore_anomalies(
    series: Sequence[tuple[date, int]], *, threshold: float = 3.0, window: int | None = None
) -> list[Anomaly]:
    """Days with ``|z| >= threshold``.

    With a ``window``, the first ``window`` days have no baseline and are not
    scored, nor are days whose baseline has no spread at all.
    """
    if threshold <= 0:
        raise ValueError("threshold must be positive")
    if window is not None and window < 2:
        raise ValueError("window must be at least 2")
    values = [value for _, value in series]
    anomalies = []
    if window is None:
        if len(values) < 2:
            return []
        mean, spread = statistics.fmean(values), statistics.pstdev(values)
        baselines = [(mean, spread)] * len(values)
        start = 0
    else:
        baselines = [
            (statistics.fmean(values[i - window : i]), statistics.pstdev(values[i - window : i]))
            for i in range(window, len(values))
        ]
        start = window
    for (day, value), (mean, spread) in zip(series[start:], baselines, strict=True):
        if spread == 0:
            continue
        z = (value - mean) / spread
        if abs(z) >= threshold:
            anomalies.append(Anomaly(day, value, mean, z, Method.ZSCORE))
    return anomalies


def iqr_anomalies(series: Sequence[tuple[date, int]], *, k: float = 1.5) -> list[Anomaly]:
    """Days outside Tukey's fences.

    Quartiles use the inclusive method (linear interpolation between the
    closest ranks, as spreadsheets do). A series with an IQR of zero has no
    spread to measure against and yields no anomalies.
    """
    if k <= 0:
        raise ValueError("k must be positive")
    values = [value for _, value in series]
    if len(values) < 2:
        return []
    q1, median, q3 = statistics.quantiles(values, n=4, method="inclusive")
    iqr = q3 - q1
    if iqr == 0:
        return []
    low, high = q1 - k * iqr, q3 + k * iqr
    return [
        Anomaly(day, value, median, (value - median) / iqr, Method.IQR)
        for day, value in series
        if value < low or value > high
    ]
