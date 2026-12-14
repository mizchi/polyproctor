// Package zones maps a destination region code to its shipping zone and currency.
//
// Region codes are ISO 3166: "US-XX" for a U.S. state (or "US-DC"), and a bare country code for
// the countries outside the U.S. that the shop ships to. Codes are case-sensitive.
//
// All orders leave from the warehouse in Sacramento, California, so U.S. zones grow with the
// distance from there:
//
//	1  West coast and neighbours: CA NV OR WA AZ UT ID
//	2  Mountain and central states: MT WY CO NM ND SD NE KS OK TX MN IA MO AR LA
//	3  Everything farther east, plus DC, and the non-contiguous states AK and HI
//	4  Canada and Mexico
//	5  Europe: Germany, France, and Great Britain
//	6  Japan
//
// Each destination is charged in its own currency: USD in the U.S., EUR in Germany and France,
// GBP in Great Britain, JPY in Japan, CAD in Canada and MXN in Mexico.
package zones

import (
	"errors"
	"fmt"
	"strings"
)

// Zone is a shipping zone. Higher zones are farther from the warehouse.
type Zone int

// The shipping zones.
const (
	USWest       Zone = 1
	USCentral    Zone = 2
	USEast       Zone = 3
	NorthAmerica Zone = 4
	Europe       Zone = 5
	Japan        Zone = 6
)

// Destination is a region the shop ships to.
type Destination struct {
	// Code is the region code as given, e.g. "US-CA" or "JP".
	Code string
	// Country is the ISO 3166-1 alpha-2 country code, e.g. "US".
	Country string
	Zone    Zone
	// Currency is the ISO 4217 code prices are quoted in.
	Currency string
}

// ErrUnknownDestination is returned for a region code the shop does not ship to.
var ErrUnknownDestination = errors.New("unknown destination")

// usStates maps the state part of "US-XX" codes to their zone.
var usStates = map[string]Zone{
	"CA": USWest, "NV": USWest, "OR": USWest, "WA": USWest, "AZ": USWest, "UT": USWest, "ID": USWest,

	"MT": USCentral, "WY": USCentral, "CO": USCentral, "NM": USCentral, "ND": USCentral,
	"SD": USCentral, "NE": USCentral, "KS": USCentral, "OK": USCentral, "TX": USCentral,
	"MN": USCentral, "IA": USCentral, "MO": USCentral, "AR": USCentral, "LA": USCentral,

	"WI": USEast, "IL": USEast, "MI": USEast, "IN": USEast, "OH": USEast, "KY": USEast,
	"TN": USEast, "MS": USEast, "AL": USEast, "GA": USEast, "FL": USEast, "SC": USEast,
	"NC": USEast, "VA": USEast, "WV": USEast, "MD": USEast, "DE": USEast, "PA": USEast,
	"NJ": USEast, "NY": USEast, "CT": USEast, "RI": USEast, "MA": USEast, "VT": USEast,
	"NH": USEast, "ME": USEast, "DC": USEast, "AK": USEast, "HI": USEast,
}

// countries maps the non-U.S. destinations to their zone and currency.
var countries = map[string]struct {
	zone     Zone
	currency string
}{
	"CA": {NorthAmerica, "CAD"},
	"MX": {NorthAmerica, "MXN"},
	"DE": {Europe, "EUR"},
	"FR": {Europe, "EUR"},
	"GB": {Europe, "GBP"},
	"JP": {Japan, "JPY"},
}

// Lookup returns the destination for a region code. A code the shop does not ship to returns an
// error wrapping ErrUnknownDestination.
func Lookup(code string) (Destination, error) {
	if state, ok := strings.CutPrefix(code, "US-"); ok {
		if zone, ok := usStates[state]; ok {
			return Destination{Code: code, Country: "US", Zone: zone, Currency: "USD"}, nil
		}
	} else if c, ok := countries[code]; ok {
		return Destination{Code: code, Country: code, Zone: c.zone, Currency: c.currency}, nil
	}
	return Destination{}, fmt.Errorf("%w %q", ErrUnknownDestination, code)
}
