use proctor_cargo_fixture::spin;

#[test]
fn slow_one() {
    assert_ne!(spin(120_000_000), 0);
}

#[test]
fn slow_two() {
    assert_ne!(spin(120_000_000), 0);
}

#[test]
fn slow_three() {
    assert_ne!(spin(120_000_000), 0);
}
