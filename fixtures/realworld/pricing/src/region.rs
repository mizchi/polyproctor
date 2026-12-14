//! Regions the shop sells to, and their currencies.

use serde::{Serialize, Serializer};

/// A region the shop sells to. It decides the currency and the tax rates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Region {
    UsCa,
    UsNy,
    UsOr,
    UsTx,
    De,
    Fr,
    Gb,
    Jp,
}

impl Region {
    pub const ALL: [Region; 8] = [
        Region::UsCa,
        Region::UsNy,
        Region::UsOr,
        Region::UsTx,
        Region::De,
        Region::Fr,
        Region::Gb,
        Region::Jp,
    ];

    /// The code requests use, such as `US-CA`.
    pub fn code(self) -> &'static str {
        match self {
            Region::UsCa => "US-CA",
            Region::UsNy => "US-NY",
            Region::UsOr => "US-OR",
            Region::UsTx => "US-TX",
            Region::De => "DE",
            Region::Fr => "FR",
            Region::Gb => "GB",
            Region::Jp => "JP",
        }
    }

    /// The region with this code (exact, case-sensitive).
    pub fn parse(code: &str) -> Option<Region> {
        Region::ALL.into_iter().find(|region| region.code() == code)
    }

    /// The currency the region prices in.
    pub fn currency(self) -> Currency {
        match self {
            Region::UsCa | Region::UsNy | Region::UsOr | Region::UsTx => Currency::Usd,
            Region::De | Region::Fr => Currency::Eur,
            Region::Gb => Currency::Gbp,
            Region::Jp => Currency::Jpy,
        }
    }
}

/// A currency. Amounts are in its minor unit: cents, or yen for JPY.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Currency {
    Usd,
    Eur,
    Gbp,
    Jpy,
}

impl Currency {
    /// The ISO 4217 code, such as `USD`.
    pub fn code(self) -> &'static str {
        match self {
            Currency::Usd => "USD",
            Currency::Eur => "EUR",
            Currency::Gbp => "GBP",
            Currency::Jpy => "JPY",
        }
    }
}

impl Serialize for Currency {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.code())
    }
}
