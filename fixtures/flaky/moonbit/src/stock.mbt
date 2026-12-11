// Stock keeping. probes/flaky-sim.ts breaks RESTOCK for a few runs (a real failure, not a flake).

///|
/// How many items a restock adds.
pub const RESTOCK : Int = 10

///|
pub fn restock(stock : Int) -> Int {
  stock + RESTOCK
}

///|
/// The clock's last digit stands in for the scheduling of two threads.
pub fn race() -> Int {
  (@env.now() % 10UL).to_int()
}

///|
/// Two updates at once lose one 20% of the time.
pub fn concurrent_take(stock : Int, a : Int, b : Int) -> Int {
  if race() < 2 {
    stock - a
  } else {
    stock - a - b
  }
}
