//! Quote requests: the wire format and its validation.
//!
//! [`WireRequest`] is the JSON as it arrives; [`QuoteRequest`] is a request
//! that passed the checks of the pricing rules ("Validation") and can be
//! priced. Fields the wire format does not know are ignored.

use std::collections::HashMap;
use std::fmt;

use serde::Deserialize;

use crate::category::Category;
use crate::date::Date;
use crate::region::{Currency, Region};

/// Most units of one sku in a request.
pub const MAX_QTY: i64 = 99;

/// Most the merchandise subtotal and the shipping may each be, in minor units.
///
/// The pricing rules set no upper bound. This one keeps every amount of a
/// quote (at most 1.2 × subtotal + shipping) below 2^53, so the api's
/// JavaScript reads them exactly, and keeps all arithmetic far from `i64`
/// overflow.
pub const MAX_AMOUNT: i64 = 1_000_000_000_000_000;

/// A quote request as JSON carries it, before validation.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireRequest {
    pub region: String,
    pub currency: String,
    pub date: String,
    pub items: Vec<WireItem>,
    /// Absent or `null`: no coupons.
    pub coupons: Option<Vec<String>>,
    /// Absent or `null`: no shipping charge.
    pub shipping_cents: Option<i64>,
}

/// An item of a [`WireRequest`].
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireItem {
    pub sku: String,
    pub category: String,
    pub unit_price_cents: i64,
    pub qty: i64,
}

/// A request that can be priced: every field checked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuoteRequest {
    pub(crate) region: Region,
    pub(crate) date: Date,
    pub(crate) items: Vec<LineItem>,
    /// As given, duplicates included; the discount step decides what they do.
    pub(crate) coupons: Vec<String>,
    pub(crate) shipping_cents: i64,
}

/// One sku of a request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LineItem {
    pub(crate) sku: String,
    pub(crate) category: Category,
    pub(crate) unit_price_cents: i64,
    pub(crate) qty: i64,
}

impl LineItem {
    pub(crate) fn subtotal_cents(&self) -> i64 {
        self.unit_price_cents * self.qty
    }
}

impl QuoteRequest {
    /// Parses and validates a JSON request body.
    pub fn from_json(body: &[u8]) -> Result<QuoteRequest, RequestError> {
        let wire: WireRequest = serde_json::from_slice(body).map_err(|err| RequestError::Malformed(err.to_string()))?;
        QuoteRequest::try_from(wire)
    }

    pub(crate) fn currency(&self) -> Currency {
        self.region.currency()
    }

    /// The merchandise subtotal: every line's subtotal, before discounts.
    pub(crate) fn subtotal_cents(&self) -> i64 {
        self.items.iter().map(LineItem::subtotal_cents).sum()
    }
}

impl TryFrom<WireRequest> for QuoteRequest {
    type Error = RequestError;

    /// Checks the fields in the order they are listed in the wire format and
    /// reports the first problem.
    fn try_from(wire: WireRequest) -> Result<QuoteRequest, RequestError> {
        let region = Region::parse(&wire.region).ok_or_else(|| {
            invalid(
                "region",
                format!("unknown region {:?}; expected one of {}", wire.region, region_codes()),
            )
        })?;
        let currency = region.currency().code();
        if wire.currency != currency {
            return Err(invalid(
                "currency",
                format!("{} prices in {currency}, got {:?}", region.code(), wire.currency),
            ));
        }
        let date = Date::parse(&wire.date)
            .ok_or_else(|| invalid("date", format!("expected a date YYYY-MM-DD, got {:?}", wire.date)))?;
        let items = validate_items(wire.items)?;
        let shipping_cents = wire.shipping_cents.unwrap_or(0);
        if !(0..=MAX_AMOUNT).contains(&shipping_cents) {
            return Err(invalid(
                "shippingCents",
                format!("must be between 0 and {MAX_AMOUNT}, got {shipping_cents}"),
            ));
        }
        Ok(QuoteRequest {
            region,
            date,
            items,
            coupons: wire.coupons.unwrap_or_default(),
            shipping_cents,
        })
    }
}

