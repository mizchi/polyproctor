// Package packing puts the units of an order into shipping boxes.
//
// Boxes are filled by first-fit decreasing on weight: units are taken heaviest first, and each goes
// into the first open box it still fits in, or into a new box. It needs at most 11/9 of the
// optimal number of boxes plus one.
package packing

import (
	"cmp"
	"errors"
	"fmt"
	"slices"
)

// Item is one physical unit, e.g. one copy of a book.
type Item struct {
	SKU         string
	WeightGrams int
}

// Box is a packed box.
type Box struct {
	// Items are the units in the box, in the order they were put in.
	Items []Item
	// ContentGrams is the weight of the items, without the packaging.
	ContentGrams int
}

// Shipment is the result of packing an order.
type Shipment struct {
	Boxes []Box
	// WeightGrams is the gross weight: the items plus the packaging of every box.
	WeightGrams int
}

// Packer packs items into boxes of one size.
type Packer struct {
	// CapacityGrams is the most a box holds, not counting its packaging.
	CapacityGrams int
	// PackagingGrams is the weight of one empty box with its filling material.
	PackagingGrams int
}

// Standard is the box the warehouse ships in.
var Standard = Packer{CapacityGrams: 10_000, PackagingGrams: 200}

// ErrNoItems is returned when there is nothing to pack.
var ErrNoItems = errors.New("packing: no items")

// OversizeError is returned for an item heavier than a box holds.
type OversizeError struct {
	Item          Item
	CapacityGrams int
}

func (e *OversizeError) Error() string {
	return fmt.Sprintf("packing: sku %q weighs %d g, more than a box holds (%d g)", e.Item.SKU, e.Item.WeightGrams, e.CapacityGrams)
}

// Pack packs the items. The result depends only on the multiset of items, not on their order.
func (p Packer) Pack(items []Item) (Shipment, error) {
	if len(items) == 0 {
		return Shipment{}, ErrNoItems
	}
	for _, it := range items {
		if it.WeightGrams <= 0 {
			return Shipment{}, fmt.Errorf("packing: sku %q has non-positive weight %d g", it.SKU, it.WeightGrams)
		}
		if it.WeightGrams > p.CapacityGrams {
			return Shipment{}, &OversizeError{Item: it, CapacityGrams: p.CapacityGrams}
		}
	}

	sorted := slices.Clone(items)
	slices.SortFunc(sorted, func(a, b Item) int {
		return cmp.Or(cmp.Compare(b.WeightGrams, a.WeightGrams), cmp.Compare(a.SKU, b.SKU))
	})

	var boxes []Box
	for _, it := range sorted {
		i := slices.IndexFunc(boxes, func(b Box) bool { return b.ContentGrams+it.WeightGrams <= p.CapacityGrams })
		if i < 0 {
			boxes = append(boxes, Box{})
			i = len(boxes) - 1
		}
		boxes[i].Items = append(boxes[i].Items, it)
		boxes[i].ContentGrams += it.WeightGrams
	}

	s := Shipment{Boxes: boxes}
	for _, b := range boxes {
		s.WeightGrams += b.ContentGrams + p.PackagingGrams
	}
	return s, nil
}
