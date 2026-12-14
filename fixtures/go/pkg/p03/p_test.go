package p03

import (
	"math"
	"os"
	"strconv"
	"testing"
)

// Fixed amount of CPU work, calibrated by gen.mjs: 162950 iterations ~ 1ms.
func burn(ms int) float64 {
	scale, err := strconv.ParseFloat(os.Getenv("PROCTOR_BURN_SCALE"), 64)
	if err != nil {
		scale = 1
	}
	x := 1.0
	n := int(float64(ms*162950) * scale)
	for i := 0; i < n; i++ {
		x += math.Sqrt(x + float64(i))
	}
	return x
}

func TestP03(t *testing.T) {
	if burn(1000) <= 0 {
		t.Fatal("unexpected")
	}
}
