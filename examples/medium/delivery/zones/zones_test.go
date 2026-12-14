package zones

import "testing"

func TestNearAndFar(t *testing.T) {
	for p, want := range map[string]Zone{"150-0001": Near, "1510053": Near, "160-0022": Far, "530-0001": Outside} {
		got, err := Of(p)
		if err != nil || got != want {
			t.Errorf("Of(%q) = %v, %v; want %v", p, got, err, want)
		}
	}
}

func TestRejectsWhatIsNotAPostcode(t *testing.T) {
	for _, p := range []string{"", "150", "15O-0001", "150-00011"} {
		if _, err := Of(p); err == nil {
			t.Errorf("Of(%q): want an error", p)
		}
	}
}
