//! Stock keeping. probes/flaky-sim.ts breaks restock() for a few runs (a real failure, not a flake).

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};

/// How many items a restock adds.
pub const RESTOCK: u32 = 10;

pub fn restock(stock: u32) -> u32 {
    stock + RESTOCK
}

/// A number in 0..100 that differs from run to run (std's random hash keys): stands in for the
/// scheduling of two threads.
pub fn race() -> u64 {
    let mut h = RandomState::new().build_hasher();
    h.write_u64(7);
    h.finish() % 100
}

/// Two updates at once lose one 15% of the time.
pub fn concurrent_take(stock: u32, a: u32, b: u32) -> u32 {
    if race() < 15 {
        stock - a
    } else {
        stock - a - b
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restock_adds() {
        assert_eq!(restock(5), 15);
    }

    #[test]
    fn race_is_in_range() {
        assert!(race() < 100);
    }
}