fn validate_items(wire_items: Vec<WireItem>) -> Result<Vec<LineItem>, RequestError> {
    if wire_items.is_empty() {
        return Err(invalid("items", "at least one item is required".to_string()));
    }
    let mut first_index_of_sku: HashMap<String, usize> = HashMap::new();
    let mut items = Vec::with_capacity(wire_items.len());
    // Summed wide: a unit price may be up to i64::MAX before this check.
    let mut subtotal: i128 = 0;
    for (index, wire) in wire_items.into_iter().enumerate() {
        let field = |name: &str| format!("items[{index}].{name}");
        if wire.sku.is_empty() {
            return Err(invalid(&field("sku"), "must not be empty".to_string()));
        }
        if let Some(first) = first_index_of_sku.get(&wire.sku) {
            return Err(invalid(
                &field("sku"),
                format!("duplicate sku {:?} (also items[{first}])", wire.sku),
            ));
        }
        let category = Category::parse(&wire.category).ok_or_else(|| {
            invalid(
                &field("category"),
                format!(
                    "unknown category {:?}; expected one of {}",
                    wire.category,
                    category_codes()
                ),
            )
        })?;
        if wire.unit_price_cents < 0 {
            return Err(invalid(
                &field("unitPriceCents"),
                format!("must be >= 0, got {}", wire.unit_price_cents),
            ));
        }
        if !(1..=MAX_QTY).contains(&wire.qty) {
            return Err(invalid(
                &field("qty"),
                format!("must be between 1 and {MAX_QTY}, got {}", wire.qty),
            ));
        }
        subtotal += i128::from(wire.unit_price_cents) * i128::from(wire.qty);
        first_index_of_sku.insert(wire.sku.clone(), index);
        items.push(LineItem {
            sku: wire.sku,
            category,
            unit_price_cents: wire.unit_price_cents,
            qty: wire.qty,
        });
    }
    if subtotal > i128::from(MAX_AMOUNT) {
        return Err(invalid(
            "items",
            format!("merchandise subtotal {subtotal} exceeds {MAX_AMOUNT}"),
        ));
    }
    Ok(items)
}

fn region_codes() -> String {
    Region::ALL.map(Region::code).join(", ")
}

fn category_codes() -> String {
    Category::ALL.map(Category::code).join(", ")
}

fn invalid(field: &str, message: String) -> RequestError {
    RequestError::Invalid {
        field: field.to_string(),
        message,
    }
}

/// Why a request cannot be priced. `pricing quote` exits 2 with it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RequestError {
    /// Not JSON, or not of the request's shape: a missing field, a wrong type.
    Malformed(String),
    /// A field holds a value the pricing rules do not accept.
    Invalid { field: String, message: String },
}

impl fmt::Display for RequestError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RequestError::Malformed(reason) => write!(f, "malformed request: {reason}"),
            RequestError::Invalid { field, message } => write!(f, "{field}: {message}"),
        }
    }
}

