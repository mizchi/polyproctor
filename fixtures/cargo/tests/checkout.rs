use proctor_cargo_fixture::{coupon, spin, total};

#[test]
fn checkout_with_coupon() {
    let gross = total(500, 2);
    let off = coupon("SAVE10").unwrap();
    assert_eq!(gross - gross * off / 100, 900);
}

#[test]
fn checkout_bulk() {
    spin(60_000_000);
    assert_eq!(total(100, 20), 1800);
}

/// Passes, unless PROCTOR_FAIL_ONCE names a file that does not exist yet: then it creates it and fails,
/// so that the next attempt passes (a flaky test on demand, for proctor's retries).
#[test]
fn checkout_fails_once_on_demand() {
    if let Ok(marker) = std::env::var("PROCTOR_FAIL_ONCE") {
        let path = std::path::Path::new(&marker).join("cargo-checkout");
        if !path.exists() {
            std::fs::create_dir_all(&marker).unwrap();
            std::fs::write(&path, "").unwrap();
            panic!("first attempt fails (PROCTOR_FAIL_ONCE)");
        }
    }
}
