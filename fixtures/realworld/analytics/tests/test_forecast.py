import math
import random
from collections.abc import Sequence
from dataclasses import dataclass, field
from itertools import accumulate

import pytest

from bookshop_analytics.forecast import (
    MovingAverage,
    SeasonalNaive,
    SimpleExponentialSmoothing,
    backtest,
    best_model,
    mape,
    smape,
)


def test_flat_forecasts():
    assert MovingAverage(3).forecast([1, 2, 3, 4, 5], 2) == [4, 4]
    assert SimpleExponentialSmoothing(0.5).forecast([10, 20, 30], 3) == [22.5, 22.5, 22.5]
    assert SimpleExponentialSmoothing(1).forecast([10, 20, 30], 1) == [30]


@pytest.mark.parametrize(
    ("horizon", "expected"),
    [
        (3, [8, 9, 10]),
        (10, [8, 9, 10, 11, 12, 13, 14, 8, 9, 10]),
    ],
)
def test_seasonal_naive_repeats_the_last_week(horizon, expected):
    assert SeasonalNaive(7).forecast(list(range(1, 15)), horizon) == expected


def test_error_metrics():
    assert mape([100, 0, 50], [90, 10, 60]) == pytest.approx(15.0)  # the zero day is left out
    assert mape([0, 0], [1, 2]) is None
    assert smape([100, 0, 0], [90, 0, 10]) == pytest.approx(100 * (20 / 190 + 0 + 2) / 3)
    assert smape([5], [5]) == 0
    with pytest.raises(ValueError):
        smape([1, 2], [1])


def test_invalid_models_and_histories_are_rejected():
    for build in (
        lambda: MovingAverage(0),
        lambda: SimpleExponentialSmoothing(0),
        lambda: SimpleExponentialSmoothing(1.5),
    ):
        with pytest.raises(ValueError):
            build()
    with pytest.raises(ValueError, match="at least 7 observation"):
        SeasonalNaive(7).forecast([1.0, 2.0], 1)
    with pytest.raises(ValueError, match="too short"):
        backtest([1.0] * 10, MovingAverage(2), initial=8, horizon=3)


@dataclass
class Spy:
    """Records what each fold of a backtest let the model see."""

    seen: list[int] = field(default_factory=list)
    name: str = "spy"

    def forecast(self, history: Sequence[float], horizon: int) -> list[float]:
        self.seen.append(len(history))
        return [history[-1]] * horizon


def test_backtest_fits_each_fold_on_the_past_only():
    spy = Spy()
    series = [float(n) for n in range(20)]
    result = backtest(series, spy, initial=10, horizon=3, step=2)
    assert spy.seen == [10, 12, 14, 16]  # the last origin, 18, has no full horizon
    assert result.folds == 4
    # on the series 0, 1, 2, ... each fold forecasts origin - 1 for origin, origin + 1, origin + 2
    assert result.mape == pytest.approx(100 * sum((1 / o + 2 / (o + 1) + 3 / (o + 2)) for o in (10, 12, 14, 16)) / 12)


def _weekly_sales(days: int, seed: int) -> list[float]:
    """Two years of daily revenue: a trend, a strong weekly pattern and noise."""
    rng = random.Random(seed)
    weekday = [0.6, 0.7, 0.8, 0.9, 1.3, 1.6, 1.1]
    return [(500 + day * 0.5) * weekday[day % 7] * rng.uniform(0.95, 1.05) for day in range(days)]


def test_seasonal_naive_wins_a_two_year_daily_backtest():
    series = _weekly_sales(730, seed=42)
    smoothers = [SimpleExponentialSmoothing(alpha / 20) for alpha in range(1, 20)]
    models = [MovingAverage(7), MovingAverage(28), *smoothers, SeasonalNaive(7)]
    results = [backtest(series, model, initial=60, horizon=14) for model in models]
    assert {r.folds for r in results} == {657}
    assert best_model(results).model == "seasonal naive (7)"
    seasonal = results[-1]
    assert seasonal.smape < 10 < min(r.smape for r in results[:-1])
    assert seasonal.mape == pytest.approx(seasonal.smape, rel=0.1)


def test_best_smoothing_alpha_follows_how_fast_the_level_moves():
    rng = random.Random(7)
    noisy_level = [1000 + rng.gauss(0, 100) for _ in range(730)]
    random_walk = list(accumulate((rng.gauss(0, 30) for _ in range(729)), initial=1000.0))
    grid = [SimpleExponentialSmoothing(alpha / 20) for alpha in range(1, 21)]
    best = {}
    for name, series in (("noisy level", noisy_level), ("random walk", random_walk)):
        results = [backtest(series, model, initial=90, horizon=1) for model in grid]
        assert all(math.isfinite(r.smape) for r in results)
        best[name] = grid[results.index(best_model(results))].alpha
    assert best["noisy level"] <= 0.1
    assert best["random walk"] >= 0.8
