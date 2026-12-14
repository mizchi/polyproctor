//! Money arithmetic in whole minor units: half-to-even rounding and
//! largest-remainder allocation.
//!
//! Amounts are `i64` minor units (cents; yen for JPY). Intermediate products
//! are computed in `i128`, so `amount * numerator` cannot overflow.

use std::cmp::Ordering;

/// `amount * numerator / denominator`, rounded half to even (banker's
/// rounding) to a whole minor unit.
///
/// This is the only rounding the pricing rules use: percentages
/// (`10 / 100`), tax rates (`7250 / 100_000`) and halves (`1 / 2`).
///
/// # Panics
///
/// If `denominator` is not positive, or the result does not fit in an `i64`.
pub fn mul_div_half_even(amount: i64, numerator: i64, denominator: i64) -> i64 {
    assert!(denominator > 0, "denominator must be positive, got {denominator}");
    let product = i128::from(amount) * i128::from(numerator);
    let denominator = i128::from(denominator);
    let quotient = product.div_euclid(denominator);
    // 0 <= remainder < denominator, so `quotient` is the floor.
    let remainder = product.rem_euclid(denominator);
    let rounded = match (2 * remainder).cmp(&denominator) {
        Ordering::Less => quotient,
        Ordering::Greater => quotient + 1,
        // A tie: of the two neighbours, take the even one.
        Ordering::Equal => quotient + (quotient & 1),
    };
    i64::try_from(rounded).expect("rounded amount fits in an i64")
}

/// Splits `total` over `weights` in proportion to each weight, in whole minor
/// units, by the largest remainder method.
///
/// Every part first gets `floor(total * weight / sum)`; the units left over go
/// one each to the parts with the largest remainders, ties to the earlier
/// part. The parts sum to `total` exactly, and when `total <= sum` no part
/// exceeds its weight (a part with no remainder never gets a leftover unit).
///
/// # Panics
///
/// If `total` or a weight is negative, or `total` is positive while the
/// weights sum to zero.
pub fn allocate(total: i64, weights: &[i64]) -> Vec<i64> {
    assert!(total >= 0, "cannot allocate a negative total {total}");
    assert!(
        weights.iter().all(|&weight| weight >= 0),
        "cannot allocate over negative weights {weights:?}"
    );
    if total == 0 {
        return vec![0; weights.len()];
    }
    let sum: i128 = weights.iter().copied().map(i128::from).sum();
    assert!(sum > 0, "cannot allocate {total} over weights that sum to zero");

    let total = i128::from(total);
    let (mut parts, remainders): (Vec<i128>, Vec<i128>) = weights
        .iter()
        .map(|&weight| {
            let exact = total * i128::from(weight);
            (exact / sum, exact % sum)
        })
        .unzip();
    let leftover = total - parts.iter().sum::<i128>();

    let mut by_remainder: Vec<usize> = (0..parts.len()).collect();
    // A stable sort: equal remainders keep the earlier part first.
    by_remainder.sort_by(|&a, &b| remainders[b].cmp(&remainders[a]));
    let leftover = usize::try_from(leftover).expect("leftover is below the number of parts");
    for &index in &by_remainder[..leftover] {
        parts[index] += 1;
    }
    parts
        .into_iter()
        .map(|part| i64::try_from(part).expect("a part is at most the total"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounds_ties_to_even() {
        assert_eq!(mul_div_half_even(5, 1, 10), 0); // 0.5
        assert_eq!(mul_div_half_even(15, 1, 10), 2); // 1.5
        assert_eq!(mul_div_half_even(25, 1, 10), 2); // 2.5
        assert_eq!(mul_div_half_even(1999, 1, 2), 1000); // 999.5
        assert_eq!(mul_div_half_even(1105, 1, 2), 552); // 552.5
        assert_eq!(mul_div_half_even(-5, 1, 10), 0); // -0.5
        assert_eq!(mul_div_half_even(-15, 1, 10), -2); // -1.5
    }

    #[test]
    fn rounds_other_fractions_to_nearest() {
        assert_eq!(mul_div_half_even(3998, 10, 100), 400); // 399.8
        assert_eq!(mul_div_half_even(3598, 7250, 100_000), 261); // 260.855
        assert_eq!(mul_div_half_even(2069, 7250, 100_000), 150); // 150.0025
        assert_eq!(mul_div_half_even(49, 1, 100), 0); // 0.49
        assert_eq!(mul_div_half_even(-26, 1, 10), -3); // -2.6
        assert_eq!(mul_div_half_even(0, 20_000, 100_000), 0);
    }

    #[test]
    fn wide_products_do_not_overflow() {
        // i64::MAX / 5 = ...161.4
        assert_eq!(mul_div_half_even(i64::MAX, 20_000, 100_000), i64::MAX / 5);
        assert_eq!(
            mul_div_half_even(1_000_000_000_000_000, 20_000, 100_000),
            200_000_000_000_000
        );
    }

    #[test]
    fn allocation_is_exact_and_proportional() {
        assert_eq!(allocate(400, &[3998]), vec![400]);
        assert_eq!(allocate(1230, &[3000, 5100, 4200]), vec![300, 510, 420]);
        // floors 165, 100, 134; the leftover unit goes to the largest remainder.
        assert_eq!(allocate(400, &[3299, 1999, 2697]), vec![165, 100, 135]);
        assert_eq!(allocate(250, &[1599, 899, 0]), vec![160, 90, 0]);
        assert_eq!(allocate(0, &[0, 0]), vec![0, 0]);
        assert_eq!(allocate(7, &[0, 7, 0]), vec![0, 7, 0]);
    }

    #[test]
    fn allocation_ties_go_to_the_earlier_part() {
        assert_eq!(allocate(2, &[1, 1, 1]), vec![1, 1, 0]);
        assert_eq!(allocate(500, &[1259, 1259, 1259, 809]), vec![138, 137, 137, 88]);
        assert_eq!(allocate(5, &[0, 3, 3]), vec![0, 3, 2]);
    }
}
