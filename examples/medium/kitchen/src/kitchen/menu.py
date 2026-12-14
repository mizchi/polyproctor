"""The menu, from contracts/menu.json (the API reads the same file)."""

import json
from pathlib import Path

MENU = Path(__file__).resolve().parents[3] / "contracts" / "menu.json"
STATIONS = ("grill", "wok", "soup", "cold")


def load_menu(path: Path = MENU) -> dict[str, dict]:
    """the menu's items by sku"""
    data = json.loads(path.read_text())
    return {item["sku"]: item for item in data["items"]}
