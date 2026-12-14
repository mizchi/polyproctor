// Package zones maps a Japanese postcode to a delivery zone by its first digits.
package zones

import (
	"fmt"
	"strings"
)

// Zone is how far from the kitchen (in Shibuya) a postcode is.
type Zone int

const (
	Near Zone = iota + 1
	Far
	Outside
)

// Of returns the zone of a postcode such as "150-0001" or "1500001".
func Of(postcode string) (Zone, error) {
	p := strings.ReplaceAll(strings.TrimSpace(postcode), "-", "")
	if len(p) != 7 || strings.Trim(p, "0123456789") != "" {
		return 0, fmt.Errorf("not a postcode: %q", postcode)
	}
	switch {
	case strings.HasPrefix(p, "150") || strings.HasPrefix(p, "151"):
		return Near, nil
	case p[0] == '1':
		return Far, nil
	default:
		return Outside, nil
	}
}
