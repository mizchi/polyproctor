"""The prep list: how many of each item, per station, and when each station starts."""

import csv
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta
from io import StringIO

from kitchen.menu import STATIONS, load_menu


@dataclass(frozen=True)
class Task:
    station: str
    sku: str
    qty: int
    start: datetime


def read_orders(text: str) -> Counter[str]:
    """quantities by sku from an orders export (CSV with columns order_id, sku, qty)"""
    counts: Counter[str] = Counter()
    for row in csv.DictReader(StringIO(text)):
        qty = int(row["qty"])
        if qty < 1:
            raise ValueError(f"order {row['order_id']}: bad quantity {qty}")
        counts[row["sku"]] += qty
    return counts


def prep_list(counts: Counter[str], ready_by: datetime, batch: int = 4) -> list[Task]:
    """tasks per station, each started early enough to be ready by ready_by; a station cooks batch at a time"""
    menu = load_menu()
    tasks: list[Task] = []
    for sku, qty in sorted(counts.items()):
        item = menu.get(sku)
        if item is None:
            raise KeyError(f"not on the menu: {sku}")
        rounds = -(-qty // batch)
        tasks.append(Task(item["station"], sku, qty, ready_by - timedelta(minutes=rounds * item["prepMinutes"])))
    return sorted(tasks, key=lambda t: (STATIONS.index(t.station), t.start))


def by_station(tasks: list[Task]) -> dict[str, list[Task]]:
    out: dict[str, list[Task]] = defaultdict(list)
    for t in tasks:
        out[t.station].append(t)
    return dict(out)


def render(tasks: list[Task]) -> str:
    """the printed list: a section per station, earliest start first"""
    lines = []
    for station, ts in by_station(tasks).items():
        lines.append(f"[{station}]")
        lines += [f"  {t.start:%H:%M}  {t.qty:>3} x {t.sku}" for t in sorted(ts, key=lambda t: t.start)]
    return "\n".join(lines)
