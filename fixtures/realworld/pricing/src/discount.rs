//! Discounts: the automatic bulk discount and the coupons, applied in the
//! order of the pricing rules ("Discounts, in this order").
//!
//! 1. Bulk: 5% off every line with at least 5 units.
//! 2. Line coupons, on each line's amount after bulk: `FICTION2`, `WINTER25`.
//! 3. One order percent coupon, on what is left after 1 and 2: `SAVE10`, `OLD5`.
//! 4. Fixed coupons: `FIVEOFF`.
//!
//! Steps 1 and 2 discount lines directly; the order-level discounts of
//! steps 3 and 4 are spread over the lines by [`allocate`], in proportion to
//! each line's amount at that step. The order the coupons are given in only
//! decides which order percent coupon wins and the order of the lists in the
//! quote; it never changes the order of the steps.

use std::collections::HashSet;

use serde::{Serialize, Serializer};

use crate::category::Category;
use crate::date::Date;
use crate::money::{allocate, mul_div_half_even};
use crate::region::Currency;
use crate::request::{LineItem, QuoteRequest};

/// Lines with at least this many units get the bulk discount.
const BULK_MIN_QTY: i64 = 5;
const BULK_PERCENT: i64 = 5;
const WINTER25_PERCENT: i64 = 25;
const FIVEOFF_CENTS: i64 = 500;
/// The merchandise subtotal (before discounts) `FIVEOFF` needs.
const FIVEOFF_MIN_SUBTOTAL_CENTS: i64 = 2500;

/// A coupon the shop knows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Coupon {
    /// Every second fiction unit, by unit price descending, half price.
    Fiction2,
    /// 25% off children lines; 2026-12-01..=2027-02-28.
    Winter25,
    /// 10% off the order; 2025-01-01..=2027-12-31.
    Save10,
    /// 5% off the order; until 2025-06-30.
    Old5,
    /// 500 off an order of at least 2500 (USD only).
    FiveOff,
}

impl Coupon {
    pub const ALL: [Coupon; 5] = [
        Coupon::Fiction2,
        Coupon::Winter25,
        Coupon::Save10,
        Coupon::Old5,
        Coupon::FiveOff,
    ];

    pub fn code(self) -> &'static str {
        match self {
            Coupon::Fiction2 => "FICTION2",
            Coupon::Winter25 => "WINTER25",
            Coupon::Save10 => "SAVE10",
            Coupon::Old5 => "OLD5",
            Coupon::FiveOff => "FIVEOFF",
        }
    }

    /// The coupon with this code. Codes are case-sensitive, as the pricing
    /// rules write them: `save10` is unknown.
    pub fn from_code(code: &str) -> Option<Coupon> {
        Coupon::ALL.into_iter().find(|coupon| coupon.code() == code)
    }

    /// Whether the coupon can be used on `date`. The rules have no reason for
    /// "not valid yet", so a date before the first valid day counts as
    /// `expired` too: the coupon is not valid on that date.
    pub fn is_valid_on(self, date: Date) -> bool {
        let (first, last) = match self {
            Coupon::Winter25 => (Some(Date::ymd(2026, 12, 1)), Some(Date::ymd(2027, 2, 28))),
            Coupon::Save10 => (Some(Date::ymd(2025, 1, 1)), Some(Date::ymd(2027, 12, 31))),
            Coupon::Old5 => (None, Some(Date::ymd(2025, 6, 30))),
            Coupon::Fiction2 | Coupon::FiveOff => (None, None),
        };
        first.is_none_or(|first| first <= date) && last.is_none_or(|last| date <= last)
    }

    /// The percentage off the order, for the order percent coupons (step 3).
    fn order_percent(self) -> Option<i64> {
        match self {
            Coupon::Save10 => Some(10),
            Coupon::Old5 => Some(5),
            Coupon::Fiction2 | Coupon::Winter25 | Coupon::FiveOff => None,
        }
    }

    /// Whether the order has something the coupon applies to ("not-eligible"
    /// otherwise). A line coupon needs a line it can discount: `FICTION2` at
    /// least two fiction units (with one, no unit is a second unit),
    /// `WINTER25` a children line. An amount that comes out as zero (a free
    /// book) still counts as applied.
    fn is_eligible(self, request: &QuoteRequest) -> bool {
        match self {
            Coupon::Fiction2 => units_of(request, Category::Fiction) >= 2,
            Coupon::Winter25 => units_of(request, Category::Children) >= 1,
            Coupon::Save10 | Coupon::Old5 => true,
            Coupon::FiveOff => {
                request.currency() == Currency::Usd && request.subtotal_cents() >= FIVEOFF_MIN_SUBTOTAL_CENTS
            }
        }
    }
}

