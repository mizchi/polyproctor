//! The quote: every line priced, and the order's totals.

use serde::Serialize;

use crate::discount::{self, Coupon, RejectedCoupon};
use crate::region::Currency;
use crate::request::QuoteRequest;
use crate::tax;

/// The priced order, as `pricing quote` prints it.
///
/// The order's subtotal, discount and tax are the sums of its lines', and
/// `total_cents = subtotal_cents - discount_cents + tax_cents + shipping_cents`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Quote {
    pub currency: Currency,
    /// In request order.
    pub lines: Vec<QuoteLine>,
    pub subtotal_cents: i64,
    pub discount_cents: i64,
    pub tax_cents: i64,
    pub shipping_cents: i64,
    pub total_cents: i64,
    pub applied_coupons: Vec<Coupon>,
    pub rejected_coupons: Vec<RejectedCoupon>,
}

/// One priced line: `total_cents = subtotal_cents - discount_cents + tax_cents`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteLine {
    pub sku: String,
    pub qty: i64,
    pub unit_price_cents: i64,
    pub subtotal_cents: i64,
    pub discount_cents: i64,
    pub tax_cents: i64,
    pub total_cents: i64,
}

/// Prices a request.
pub fn price(request: &QuoteRequest) -> Quote {
    let discounts = discount::discounts(request);
    let lines: Vec<QuoteLine> = request
        .items
        .iter()
        .zip(discounts.lines)
        .map(|(item, discount)| {
            let subtotal = item.subtotal_cents();
            debug_assert!((0..=subtotal).contains(&discount), "line discount out of bounds");
            let tax = tax::tax_cents(subtotal - discount, tax::rate(request.region, item.category));
            QuoteLine {
                sku: item.sku.clone(),
                qty: item.qty,
                unit_price_cents: item.unit_price_cents,
                subtotal_cents: subtotal,
                discount_cents: discount,
                tax_cents: tax,
                total_cents: subtotal - discount + tax,
            }
        })
        .collect();

    let sum = |field: fn(&QuoteLine) -> i64| lines.iter().map(field).sum::<i64>();
    let subtotal_cents = sum(|line| line.subtotal_cents);
    let discount_cents = sum(|line| line.discount_cents);
    let tax_cents = sum(|line| line.tax_cents);
    Quote {
        currency: request.currency(),
        subtotal_cents,
        discount_cents,
        tax_cents,
        shipping_cents: request.shipping_cents,
        total_cents: subtotal_cents - discount_cents + tax_cents + request.shipping_cents,
        lines,
        applied_coupons: discounts.applied,
        rejected_coupons: discounts.rejected,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn price_json(request: serde_json::Value) -> serde_json::Value {
        let request = QuoteRequest::from_json(request.to_string().as_bytes()).unwrap();
        serde_json::to_value(price(&request)).unwrap()
    }

    #[test]
    fn prices_the_contract_example() {
        let quote = price_json(json!({
            "region": "US-CA",
            "currency": "USD",
            "date": "2026-12-14",
            "items": [{ "sku": "bk-011", "category": "fiction", "unitPriceCents": 1999, "qty": 2 }],
            "coupons": ["SAVE10"],
            "shippingCents": 599
        }));
        assert_eq!(
            quote,
            json!({
                "currency": "USD",
                "lines": [{
                    "sku": "bk-011", "qty": 2, "unitPriceCents": 1999, "subtotalCents": 3998,
                    "discountCents": 400, "taxCents": 261, "totalCents": 3859
                }],
                "subtotalCents": 3998,
                "discountCents": 400,
                "taxCents": 261,
                "shippingCents": 599,
                "totalCents": 4458,
                "appliedCoupons": ["SAVE10"],
                "rejectedCoupons": []
            })
        );
    }

    #[test]
    fn shipping_is_added_but_not_taxed() {
        let request = |shipping: i64| {
            json!({
                "region": "JP",
                "currency": "JPY",
                "date": "2026-12-14",
                "items": [{ "sku": "bk-011", "category": "fiction", "unitPriceCents": 3000, "qty": 1 }],
                "coupons": ["OLD5"],
                "shippingCents": shipping
            })
        };
        let free = price_json(request(0));
        let shipped = price_json(request(1200));
        assert_eq!(free["taxCents"], 300);
        assert_eq!(shipped["taxCents"], 300);
        assert_eq!(free["totalCents"], 3300);
        assert_eq!(shipped["totalCents"], 4500);
        assert_eq!(
            shipped["rejectedCoupons"],
            json!([{ "code": "OLD5", "reason": "expired" }])
        );
    }
}
