//! Invariants over many random requests. The generator is seeded, so every
//! run checks the same requests, and a failure prints the request it broke on.

use pricing::category::Category;
use pricing::discount::Coupon;
use pricing::money::{allocate, mul_div_half_even};
use pricing::region::Region;
use pricing::request::{WireItem, WireRequest};
use pricing::{price, tax, Quote, QuoteRequest};

/// SplitMix64: tiny, fast and plenty random for spreading test inputs.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform in `lo..=hi` (the modulo bias is irrelevant here).
    fn int(&mut self, lo: i64, hi: i64) -> i64 {
        let span = u64::try_from(hi - lo + 1).unwrap();
        lo + i64::try_from(self.next() % span).unwrap()
    }

    fn chance(&mut self, percent: u64) -> bool {
        self.next() % 100 < percent
    }

    fn pick<T: Copy>(&mut self, items: &[T]) -> T {
        items[usize::try_from(self.next() % items.len() as u64).unwrap()]
    }

    fn shuffle<T>(&mut self, items: &mut [T]) {
        for i in (1..items.len()).rev() {
            let j = usize::try_from(self.int(0, i64::try_from(i).unwrap())).unwrap();
            items.swap(i, j);
        }
    }
}

const REGIONS: [(&str, &str); 8] = [
    ("US-CA", "USD"),
    ("US-NY", "USD"),
    ("US-OR", "USD"),
    ("US-TX", "USD"),
    ("DE", "EUR"),
    ("FR", "EUR"),
    ("GB", "GBP"),
    ("JP", "JPY"),
];
const CATEGORIES: [&str; 5] = ["fiction", "nonfiction", "children", "comics", "textbook"];
/// Days around the edges of the coupons' validity windows.
const DATES: [&str; 12] = [
    "2024-12-31",
    "2025-01-01",
    "2025-03-01",
    "2025-06-30",
    "2025-07-01",
    "2026-11-30",
    "2026-12-01",
    "2026-12-14",
    "2027-02-28",
    "2027-03-01",
    "2027-12-31",
    "2028-01-01",
];
const CODES: [&str; 7] = ["FICTION2", "WINTER25", "SAVE10", "OLD5", "FIVEOFF", "SAVE20", "save10"];

fn random_request(rng: &mut Rng) -> WireRequest {
    let (region, currency) = rng.pick(&REGIONS);
    let items = (1..=rng.int(1, 8))
        .map(|n| WireItem {
            sku: format!("bk-{n:03}"),
            category: rng.pick(&CATEGORIES).to_string(),
            unit_price_cents: match rng.int(0, 9) {
                0 => 0,
                1 => rng.int(1, 9),
                _ => rng.int(100, 15_000),
            },
            qty: if rng.chance(20) { rng.int(5, 99) } else { rng.int(1, 4) },
        })
        .collect();
    let coupons = (0..rng.int(0, 4)).map(|_| rng.pick(&CODES).to_string()).collect();
    WireRequest {
        region: region.to_string(),
        currency: currency.to_string(),
        date: rng.pick(&DATES).to_string(),
        items,
        coupons: Some(coupons),
        shipping_cents: Some(rng.int(0, 2000)),
    }
}

fn price_wire(wire: &WireRequest) -> Quote {
    let request = QuoteRequest::try_from(wire.clone()).unwrap_or_else(|err| panic!("{err}: {wire:?}"));
    price(&request)
}

fn coupons(wire: &WireRequest) -> &[String] {
    wire.coupons.as_deref().unwrap_or_default()
}

fn with_coupons(wire: &WireRequest, coupons: Vec<String>) -> WireRequest {
    WireRequest {
        coupons: Some(coupons),
        ..wire.clone()
    }
}

/// Everything in a quote but the coupon lists.
fn amounts(quote: &Quote) -> (Vec<pricing::QuoteLine>, [i64; 5]) {
    let totals = [
        quote.subtotal_cents,
        quote.discount_cents,
        quote.tax_cents,
        quote.shipping_cents,
        quote.total_cents,
    ];
    (quote.lines.clone(), totals)
}

