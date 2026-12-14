package fee

import (
	"errors"
	"testing"
	"time"
)

var jst = time.FixedZone("JST", 9*3600)

func TestFeeByZone(t *testing.T) {
	at := time.Date(2026, 12, 14, 15, 0, 0, 0, jst)
	if f, _ := For("150-0001", at); f != 300 {
		t.Errorf("near: %d", f)
	}
	if f, _ := For("160-0022", at); f != 600 {
		t.Errorf("far: %d", f)
	}
}

func TestRushCostsMore(t *testing.T) {
	if f, _ := For("150-0001", time.Date(2026, 12, 14, 12, 0, 0, 0, jst)); f != 400 {
		t.Errorf("rush: %d", f)
	}
	if Rush(time.Date(2026, 12, 14, 13, 0, 0, 0, jst)) {
		t.Error("13:00 is after the rush")
	}
}

func TestOutside(t *testing.T) {
	if _, err := For("530-0001", time.Now()); !errors.Is(err, ErrOutside) {
		t.Errorf("want ErrOutside, got %v", err)
	}
}
