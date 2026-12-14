// Package rates prices a packed shipment for each shipping service.
//
// The cost of a shipment is
//
//	base + perKg × started kilograms of gross weight + extraBox × (boxes - 1)
//
// in the minor unit of the destination's currency (cents; yen for JPY). The rate card is
// published per zone, service and currency, together with the carrier and its transit time in
// business days.
package rates

import (
	"fmt"

	"bookshop/shipping/internal/zones"
)

// Service is a shipping service level.
type Service string

// The services, cheapest first.
const (
	Standard Service = "standard"
	Express  Service = "express"
)

// services is the order quotes are listed in.
var services = []Service{Standard, Express}

// Quote is the price of a shipment with one service.
type Quote struct {
	Service      Service
	Carrier      string
	CostCents    int64
	BusinessDays int
}

// tariff is the price list of a lane in one currency.
type tariff struct {
	baseCents     int64
	perKgCents    int64
	extraBoxCents int64
}

// lane is a service in a zone.
type lane struct {
	carrier      string
	businessDays int
	tariffs      map[string]tariff
}

var card = map[zones.Zone]map[Service]lane{
	zones.USWest: {
		Standard: {"PostNet", 4, map[string]tariff{"USD": {399, 100, 250}}},
		Express:  {"SwiftAir", 1, map[string]tariff{"USD": {1099, 200, 500}}},
	},
	zones.USCentral: {
		Standard: {"PostNet", 5, map[string]tariff{"USD": {399, 125, 250}}},
		Express:  {"SwiftAir", 2, map[string]tariff{"USD": {1199, 250, 500}}},
	},
	zones.USEast: {
		Standard: {"PostNet", 6, map[string]tariff{"USD": {399, 150, 300}}},
		Express:  {"SwiftAir", 2, map[string]tariff{"USD": {1299, 300, 600}}},
	},
	zones.NorthAmerica: {
		Standard: {"AmeriLink", 7, map[string]tariff{"CAD": {1299, 300, 600}, "MXN": {18900, 4500, 9000}}},
		Express:  {"SwiftAir", 3, map[string]tariff{"CAD": {2999, 600, 1200}, "MXN": {44900, 9000, 18000}}},
	},
	zones.Europe: {
		Standard: {"EuroParcel", 8, map[string]tariff{"EUR": {899, 250, 500}, "GBP": {799, 200, 450}}},
		Express:  {"SwiftAir Global", 3, map[string]tariff{"EUR": {2499, 500, 1000}, "GBP": {2199, 450, 900}}},
	},
	zones.Japan: {
		Standard: {"Pacific Mail", 10, map[string]tariff{"JPY": {1200, 400, 800}}},
		Express:  {"SwiftAir Global", 4, map[string]tariff{"JPY": {3800, 900, 1800}}},
	},
}

// Quotes prices a shipment of boxes weighing weightGrams in all (packaging included) to a zone,
// in currency. The quotes are ordered standard, then express. It is an error if the rate card has
// no price for the zone in that currency.
func Quotes(zone zones.Zone, currency string, weightGrams, boxes int) ([]Quote, error) {
	if weightGrams <= 0 || boxes <= 0 {
		return nil, fmt.Errorf("rates: invalid shipment of %d boxes weighing %d g", boxes, weightGrams)
	}
	lanes, ok := card[zone]
	if !ok {
		return nil, fmt.Errorf("rates: no lanes for zone %d", zone)
	}
	startedKg := int64((weightGrams + 999) / 1000)
	quotes := make([]Quote, 0, len(services))
	for _, svc := range services {
		l := lanes[svc]
		t, ok := l.tariffs[currency]
		if !ok {
			return nil, fmt.Errorf("rates: no %s tariff for zone %d in %s", svc, zone, currency)
		}
		quotes = append(quotes, Quote{
			Service:      svc,
			Carrier:      l.carrier,
			CostCents:    t.baseCents + t.perKgCents*startedKg + t.extraBoxCents*int64(boxes-1),
			BusinessDays: l.businessDays,
		})
	}
	return quotes, nil
}
