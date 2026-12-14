from collections import Counter
from datetime import datetime

from kitchen.prep import prep_list, render


def test_a_section_per_station_in_station_order():
    tasks = prep_list(Counter({"matcha-pudding": 2, "bento-tofu": 5, "miso-soup": 4}), datetime(2026, 12, 14, 12, 0))
    assert render(tasks).splitlines() == [
        "[wok]",
        "  11:42    5 x bento-tofu",
        "[soup]",
        "  11:57    4 x miso-soup",
        "[cold]",
        "  11:59    2 x matcha-pudding",
    ]