impl Serialize for Coupon {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.code())
    }
}

fn units_of(request: &QuoteRequest, category: Category) -> i64 {
    request
        .items
        .iter()
        .filter(|item| item.category == category)
        .map(|item| item.qty)
        .sum()
}

/// Why a coupon was not applied.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RejectReason {
    /// Not a code the shop knows.
    Unknown,
    /// Not valid on the order's date.
    Expired,
    /// Nothing in the order it applies to, a minimum not met, or another currency.
    NotEligible,
    /// A second order percent coupon.
    NotCombinable,
}

/// A coupon of the request that was not applied.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RejectedCoupon {
    /// The code as given.
    pub code: String,
    pub reason: RejectReason,
}

/// The discounts of a request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Discounts {
    /// The discount of every line, in request order. Each is at most the
    /// line's subtotal; the order's discount is their sum.
    pub lines: Vec<i64>,
    /// In the order given.
    pub applied: Vec<Coupon>,
    /// In the order given.
    pub rejected: Vec<RejectedCoupon>,
}

/// Works out every line's discount and which coupons apply.
pub fn discounts(request: &QuoteRequest) -> Discounts {
    let (applied, rejected) = decide_coupons(request);
    let items = &request.items;
    let subtotals: Vec<i64> = items.iter().map(LineItem::subtotal_cents).collect();
    // What is left of every line after the steps so far.
    let mut amounts = subtotals.clone();

    subtract(&mut amounts, &bulk(items));
    if applied.contains(&Coupon::Fiction2) {
        subtract(&mut amounts, &fiction2(items));
    }
    if applied.contains(&Coupon::Winter25) {
        let winter = winter25(items, &amounts);
        subtract(&mut amounts, &winter);
    }
    if let Some(percent) = applied.iter().find_map(|coupon| coupon.order_percent()) {
        let order_discount = mul_div_half_even(amounts.iter().sum(), percent, 100);
        let shares = allocate(order_discount, &amounts);
        subtract(&mut amounts, &shares);
    }
    if applied.contains(&Coupon::FiveOff) {
        // Not below 0.
        let order_discount = FIVEOFF_CENTS.min(amounts.iter().sum());
        let shares = allocate(order_discount, &amounts);
        subtract(&mut amounts, &shares);
    }

    let lines = subtotals
        .iter()
        .zip(&amounts)
        .map(|(subtotal, amount)| subtotal - amount)
        .collect();
    Discounts {
        lines,
        applied,
        rejected,
    }
}

/// Sorts the coupons into applied and rejected, in the order given. A code
/// given twice counts once: later copies are dropped. When a coupon fails
/// several checks, the first of unknown, expired, not-combinable and
/// not-eligible is the reason.
fn decide_coupons(request: &QuoteRequest) -> (Vec<Coupon>, Vec<RejectedCoupon>) {
    let mut seen = HashSet::new();
    let mut applied: Vec<Coupon> = Vec::new();
    let mut rejected = Vec::new();
    for code in &request.coupons {
        if !seen.insert(code.as_str()) {
            continue;
        }
        match check_coupon(request, code, &applied) {
            Ok(coupon) => applied.push(coupon),
            Err(reason) => rejected.push(RejectedCoupon {
                code: code.clone(),
                reason,
            }),
        }
    }
    (applied, rejected)
}

fn check_coupon(request: &QuoteRequest, code: &str, applied: &[Coupon]) -> Result<Coupon, RejectReason> {
    let coupon = Coupon::from_code(code).ok_or(RejectReason::Unknown)?;
    if !coupon.is_valid_on(request.date) {
        return Err(RejectReason::Expired);
    }
    let is_order_percent = |coupon: &Coupon| coupon.order_percent().is_some();
    if is_order_percent(&coupon) && applied.iter().any(is_order_percent) {
        return Err(RejectReason::NotCombinable);
    }
    if !coupon.is_eligible(request) {
        return Err(RejectReason::NotEligible);
    }
    Ok(coupon)
}

fn subtract(amounts: &mut [i64], discounts: &[i64]) {
    for (amount, discount) in amounts.iter_mut().zip(discounts) {
        *amount -= discount;
        debug_assert!(*amount >= 0, "a discount exceeded its line");
    }
}

