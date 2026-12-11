// Package stock keeps stock. probes/flaky-sim.ts breaks RestockBy for a few runs (a real failure,
// not a flake).
package stock

import "time"

// RestockBy is how many items a restock adds.
const RestockBy = 10

// Restock adds a restock's items.
func Restock(stock int) int {
	return stock + RestockBy
}

// race: the clock's microseconds stand in for the scheduling of two threads.
func race() int {
	return int(time.Now().UnixNano() / 1000 % 10)
}

// ConcurrentTake takes a and b at once: it loses one 20% of the time.
func ConcurrentTake(stock, a, b int) int {
	if race() < 2 {
		return stock - a
	}
	return stock - a - b
}
