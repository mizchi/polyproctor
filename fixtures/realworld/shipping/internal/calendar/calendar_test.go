package calendar

import (
	"errors"
	"testing"
	"time"
)

func date(y int, m time.Month, d int) time.Time {
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

// checkDaysOff checks that each day is off in the country's calendar under the given name.
func checkDaysOff(t *testing.T, country string, want map[time.Time]string) {
	t.Helper()
	cal := For(country)
	for d, name := range want {
		got, ok := cal.Holiday(d)
		if !ok || got != name {
			t.Errorf("%s Holiday(%s) = %q, %v; want %q", country, d.Format(time.DateOnly), got, ok, name)
		}
		if cal.IsBusinessDay(d) {
			t.Errorf("%s IsBusinessDay(%s) = true, want false (%s)", country, d.Format(time.DateOnly), name)
		}
	}
}

func TestUSObservedHolidays(t *testing.T) {
	checkDaysOff(t, "US", map[time.Time]string{
		date(2026, 7, 3):   "Independence Day (observed)",
		date(2027, 6, 18):  "Juneteenth (observed)",
		date(2027, 7, 5):   "Independence Day (observed)",
		date(2027, 12, 24): "Christmas Day (observed)",
		// New Year's Day 2028 is a Saturday.
		date(2027, 12, 31): "New Year's Day (observed)",
		date(2026, 11, 26): "Thanksgiving Day",
	})
	us := For("US")
	// A holiday on a weekday is not observed a second time.
	for _, d := range []time.Time{date(2026, 12, 24), date(2026, 12, 28), date(2026, 6, 22)} {
		if !us.IsBusinessDay(d) {
			t.Errorf("US IsBusinessDay(%s) = false, want true", d.Format(time.DateOnly))
		}
	}
}

func TestGBSubstituteDays(t *testing.T) {
	checkDaysOff(t, "GB", map[time.Time]string{
		// 2026: Boxing Day is a Saturday.
		date(2026, 12, 25): "Christmas Day",
		date(2026, 12, 28): "Boxing Day (substitute day)",
		// 2027: both fall on the weekend; Boxing Day's substitute skips Christmas Day's.
		date(2027, 12, 27): "Christmas Day (substitute day)",
		date(2027, 12, 28): "Boxing Day (substitute day)",
	})
	if gb := For("GB"); !gb.IsBusinessDay(date(2027, 12, 29)) {
		t.Error("GB IsBusinessDay(2027-12-29) = false, want true")
	}
}

func TestJPSubstituteHolidays(t *testing.T) {
	checkDaysOff(t, "JP", map[time.Time]string{
		date(2025, 2, 24):  "Emperor's Birthday (substitute holiday)",
		date(2025, 11, 24): "Labor Thanksgiving Day (substitute holiday)",
		// Golden Week: the substitute for a Sunday holiday skips the holidays after it.
		date(2025, 5, 6):  "Greenery Day (substitute holiday)",
		date(2026, 5, 6):  "Constitution Memorial Day (substitute holiday)",
		date(2027, 3, 22): "Vernal Equinox Day (substitute holiday)",
		date(2026, 9, 22): "Citizens' Holiday",
	})
	// A holiday on a Saturday has no substitute: Constitution Memorial Day 2025-05-03.
	jp := For("JP")
	if !jp.IsBusinessDay(date(2025, 5, 2)) || !jp.IsBusinessDay(date(2025, 5, 7)) {
		t.Error("JP: the weekdays around Golden Week 2025 must be business days")
	}
}

func TestHolidaysOnWeekendsAreNotMovedInDEAndFR(t *testing.T) {
	tests := []struct {
		country string
		holiday time.Time // on a weekend
		after   time.Time // the next weekday, a business day
	}{
		{"DE", date(2026, 10, 3), date(2026, 10, 5)},   // Tag der Deutschen Einheit, Saturday
		{"DE", date(2027, 12, 26), date(2027, 12, 27)}, // 2. Weihnachtstag, Sunday
		{"FR", date(2026, 11, 1), date(2026, 11, 2)},   // Toussaint, Sunday
		{"FR", date(2027, 5, 8), date(2027, 5, 10)},    // Victoire 1945, Saturday
	}
	for _, tt := range tests {
		cal := For(tt.country)
		if _, ok := cal.Holiday(tt.holiday); !ok {
			t.Errorf("%s: %s should be a holiday", tt.country, tt.holiday.Format(time.DateOnly))
		}
		if !cal.IsBusinessDay(tt.after) {
			t.Errorf("%s IsBusinessDay(%s) = false, want true", tt.country, tt.after.Format(time.DateOnly))
		}
	}
}

func TestAddBusinessDays(t *testing.T) {
	jst := time.FixedZone("JST", 9*60*60)
	tests := []struct {
		name    string
		country string
		start   time.Time
		n       int
		want    time.Time
	}{
		{"contract standard", "US", date(2026, 12, 14), 4, date(2026, 12, 18)},
		{"contract express", "US", date(2026, 12, 14), 1, date(2026, 12, 15)},
		{"zero days on a Sunday", "US", date(2026, 12, 13), 0, date(2026, 12, 13)},
		{"from a Saturday", "US", date(2026, 12, 12), 1, date(2026, 12, 14)},
		{"over a weekend", "US", date(2026, 12, 18), 1, date(2026, 12, 21)},
		{"over Thanksgiving", "US", date(2026, 11, 25), 1, date(2026, 11, 27)},
		{"over Christmas", "US", date(2026, 12, 23), 2, date(2026, 12, 28)},
		{"over an observed day", "US", date(2026, 7, 2), 1, date(2026, 7, 6)},
		{"over a substitute day", "GB", date(2026, 12, 24), 1, date(2026, 12, 29)},
		{"over Golden Week", "JP", date(2026, 4, 30), 2, date(2026, 5, 7)},
		{"over Weihnachten", "DE", date(2026, 12, 23), 2, date(2026, 12, 28)},
		{"over Victoire 1945", "FR", date(2026, 5, 7), 1, date(2026, 5, 11)},
		{"weekends only", "CA", date(2026, 12, 24), 1, date(2026, 12, 25)},
		{"local date of the start", "US", time.Date(2026, 12, 14, 23, 30, 0, 0, jst), 1, date(2026, 12, 15)},
		{"to the last covered day", "DE", date(2027, 12, 30), 1, date(2027, 12, 31)},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := For(tt.country).AddBusinessDays(tt.start, tt.n)
			if err != nil {
				t.Fatalf("AddBusinessDays(%v, %d): %v", tt.start, tt.n, err)
			}
			if !got.Equal(tt.want) || got.Location() != time.UTC {
				t.Errorf("AddBusinessDays(%v, %d) = %v, want %v", tt.start, tt.n, got, tt.want)
			}
		})
	}
}