/// Step 1: 5% off the subtotal of every line with at least 5 units.
fn bulk(items: &[LineItem]) -> Vec<i64> {
    items
        .iter()
        .map(|item| {
            if item.qty >= BULK_MIN_QTY {
                mul_div_half_even(item.subtotal_cents(), BULK_PERCENT, 100)
            } else {
                0
            }
        })
        .collect()
}

/// `FICTION2`: line up all fiction units by unit price, highest first; every
/// second unit is half price, a discount of half its unit price, rounded.
///
/// Units of equal price keep the order of their lines in the request (this
/// decides which line a discount lands on, never its size). The discount
/// uses the listed unit price: the bulk discount does not lower it.
fn fiction2(items: &[LineItem]) -> Vec<i64> {
    let mut fiction: Vec<usize> = (0..items.len())
        .filter(|&i| items[i].category == Category::Fiction)
        .collect();
    fiction.sort_by(|&a, &b| items[b].unit_price_cents.cmp(&items[a].unit_price_cents));

    let mut discounts = vec![0; items.len()];
    // Units lined up before the current line.
    let mut before = 0;
    for index in fiction {
        let item = &items[index];
        // The line holds units `before..before + qty` (0-based); the odd ones
        // are the second, fourth, ... units, and `n / 2` odd numbers are below n.
        let halved_units = (before + item.qty) / 2 - before / 2;
        discounts[index] = halved_units * mul_div_half_even(item.unit_price_cents, 1, 2);
        before += item.qty;
    }
    discounts
}

