// Package calendar knows the business days of the countries the shop delivers to.
//
// A business day is a weekday (Monday to Friday) that is not a public holiday and not a day off
// observed in place of a holiday that fell on a weekend. The holiday tables cover 2025 to 2027
// (First to Last) for the U.S., Germany, France, Great Britain and Japan; the observance rules are:
//
//	US  Saturday holidays are observed on the Friday before, Sunday ones on the Monday after.
//	GB  A bank holiday on a weekend moves to the next weekday that is not a bank holiday.
//	JP  A holiday on a Sunday gives the next day that is not a holiday off (振替休日).
//	DE  A holiday on a weekend is not moved.
//	FR  A holiday on a weekend is not moved.
//
// Any other country (Canada, Mexico) has a weekends-only calendar.
//
// Dates are calendar days: only the year, month and day of a time.Time are used, in its own
// location, and results are at midnight UTC.
package calendar

import (
	"cmp"
	"errors"
	"fmt"
	"slices"
	"time"
)

// First and Last are the first and last days the holiday tables cover.
var (
	First = time.Date(2025, time.January, 1, 0, 0, 0, 0, time.UTC)
	Last  = time.Date(2027, time.December, 31, 0, 0, 0, 0, time.UTC)
)

// ErrOutsideCoverage is returned when an answer would depend on days outside First..Last.
var ErrOutsideCoverage = errors.New("calendar: outside the holiday tables (2025-01-01..2027-12-31)")

// day is a calendar day, usable as a map key.
type day struct {
	year  int
	month time.Month
	dom   int
}

func dayOf(t time.Time) day {
	y, m, d := t.Date()
	return day{y, m, d}
}

func (d day) time() time.Time {
	return time.Date(d.year, d.month, d.dom, 0, 0, 0, 0, time.UTC)
}

func (d day) compare(o day) int {
	return cmp.Or(cmp.Compare(d.year, o.year), cmp.Compare(d.month, o.month), cmp.Compare(d.dom, o.dom))
}

// Calendar is the business-day calendar of one country. The zero value has no holidays.
type Calendar struct {
	// daysOff maps every holiday and observed day off to its name.
	daysOff map[day]string
}

// observance returns the day off given in place of a holiday on d, if the holiday moves. isOff
// reports whether a day is already a holiday or an earlier holiday's day off.
type observance func(d time.Time, isOff func(time.Time) bool) (time.Time, bool)

var calendars = map[string]Calendar{
	"US": build(usHolidays, observeUS, " (observed)"),
	"DE": build(deHolidays, nil, ""),
	"FR": build(frHolidays, nil, ""),
	"GB": build(gbHolidays, observeGB, " (substitute day)"),
	"JP": build(jpHolidays, observeJP, " (substitute holiday)"),
}

// For returns the calendar of a country (ISO 3166-1 alpha-2). A country without a holiday table
// gets a weekends-only calendar.
func For(country string) Calendar {
	return calendars[country]
}

// build applies the observance rule to the holidays in date order, so that a later holiday's day
// off skips the days already taken by earlier ones (Christmas and Boxing Day on a weekend).
func build(holidays []holiday, observe observance, suffix string) Calendar {
	sorted := slices.Clone(holidays)
	slices.SortFunc(sorted, func(a, b holiday) int { return a.date().compare(b.date()) })
	c := Calendar{daysOff: make(map[day]string, len(sorted))}
	for _, h := range sorted {
		c.daysOff[h.date()] = h.name
	}
	if observe == nil {
		return c
	}
	isOff := func(t time.Time) bool {
		_, ok := c.daysOff[dayOf(t)]
		return ok
	}
	for _, h := range sorted {
		if d, ok := observe(h.date().time(), isOff); ok {
			c.daysOff[dayOf(d)] = h.name + suffix
		}
	}
	return c
}

func isWeekend(t time.Time) bool {
	wd := t.Weekday()
	return wd == time.Saturday || wd == time.Sunday
}

// observeUS implements 5 U.S.C. 6103(b) as applied by OPM.
func observeUS(d time.Time, _ func(time.Time) bool) (time.Time, bool) {
	switch d.Weekday() {
	case time.Saturday:
		return d.AddDate(0, 0, -1), true
	case time.Sunday:
		return d.AddDate(0, 0, 1), true
	}
	return time.Time{}, false
}

// observeGB gives a substitute day for a bank holiday on a weekend.
func observeGB(d time.Time, isOff func(time.Time) bool) (time.Time, bool) {
	if !isWeekend(d) {
		return time.Time{}, false
	}
	next := d.AddDate(0, 0, 1)
	for isWeekend(next) || isOff(next) {
		next = next.AddDate(0, 0, 1)
	}
	return next, true
}

// observeJP implements article 3(2) of the Act on National Holidays.
func observeJP(d time.Time, isOff func(time.Time) bool) (time.Time, bool) {
	if d.Weekday() != time.Sunday {
		return time.Time{}, false
	}
	next := d.AddDate(0, 0, 1)
	for isOff(next) {
		next = next.AddDate(0, 0, 1)
	}
	return next, true
}

// Covers reports whether the holiday tables cover t's day.
func Covers(t time.Time) bool {
	d := dayOf(t).time()
	return !d.Before(First) && !d.After(Last)
}

// Holiday returns the name of the holiday or observed day off on t's day.
func (c Calendar) Holiday(t time.Time) (string, bool) {
	name, ok := c.daysOff[dayOf(t)]
	return name, ok
}

// IsBusinessDay reports whether t's day is a business day. Outside First..Last only weekends are
// known.
func (c Calendar) IsBusinessDay(t time.Time) bool {
	if isWeekend(t) {
		return false
	}
	_, off := c.daysOff[dayOf(t)]
	return !off
}

// AddBusinessDays returns the n-th business day after t's day (t's day itself for n == 0). It
// returns an error wrapping ErrOutsideCoverage if t or the result is outside First..Last.
func (c Calendar) AddBusinessDays(t time.Time, n int) (time.Time, error) {
	if n < 0 {
		return time.Time{}, fmt.Errorf("calendar: negative number of business days %d", n)
	}
	start := dayOf(t).time()
	if !Covers(start) {
		return time.Time{}, fmt.Errorf("%s: %w", start.Format(time.DateOnly), ErrOutsideCoverage)
	}
	d := start
	for left := n; left > 0; {
		d = d.AddDate(0, 0, 1)
		if d.After(Last) {
			return time.Time{}, fmt.Errorf("%d business days after %s: %w", n, start.Format(time.DateOnly), ErrOutsideCoverage)
		}
		if c.IsBusinessDay(d) {
			left--
		}
	}
	return d, nil
}