#[test]
fn totals_are_the_sums_of_the_lines() {
    let mut rng = Rng(1);
    for _ in 0..20_000 {
        let wire = random_request(&mut rng);
        let quote = price_wire(&wire);
        assert_eq!(quote.currency.code(), wire.currency, "{wire:?}");
        assert_eq!(quote.lines.len(), wire.items.len(), "{wire:?}");
        for (line, item) in quote.lines.iter().zip(&wire.items) {
            assert_eq!((line.sku.as_str(), line.qty), (item.sku.as_str(), item.qty), "{wire:?}");
            assert_eq!(line.subtotal_cents, item.unit_price_cents * item.qty, "{wire:?}");
            assert_eq!(
                line.total_cents,
                line.subtotal_cents - line.discount_cents + line.tax_cents,
                "{wire:?}"
            );
        }
        let sum = |field: fn(&pricing::QuoteLine) -> i64| quote.lines.iter().map(field).sum::<i64>();
        assert_eq!(quote.subtotal_cents, sum(|line| line.subtotal_cents), "{wire:?}");
        assert_eq!(quote.discount_cents, sum(|line| line.discount_cents), "{wire:?}");
        assert_eq!(quote.tax_cents, sum(|line| line.tax_cents), "{wire:?}");
        assert_eq!(quote.shipping_cents, wire.shipping_cents.unwrap(), "{wire:?}");
        assert_eq!(
            quote.total_cents,
            quote.subtotal_cents - quote.discount_cents + quote.tax_cents + quote.shipping_cents,
            "{wire:?}"
        );
    }
}

#[test]
fn discounts_and_tax_stay_within_bounds() {
    let mut rng = Rng(2);
    for _ in 0..30_000 {
        let wire = random_request(&mut rng);
        let quote = price_wire(&wire);
        let region = Region::parse(&wire.region).unwrap();
        for (line, item) in quote.lines.iter().zip(&wire.items) {
            assert!((0..=line.subtotal_cents).contains(&line.discount_cents), "{wire:?}");
            let rate = tax::rate(region, Category::parse(&item.category).unwrap());
            let taxable = line.subtotal_cents - line.discount_cents;
            assert_eq!(
                line.tax_cents,
                mul_div_half_even(taxable, rate, tax::RATE_SCALE),
                "{wire:?}"
            );
            assert!(line.total_cents >= 0, "{wire:?}");
        }
    }
}

#[test]
fn repeated_coupons_change_nothing() {
    let mut rng = Rng(3);
    for _ in 0..3_000 {
        let wire = random_request(&mut rng);
        let mut repeats = coupons(&wire).to_vec();
        rng.shuffle(&mut repeats);
        let repeated = with_coupons(&wire, [coupons(&wire), &repeats].concat());
        assert_eq!(price_wire(&repeated), price_wire(&wire), "{repeated:?}");
    }
}

#[test]
fn every_distinct_coupon_is_applied_or_rejected_once_in_order() {
    let mut rng = Rng(4);
    for _ in 0..3_000 {
        let wire = random_request(&mut rng);
        let quote = price_wire(&wire);
        let context = || format!("{wire:?}\n{quote:?}");
        let (mut applied, mut rejected) = (
            quote.applied_coupons.iter().peekable(),
            quote.rejected_coupons.iter().peekable(),
        );
        let mut seen = Vec::new();
        for code in coupons(&wire) {
            if seen.contains(code) {
                continue;
            }
            seen.push(code.clone());
            if applied.next_if(|coupon| coupon.code() == code).is_none() {
                assert!(
                    rejected.next_if(|rejection| &rejection.code == code).is_some(),
                    "{code}: {}",
                    context()
                );
            }
        }
        assert!(applied.next().is_none() && rejected.next().is_none(), "{}", context());
        let percent_coupons = quote
            .applied_coupons
            .iter()
            .filter(|coupon| matches!(coupon, Coupon::Save10 | Coupon::Old5))
            .count();
        assert!(percent_coupons <= 1, "{}", context());
    }
}

