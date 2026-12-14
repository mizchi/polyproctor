package packing

import (
	"errors"
	"fmt"
	"math/rand/v2"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func units(sku string, weight, qty int) []Item {
	items := make([]Item, qty)
	for i := range items {
		items[i] = Item{SKU: sku, WeightGrams: weight}
	}
	return items
}

func contents(s Shipment) [][]int {
	var out [][]int
	for _, b := range s.Boxes {
		var ws []int
		for _, it := range b.Items {
			ws = append(ws, it.WeightGrams)
		}
		out = append(out, ws)
	}
	return out
}

func TestPackContractExample(t *testing.T) {
	s, err := Standard.Pack(units("bk-001", 450, 2))
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Boxes) != 1 || s.Boxes[0].ContentGrams != 900 || s.WeightGrams != 1100 {
		t.Errorf("Pack(2 x 450 g) = %d boxes, %v content, %d g gross; want 1 box, 900 g, 1100 g", len(s.Boxes), contents(s), s.WeightGrams)
	}
}

func TestPackFirstFitDecreasing(t *testing.T) {
	p := Packer{CapacityGrams: 10, PackagingGrams: 1}
	var items []Item
	for i, w := range []int{5, 7, 5, 3, 2, 2} {
		items = append(items, Item{SKU: fmt.Sprintf("bk-%03d", i), WeightGrams: w})
	}
	s, err := p.Pack(items)
	if err != nil {
		t.Fatal(err)
	}
	// 7 opens box 1, 5 does not fit there and opens box 2, the second 5 fills box 2, 3 fills
	// box 1, and the 2s go to a third box.
	want := [][]int{{7, 3}, {5, 5}, {2, 2}}
	if got := contents(s); !reflect.DeepEqual(got, want) {
		t.Errorf("boxes = %v, want %v", got, want)
	}
	if s.WeightGrams != 24+3 {
		t.Errorf("WeightGrams = %d, want %d", s.WeightGrams, 24+3)
	}
}

func TestPackBoxCapacityIsInclusive(t *testing.T) {
	tests := []struct {
		name  string
		items []Item
		boxes int
		gross int
	}{
		{"one item of exactly the capacity", units("atlas", 10_000, 1), 1, 10_200},
		{"two halves", units("half", 5_000, 2), 1, 10_200},
		{"one gram over", append(units("half", 5_000, 1), units("over", 5_001, 1)...), 2, 10_401},
		{"a crate of textbooks", units("bk-005", 1_663, 12), 2, 12*1_663 + 400},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s, err := Standard.Pack(tt.items)
			if err != nil {
				t.Fatal(err)
			}
			if len(s.Boxes) != tt.boxes || s.WeightGrams != tt.gross {
				t.Errorf("Pack = %d boxes, %d g; want %d boxes, %d g", len(s.Boxes), s.WeightGrams, tt.boxes, tt.gross)
			}
		})
	}
}

func TestPackRejectsItemHeavierThanBox(t *testing.T) {
	items := append(units("bk-001", 450, 3), Item{SKU: "globe-xl", WeightGrams: 12_500})
	_, err := Standard.Pack(items)
	var oe *OversizeError
	if !errors.As(err, &oe) {
		t.Fatalf("Pack error = %v, want *OversizeError", err)
	}
	if oe.Item.SKU != "globe-xl" || oe.CapacityGrams != 10_000 {
		t.Errorf("OversizeError = %+v", oe)
	}
	if msg := err.Error(); !strings.Contains(msg, `"globe-xl"`) || !strings.Contains(msg, "12500 g") {
		t.Errorf("error message %q should name the sku and its weight", msg)
	}
}

func TestPackRejectsInvalidItems(t *testing.T) {
	if _, err := Standard.Pack(nil); !errors.Is(err, ErrNoItems) {
		t.Errorf("Pack(nil) error = %v, want ErrNoItems", err)
	}
	for _, w := range []int{0, -450} {
		_, err := Standard.Pack([]Item{{SKU: "bk-001", WeightGrams: 450}, {SKU: "bk-002", WeightGrams: w}})
		if err == nil || !strings.Contains(err.Error(), "bk-002") {
			t.Errorf("Pack(weight %d) error = %v, want an error naming bk-002", w, err)
		}
	}
}

