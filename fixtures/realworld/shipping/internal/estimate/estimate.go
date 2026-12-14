// Package estimate computes shipping estimates: it packs an order, prices it for each service in
// the destination's currency, and dates the delivery on the destination's business-day calendar.
//
// Transit times count business days of the destination country, starting the day after the
// order date.
package estimate

import (
	"errors"
	"fmt"
	"time"

	"bookshop/shipping/internal/calendar"
	"bookshop/shipping/internal/packing"
	"bookshop/shipping/internal/rates"
	"bookshop/shipping/internal/zones"
)

// Limits on a request.
const (
	MaxItems = 100
	MaxQty   = 99
)

// Item is an order line.
type Item struct {
	SKU         string
	WeightGrams int
	Qty         int
}

// Request asks for the shipping options of an order.
type Request struct {
	// Destination is a region code, see package zones.
	Destination string
	// Date is the order date; only its calendar day is used. It is required.
	Date  time.Time
	Items []Item
}

// Option is one way to ship the order.
type Option struct {
	Service      rates.Service
	Carrier      string
	CostCents    int64
	BusinessDays int
	ETA          time.Time
}

// Estimate is the answer to a Request.
type Estimate struct {
	Destination string
	Currency    string
	Boxes       int
	// WeightGrams is the gross weight, packaging included.
	WeightGrams int
	// Options are ordered standard, then express.
	Options []Option
}

// ValidationError reports a request that cannot be served as asked.
type ValidationError struct {
	Message string
}

func (e *ValidationError) Error() string { return e.Message }

func invalid(format string, args ...any) error {
	return &ValidationError{Message: fmt.Sprintf(format, args...)}
}

// Compute returns the estimate for a request. A request that is invalid, or that the service
// cannot serve, returns a *ValidationError; any other error is the service's fault.
func Compute(req Request) (Estimate, error) {
	if req.Destination == "" {
		return Estimate{}, invalid("destination is required")
	}
	dest, err := zones.Lookup(req.Destination)
	if err != nil {
		return Estimate{}, invalid("unknown destination %q", req.Destination)
	}
	if req.Date.IsZero() {
		return Estimate{}, invalid("date is required")
	}
	if !calendar.Covers(req.Date) {
		return Estimate{}, invalid("date %s is outside the supported range %s..%s",
			req.Date.Format(time.DateOnly), calendar.First.Format(time.DateOnly), calendar.Last.Format(time.DateOnly))
	}
	units, err := expand(req.Items)
	if err != nil {
		return Estimate{}, err
	}

	shipment, err := packing.Standard.Pack(units)
	var oversize *packing.OversizeError
	switch {
	case errors.As(err, &oversize):
		return Estimate{}, invalid("sku %q weighs %d g, more than a box holds (%d g)",
			oversize.Item.SKU, oversize.Item.WeightGrams, oversize.CapacityGrams)
	case err != nil:
		return Estimate{}, err
	}

	quotes, err := rates.Quotes(dest.Zone, dest.Currency, shipment.WeightGrams, len(shipment.Boxes))
	if err != nil {
		return Estimate{}, err
	}
	cal := calendar.For(dest.Country)
	options := make([]Option, 0, len(quotes))
	for _, q := range quotes {
		eta, err := cal.AddBusinessDays(req.Date, q.BusinessDays)
		switch {
		case errors.Is(err, calendar.ErrOutsideCoverage):
			return Estimate{}, invalid("%s delivery from %s would fall after %s, beyond the holiday calendar",
				q.Service, req.Date.Format(time.DateOnly), calendar.Last.Format(time.DateOnly))
		case err != nil:
			return Estimate{}, err
		}
		options = append(options, Option{
			Service:      q.Service,
			Carrier:      q.Carrier,
			CostCents:    q.CostCents,
			BusinessDays: q.BusinessDays,
			ETA:          eta,
		})
	}

	return Estimate{
		Destination: dest.Code,
		Currency:    dest.Currency,
		Boxes:       len(shipment.Boxes),
		WeightGrams: shipment.WeightGrams,
		Options:     options,
	}, nil
}

// expand validates the order lines and returns one packing item per unit.
func expand(items []Item) ([]packing.Item, error) {
	if len(items) == 0 {
		return nil, invalid("items must not be empty")
	}
	if len(items) > MaxItems {
		return nil, invalid("items must have at most %d entries", MaxItems)
	}
	seen := make(map[string]bool, len(items))
	var units []packing.Item
	for i, it := range items {
		switch {
		case it.SKU == "":
			return nil, invalid("items[%d].sku is required", i)
		case seen[it.SKU]:
			return nil, invalid("items[%d].sku %q appears more than once", i, it.SKU)
		case it.WeightGrams <= 0:
			return nil, invalid("items[%d].weightGrams must be positive", i)
		case it.Qty < 1 || it.Qty > MaxQty:
			return nil, invalid("items[%d].qty must be between 1 and %d", i, MaxQty)
		}
		seen[it.SKU] = true
		for range it.Qty {
			units = append(units, packing.Item{SKU: it.SKU, WeightGrams: it.WeightGrams})
		}
	}
	return units, nil
}
