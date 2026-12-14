import random
from fractions import Fraction

from bookshop_analytics.orders import parse_order
from bookshop_analytics.products import PairStats, Rank, co_purchase_pairs, top_sellers
from bookshop_analytics.revenue import collect_sales

FICTION, COMICS = "fiction", "comics"


def test_top_sellers_break_ties_deterministically(order):
    sales = collect_sales(
        [
            order(order_id="ord_000001", lines=[("bk-003", FICTION, 2, 500), ("bk-002", FICTION, 2, 500)]),
            order(order_id="ord_000002", lines=[("bk-001", FICTION, 2, 900), ("bk-004", COMICS, 1, 2000)]),
        ]
    )
    # bk-001..003 sell 2 units each: more revenue first, then sku
    assert [p.sku for p in top_sellers(sales, Rank.UNITS)] == ["bk-001", "bk-002", "bk-003", "bk-004"]
    assert [p.sku for p in top_sellers(sales, Rank.REVENUE, limit=2)] == ["bk-004", "bk-001"]
    best = top_sellers(sales, Rank.REVENUE, limit=1)[0]
    assert (best.title, best.category, best.orders, best.units, best.revenue) == ("Title of bk-004", COMICS, 1, 1, 2000)


def test_co_purchase_support_confidence_and_lift(order):
    baskets = [["bk-001", "bk-002"], ["bk-001", "bk-002", "bk-003"], ["bk-001"], ["bk-002", "bk-003"], ["bk-004"]]
    sales = collect_sales(
        [
            order(order_id=f"ord_{n:06d}", lines=[(sku, FICTION, 1, 1000) for sku in basket])
            for n, basket in enumerate(baskets, start=1)
        ]
    )
    assert co_purchase_pairs(sales, min_orders=2) == [
        PairStats("bk-002", "bk-003", 2, Fraction(2, 5), Fraction(2, 3), Fraction(1), Fraction(5, 3)),
        PairStats("bk-001", "bk-002", 2, Fraction(2, 5), Fraction(2, 3), Fraction(2, 3), Fraction(10, 9)),
    ]
    one_offs = co_purchase_pairs(sales, min_orders=1)
    assert [(p.a, p.b) for p in one_offs] == [("bk-002", "bk-003"), ("bk-001", "bk-002"), ("bk-001", "bk-003")]


def test_rankings_do_not_depend_on_input_order(synthetic):
    sales = collect_sales(parse_order(r) for r in synthetic(400, seed=11))
    shuffled = sales[:]
    random.Random(3).shuffle(shuffled)
    assert top_sellers(shuffled, Rank.UNITS) == top_sellers(sales, Rank.UNITS)
    assert co_purchase_pairs(shuffled, min_orders=2) == co_purchase_pairs(sales, min_orders=2)


def test_basket_analysis_finds_the_planted_pair_in_twenty_thousand_orders(synthetic):
    sales = collect_sales(parse_order(r) for r in synthetic(20_000, seed=2026))
    pairs = co_purchase_pairs(sales, min_orders=20)
    top = pairs[0]
    assert (top.a, top.b) == ("bk-007", "bk-042")
    assert top.lift > 5
    assert min(top.confidence_ab, top.confidence_ba) > Fraction(2, 5)
    assert len(pairs) > 1000
    assert all(p.lift < 2 for p in pairs[1:])
