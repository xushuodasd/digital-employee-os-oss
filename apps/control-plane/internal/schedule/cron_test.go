package schedule

import (
	"errors"
	"testing"
	"time"
)

func mustLocation(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Fatalf("load location %s: %v", name, err)
	}
	return loc
}

func TestNextWeekdayMorning(t *testing.T) {
	shanghai := mustLocation(t, "Asia/Shanghai")
	// 2026-11-27 是周五；10:00 已过 9 点，下一次应为周一 09:00。
	after := time.Date(2026, 11, 27, 10, 0, 0, 0, shanghai)
	next, err := Next("0 9 * * 1-5", "Asia/Shanghai", after)
	if err != nil {
		t.Fatalf("next: %v", err)
	}
	want := time.Date(2026, 11, 30, 9, 0, 0, 0, shanghai)
	if !next.Equal(want) {
		t.Fatalf("next = %s, want %s", next, want)
	}
	if next.Weekday() != time.Monday {
		t.Fatalf("weekday = %s, want Monday", next.Weekday())
	}
}

func TestNextStepMinutes(t *testing.T) {
	utc := time.UTC
	after := time.Date(2026, 11, 26, 10, 2, 30, 0, utc)
	next, err := Next("*/15 * * * *", "UTC", after)
	if err != nil {
		t.Fatalf("next: %v", err)
	}
	want := time.Date(2026, 11, 26, 10, 15, 0, 0, utc)
	if !next.Equal(want) {
		t.Fatalf("next = %s, want %s", next, want)
	}
}

func TestNextFirstDayOfMonth(t *testing.T) {
	utc := time.UTC
	after := time.Date(2026, 11, 26, 23, 59, 0, 0, utc)
	next, err := Next("0 0 1 * *", "UTC", after)
	if err != nil {
		t.Fatalf("next: %v", err)
	}
	want := time.Date(2026, 12, 1, 0, 0, 0, 0, utc)
	if !next.Equal(want) {
		t.Fatalf("next = %s, want %s", next, want)
	}
}

func TestNextDayOrWeekdayUnion(t *testing.T) {
	utc := time.UTC
	// 同时限制「每月 13 日」和「周五」：11-27 是周五，应优先于 12-13。
	after := time.Date(2026, 11, 26, 12, 0, 0, 0, utc)
	next, err := Next("0 0 13 * 5", "UTC", after)
	if err != nil {
		t.Fatalf("next: %v", err)
	}
	want := time.Date(2026, 11, 27, 0, 0, 0, 0, utc)
	if !next.Equal(want) {
		t.Fatalf("next = %s, want %s", next, want)
	}
}

func TestSundayAsSeven(t *testing.T) {
	utc := time.UTC
	after := time.Date(2026, 11, 26, 0, 0, 0, 0, utc)
	next, err := Next("30 8 * * 7", "UTC", after)
	if err != nil {
		t.Fatalf("next: %v", err)
	}
	want := time.Date(2026, 11, 29, 8, 30, 0, 0, utc)
	if !next.Equal(want) {
		t.Fatalf("next = %s, want %s", next, want)
	}
}

func TestTimezoneAffectsResult(t *testing.T) {
	after := time.Date(2026, 11, 26, 1, 0, 0, 0, time.UTC)
	next, err := Next("0 9 * * *", "Asia/Shanghai", after)
	if err != nil {
		t.Fatalf("next: %v", err)
	}
	// 上海 09:00 即 UTC 01:00，当天 01:00 已到，因此下一次是次日。
	want := time.Date(2026, 11, 27, 9, 0, 0, 0, mustLocation(t, "Asia/Shanghai"))
	if !next.Equal(want) {
		t.Fatalf("next = %s, want %s", next, want)
	}
}

func TestParseRejectsInvalidSpecs(t *testing.T) {
	cases := []struct {
		spec     string
		timezone string
	}{
		{"0 9 * *", "UTC"},
		{"0 9 * * 1-5 extra", "UTC"},
		{"60 9 * * *", "UTC"},
		{"0 24 * * *", "UTC"},
		{"0 9 0 * *", "UTC"},
		{"0 9 * 13 *", "UTC"},
		{"*/0 * * * *", "UTC"},
		{"0 9 * * *", "Mars/Olympus"},
	}
	for _, testCase := range cases {
		if err := Validate(testCase.spec, testCase.timezone); err == nil {
			t.Fatalf("spec %q tz %q should be invalid", testCase.spec, testCase.timezone)
		}
	}
}