func TestAddBusinessDaysOutsideCoverage(t *testing.T) {
	tests := []struct {
		name    string
		country string
		start   time.Time
		n       int
	}{
		{"start before the tables", "US", date(2024, 12, 31), 1},
		{"start after the tables", "DE", date(2028, 1, 3), 0},
		{"result after the tables", "DE", date(2027, 12, 30), 2},
		// The last weekday of 2027 is an observed holiday in the U.S.
		{"observed day at the end", "US", date(2027, 12, 30), 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := For(tt.country).AddBusinessDays(tt.start, tt.n)
			if !errors.Is(err, ErrOutsideCoverage) {
				t.Errorf("AddBusinessDays(%s, %d) = %v, %v; want ErrOutsideCoverage", tt.start.Format(time.DateOnly), tt.n, got, err)
			}
		})
	}

	_, err := For("US").AddBusinessDays(date(2026, 12, 14), -1)
	if err == nil || errors.Is(err, ErrOutsideCoverage) {
		t.Errorf("AddBusinessDays(n = -1) error = %v, want a negative-days error", err)
	}
}

func TestHolidayTablesAreWellFormed(t *testing.T) {
	tables := map[string]struct {
		holidays []holiday
		perYear  [3]int // 2025, 2026, 2027
	}{
		"US": {usHolidays, [3]int{11, 11, 11}},
		"DE": {deHolidays, [3]int{9, 9, 9}},
		"FR": {frHolidays, [3]int{11, 11, 11}},
		"GB": {gbHolidays, [3]int{8, 8, 8}},
		"JP": {jpHolidays, [3]int{16, 17, 16}},
	}
	for country, table := range tables {
		var perYear [3]int
		for i, h := range table.holidays {
			d := h.date().time()
			if dayOf(d) != h.date() {
				t.Errorf("%s: %d-%02d-%02d %s is not a valid date", country, h.year, h.month, h.day, h.name)
			}
			if i > 0 && table.holidays[i-1].date().compare(h.date()) >= 0 {
				t.Errorf("%s: %s is not after the holiday before it", country, d.Format(time.DateOnly))
			}
			if Covers(d) {
				perYear[h.year-2025]++
			}
		}
		if perYear != table.perYear {
			t.Errorf("%s: holidays per year = %v, want %v", country, perYear, table.perYear)
		}
	}
}