func TestPackDoesNotDependOnInputOrder(t *testing.T) {
	var items []Item
	items = append(items, units("bk-005", 1_663, 3)...)
	items = append(items, units("bk-011", 304, 7)...)
	items = append(items, units("bk-025", 1_974, 4)...)
	items = append(items, units("bk-006", 753, 5)...)
	items = append(items, units("bk-010", 753, 2)...) // same weight, another sku
	original := slices.Clone(items)

	want, err := Standard.Pack(items)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(items, original) {
		t.Fatal("Pack modified its argument")
	}
	rng := rand.New(rand.NewPCG(7, 11))
	for range 50 {
		rng.Shuffle(len(items), func(i, j int) { items[i], items[j] = items[j], items[i] })
		got, err := Standard.Pack(items)
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("Pack(shuffled) = %v, want %v", contents(got), contents(want))
		}
	}
}

// randomWeight draws the weight of a unit the shop sells: mostly books, some boxed sets, a few
// heavy art books and globes.
func randomWeight(rng *rand.Rand) int {
	switch p := rng.IntN(100); {
	case p < 80:
		return 150 + rng.IntN(2_050)
	case p < 95:
		return 2_000 + rng.IntN(4_000)
	default:
		return 6_000 + rng.IntN(4_001)
	}
}

// Packs many random orders, from one book to a bookstore's restock, and checks what first-fit
// decreasing guarantees.
func TestPackRandomOrdersKeepInvariants(t *testing.T) {
	const capacity = 10_000
	rng := rand.New(rand.NewPCG(20261214, 1))
	for order := range 250 {
		n := 1 + rng.IntN(3_000)
		items := make([]Item, n)
		want := map[Item]int{}
		total := 0
		for i := range items {
			items[i] = Item{SKU: fmt.Sprintf("bk-%03d", rng.IntN(60)), WeightGrams: randomWeight(rng)}
			want[items[i]]++
			total += items[i].WeightGrams
		}

		s, err := Standard.Pack(items)
		if err != nil {
			t.Fatalf("order %d: %v", order, err)
		}

		got := map[Item]int{}
		gross := 0
		halfEmpty := 0
		for i, b := range s.Boxes {
			sum := 0
			for _, it := range b.Items {
				got[it]++
				sum += it.WeightGrams
			}
			if sum != b.ContentGrams || sum == 0 || sum > capacity {
				t.Fatalf("order %d box %d: %d items weighing %d g, ContentGrams %d", order, i, len(b.Items), sum, b.ContentGrams)
			}
			if 2*sum <= capacity {
				halfEmpty++
			}
			gross += sum + Standard.PackagingGrams
			// Boxes are opened by ever lighter items.
			if i > 0 && b.Items[0].WeightGrams > s.Boxes[i-1].Items[0].WeightGrams {
				t.Fatalf("order %d: box %d starts with %d g, heavier than box %d", order, i, b.Items[0].WeightGrams, i-1)
			}
			// No item would have fitted in an earlier box.
			lightest := b.Items[len(b.Items)-1].WeightGrams
			for j := range i {
				if s.Boxes[j].ContentGrams+lightest <= capacity {
					t.Fatalf("order %d: a %d g item in box %d fits in box %d (%d g)", order, lightest, i, j, s.Boxes[j].ContentGrams)
				}
			}
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("order %d: packed items differ from the order", order)
		}
		if gross != s.WeightGrams {
			t.Fatalf("order %d: WeightGrams = %d, want %d", order, s.WeightGrams, gross)
		}
		if lower := (total + capacity - 1) / capacity; len(s.Boxes) < lower {
			t.Fatalf("order %d: %d boxes for %d g, fewer than %d", order, len(s.Boxes), total, lower)
		}
		if halfEmpty > 1 {
			t.Fatalf("order %d: %d boxes are at most half full; first fit leaves at most one", order, halfEmpty)
		}
	}
}