func TestNextReturnsErrForImpossibleDate(t *testing.T) {
	// 2 月 31 日永远不会出现。
	after := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	if _, err := Next("0 0 31 2 *", "UTC", after); !errors.Is(err, ErrNoNext) {
		t.Fatalf("err = %v, want ErrNoNext", err)
	}
}

func TestNextSkipsNonexistentSpringForwardWallTime(t *testing.T) {
	newYork := mustLocation(t, "America/New_York")
	// 2027-03-14 is the New York spring-forward day: 02:00 EST jumps to 03:00
	// EDT, so the scheduled 02:30 wall time does not exist. The next real
	// occurrence is 2027-03-15 02:30 EDT (06:30 UTC), never a normalized 01:30
	// or 03:30 on the transition day.
	after := time.Date(2027, 3, 13, 12, 0, 0, 0, newYork)
	next, err := Next("30 2 * * *", "America/New_York", after)
	if err != nil {
		t.Fatalf("next: %v", err)
	}
	want := time.Date(2027, 3, 15, 6, 30, 0, 0, time.UTC)
	if !next.Equal(want) {
		t.Fatalf("next = %s, want %s", next, want)
	}
	local := next.In(newYork)
	if local.Day() != 15 || local.Hour() != 2 || local.Minute() != 30 {
		t.Fatalf("local clock = %s, want 2027-03-15 02:30", local)
	}
}

func TestNextUsesFirstRepeatedWallTime(t *testing.T) {
	newYork := mustLocation(t, "America/New_York")
	// 2027-11-07 is the New York fall-back day: 02:00 EDT returns to 01:00 EST,
	// so 01:30 occurs twice. The first occurrence is 01:30 EDT (05:30 UTC);
	// time.Date's choice between the two is unspecified.
	after := time.Date(2027, 11, 6, 12, 0, 0, 0, newYork)
	first, err := Next("30 1 * * *", "America/New_York", after)
	if err != nil {
		t.Fatalf("next: %v", err)
	}
	wantFirst := time.Date(2027, 11, 7, 5, 30, 0, 0, time.UTC)
	if !first.Equal(wantFirst) {
		t.Fatalf("first fold occurrence = %s, want %s", first, wantFirst)
	}
	duplicate := time.Date(2027, 11, 7, 6, 30, 0, 0, time.UTC)
	if first.Equal(duplicate) {
		t.Fatalf("returned the later fold occurrence %s", duplicate)
	}

	// Strictly after the first occurrence the repeated wall time must not fire
	// again later the same day; the next hit is the following day in EST.
	next, err := Next("30 1 * * *", "America/New_York", first)
	if err != nil {
		t.Fatalf("next after first fold occurrence: %v", err)
	}
	wantNext := time.Date(2027, 11, 8, 6, 30, 0, 0, time.UTC)
	if !next.Equal(wantNext) {
		t.Fatalf("next after first fold = %s, want %s", next, wantNext)
	}

	// Even when the caller observes the later (EST) occurrence, the duplicated
	// wall time is not replayed on the same day.
	later := time.Date(2027, 11, 7, 6, 30, 0, 0, time.UTC)
	next, err = Next("30 1 * * *", "America/New_York", later)
	if err != nil {
		t.Fatalf("next after later fold occurrence: %v", err)
	}
	if !next.Equal(wantNext) {
		t.Fatalf("next after later fold = %s, want %s", next, wantNext)
	}
}

func TestNextUsesFirstRepeatedWallTimeBerlin(t *testing.T) {
	berlin := mustLocation(t, "Europe/Berlin")
	// 2027-10-31 is the Berlin fall-back day: 03:00 CEST returns to 02:00 CET,
	// so 02:30 occurs as 00:30 UTC (CEST) and 01:30 UTC (CET). Go's time.Date
	// picks the later one here; the schedule must use the earlier occurrence.
	after := time.Date(2027, 10, 30, 12, 0, 0, 0, berlin)
	first, err := Next("30 2 * * *", "Europe/Berlin", after)
	if err != nil {
		t.Fatalf("next: %v", err)
	}
	wantFirst := time.Date(2027, 10, 31, 0, 30, 0, 0, time.UTC)
	if !first.Equal(wantFirst) {
		t.Fatalf("first fold occurrence = %s, want %s", first, wantFirst)
	}

	next, err := Next("30 2 * * *", "Europe/Berlin", first)
	if err != nil {
		t.Fatalf("next after first fold occurrence: %v", err)
	}
	wantNext := time.Date(2027, 11, 1, 1, 30, 0, 0, time.UTC)
	if !next.Equal(wantNext) {
		t.Fatalf("next after first fold = %s, want %s", next, wantNext)
	}
}

