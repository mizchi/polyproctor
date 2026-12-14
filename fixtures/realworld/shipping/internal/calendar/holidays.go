package calendar

import "time"

// holiday is a public holiday on the day it falls. Days off that replace a holiday falling on a
// weekend are derived by the country's observance rule, not listed here.
type holiday struct {
	year  int
	month time.Month
	day   int
	name  string
}

func (h holiday) date() day {
	return day{h.year, h.month, h.day}
}

// usHolidays are the U.S. federal holidays.
var usHolidays = []holiday{
	{2025, 1, 1, "New Year's Day"},
	{2025, 1, 20, "Martin Luther King Jr. Day"},
	{2025, 2, 17, "Washington's Birthday"},
	{2025, 5, 26, "Memorial Day"},
	{2025, 6, 19, "Juneteenth"},
	{2025, 7, 4, "Independence Day"},
	{2025, 9, 1, "Labor Day"},
	{2025, 10, 13, "Columbus Day"},
	{2025, 11, 11, "Veterans Day"},
	{2025, 11, 27, "Thanksgiving Day"},
	{2025, 12, 25, "Christmas Day"},

	{2026, 1, 1, "New Year's Day"},
	{2026, 1, 19, "Martin Luther King Jr. Day"},
	{2026, 2, 16, "Washington's Birthday"},
	{2026, 5, 25, "Memorial Day"},
	{2026, 6, 19, "Juneteenth"},
	{2026, 7, 4, "Independence Day"},
	{2026, 9, 7, "Labor Day"},
	{2026, 10, 12, "Columbus Day"},
	{2026, 11, 11, "Veterans Day"},
	{2026, 11, 26, "Thanksgiving Day"},
	{2026, 12, 25, "Christmas Day"},

	{2027, 1, 1, "New Year's Day"},
	{2027, 1, 18, "Martin Luther King Jr. Day"},
	{2027, 2, 15, "Washington's Birthday"},
	{2027, 5, 31, "Memorial Day"},
	{2027, 6, 19, "Juneteenth"},
	{2027, 7, 4, "Independence Day"},
	{2027, 9, 6, "Labor Day"},
	{2027, 10, 11, "Columbus Day"},
	{2027, 11, 11, "Veterans Day"},
	{2027, 11, 25, "Thanksgiving Day"},
	{2027, 12, 25, "Christmas Day"},
	// A Saturday: it is observed on Friday 2027-12-31, inside the covered years.
	{2028, 1, 1, "New Year's Day"},
}

// deHolidays are the public holidays observed in every German state.
var deHolidays = []holiday{
	{2025, 1, 1, "Neujahr"},
	{2025, 4, 18, "Karfreitag"},
	{2025, 4, 21, "Ostermontag"},
	{2025, 5, 1, "Tag der Arbeit"},
	{2025, 5, 29, "Christi Himmelfahrt"},
	{2025, 6, 9, "Pfingstmontag"},
	{2025, 10, 3, "Tag der Deutschen Einheit"},
	{2025, 12, 25, "1. Weihnachtstag"},
	{2025, 12, 26, "2. Weihnachtstag"},

	{2026, 1, 1, "Neujahr"},
	{2026, 4, 3, "Karfreitag"},
	{2026, 4, 6, "Ostermontag"},
	{2026, 5, 1, "Tag der Arbeit"},
	{2026, 5, 14, "Christi Himmelfahrt"},
	{2026, 5, 25, "Pfingstmontag"},
	{2026, 10, 3, "Tag der Deutschen Einheit"},
	{2026, 12, 25, "1. Weihnachtstag"},
	{2026, 12, 26, "2. Weihnachtstag"},

	{2027, 1, 1, "Neujahr"},
	{2027, 3, 26, "Karfreitag"},
	{2027, 3, 29, "Ostermontag"},
	{2027, 5, 1, "Tag der Arbeit"},
	{2027, 5, 6, "Christi Himmelfahrt"},
	{2027, 5, 17, "Pfingstmontag"},
	{2027, 10, 3, "Tag der Deutschen Einheit"},
	{2027, 12, 25, "1. Weihnachtstag"},
	{2027, 12, 26, "2. Weihnachtstag"},
}

// frHolidays are the French jours fériés (metropolitan France).
var frHolidays = []holiday{
	{2025, 1, 1, "Jour de l'an"},
	{2025, 4, 21, "Lundi de Pâques"},
	{2025, 5, 1, "Fête du Travail"},
	{2025, 5, 8, "Victoire 1945"},
	{2025, 5, 29, "Ascension"},
	{2025, 6, 9, "Lundi de Pentecôte"},
	{2025, 7, 14, "Fête nationale"},
	{2025, 8, 15, "Assomption"},
	{2025, 11, 1, "Toussaint"},
	{2025, 11, 11, "Armistice 1918"},
	{2025, 12, 25, "Noël"},

	{2026, 1, 1, "Jour de l'an"},
	{2026, 4, 6, "Lundi de Pâques"},
	{2026, 5, 1, "Fête du Travail"},
	{2026, 5, 8, "Victoire 1945"},
	{2026, 5, 14, "Ascension"},
	{2026, 5, 25, "Lundi de Pentecôte"},
	{2026, 7, 14, "Fête nationale"},
	{2026, 8, 15, "Assomption"},
	{2026, 11, 1, "Toussaint"},
	{2026, 11, 11, "Armistice 1918"},
	{2026, 12, 25, "Noël"},

	{2027, 1, 1, "Jour de l'an"},
	{2027, 3, 29, "Lundi de Pâques"},
	{2027, 5, 1, "Fête du Travail"},
	{2027, 5, 6, "Ascension"},
	{2027, 5, 8, "Victoire 1945"},
	{2027, 5, 17, "Lundi de Pentecôte"},
	{2027, 7, 14, "Fête nationale"},
	{2027, 8, 15, "Assomption"},
	{2027, 11, 1, "Toussaint"},
	{2027, 11, 11, "Armistice 1918"},
	{2027, 12, 25, "Noël"},
}

