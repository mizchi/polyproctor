//! Calendar dates as requests carry them (`YYYY-MM-DD`).

/// A day of the proleptic Gregorian calendar. Orders chronologically.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Date {
    // Field order matters: the derived `Ord` compares year, then month, then day.
    year: u16,
    month: u8,
    day: u8,
}

impl Date {
    /// A date written in the code, such as a coupon's last valid day. Not
    /// checked; [`Date::parse`] is for dates from outside.
    pub(crate) const fn ymd(year: u16, month: u8, day: u8) -> Date {
        Date { year, month, day }
    }

    /// Parses exactly `YYYY-MM-DD` (four-digit year, two-digit month and day)
    /// naming a day that exists: `2027-02-29` is `None`, `2028-02-29` is not.
    pub fn parse(text: &str) -> Option<Date> {
        let bytes = text.as_bytes();
        if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
            return None;
        }
        let year = u16::try_from(digits(&bytes[0..4])?).ok()?;
        let month = u8::try_from(digits(&bytes[5..7])?).ok()?;
        let day = u8::try_from(digits(&bytes[8..10])?).ok()?;
        let exists = (1..=12).contains(&month) && (1..=days_in_month(year, month)).contains(&day);
        exists.then_some(Date { year, month, day })
    }
}

/// The value of a run of ASCII digits; `None` if any byte is not one.
fn digits(bytes: &[u8]) -> Option<u32> {
    bytes.iter().try_fold(0, |value, &byte| {
        byte.is_ascii_digit().then(|| value * 10 + u32::from(byte - b'0'))
    })
}

fn days_in_month(year: u16, month: u8) -> u8 {
    match month {
        2 if is_leap_year(year) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

fn is_leap_year(year: u16) -> bool {
    year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_days_that_exist_and_orders_them() {
        assert_eq!(Date::parse("2026-12-14"), Some(Date::ymd(2026, 12, 14)));
        assert_eq!(Date::parse("2028-02-29"), Some(Date::ymd(2028, 2, 29)));
        assert_eq!(Date::parse("2000-02-29"), Some(Date::ymd(2000, 2, 29)));
        assert!(Date::ymd(2026, 11, 30) < Date::ymd(2026, 12, 1));
        assert!(Date::ymd(2026, 12, 31) < Date::ymd(2027, 1, 1));
        assert!(Date::ymd(2027, 2, 28) < Date::ymd(2027, 3, 1));
    }

    #[test]
    fn rejects_other_shapes_and_impossible_days() {
        for text in [
            "",
            "2026-1-14",
            "2026/12/14",
            "20261214",
            "2026-12-14T00:00:00Z",
            " 2026-12-14",
            "2026-+1-14",
            "2026-13-01",
            "2026-00-10",
            "2026-12-00",
            "2026-04-31",
            "2027-02-29",
            "1900-02-29",
        ] {
            assert_eq!(Date::parse(text), None, "{text:?}");
        }
    }
}