func TestNextHandlesHistoricalOffsetWithSeconds(t *testing.T) {
	paris := mustLocation(t, "Europe/Paris")
	// In 1900 Paris Mean Time was UTC+00:09:21, so local minute boundaries do not
	// align with absolute minute boundaries: 12:00:00 local is 11:50:39 UTC.
	// Truncating the absolute minute of 11:50:09 UTC and adding one would start
	// at 11:51:00 UTC and wrongly skip the still-future 12:00 local slot.
	after := time.Date(1900, 1, 1, 11, 59, 30, 0, paris)
	next, err := Next("0 12 * * *", "Europe/Paris", after)
	if err != nil {
		t.Fatalf("next: %v", err)
	}
	want := time.Date(1900, 1, 1, 11, 50, 39, 0, time.UTC)
	if !next.Equal(want) {
		t.Fatalf("next = %s, want %s", next.UTC(), want)
	}
	local := next.In(paris)
	if local.Hour() != 12 || local.Minute() != 0 || local.Second() != 0 {
		t.Fatalf("local clock = %s, want 1900-01-01 12:00:00", local)
	}

	// The exact occurrence is strict: the next hit is the following civil day.
	nextAgain, err := Next("0 12 * * *", "Europe/Paris", next)
	if err != nil {
		t.Fatalf("next after occurrence: %v", err)
	}
	wantAgain := time.Date(1900, 1, 2, 11, 50, 39, 0, time.UTC)
	if !nextAgain.Equal(wantAgain) {
		t.Fatalf("next after occurrence = %s, want %s", nextAgain.UTC(), wantAgain)
	}
}

func TestNextSkipsAbsentCivilDate(t *testing.T) {
	apia := mustLocation(t, "Pacific/Apia")
	// Samoa skipped the entire 2011-12-30 civil date when it crossed the date
	// line. The daily 09:00 occurrence jumps to 2011-12-31 09:00 +14
	// (2011-12-30 19:00 UTC) instead of getting stuck or firing twice.
	after := time.Date(2011, 12, 29, 12, 0, 0, 0, apia)
	next, err := Next("0 9 * * *", "Pacific/Apia", after)
	if err != nil {
		t.Fatalf("next: %v", err)
	}
	want := time.Date(2011, 12, 30, 19, 0, 0, 0, time.UTC)
	if !next.Equal(want) {
		t.Fatalf("next = %s, want %s", next, want)
	}
	local := next.In(apia)
	if local.Year() != 2011 || local.Month() != time.December || local.Day() != 31 ||
		local.Hour() != 9 || local.Minute() != 0 {
		t.Fatalf("local clock = %s, want 2011-12-31 09:00", local)
	}
	if _, offset := local.Zone(); offset != 14*60*60 {
		t.Fatalf("offset = %d, want +14h", offset)
	}
}

func TestNextUnaffectedWithoutDST(t *testing.T) {
	shanghai := mustLocation(t, "Asia/Shanghai")
	// Shanghai has no DST. 02:30 is an ordinary wall time and maps to 18:30 UTC
	// on the previous civil date.
	after := time.Date(2027, 3, 13, 12, 0, 0, 0, shanghai)
	next, err := Next("30 2 * * *", "Asia/Shanghai", after)
	if err != nil {
		t.Fatalf("next: %v", err)
	}
	want := time.Date(2027, 3, 13, 18, 30, 0, 0, time.UTC)
	if !next.Equal(want) {
		t.Fatalf("next = %s, want %s", next, want)
	}
	local := next.In(shanghai)
	if local.Day() != 14 || local.Hour() != 2 || local.Minute() != 30 {
		t.Fatalf("local clock = %s, want 2027-03-14 02:30", local)
	}
}

func TestParseNormalizesWhitespace(t *testing.T) {
	parsed, err := Parse("  0   9  *  *  1-5 ", "")
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if parsed.Spec() != "0 9 * * 1-5" {
		t.Fatalf("spec = %q", parsed.Spec())
	}
	if parsed.Location().String() != DefaultTimezone {
		t.Fatalf("location = %s, want %s", parsed.Location(), DefaultTimezone)
	}
}
