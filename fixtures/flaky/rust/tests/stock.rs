use proctor_flaky_fixture::{concurrent_take, restock};

#[test]
fn stock_survives_concurrent_updates() {
    assert_eq!(concurrent_take(10, 2, 3), 5, "an update was lost");
}

#[test]
fn restock_twice() {
    assert_eq!(restock(restock(0)), 20);
}

#[test]
fn takes_nothing() {
    assert_eq!(concurrent_take(4, 0, 0), 4);
}
