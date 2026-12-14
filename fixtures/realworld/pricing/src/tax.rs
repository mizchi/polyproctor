//! Tax: the rate table and the tax of a line. Shipping is not taxed.

use crate::category::Category;
use crate::money::mul_div_half_even;
use crate::region::Region;

/// Rates are in thousandths of a percent: a rate over this is a fraction.
pub const RATE_SCALE: i64 = 100_000;

/// The tax rate for `category` in `region`, in thousandths of a percent
/// (7250 is 7.25%).
pub fn rate(region: Region, category: Category) -> i64 {
    match (region, category) {
        (Region::UsCa, _) => 7250,
        (Region::UsNy, _) => 8875,
        (Region::UsOr, _) => 0,
        (Region::UsTx, Category::Textbook) => 0,
        (Region::UsTx, _) => 6250,
        (Region::De, _) => 7000,
        (Region::Fr, _) => 5500,
        (Region::Gb, Category::Comics) => 20000,
        (Region::Gb, _) => 0,
        (Region::Jp, _) => 10000,
    }
}

/// The tax on a line's taxable amount (its subtotal less its discount):
/// `taxable * rate / 100000`, rounded half to even.
pub fn tax_cents(taxable: i64, rate: i64) -> i64 {
    mul_div_half_even(taxable, rate, RATE_SCALE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rates_follow_the_table_in_the_pricing_rules() {
        // fiction, nonfiction, children, comics, textbook
        let table = [
            (Region::UsCa, [7250, 7250, 7250, 7250, 7250]),
            (Region::UsNy, [8875, 8875, 8875, 8875, 8875]),
            (Region::UsOr, [0, 0, 0, 0, 0]),
            (Region::UsTx, [6250, 6250, 6250, 6250, 0]),
            (Region::De, [7000, 7000, 7000, 7000, 7000]),
            (Region::Fr, [5500, 5500, 5500, 5500, 5500]),
            (Region::Gb, [0, 0, 0, 20000, 0]),
            (Region::Jp, [10000, 10000, 10000, 10000, 10000]),
        ];
        for (region, rates) in table {
            for (category, expected) in Category::ALL.into_iter().zip(rates) {
                assert_eq!(rate(region, category), expected, "{region:?} {category:?}");
            }
        }
    }

    #[test]
    fn tax_rounds_half_to_even() {
        assert_eq!(tax_cents(3598, rate(Region::UsCa, Category::Fiction)), 261); // 260.855
        assert_eq!(tax_cents(3320, rate(Region::UsTx, Category::Children)), 208); // 207.5
        assert_eq!(tax_cents(10920, rate(Region::UsTx, Category::Fiction)), 682); // 682.5
        assert_eq!(tax_cents(1737, rate(Region::Gb, Category::Comics)), 347); // 347.4
        assert_eq!(tax_cents(1737, rate(Region::Gb, Category::Fiction)), 0);
    }
}
