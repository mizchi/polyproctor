//! A small library for proctor's cargo adapter: unit tests in the library, integration tests in tests/.
//! `spin` stands in for real work, so that the test binaries take measurable time.

/// Burns CPU for about `iters` steps and returns something the optimizer cannot drop.
pub fn spin(iters: u64) -> u64 {
    let mut x: u64 = 1;
    for i in 0..iters {
        x = x.wrapping_mul(6364136223846793005).wrapping_add(i | 1);
    }
    x
}

/// Price of `qty` items at `cents` each, with 10% off from 10 items.
pub fn total(cents: u64, qty: u64) -> u64 {
    let gross = cents * qty;
    if qty >= 10 {
        gross - gross / 10
    } else {
        gross
    }
}

/// The coupon's discount in percent, if the code is known.
pub fn coupon(code: &str) -> Option<u64> {
    match code {
        "SAVE10" => Some(10),
        "HALF" => Some(50),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn total_without_discount() {
        assert_eq!(total(250, 4), 1000);
    }

    #[test]
    fn total_with_discount() {
        assert_eq!(total(100, 10), 900);
    }

    #[test]
    fn spin_is_deterministic() {
        assert_eq!(spin(30_000_000), spin(30_000_000));
    }

    mod coupons {
        use super::super::*;

        #[test]
        fn known() {
            assert_eq!(coupon("HALF"), Some(50));
        }

        #[test]
        fn unknown() {
            assert_eq!(coupon("NOPE"), None);
        }

        #[test]
        #[ignore = "needs the coupon service"]
        fn remote() {}
    }
}
