package estimate

import (
	"errors"
	"fmt"
	"math/rand/v2"
	"reflect"
	"slices"
	"testing"
	"time"

	"bookshop/shipping/internal/calendar"
	"bookshop/shipping/internal/rates"
	"bookshop/shipping/internal/zones"
)

// catalogWeights are the weights of the books in the shop's catalog (contracts/catalog.json).
var catalogWeights = map[string]int{
	"bk-001": 403, "bk-002": 640, "bk-003": 509, "bk-004": 395, "bk-005": 1663, "bk-006": 753,
	"bk-007": 337, "bk-008": 204, "bk-009": 735, "bk-010": 753, "bk-011": 304, "bk-012": 481,
	"bk-013": 374, "bk-014": 752, "bk-015": 1724, "bk-016": 366, "bk-017": 564, "bk-018": 298,
	"bk-019": 900, "bk-020": 433, "bk-021": 363, "bk-022": 409, "bk-023": 337, "bk-024": 308,
	"bk-025": 1974, "bk-026": 435, "bk-027": 333, "bk-028": 318, "bk-029": 346, "bk-030": 330,
	"bk-031": 868, "bk-032": 644, "bk-033": 369, "bk-034": 421, "bk-035": 1877, "bk-036": 535,
	"bk-037": 504, "bk-038": 554, "bk-039": 540, "bk-040": 303, "bk-041": 836, "bk-042": 277,
	"bk-043": 362, "bk-044": 465, "bk-045": 2097, "bk-046": 478, "bk-047": 419, "bk-048": 487,
	"bk-049": 320, "bk-050": 310, "bk-051": 506, "bk-052": 871, "bk-053": 234, "bk-054": 628,
	"bk-055": 1023, "bk-056": 455, "bk-057": 335, "bk-058": 542, "bk-059": 777, "bk-060": 639,
}

func book(sku string, qty int) Item {
	return Item{SKU: sku, WeightGrams: catalogWeights[sku], Qty: qty}
}