// gbHolidays are the bank holidays in England and Wales.
var gbHolidays = []holiday{
	{2025, 1, 1, "New Year's Day"},
	{2025, 4, 18, "Good Friday"},
	{2025, 4, 21, "Easter Monday"},
	{2025, 5, 5, "Early May bank holiday"},
	{2025, 5, 26, "Spring bank holiday"},
	{2025, 8, 25, "Summer bank holiday"},
	{2025, 12, 25, "Christmas Day"},
	{2025, 12, 26, "Boxing Day"},

	{2026, 1, 1, "New Year's Day"},
	{2026, 4, 3, "Good Friday"},
	{2026, 4, 6, "Easter Monday"},
	{2026, 5, 4, "Early May bank holiday"},
	{2026, 5, 25, "Spring bank holiday"},
	{2026, 8, 31, "Summer bank holiday"},
	{2026, 12, 25, "Christmas Day"},
	{2026, 12, 26, "Boxing Day"},

	{2027, 1, 1, "New Year's Day"},
	{2027, 3, 26, "Good Friday"},
	{2027, 3, 29, "Easter Monday"},
	{2027, 5, 3, "Early May bank holiday"},
	{2027, 5, 31, "Spring bank holiday"},
	{2027, 8, 30, "Summer bank holiday"},
	{2027, 12, 25, "Christmas Day"},
	{2027, 12, 26, "Boxing Day"},
}

// jpHolidays are the Japanese national holidays (国民の祝日), including the citizens' holiday
// (国民の休日) of 2026-09-22, a day between two holidays.
var jpHolidays = []holiday{
	{2025, 1, 1, "New Year's Day"},
	{2025, 1, 13, "Coming of Age Day"},
	{2025, 2, 11, "National Foundation Day"},
	{2025, 2, 23, "Emperor's Birthday"},
	{2025, 3, 20, "Vernal Equinox Day"},
	{2025, 4, 29, "Showa Day"},
	{2025, 5, 3, "Constitution Memorial Day"},
	{2025, 5, 4, "Greenery Day"},
	{2025, 5, 5, "Children's Day"},
	{2025, 7, 21, "Marine Day"},
	{2025, 8, 11, "Mountain Day"},
	{2025, 9, 15, "Respect for the Aged Day"},
	{2025, 9, 23, "Autumnal Equinox Day"},
	{2025, 10, 13, "Sports Day"},
	{2025, 11, 3, "Culture Day"},
	{2025, 11, 23, "Labor Thanksgiving Day"},

	{2026, 1, 1, "New Year's Day"},
	{2026, 1, 12, "Coming of Age Day"},
	{2026, 2, 11, "National Foundation Day"},
	{2026, 2, 23, "Emperor's Birthday"},
	{2026, 3, 20, "Vernal Equinox Day"},
	{2026, 4, 29, "Showa Day"},
	{2026, 5, 3, "Constitution Memorial Day"},
	{2026, 5, 4, "Greenery Day"},
	{2026, 5, 5, "Children's Day"},
	{2026, 7, 20, "Marine Day"},
	{2026, 8, 11, "Mountain Day"},
	{2026, 9, 21, "Respect for the Aged Day"},
	{2026, 9, 22, "Citizens' Holiday"},
	{2026, 9, 23, "Autumnal Equinox Day"},
	{2026, 10, 12, "Sports Day"},
	{2026, 11, 3, "Culture Day"},
	{2026, 11, 23, "Labor Thanksgiving Day"},

	{2027, 1, 1, "New Year's Day"},
	{2027, 1, 11, "Coming of Age Day"},
	{2027, 2, 11, "National Foundation Day"},
	{2027, 2, 23, "Emperor's Birthday"},
	{2027, 3, 21, "Vernal Equinox Day"},
	{2027, 4, 29, "Showa Day"},
	{2027, 5, 3, "Constitution Memorial Day"},
	{2027, 5, 4, "Greenery Day"},
	{2027, 5, 5, "Children's Day"},
	{2027, 7, 19, "Marine Day"},
	{2027, 8, 11, "Mountain Day"},
	{2027, 9, 20, "Respect for the Aged Day"},
	{2027, 9, 23, "Autumnal Equinox Day"},
	{2027, 10, 11, "Sports Day"},
	{2027, 11, 3, "Culture Day"},
	{2027, 11, 23, "Labor Thanksgiving Day"},
}
