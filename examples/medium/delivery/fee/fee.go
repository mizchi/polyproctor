// Package fee prices a delivery: a fee per zone, more at lunch rush.
package fee

import (
	"errors"
	"time"

	"lunchbox/delivery/zones"
)

// ErrOutside: the kitchen does not deliver there.
var ErrOutside = errors.New("outside the delivery area")

var base = map[zones.Zone]int{zones.Near: 300, zones.Far: 600}

// Rush is 11:30 to 13:00 in Tokyo.
func Rush(at time.Time) bool {
	t := at.In(time.FixedZone("JST", 9*3600))
	m := t.Hour()*60 + t.Minute()
	return m >= 11*60+30 && m < 13*60
}

// For returns the fee in yen for a postcode at a time.
func For(postcode string, at time.Time) (int, error) {
	z, err := zones.Of(postcode)
	if err != nil {
		return 0, err
	}
	f, ok := base[z]
	if !ok {
		return 0, ErrOutside
	}
	if Rush(at) {
		f += 100
	}
	return f, nil
}
