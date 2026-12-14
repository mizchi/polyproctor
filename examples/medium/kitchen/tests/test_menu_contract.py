"""The kitchen's assumptions about contracts/menu.json, which the API and the storefront share."""

from kitchen.menu import STATIONS, load_menu


def test_every_item_has_a_station_the_kitchen_has():
    for sku, item in load_menu().items():
        assert item["station"] in STATIONS, sku


def test_prep_times_are_whole_minutes():
    for sku, item in load_menu().items():
        assert isinstance(item["prepMinutes"], int) and item["prepMinutes"] > 0, sku
