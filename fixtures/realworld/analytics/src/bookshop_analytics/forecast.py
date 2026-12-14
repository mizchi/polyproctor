"""Baseline revenue forecasts and rolling-origin backtesting.

Three deliberately simple models, the baselines any fancier model has to beat:

* :class:`MovingAverage`: the mean of the last ``window`` observations;
* :class:`SimpleExponentialSmoothing`: a level updated as
  ``level = alpha * y + (1 - alpha) * level``, started at the first observation;
* :class:`SeasonalNaive`: the value one season (7 days for daily data) back.

The first two forecast a flat line; seasonal naive repeats the last season.

:func:`backtest` evaluates a model the way it would have been used: for each
forecast origin it fits on the history before the origin only, forecasts the
next ``horizon`` values and compares them with what happened. The origin then
moves forward by ``step`` (a rolling origin), and the errors of every fold
are pooled into one MAPE and one sMAPE.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol


class Forecaster(Protocol):
    """A model that forecasts the next ``horizon`` values of a series."""

    @property
    def name(self) -> str: ...

    def forecast(self, history: Sequence[float], horizon: int) -> list[float]: ...


def _check_horizon(history: Sequence[float], horizon: int, needed: int) -> None:
    if horizon < 1:
        raise ValueError("horizon must be at least 1")
    if len(history) < needed:
        raise ValueError(f"need at least {needed} observation(s), got {len(history)}")


@dataclass(frozen=True, slots=True)
class MovingAverage:
    """Flat forecast at the mean of the last ``window`` observations."""

    window: int

    def __post_init__(self) -> None:
        if self.window < 1:
            raise ValueError("window must be at least 1")

    @property
    def name(self) -> str:
        return f"moving average ({self.window})"

    def forecast(self, history: Sequence[float], horizon: int) -> list[float]:
        _check_horizon(history, horizon, self.window)
        level = math.fsum(history[-self.window :]) / self.window
        return [level] * horizon


@dataclass(frozen=True, slots=True)
class SimpleExponentialSmoothing:
    """Flat forecast at an exponentially weighted level, ``0 < alpha <= 1``."""

    alpha: float

    def __post_init__(self) -> None:
        if not 0 < self.alpha <= 1:
            raise ValueError("alpha must be in (0, 1]")

    @property
    def name(self) -> str:
        return f"exponential smoothing (alpha={self.alpha:g})"

    def forecast(self, history: Sequence[float], horizon: int) -> list[float]:
        _check_horizon(history, horizon, 1)
        level = history[0]
        for value in history[1:]:
            level += self.alpha * (value - level)
        return [level] * horizon


@dataclass(frozen=True, slots=True)
class SeasonalNaive:
    """Each forecast repeats the observation one season earlier."""

    season_length: int = 7

    def __post_init__(self) -> None:
        if self.season_length < 1:
            raise ValueError("season_length must be at least 1")

    @property
    def name(self) -> str:
        return f"seasonal naive ({self.season_length})"

    def forecast(self, history: Sequence[float], horizon: int) -> list[float]:
        _check_horizon(history, horizon, self.season_length)
        last_season = history[-self.season_length :]
        return [last_season[h % self.season_length] for h in range(horizon)]


def _check_lengths(actual: Sequence[float], predicted: Sequence[float]) -> None:
    if len(actual) != len(predicted):
        raise ValueError(f"{len(actual)} actual value(s) but {len(predicted)} prediction(s)")
    if not actual:
        raise ValueError("no values to compare")


def mape(actual: Sequence[float], predicted: Sequence[float]) -> float | None:
    """Mean absolute percentage error, in percent.

    Points whose actual value is zero have no percentage error and are left
    out; ``None`` when every actual value is zero.
    """
    _check_lengths(actual, predicted)
    terms = [abs(a - p) / abs(a) for a, p in zip(actual, predicted, strict=True) if a != 0]
    return 100 * math.fsum(terms) / len(terms) if terms else None


def smape(actual: Sequence[float], predicted: Sequence[float]) -> float:
    """Symmetric MAPE, ``mean(2|a - p| / (|a| + |p|))`` in percent (0 to 200).

    A point where both the actual and the prediction are zero is a perfect
    forecast and counts as 0.
    """
    _check_lengths(actual, predicted)
    terms = [2 * abs(a - p) / (abs(a) + abs(p)) if a or p else 0.0 for a, p in zip(actual, predicted, strict=True)]
    return 100 * math.fsum(terms) / len(terms)


@dataclass(frozen=True, slots=True)
class BacktestResult:
    """Pooled errors of one model over every fold of a backtest."""

    model: str
    folds: int
    mape: float | None
    smape: float


def backtest(
    series: Sequence[float], model: Forecaster, *, initial: int, horizon: int, step: int = 1
) -> BacktestResult:
    """Rolling-origin evaluation of ``model`` on ``series``.

    The first origin is after ``initial`` observations; every fold forecasts
    ``horizon`` values, and only folds with a full horizon of actuals count.
    """
    if initial < 1 or horizon < 1 or step < 1:
        raise ValueError("initial, horizon and step must be at least 1")
    origins = range(initial, len(series) - horizon + 1, step)
    if not origins:
        raise ValueError(f"series of {len(series)} is too short for initial={initial}, horizon={horizon}")
    actual: list[float] = []
    predicted: list[float] = []
    for origin in origins:
        actual.extend(series[origin : origin + horizon])
        predicted.extend(model.forecast(series[:origin], horizon))
    return BacktestResult(model.name, len(origins), mape(actual, predicted), smape(actual, predicted))


def best_model(results: Sequence[BacktestResult]) -> BacktestResult:
    """The result with the lowest sMAPE (ties: the earlier result)."""
    if not results:
        raise ValueError("no backtest results")
    return min(results, key=lambda r: r.smape)
