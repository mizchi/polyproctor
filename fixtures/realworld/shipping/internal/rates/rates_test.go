package rates

import (
	"reflect"
	"testing"

	"bookshop/shipping/internal/zones"
)

func mustQuotes(t *testing.T, zone zones.Zone, currency string, grams, boxes int) []Quote {
	t.Helper()
	q, err := Quotes(zone, currency, grams, boxes)
	if err != nil {
		t.Fatalf("Quotes(zone %d, %s, %d g, %d boxes): %v", zone, currency, grams, boxes, err)
	}
	return q
}

func TestQuotesContractExample(t *testing.T) {
	got := mustQuotes(t, zones.USWest, "USD", 1_100, 1)
	want := []Quote{
		{Service: Standard, Carrier: "PostNet", CostCents: 599, BusinessDays: 4},
		{Service: Express, Carrier: "SwiftAir", CostCents: 1499, BusinessDays: 1},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("Quotes = %+v, want %+v", got, want)
	}
}

func TestQuotesChargePerStartedKilogram(t *testing.T) {
	tests := []struct {
		grams int
		kg    int64
	}{
		{1, 1}, {999, 1}, {1_000, 1}, {1_001, 2}, {1_100, 2}, {2_000, 2}, {2_001, 3}, {10_200, 11},
	}
	for _, tt := range tests {
		got := mustQuotes(t, zones.USWest, "USD", tt.grams, 1)[0].CostCents
		if want := 399 + 100*tt.kg; got != want {
			t.Errorf("standard zone 1, %d g: %d cents, want %d (%d kg)", tt.grams, got, want, tt.kg)
		}
	}
}

func TestQuotesChargeExtraBoxes(t *testing.T) {
	tests := []struct {
		name              string
		zone              zones.Zone
		currency          string
		grams, boxes      int
		standard, express int64
	}{
		// 399 + 150 x 21 + 300 x 2, and 1299 + 300 x 21 + 600 x 2
		{"three boxes to New York", zones.USEast, "USD", 20_800, 3, 4_149, 8_799},
		// 1200 + 400 x 11 + 800, and 3800 + 900 x 11 + 1800
		{"two boxes to Japan", zones.Japan, "JPY", 10_400, 2, 6_400, 15_500},
		// 799 + 200 x 11 + 450, and 2199 + 450 x 11 + 900
		{"two boxes to Great Britain", zones.Europe, "GBP", 10_400, 2, 3_449, 8_049},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			q := mustQuotes(t, tt.zone, tt.currency, tt.grams, tt.boxes)
			if q[0].CostCents != tt.standard || q[1].CostCents != tt.express {
				t.Errorf("costs = %d, %d; want %d, %d", q[0].CostCents, q[1].CostCents, tt.standard, tt.express)
			}
		})
	}
}

func TestCarriersPerZone(t *testing.T) {
	tests := []struct {
		zone              zones.Zone
		currency          string
		standard, express string
	}{
		{zones.USWest, "USD", "PostNet", "SwiftAir"},
		{zones.USCentral, "USD", "PostNet", "SwiftAir"},
		{zones.USEast, "USD", "PostNet", "SwiftAir"},
		{zones.NorthAmerica, "CAD", "AmeriLink", "SwiftAir"},
		{zones.Europe, "EUR", "EuroParcel", "SwiftAir Global"},
		{zones.Japan, "JPY", "Pacific Mail", "SwiftAir Global"},
	}
	for _, tt := range tests {
		q := mustQuotes(t, tt.zone, tt.currency, 500, 1)
		if q[0].Service != Standard || q[0].Carrier != tt.standard || q[1].Service != Express || q[1].Carrier != tt.express {
			t.Errorf("zone %d: %+v, want %s then %s", tt.zone, q, tt.standard, tt.express)
		}
	}
}

// Every destination the shop ships to must be priced in its own currency, express must be faster
// and dearer than standard, and a farther U.S. zone must be no cheaper and no faster.
func TestRateCardIsConsistent(t *testing.T) {
	shipments := []struct{ grams, boxes int }{{250, 1}, {1_100, 1}, {9_999, 1}, {20_400, 2}, {98_000, 10}}
	for _, code := range []string{"US-CA", "US-TX", "US-NY", "CA", "MX", "DE", "FR", "GB", "JP"} {
		dest, err := zones.Lookup(code)
		if err != nil {
			t.Fatal(err)
		}
		for _, s := range shipments {
			q, err := Quotes(dest.Zone, dest.Currency, s.grams, s.boxes)
			if err != nil {
				t.Errorf("%s: %v", code, err)
				continue
			}
			std, exp := q[0], q[1]
			if exp.CostCents <= std.CostCents || exp.BusinessDays >= std.BusinessDays {
				t.Errorf("%s %+v: express %+v is not dearer and faster than standard %+v", code, s, exp, std)
			}
		}
	}
	for _, s := range shipments {
		var prev []Quote
		for _, zone := range []zones.Zone{zones.USWest, zones.USCentral, zones.USEast} {
			q := mustQuotes(t, zone, "USD", s.grams, s.boxes)
			for i := range prev {
				if q[i].CostCents < prev[i].CostCents || q[i].BusinessDays < prev[i].BusinessDays {
					t.Errorf("%+v: zone %d %s %+v beats the nearer zone's %+v", s, zone, q[i].Service, q[i], prev[i])
				}
			}
			prev = q
		}
	}
}

func TestQuotesRejectsUnpricedOrInvalidShipments(t *testing.T) {
	tests := []struct {
		name         string
		zone         zones.Zone
		currency     string
		grams, boxes int
	}{
		{"currency not on the zone's card", zones.Japan, "USD", 1_000, 1},
		{"euro to Canada", zones.NorthAmerica, "EUR", 1_000, 1},
		{"unknown zone", zones.Zone(7), "USD", 1_000, 1},
		{"no weight", zones.USWest, "USD", 0, 1},
		{"no boxes", zones.USWest, "USD", 1_000, 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if q, err := Quotes(tt.zone, tt.currency, tt.grams, tt.boxes); err == nil {
				t.Errorf("Quotes = %+v, want an error", q)
			}
		})
	}
}