// easter returns Easter Sunday of a year (the anonymous Gregorian algorithm).
func easter(year int) time.Time {
	a, b, c := year%19, year/100, year%100
	d, e := b/4, b%4
	f := (b + 8) / 25
	g := (b - f + 1) / 3
	h := (19*a + b - d - g + 15) % 30
	i, k := c/4, c%4
	l := (32 + 2*e + 2*i - h - k) % 7
	m := (a + 11*h + 22*l) / 451
	month := (h + l - 7*m + 114) / 31
	day := (h+l-7*m+114)%31 + 1
	return date(year, time.Month(month), day)
}

// The moveable feasts are typed in by hand; check them against Easter.
func TestEasterHolidaysMatchComputus(t *testing.T) {
	offsets := map[string]int{
		"Karfreitag": -2, "Good Friday": -2,
		"Ostermontag": 1, "Lundi de Pâques": 1, "Easter Monday": 1,
		"Christi Himmelfahrt": 39, "Ascension": 39,
		"Pfingstmontag": 50, "Lundi de Pentecôte": 50,
	}
	found := 0
	for _, table := range [][]holiday{deHolidays, frHolidays, gbHolidays} {
		for _, h := range table {
			offset, ok := offsets[h.name]
			if !ok {
				continue
			}
			found++
			want := easter(h.year).AddDate(0, 0, offset)
			if got := h.date().time(); !got.Equal(want) {
				t.Errorf("%s %d is %s, want %s", h.name, h.year, got.Format(time.DateOnly), want.Format(time.DateOnly))
			}
		}
	}
	if want := 3 * (4 + 3 + 2); found != want {
		t.Errorf("found %d Easter-based holidays, want %d", found, want)
	}
}

func TestBusinessDaysPerYear(t *testing.T) {
	want := map[string][3]int{
		"US": {250, 250, 249},
		"DE": {252, 254, 256},
		"FR": {251, 252, 254},
		"GB": {253, 253, 253},
		"JP": {246, 244, 245},
		// No holiday table: weekends only.
		"CA": {261, 261, 261},
		"MX": {261, 261, 261},
	}
	for country, perYear := range want {
		cal := For(country)
		for i, w := range perYear {
			year := 2025 + i
			got := 0
			for d := date(year, 1, 1); d.Year() == year; d = d.AddDate(0, 0, 1) {
				if cal.IsBusinessDay(d) {
					got++
				}
			}
			if got != w {
				t.Errorf("%s %d: %d business days, want %d", country, year, got, w)
			}
		}
	}
}

// For every start day of the covered years and up to six weeks of transit, the result must be the
// next business day after the result for one day less.
func TestAddBusinessDaysOverThreeYears(t *testing.T) {
	for _, country := range []string{"US", "DE", "FR", "GB", "JP", "CA", "MX"} {
		cal := For(country)
		for start := First; !start.After(Last); start = start.AddDate(0, 0, 1) {
			prev := start
			for n := 0; n <= 30; n++ {
				got, err := cal.AddBusinessDays(start, n)
				if err != nil {
					if !errors.Is(err, ErrOutsideCoverage) {
						t.Fatalf("%s AddBusinessDays(%s, %d): %v", country, start.Format(time.DateOnly), n, err)
					}
					// Only possible when the next business day is past the tables.
					for d := prev.AddDate(0, 0, 1); !d.After(Last); d = d.AddDate(0, 0, 1) {
						if cal.IsBusinessDay(d) {
							t.Fatalf("%s AddBusinessDays(%s, %d) failed but %s is a business day", country, start.Format(time.DateOnly), n, d.Format(time.DateOnly))
						}
					}
					break
				}
				if n == 0 {
					if !got.Equal(start) {
						t.Fatalf("%s AddBusinessDays(%s, 0) = %s", country, start.Format(time.DateOnly), got.Format(time.DateOnly))
					}
					continue
				}
				if !got.After(prev) || !cal.IsBusinessDay(got) {
					t.Fatalf("%s AddBusinessDays(%s, %d) = %s, not a business day after %s", country, start.Format(time.DateOnly), n, got.Format(time.DateOnly), prev.Format(time.DateOnly))
				}
				for d := prev.AddDate(0, 0, 1); d.Before(got); d = d.AddDate(0, 0, 1) {
					if cal.IsBusinessDay(d) {
						t.Fatalf("%s AddBusinessDays(%s, %d) = %s skips business day %s", country, start.Format(time.DateOnly), n, got.Format(time.DateOnly), d.Format(time.DateOnly))
					}
				}
				prev = got
			}
		}
	}
}
