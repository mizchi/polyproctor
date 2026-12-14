package zones

import (
	"errors"
	"testing"
)

func TestLookupUSStates(t *testing.T) {
	tests := []struct {
		code string
		zone Zone
	}{
		{"US-CA", USWest},
		{"US-OR", USWest},
		{"US-WA", USWest},
		{"US-NV", USWest},
		{"US-TX", USCentral},
		{"US-CO", USCentral},
		{"US-NY", USEast},
		{"US-FL", USEast},
		{"US-DC", USEast},
		{"US-DE", USEast},
		{"US-HI", USEast},
		{"US-AK", USEast},
	}
	for _, tt := range tests {
		t.Run(tt.code, func(t *testing.T) {
			got, err := Lookup(tt.code)
			if err != nil {
				t.Fatalf("Lookup(%q): %v", tt.code, err)
			}
			want := Destination{Code: tt.code, Country: "US", Zone: tt.zone, Currency: "USD"}
			if got != want {
				t.Errorf("Lookup(%q) = %+v, want %+v", tt.code, got, want)
			}
		})
	}
}

func TestLookupCountries(t *testing.T) {
	tests := []struct {
		code     string
		zone     Zone
		currency string
	}{
		// "CA" is Canada; California is "US-CA".
		{"CA", NorthAmerica, "CAD"},
		{"MX", NorthAmerica, "MXN"},
		// "DE" is Germany; Delaware is "US-DE".
		{"DE", Europe, "EUR"},
		{"FR", Europe, "EUR"},
		{"GB", Europe, "GBP"},
		{"JP", Japan, "JPY"},
	}
	for _, tt := range tests {
		t.Run(tt.code, func(t *testing.T) {
			got, err := Lookup(tt.code)
			if err != nil {
				t.Fatalf("Lookup(%q): %v", tt.code, err)
			}
			want := Destination{Code: tt.code, Country: tt.code, Zone: tt.zone, Currency: tt.currency}
			if got != want {
				t.Errorf("Lookup(%q) = %+v, want %+v", tt.code, got, want)
			}
		})
	}
}

func TestLookupRejectsUnknownCodes(t *testing.T) {
	for _, code := range []string{"", "US", "US-", "US-ZZ", "US-PR", "us-ca", "US-CAL", "US-US", "XX", "UK", "DE-BY", " JP", "jp"} {
		t.Run(code, func(t *testing.T) {
			got, err := Lookup(code)
			if !errors.Is(err, ErrUnknownDestination) {
				t.Fatalf("Lookup(%q) = %+v, %v; want ErrUnknownDestination", code, got, err)
			}
		})
	}
}

// Every one of the 50 states and DC must be priced, and no state may be skipped by a typo in the
// table.
func TestEveryStateHasAUSZone(t *testing.T) {
	states := []string{
		"AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA", "HI", "ID", "IL", "IN", "IA", "KS",
		"KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY",
		"NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV",
		"WI", "WY", "DC",
	}
	if len(usStates) != len(states) {
		t.Errorf("usStates has %d entries, want %d", len(usStates), len(states))
	}
	perZone := map[Zone]int{}
	for _, s := range states {
		d, err := Lookup("US-" + s)
		if err != nil {
			t.Errorf("Lookup(US-%s): %v", s, err)
			continue
		}
		if d.Zone < USWest || d.Zone > USEast {
			t.Errorf("US-%s is in zone %d, want a U.S. zone (1-3)", s, d.Zone)
		}
		perZone[d.Zone]++
	}
	want := map[Zone]int{USWest: 7, USCentral: 15, USEast: 29}
	for z, n := range want {
		if perZone[z] != n {
			t.Errorf("zone %d has %d states, want %d", z, perZone[z], n)
		}
	}
}
