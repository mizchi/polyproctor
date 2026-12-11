package stock

import "testing"

func TestRestockAdds(t *testing.T) {
	if got := Restock(1); got != 11 {
		t.Fatalf("Restock(1) = %d, want 11", got)
	}
}

func TestSurvivesConcurrentUpdates(t *testing.T) {
	if got := ConcurrentTake(10, 2, 3); got != 5 {
		t.Fatalf("an update was lost: %d, want 5", got)
	}
}

func TestTakesNothing(t *testing.T) {
	if got := ConcurrentTake(4, 0, 0); got != 4 {
		t.Fatalf("ConcurrentTake(4, 0, 0) = %d, want 4", got)
	}
}