#[test]
fn coupon_order_changes_no_amount() {
    let mut rng = Rng(5);
    for _ in 0..3_000 {
        let wire = random_request(&mut rng);
        // With both order percent coupons, the first one given wins.
        let drop = if rng.chance(50) { "OLD5" } else { "SAVE10" };
        let kept: Vec<String> = coupons(&wire).iter().filter(|code| *code != drop).cloned().collect();
        let mut shuffled = kept.clone();
        rng.shuffle(&mut shuffled);
        let (wire, reordered) = (with_coupons(&wire, kept), with_coupons(&wire, shuffled));
        assert_eq!(
            amounts(&price_wire(&reordered)),
            amounts(&price_wire(&wire)),
            "{wire:?}\n{reordered:?}"
        );
    }
}

#[test]
fn appending_a_coupon_never_lowers_the_discount() {
    let mut rng = Rng(6);
    for _ in 0..3_000 {
        let wire = random_request(&mut rng);
        let more = with_coupons(&wire, [coupons(&wire), &[rng.pick(&CODES).to_string()]].concat());
        let (before, after) = (price_wire(&wire), price_wire(&more));
        assert!(
            after.discount_cents >= before.discount_cents,
            "{more:?}\n{before:?}\n{after:?}"
        );
    }
}

#[test]
fn allocation_is_exact_and_by_largest_remainder() {
    let mut rng = Rng(7);
    for _ in 0..50_000 {
        let weights: Vec<i64> = (0..rng.int(1, 8))
            .map(|_| if rng.chance(15) { 0 } else { rng.int(1, 20_000) })
            .collect();
        let sum: i64 = weights.iter().sum();
        let total = if sum == 0 { 0 } else { rng.int(0, sum) };
        let parts = allocate(total, &weights);
        let context = || format!("allocate({total}, {weights:?}) = {parts:?}");
        assert_eq!(parts.iter().sum::<i64>(), total, "{}", context());

        let floors_and_remainders: Vec<(i64, i64)> = weights
            .iter()
            .map(|&weight| {
                if sum == 0 {
                    (0, 0)
                } else {
                    (total * weight / sum, total * weight % sum)
                }
            })
            .collect();
        for (i, (&part, &(floor, remainder))) in parts.iter().zip(&floors_and_remainders).enumerate() {
            assert!(part == floor || part == floor + 1, "{}", context());
            assert!(part <= weights[i], "{}", context());
            // A part that got a leftover unit beats every part that did not.
            if part == floor + 1 {
                for (j, (&other, &(other_floor, other_remainder))) in
                    parts.iter().zip(&floors_and_remainders).enumerate()
                {
                    if other == other_floor {
                        assert!(
                            remainder > other_remainder || (remainder == other_remainder && i < j),
                            "{}",
                            context()
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn rounding_is_to_nearest_with_ties_to_even() {
    let mut rng = Rng(8);
    let fractions = [
        (1, 2),
        (5, 100),
        (10, 100),
        (25, 100),
        (6250, 100_000),
        (7250, 100_000),
        (8875, 100_000),
    ];
    for _ in 0..20_000 {
        let amount = rng.int(0, 1_000_000_000_000);
        let (numerator, denominator) = rng.pick(&fractions);
        let rounded = mul_div_half_even(amount, numerator, denominator);
        let error = i128::from(rounded) * i128::from(denominator) - i128::from(amount) * i128::from(numerator);
        assert!(
            2 * error.abs() <= i128::from(denominator),
            "{amount} * {numerator} / {denominator} = {rounded}"
        );
        if 2 * error.abs() == i128::from(denominator) {
            assert_eq!(rounded % 2, 0, "{amount} * {numerator} / {denominator} = {rounded}");
        }
    }
}
