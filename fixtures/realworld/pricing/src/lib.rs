//! The bookshop's pricing engine.
//!
//! [`quote_json`] is what `pricing quote` runs: it validates a request
//! ([`request`]), works out the discounts ([`discount`]) and the tax
//! ([`tax`]), and assembles the [`Quote`] ([`quote`]). The rules are
//! `contracts/pricing-rules.md`, the wire format `contracts/README.md`.
//!
//! All amounts are integers in the currency's minor unit ([`money`]).

pub mod category;
pub mod date;
pub mod discount;
pub mod money;
pub mod quote;
pub mod region;
pub mod request;
pub mod tax;

pub use quote::{price, Quote, QuoteLine};
pub use request::{QuoteRequest, RequestError};

/// Parses, validates and prices a JSON request body.
pub fn quote_json(body: &[u8]) -> Result<Quote, RequestError> {
    QuoteRequest::from_json(body).map(|request| price(&request))
}
