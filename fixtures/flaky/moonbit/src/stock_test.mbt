///|
test "restock adds" {
  assert_eq(@src.restock(5), 15)
}

///|
test "survives concurrent updates" {
  assert_eq(@src.concurrent_take(10, 2, 3), 5)
}

///|
test "takes nothing" {
  assert_eq(@src.concurrent_take(4, 0, 0), 4)
}