func date(y int, m time.Month, d int) time.Time {
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

func TestComputeContractExample(t *testing.T) {
	got, err := Compute(Request{
		Destination: "US-CA",
		Date:        date(2026, 12, 14),
		Items:       []Item{{SKU: "bk-001", WeightGrams: 450, Qty: 2}},
	})
	if err != nil {
		t.Fatal(err)
	}
	want := Estimate{
		Destination: "US-CA",
		Currency:    "USD",
		Boxes:       1,
		WeightGrams: 1100,
		Options: []Option{
			{Service: rates.Standard, Carrier: "PostNet", CostCents: 599, BusinessDays: 4, ETA: date(2026, 12, 18)},
			{Service: rates.Express, Carrier: "SwiftAir", CostCents: 1499, BusinessDays: 1, ETA: date(2026, 12, 15)},
		},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("Compute =\n%+v\nwant\n%+v", got, want)
	}
}

// A novel and a textbook (2303 g, 2503 g packed: 3 started kg) ordered on the Monday before
// Christmas 2026, to every kind of destination.
func TestComputeOverTheHolidays(t *testing.T) {
	items := []Item{book("bk-002", 1), book("bk-005", 1)}
	tests := []struct {
		destination string
		currency    string
		standard    int64
		standardETA time.Time
		express     int64
		expressETA  time.Time
	}{
		{"US-CA", "USD", 699, date(2026, 12, 28), 1699, date(2026, 12, 22)},
		{"US-TX", "USD", 774, date(2026, 12, 29), 1949, date(2026, 12, 23)},
		{"US-NY", "USD", 849, date(2026, 12, 30), 2199, date(2026, 12, 23)},
		// Canada and Mexico: weekends only, Christmas is not skipped.
		{"CA", "CAD", 2199, date(2026, 12, 30), 4799, date(2026, 12, 24)},
		{"MX", "MXN", 32400, date(2026, 12, 30), 71900, date(2026, 12, 24)},
		{"DE", "EUR", 1649, date(2027, 1, 4), 3999, date(2026, 12, 24)},
		{"FR", "EUR", 1649, date(2027, 1, 4), 3999, date(2026, 12, 24)},
		// Boxing Day's substitute, Monday the 28th, is skipped too.
		{"GB", "GBP", 1399, date(2027, 1, 5), 3549, date(2026, 12, 24)},
		// Christmas is a working day in Japan.
		{"JP", "JPY", 2400, date(2027, 1, 5), 6500, date(2026, 12, 25)},
	}
	for _, tt := range tests {
		t.Run(tt.destination, func(t *testing.T) {
			got, err := Compute(Request{Destination: tt.destination, Date: date(2026, 12, 21), Items: items})
			if err != nil {
				t.Fatal(err)
			}
			if got.Currency != tt.currency || got.Boxes != 1 || got.WeightGrams != 2503 {
				t.Errorf("got %s, %d boxes, %d g; want %s, 1 box, 2503 g", got.Currency, got.Boxes, got.WeightGrams, tt.currency)
			}
			std, exp := got.Options[0], got.Options[1]
			if std.CostCents != tt.standard || !std.ETA.Equal(tt.standardETA) {
				t.Errorf("standard = %d, %s; want %d, %s", std.CostCents, std.ETA.Format(time.DateOnly), tt.standard, tt.standardETA.Format(time.DateOnly))
			}
			if exp.CostCents != tt.express || !exp.ETA.Equal(tt.expressETA) {
				t.Errorf("express = %d, %s; want %d, %s", exp.CostCents, exp.ETA.Format(time.DateOnly), tt.express, tt.expressETA.Format(time.DateOnly))
			}
		})
	}
}

func TestComputeSplitsHeavyOrdersIntoBoxes(t *testing.T) {
	// 12 x 1663 g + 3 x 1974 g = 25 878 g: three boxes (9248, 9978, 6652 g), 26 478 g packed.
	got, err := Compute(Request{
		Destination: "US-NY",
		Date:        date(2026, 12, 14),
		Items:       []Item{book("bk-005", 12), book("bk-025", 3)},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.Boxes != 3 || got.WeightGrams != 26_478 {
		t.Fatalf("got %d boxes, %d g; want 3 boxes, 26478 g", got.Boxes, got.WeightGrams)
	}
	// 399 + 150 x 27 + 300 x 2, and 1299 + 300 x 27 + 600 x 2
	if std, exp := got.Options[0].CostCents, got.Options[1].CostCents; std != 5_049 || exp != 10_599 {
		t.Errorf("costs = %d, %d; want 5049, 10599", std, exp)
	}
}

func TestComputeRejectsInvalidRequests(t *testing.T) {
	valid := func() Request {
		return Request{Destination: "US-CA", Date: date(2026, 12, 14), Items: []Item{book("bk-001", 1), book("bk-002", 2)}}
	}
	tooMany := valid()
	tooMany.Items = nil
	for i := range MaxItems + 1 {
		tooMany.Items = append(tooMany.Items, Item{SKU: fmt.Sprintf("sku-%d", i), WeightGrams: 300, Qty: 1})
	}
	tests := []struct {
		name   string
		modify func(*Request)
		want   string
	}{
		{"no destination", func(r *Request) { r.Destination = "" }, "destination is required"},
		{"unknown destination", func(r *Request) { r.Destination = "US-ZZ" }, `unknown destination "US-ZZ"`},
		{"lower-case destination", func(r *Request) { r.Destination = "us-ca" }, `unknown destination "us-ca"`},
		{"no date", func(r *Request) { r.Date = time.Time{} }, "date is required"},
		{"date before the calendar", func(r *Request) { r.Date = date(2024, 12, 31) }, "date 2024-12-31 is outside the supported range 2025-01-01..2027-12-31"},
		{"date after the calendar", func(r *Request) { r.Date = date(2028, 1, 1) }, "date 2028-01-01 is outside the supported range 2025-01-01..2027-12-31"},
		{"no items", func(r *Request) { r.Items = nil }, "items must not be empty"},
		{"too many items", func(r *Request) { r.Items = tooMany.Items }, "items must have at most 100 entries"},
		{"no sku", func(r *Request) { r.Items[1].SKU = "" }, "items[1].sku is required"},
		{"duplicate sku", func(r *Request) { r.Items[1].SKU = "bk-001" }, `items[1].sku "bk-001" appears more than once`},
		{"no weight", func(r *Request) { r.Items[0].WeightGrams = 0 }, "items[0].weightGrams must be positive"},
		{"negative weight", func(r *Request) { r.Items[0].WeightGrams = -403 }, "items[0].weightGrams must be positive"},
		{"no quantity", func(r *Request) { r.Items[0].Qty = 0 }, "items[0].qty must be between 1 and 99"},
		{"quantity too large", func(r *Request) { r.Items[1].Qty = 100 }, "items[1].qty must be between 1 and 99"},
		{"heavier than a box", func(r *Request) { r.Items[1].WeightGrams = 12_000 }, `sku "bk-002" weighs 12000 g, more than a box holds (10000 g)`},
		{"delivery after the calendar", func(r *Request) { r.Destination = "JP"; r.Date = date(2027, 12, 20) },
			"standard delivery from 2027-12-20 would fall after 2027-12-31, beyond the holiday calendar"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := valid()
			tt.modify(&req)
			got, err := Compute(req)
			var ve *ValidationError
			if !errors.As(err, &ve) {
				t.Fatalf("Compute = %+v, %v; want a *ValidationError", got, err)
			}
			if ve.Message != tt.want {
				t.Errorf("message = %q, want %q", ve.Message, tt.want)
			}
		})
	}
}

// Random carts of catalog books, on random dates, to every destination.
func TestComputeRandomCartsKeepInvariants(t *testing.T) {
	destinations := []string{"US-CA", "US-OR", "US-WA", "US-NV", "US-TX", "US-NY", "US-FL", "US-HI", "CA", "MX", "DE", "FR", "GB", "JP"}
	skus := make([]string, 0, len(catalogWeights))
	for sku := range catalogWeights {
		skus = append(skus, sku)
	}
	slices.Sort(skus)
	days := int(calendar.Last.Sub(calendar.First).Hours()/24) - 30 // leave room for the longest transit

	rng := rand.New(rand.NewPCG(2026, 12))
	for cart := range 12_000 {
		var items []Item
		content := 0
		for _, i := range rng.Perm(len(skus))[:1+rng.IntN(12)] {
			qty := 1 + rng.IntN(3)
			if rng.IntN(20) == 0 {
				qty = 10 + rng.IntN(90) // a class set
			}
			items = append(items, book(skus[i], qty))
			content += catalogWeights[skus[i]] * qty
		}
		req := Request{
			Destination: destinations[rng.IntN(len(destinations))],
			Date:        calendar.First.AddDate(0, 0, rng.IntN(days)),
			Items:       items,
		}

		got, err := Compute(req)
		if err != nil {
			t.Fatalf("cart %d %+v: %v", cart, req, err)
		}
		dest, _ := zones.Lookup(req.Destination)
		cal := calendar.For(dest.Country)
		desc := fmt.Sprintf("cart %d to %s on %s", cart, req.Destination, req.Date.Format(time.DateOnly))

		if got.Destination != req.Destination || got.Currency != dest.Currency {
			t.Fatalf("%s: destination %s, currency %s", desc, got.Destination, got.Currency)
		}
		if got.WeightGrams != content+200*got.Boxes {
			t.Fatalf("%s: %d g with %d boxes for %d g of books", desc, got.WeightGrams, got.Boxes, content)
		}
		if got.Boxes < (content+9_999)/10_000 {
			t.Fatalf("%s: %d boxes cannot hold %d g", desc, got.Boxes, content)
		}
		if len(got.Options) != 2 || got.Options[0].Service != rates.Standard || got.Options[1].Service != rates.Express {
			t.Fatalf("%s: options %+v", desc, got.Options)
		}
		std, exp := got.Options[0], got.Options[1]
		if exp.CostCents <= std.CostCents || exp.ETA.After(std.ETA) {
			t.Fatalf("%s: express %+v is not dearer and sooner than standard %+v", desc, exp, std)
		}
		for _, o := range got.Options {
			if !o.ETA.After(req.Date) || !cal.IsBusinessDay(o.ETA) {
				t.Fatalf("%s: %s ETA %s is not a business day after the order", desc, o.Service, o.ETA.Format(time.DateOnly))
			}
			if o.Carrier == "" || o.BusinessDays < 1 {
				t.Fatalf("%s: %s option %+v", desc, o.Service, o)
			}
		}
	}
}