/// `WINTER25`: 25% off each children line's amount after bulk.
fn winter25(items: &[LineItem], amounts: &[i64]) -> Vec<i64> {
    items
        .iter()
        .zip(amounts)
        .map(|(item, &amount)| {
            if item.category == Category::Children {
                mul_div_half_even(amount, WINTER25_PERCENT, 100)
            } else {
                0
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;

    /// A request in `region` on `date` with `items` given as
    /// `(sku, category, unit price, qty)`.
    fn request(region: &str, date: &str, items: &[(&str, &str, i64, i64)], coupons: &[&str]) -> QuoteRequest {
        let currency = crate::region::Region::parse(region).unwrap().currency().code();
        let items: Vec<Value> = items
            .iter()
            .map(|&(sku, category, unit, qty)| json!({ "sku": sku, "category": category, "unitPriceCents": unit, "qty": qty }))
            .collect();
        let body = json!({ "region": region, "currency": currency, "date": date, "items": items, "coupons": coupons });
        QuoteRequest::from_json(body.to_string().as_bytes()).unwrap()
    }

    fn rejected(code: &str, reason: RejectReason) -> RejectedCoupon {
        RejectedCoupon {
            code: code.to_string(),
            reason,
        }
    }

    #[test]
    fn bulk_starts_at_five_units() {
        let order = request(
            "US-OR",
            "2026-12-14",
            &[
                ("bk-013", "children", 699, 4),
                ("bk-011", "fiction", 1999, 5),
                ("bk-018", "children", 999, 30),
            ],
            &[],
        );
        // 0; 9995 * 5% = 499.75; 29970 * 5% = 1498.5, a tie, to even.
        assert_eq!(discounts(&order).lines, vec![0, 500, 1498]);
    }

    #[test]
    fn fiction2_halves_every_second_unit_by_price() {
        let order = request(
            "US-TX",
            "2026-12-14",
            &[
                ("bk-021", "fiction", 2099, 1),
                ("bk-001", "fiction", 1699, 2),
                ("bk-025", "textbook", 5999, 1),
                ("bk-011", "fiction", 1999, 1),
            ],
            &["FICTION2"],
        );
        // Units by price: 2099, 1999, 1699, 1699; the second (1999) and the
        // fourth (1699) are half price: 999.5 -> 1000, 849.5 -> 850.
        let discounts = discounts(&order);
        assert_eq!(discounts.lines, vec![0, 850, 0, 1000]);
        assert_eq!(discounts.applied, vec![Coupon::Fiction2]);
    }

    #[test]
    fn line_coupons_need_a_line_they_apply_to() {
        let order = request(
            "US-CA",
            "2026-12-14",
            &[("bk-036", "fiction", 1599, 1), ("bk-007", "nonfiction", 1399, 3)],
            &["FICTION2", "WINTER25"],
        );
        let discounts = discounts(&order);
        assert_eq!(discounts.lines, vec![0, 0]);
        assert_eq!(
            discounts.rejected,
            vec![
                rejected("FICTION2", RejectReason::NotEligible),
                rejected("WINTER25", RejectReason::NotEligible)
            ]
        );
    }

    #[test]
    fn winter25_is_valid_from_december_to_february() {
        let items = [("bk-003", "children", 1599, 1)];
        for (date, applies) in [
            ("2026-11-30", false),
            ("2026-12-01", true),
            ("2027-02-28", true),
            ("2027-03-01", false),
        ] {
            let discounts = discounts(&request("US-OR", date, &items, &["WINTER25"]));
            if applies {
                assert_eq!(discounts.lines, vec![400], "{date}"); // 399.75
            } else {
                assert_eq!(
                    discounts.rejected,
                    vec![rejected("WINTER25", RejectReason::Expired)],
                    "{date}"
                );
            }
        }
    }

    #[test]
    fn winter25_discounts_the_amount_after_bulk() {
        let order = request("DE", "2026-12-14", &[("bk-003", "children", 1471, 6)], &["WINTER25"]);
        // 8826 - 441 (bulk, 441.3) = 8385; 25% = 2096.25 -> 2096.
        assert_eq!(discounts(&order).lines, vec![441 + 2096]);
    }

    #[test]
    fn order_percent_coupons_do_not_combine() {
        let items = [("bk-017", "nonfiction", 3299, 1)];
        let first_old5 = discounts(&request("US-NY", "2025-03-01", &items, &["OLD5", "SAVE10"]));
        assert_eq!(first_old5.applied, vec![Coupon::Old5]);
        assert_eq!(
            first_old5.rejected,
            vec![rejected("SAVE10", RejectReason::NotCombinable)]
        );
        assert_eq!(first_old5.lines, vec![165]); // 164.95

        let first_save10 = discounts(&request("US-NY", "2025-03-01", &items, &["SAVE10", "OLD5"]));
        assert_eq!(first_save10.applied, vec![Coupon::Save10]);
        assert_eq!(
            first_save10.rejected,
            vec![rejected("OLD5", RejectReason::NotCombinable)]
        );
        assert_eq!(first_save10.lines, vec![330]); // 329.9
    }

    #[test]
    fn an_expired_percent_coupon_does_not_block_another() {
        let items = [("bk-017", "nonfiction", 3299, 1)];
        let late = discounts(&request("US-NY", "2026-12-14", &items, &["OLD5", "SAVE10"]));
        assert_eq!(late.applied, vec![Coupon::Save10]);
        assert_eq!(late.rejected, vec![rejected("OLD5", RejectReason::Expired)]);

        // Expired wins over not-combinable.
        let early = discounts(&request("US-NY", "2024-12-31", &items, &["OLD5", "SAVE10"]));
        assert_eq!(early.applied, vec![Coupon::Old5]);
        assert_eq!(early.rejected, vec![rejected("SAVE10", RejectReason::Expired)]);
    }

    #[test]
    fn fiveoff_needs_usd_and_a_minimum_subtotal() {
        let fiveoff = |region: &str, items: &[(&str, &str, i64, i64)]| {
            discounts(&request(region, "2026-12-14", items, &["FIVEOFF"]))
        };
        let below = fiveoff("US-CA", &[("bk-036", "fiction", 1599, 1), ("bk-014", "comics", 899, 1)]);
        assert_eq!(below.rejected, vec![rejected("FIVEOFF", RejectReason::NotEligible)]);

        let at = fiveoff("US-CA", &[("bk-036", "fiction", 1601, 1), ("bk-014", "comics", 899, 1)]);
        assert_eq!(at.applied, vec![Coupon::FiveOff]);
        assert_eq!(at.lines, vec![320, 180]); // 500 * 1601 / 2500 = 320.2

        let euro = fiveoff("DE", &[("bk-002", "nonfiction", 2483, 2)]);
        assert_eq!(euro.rejected, vec![rejected("FIVEOFF", RejectReason::NotEligible)]);
    }

    #[test]
    fn unknown_codes_are_rejected_and_repeats_count_once() {
        let order = request(
            "US-CA",
            "2026-12-14",
            &[("bk-017", "nonfiction", 3299, 1)],
            &["save10", "SAVE10", "BOGUS", "SAVE10", "BOGUS", "FIVEOFF"],
        );
        let discounts = discounts(&order);
        assert_eq!(discounts.applied, vec![Coupon::Save10, Coupon::FiveOff]);
        assert_eq!(
            discounts.rejected,
            vec![
                rejected("save10", RejectReason::Unknown),
                rejected("BOGUS", RejectReason::Unknown)
            ]
        );
        // 329.9 -> 330, then 500.
        assert_eq!(discounts.lines, vec![830]);
    }
}