impl std::error::Error for RequestError {}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;

    fn parse(request: &Value) -> Result<QuoteRequest, RequestError> {
        QuoteRequest::from_json(request.to_string().as_bytes())
    }

    fn readme_request() -> Value {
        json!({
            "region": "US-CA",
            "currency": "USD",
            "date": "2026-12-14",
            "items": [{ "sku": "bk-011", "category": "fiction", "unitPriceCents": 1999, "qty": 2 }],
            "coupons": ["SAVE10"],
            "shippingCents": 599
        })
    }

    /// The `field` of the error a request with `edit` applied is rejected with.
    fn rejected_field(edit: impl FnOnce(&mut Value)) -> String {
        let mut request = readme_request();
        edit(&mut request);
        match parse(&request) {
            Err(RequestError::Invalid { field, .. }) => field,
            other => panic!("expected an invalid field for {request}, got {other:?}"),
        }
    }

    #[test]
    fn parses_a_full_request() {
        let request = parse(&readme_request()).unwrap();
        assert_eq!(request.region, Region::UsCa);
        assert_eq!(request.date, Date::ymd(2026, 12, 14));
        assert_eq!(
            request.items,
            vec![LineItem {
                sku: "bk-011".into(),
                category: Category::Fiction,
                unit_price_cents: 1999,
                qty: 2
            }]
        );
        assert_eq!(request.coupons, vec!["SAVE10".to_string()]);
        assert_eq!(request.shipping_cents, 599);
    }

    #[test]
    fn coupons_and_shipping_default_to_none() {
        for (coupons, shipping) in [(None, None), (Some(Value::Null), Some(Value::Null))] {
            let mut request = readme_request();
            let object = request.as_object_mut().unwrap();
            object.remove("coupons");
            object.remove("shippingCents");
            object.extend(coupons.map(|value| ("coupons".to_string(), value)));
            object.extend(shipping.map(|value| ("shippingCents".to_string(), value)));
            let request = parse(&request).unwrap();
            assert!(request.coupons.is_empty());
            assert_eq!(request.shipping_cents, 0);
        }
    }

    #[test]
    fn rejects_unknown_regions_and_foreign_currencies() {
        assert_eq!(rejected_field(|r| r["region"] = json!("US-WA")), "region");
        assert_eq!(rejected_field(|r| r["region"] = json!("us-ca")), "region");
        assert_eq!(rejected_field(|r| r["currency"] = json!("EUR")), "currency");
        assert_eq!(
            rejected_field(|r| {
                r["region"] = json!("JP");
                r["currency"] = json!("USD");
            }),
            "currency"
        );
        let mut request = readme_request();
        request["region"] = json!("GB");
        assert_eq!(
            parse(&request).unwrap_err().to_string(),
            r#"currency: GB prices in GBP, got "USD""#
        );
    }

    #[test]
    fn rejects_invalid_items() {
        assert_eq!(rejected_field(|r| r["items"] = json!([])), "items");
        assert_eq!(rejected_field(|r| r["items"][0]["sku"] = json!("")), "items[0].sku");
        assert_eq!(
            rejected_field(|r| r["items"][0]["category"] = json!("poetry")),
            "items[0].category"
        );
        assert_eq!(
            rejected_field(|r| r["items"][0]["unitPriceCents"] = json!(-1)),
            "items[0].unitPriceCents"
        );
        assert_eq!(rejected_field(|r| r["items"][0]["qty"] = json!(0)), "items[0].qty");
        assert_eq!(rejected_field(|r| r["items"][0]["qty"] = json!(100)), "items[0].qty");
        assert_eq!(
            rejected_field(|r| r["items"][0]["unitPriceCents"] = json!(MAX_AMOUNT / 2 + 1)),
            "items"
        );
        let mut request = readme_request();
        request["items"][0]["qty"] = json!(99);
        request["items"][0]["unitPriceCents"] = json!(0);
        assert!(parse(&request).is_ok());
    }

    #[test]
    fn rejects_a_sku_given_twice() {
        let mut request = readme_request();
        request["items"] = json!([
            { "sku": "bk-011", "category": "fiction", "unitPriceCents": 1999, "qty": 1 },
            { "sku": "bk-002", "category": "nonfiction", "unitPriceCents": 2699, "qty": 1 },
            { "sku": "bk-011", "category": "fiction", "unitPriceCents": 1999, "qty": 1 }
        ]);
        assert_eq!(
            parse(&request).unwrap_err().to_string(),
            r#"items[2].sku: duplicate sku "bk-011" (also items[0])"#
        );
    }

    #[test]
    fn rejects_bad_dates_and_shipping() {
        assert_eq!(rejected_field(|r| r["date"] = json!("2026-02-30")), "date");
        assert_eq!(rejected_field(|r| r["date"] = json!("14/12/2026")), "date");
        assert_eq!(rejected_field(|r| r["shippingCents"] = json!(-1)), "shippingCents");
        assert_eq!(
            rejected_field(|r| r["shippingCents"] = json!(MAX_AMOUNT + 1)),
            "shippingCents"
        );
    }

    #[test]
    fn rejects_bodies_that_are_not_requests() {
        let malformed = |body: &str| {
            matches!(
                QuoteRequest::from_json(body.as_bytes()),
                Err(RequestError::Malformed(_))
            )
        };
        assert!(malformed(""));
        assert!(malformed(r#"{"region": "US-CA""#));
        assert!(malformed("[]"));
        assert!(malformed(
            r#"{"region": "US-CA", "currency": "USD", "date": "2026-12-14"}"#
        ));
        let mut request = readme_request();
        request["items"][0]["qty"] = json!(1.5);
        assert!(malformed(&request.to_string()));
        request["items"][0]["qty"] = json!("2");
        assert!(malformed(&request.to_string()));
        assert!(matches!(
            QuoteRequest::from_json(b"\xff\xfe"),
            Err(RequestError::Malformed(_))
        ));
    }
}
