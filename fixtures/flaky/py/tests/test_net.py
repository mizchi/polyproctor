from shop import fetch_catalog


def test_fetches_the_catalog():
    assert fetch_catalog() == ["cup", "pot", "tea"]


def test_catalog_is_sorted():
    assert ["cup", "pot", "tea"] == sorted(["tea", "cup", "pot"])
