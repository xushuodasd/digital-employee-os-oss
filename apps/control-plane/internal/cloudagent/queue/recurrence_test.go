package queue

import (
	"bytes"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/schedule"
)

func assertWeekdays(t *testing.T, got, want []int) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("weekdays = %v, want %v", got, want)
	}
	for index := range want {
		if got[index] != want[index] {
			t.Fatalf("weekdays = %v, want %v", got, want)
		}
	}
}

func TestNextOccurrenceStrictlyAfter(t *testing.T) {
	// 2026-12-07 is a Monday; the occurrence itself must not be returned again.
	at := time.Date(2026, 12, 7, 8, 30, 0, 0, time.UTC)
	next, err := NextOccurrence("08:30", "UTC", []int{1}, at)
	if err != nil {
		t.Fatalf("next occurrence: %v", err)
	}
	want := time.Date(2026, 12, 14, 8, 30, 0, 0, time.UTC)
	if !next.Equal(want) {
		t.Fatalf("next = %s, want %s", next, want)
	}

	// A time inside the minute before the clock still resolves to that minute.
	before, err := NextOccurrence("08:30", "UTC", []int{1}, at.Add(-30*time.Second))
	if err != nil {
		t.Fatalf("next occurrence before minute: %v", err)
	}
	if !before.Equal(at) {
		t.Fatalf("next = %s, want %s", before, at)
	}
}

func TestNextOccurrenceDailyUnchanged(t *testing.T) {
	location, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	// 2027-03-14 is the spring-forward day in New York, so this includes the
	// nonexistent 02:30 wall time that must be skipped by both paths.
	after := time.Date(2027, 3, 13, 12, 0, 0, 0, location)
	for _, clock := range []string{"02:30", "09:00", "23:59"} {
		for _, testCase := range []struct {
			name     string
			weekdays []int
		}{
			{name: "nil", weekdays: nil},
			{name: "empty", weekdays: []int{}},
		} {
			t.Run(clock+"/"+testCase.name, func(t *testing.T) {
				got, err := NextOccurrence(clock, "America/New_York", testCase.weekdays, after)
				if err != nil {
					t.Fatalf("next occurrence: %v", err)
				}
				want, err := NextDaily(clock, "America/New_York", after)
				if err != nil {
					t.Fatalf("next daily: %v", err)
				}
				if !got.Equal(want) {
					t.Fatalf("next = %s, want NextDaily %s", got, want)
				}
				if got.Location() != time.UTC {
					t.Fatalf("location = %s, want UTC", got.Location())
				}
			})
		}
	}
}

func TestNextOccurrenceSelectsWeekdays(t *testing.T) {
	// 2026-12-02 is a Wednesday. The list is deliberately unsorted; Monday
	// follows Wednesday, and the clock must stay at 08:30.
	after := time.Date(2026, 12, 2, 8, 30, 0, 0, time.UTC)
	next, err := NextOccurrence("08:30", "UTC", []int{3, 1}, after)
	if err != nil {
		t.Fatalf("next occurrence: %v", err)
	}
	want := time.Date(2026, 12, 7, 8, 30, 0, 0, time.UTC)
	if !next.Equal(want) {
		t.Fatalf("next = %s, want %s", next, want)
	}

	// ISO 7 is Sunday, which the cron evaluator expresses as 0.
	sunday, err := NextOccurrence("08:30", "UTC", []int{7}, after)
	if err != nil {
		t.Fatalf("next Sunday: %v", err)
	}
	wantSunday := time.Date(2026, 12, 6, 8, 30, 0, 0, time.UTC)
	if !sunday.Equal(wantSunday) {
		t.Fatalf("next Sunday = %s, want %s", sunday, wantSunday)
	}
}

func TestNextOccurrenceWeekdayAfterDSTGap(t *testing.T) {
	location, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	// Saturday 2027-03-13 12:00 EST. DST begins the next morning, so the first
	// Monday occurrence is in EDT and must still be 09:00 local.
	after := time.Date(2027, 3, 13, 12, 0, 0, 0, location)
	next, err := NextOccurrence("09:00", "America/New_York", []int{1}, after)
	if err != nil {
		t.Fatalf("next occurrence: %v", err)
	}
	want := time.Date(2027, 3, 15, 9, 0, 0, 0, location)
	if !next.Equal(want) {
		t.Fatalf("next = %s, want %s", next, want)
	}
	local := next.In(location)
	if local.Hour() != 9 || local.Minute() != 0 {
		t.Fatalf("local clock = %s, want 09:00", local)
	}
	if _, offset := local.Zone(); offset != -4*60*60 {
		t.Fatalf("offset = %d, want EDT (-4h)", offset)
	}
}

func TestNextOccurrenceWeekdayMatchesCronAcrossGap(t *testing.T) {
	location, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	after := time.Date(2027, 3, 13, 12, 0, 0, 0, location)
	got, err := NextOccurrence("02:30", "America/New_York", []int{7}, after)
	if err != nil {
		t.Fatalf("next occurrence: %v", err)
	}
	// 02:30 does not exist on the transition day; the weekday path must skip
	// it the same way the cron evaluator does.
	reference, err := schedule.Parse("30 2 * * 0", "America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	want, err := reference.Next(after)
	if err != nil {
		t.Fatal(err)
	}
	if !got.Equal(want.UTC()) {
		t.Fatalf("next = %s, want cron %s", got, want.UTC())
	}
}

// TestNextOccurrenceWallTimeAcrossDST pins the corrected wall-clock rule for
// both the daily and weekly queue paths: nonexistent local times are skipped and
// repeated local times use only the first occurrence.
func TestNextOccurrenceWallTimeAcrossDST(t *testing.T) {
	cases := []struct {
		name     string
		clock    string
		timezone string
		weekdays []int
		after    time.Time
		want     time.Time
	}{
		{
			name:     "new york daily spring forward skips missing 02:30",
			clock:    "02:30",
			timezone: "America/New_York",
			after:    time.Date(2027, 3, 13, 17, 0, 0, 0, time.UTC), // 12:00 EST
			want:     time.Date(2027, 3, 15, 6, 30, 0, 0, time.UTC), // 02:30 EDT
		},
		{
			name:     "new york weekly spring forward skips missing sunday 02:30",
			clock:    "02:30",
			timezone: "America/New_York",
			weekdays: []int{7},
			after:    time.Date(2027, 3, 13, 17, 0, 0, 0, time.UTC), // 12:00 EST
			want:     time.Date(2027, 3, 21, 6, 30, 0, 0, time.UTC), // next Sunday 02:30 EDT
		},
		{
			name:     "new york daily fold uses first 01:30",
			clock:    "01:30",
			timezone: "America/New_York",
			after:    time.Date(2027, 11, 6, 16, 0, 0, 0, time.UTC), // 12:00 EDT
			want:     time.Date(2027, 11, 7, 5, 30, 0, 0, time.UTC), // 01:30 EDT
		},
		{
			name:     "new york weekly fold uses first sunday 01:30",
			clock:    "01:30",
			timezone: "America/New_York",
			weekdays: []int{7},
			after:    time.Date(2027, 11, 6, 16, 0, 0, 0, time.UTC), // 12:00 EDT
			want:     time.Date(2027, 11, 7, 5, 30, 0, 0, time.UTC), // 01:30 EDT
		},
		{
			name:     "berlin weekly fold uses first sunday 02:30",
			clock:    "02:30",
			timezone: "Europe/Berlin",
			weekdays: []int{7},
			// 2027-10-31 03:00 CEST returns to 02:00 CET; Go's time.Date picks
			// the later (CET) instant, so the first is 00:30 UTC.
			after: time.Date(2027, 10, 30, 10, 0, 0, 0, time.UTC), // 12:00 CEST
			want:  time.Date(2027, 10, 31, 0, 30, 0, 0, time.UTC), // 02:30 CEST
		},
		{
			name:     "lord howe half-hour gap skips missing 02:15",
			clock:    "02:15",
			timezone: "Australia/Lord_Howe",
			// 2027-10-03 02:00 +10:30 jumps to 02:30 +11:00, so 02:15 does not
			// exist; the next hit is 2027-10-04 02:15 +11:00.
			after: time.Date(2027, 10, 2, 12, 0, 0, 0, time.UTC), // 22:30 +10:30
			want:  time.Date(2027, 10, 3, 15, 15, 0, 0, time.UTC),
		},
		{
			name:     "lord howe half-hour fold uses first 01:45",
			clock:    "01:45",
			timezone: "Australia/Lord_Howe",
			// 2027-04-04 02:00 +11:00 returns to 01:30 +10:30, so 01:45 occurs
			// first at 14:45 UTC and again at 15:15 UTC.
			after: time.Date(2027, 4, 3, 12, 0, 0, 0, time.UTC), // 23:00 +11:00
			want:  time.Date(2027, 4, 3, 14, 45, 0, 0, time.UTC),
		},
		{
			name:     "shanghai weekly remains unaffected",
			clock:    "02:30",
			timezone: "Asia/Shanghai",
			weekdays: []int{7},
			after:    time.Date(2027, 3, 13, 4, 0, 0, 0, time.UTC),   // 12:00 CST
			want:     time.Date(2027, 3, 13, 18, 30, 0, 0, time.UTC), // Sunday 02:30 CST
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got, err := NextOccurrence(testCase.clock, testCase.timezone, testCase.weekdays, testCase.after)
			if err != nil {
				t.Fatalf("next occurrence: %v", err)
			}
			if !got.Equal(testCase.want) {
				t.Fatalf("next = %s, want %s", got, testCase.want)
			}
			if got.Location() != time.UTC {
				t.Fatalf("location = %s, want UTC", got.Location())
			}
		})
	}
}

// TestNextOccurrenceFoldDoesNotRepeat requires a wall time that occurs twice to
// fire once, at its first occurrence, and never again at the later fold.
func TestNextOccurrenceFoldDoesNotRepeat(t *testing.T) {
	first := time.Date(2027, 11, 7, 5, 30, 0, 0, time.UTC)   // 01:30 EDT
	later := time.Date(2027, 11, 7, 6, 30, 0, 0, time.UTC)   // 01:30 EST
	between := time.Date(2027, 11, 7, 6, 0, 0, 0, time.UTC)  // 01:00 EST, before the later 01:30
	nextDay := time.Date(2027, 11, 8, 6, 30, 0, 0, time.UTC) // 01:30 EST Monday
	nextSunday := time.Date(2027, 11, 14, 6, 30, 0, 0, time.UTC)

	for _, testCase := range []struct {
		name     string
		after    time.Time
		weekdays []int
		want     time.Time
	}{
		{name: "daily after first occurrence", after: first, want: nextDay},
		{name: "daily between fold occurrences", after: between, want: nextDay},
		{name: "daily after later occurrence", after: later, want: nextDay},
		{name: "weekly after first occurrence", after: first, weekdays: []int{7}, want: nextSunday},
		{name: "weekly between fold occurrences", after: between, weekdays: []int{7}, want: nextSunday},
		{name: "weekly after later occurrence", after: later, weekdays: []int{7}, want: nextSunday},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			got, err := NextOccurrence("01:30", "America/New_York", testCase.weekdays, testCase.after)
			if err != nil {
				t.Fatalf("next occurrence: %v", err)
			}
			if !got.Equal(testCase.want) {
				t.Fatalf("next = %s, want %s", got, testCase.want)
			}
			if got.Equal(later) {
				t.Fatalf("replayed the later fold occurrence %s", later)
			}
		})
	}
}

func TestNormalizePlanWeekdaysCanonical(t *testing.T) {
	now := time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)
	weekdays := []int{5, 1, 3}
	draft, err := NormalizePlan(SkillDailyBrief, PlanInput{
		Enabled:  true,
		Time:     "08:30",
		Timezone: "UTC",
		Weekdays: &weekdays,
		Spec:     Spec{Topic: "太空简报"},
	}, now)
	if err != nil {
		t.Fatalf("normalize plan: %v", err)
	}
	if !draft.WeekdaysSet {
		t.Fatal("explicit weekdays must be marked as set")
	}
	assertWeekdays(t, draft.Weekdays, []int{1, 3, 5})
	if draft.NextRunAt == nil {
		t.Fatal("enabled plan must have a next run")
	}
	want := time.Date(2026, 12, 2, 8, 30, 0, 0, time.UTC)
	if !draft.NextRunAt.Equal(want) {
		t.Fatalf("next run = %s, want %s", draft.NextRunAt, want)
	}
	// The caller's slice must not be reordered or aliased.
	assertWeekdays(t, weekdays, []int{5, 1, 3})
}

func TestNormalizePlanExplicitEmptyWeekdaysMeansDaily(t *testing.T) {
	now := time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)
	weekdays := []int{}
	draft, err := NormalizePlan(SkillDailyBrief, PlanInput{
		Enabled:  true,
		Time:     "08:30",
		Timezone: "UTC",
		Weekdays: &weekdays,
		Spec:     Spec{Topic: "太空简报"},
	}, now)
	if err != nil {
		t.Fatalf("normalize plan: %v", err)
	}
	if !draft.WeekdaysSet {
		t.Fatal("explicit empty weekdays must be marked as set")
	}
	if len(draft.Weekdays) != 0 {
		t.Fatalf("weekdays = %v, want daily", draft.Weekdays)
	}
	want, err := NextDaily("08:30", "UTC", now)
	if err != nil {
		t.Fatal(err)
	}
	if draft.NextRunAt == nil || !draft.NextRunAt.Equal(want) {
		t.Fatalf("next run = %v, want daily %s", draft.NextRunAt, want)
	}
}

func TestPlanInputLegacyPayloadRoundTrip(t *testing.T) {
	// A legacy client payload has no weekdays field at all.
	var legacy PlanInput
	if err := json.Unmarshal([]byte(
		`{"enabled":true,"time":"08:30","timezone":"UTC","spec":{"topic":"太空简报"}}`,
	), &legacy); err != nil {
		t.Fatalf("decode legacy payload: %v", err)
	}
	if legacy.Weekdays != nil {
		t.Fatalf("legacy weekdays = %v, want nil", legacy.Weekdays)
	}

	now := time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)
	draft, err := NormalizePlan(SkillDailyBrief, legacy, now)
	if err != nil {
		t.Fatalf("normalize legacy plan: %v", err)
	}
	if draft.WeekdaysSet {
		t.Fatal("omitted weekdays must remain unresolved for the store")
	}
	if len(draft.Weekdays) != 0 {
		t.Fatalf("weekdays = %v, want daily provisional", draft.Weekdays)
	}
	want, err := NextDaily("08:30", "UTC", now)
	if err != nil {
		t.Fatal(err)
	}
	if draft.NextRunAt == nil || !draft.NextRunAt.Equal(want) {
		t.Fatalf("next run = %v, want daily %s", draft.NextRunAt, want)
	}

	// Legacy and daily plans omit weekdays when read back.
	payload, err := json.Marshal(Plan{
		Skill:     draft.Skill,
		Enabled:   draft.Enabled,
		Time:      draft.Time,
		Timezone:  draft.Timezone,
		Weekdays:  draft.Weekdays,
		Spec:      draft.Spec,
		NextRunAt: draft.NextRunAt,
	})
	if err != nil {
		t.Fatalf("encode plan: %v", err)
	}
	if bytes.Contains(payload, []byte(`"weekdays"`)) {
		t.Fatalf("daily plan encoded weekdays: %s", payload)
	}

	// An explicit selection survives a JSON round trip.
	var selected PlanInput
	if err := json.Unmarshal([]byte(
		`{"enabled":true,"time":"08:30","timezone":"UTC","weekdays":[5,1,3],"spec":{"topic":"太空简报"}}`,
	), &selected); err != nil {
		t.Fatalf("decode selected payload: %v", err)
	}
	if selected.Weekdays == nil {
		t.Fatal("explicit weekdays were lost")
	}
	assertWeekdays(t, *selected.Weekdays, []int{5, 1, 3})
	selectedDraft, err := NormalizePlan(SkillDailyBrief, selected, now)
	if err != nil {
		t.Fatalf("normalize selected plan: %v", err)
	}
	if !selectedDraft.WeekdaysSet {
		t.Fatal("explicit weekdays must be marked as set")
	}
	assertWeekdays(t, selectedDraft.Weekdays, []int{1, 3, 5})
}

func TestPlanInputWeekdaysNullAndEmptyJSON(t *testing.T) {
	now := time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)
	cases := []struct {
		name      string
		payload   string
		wantNil   bool
		wantSet   bool
		wantDaily bool
	}{
		{
			name:      "null resolves from stored plan",
			payload:   `{"enabled":true,"time":"08:30","timezone":"UTC","weekdays":null,"spec":{"topic":"太空简报"}}`,
			wantNil:   true,
			wantSet:   false,
			wantDaily: true,
		},
		{
			name:      "empty array selects daily explicitly",
			payload:   `{"enabled":true,"time":"08:30","timezone":"UTC","weekdays":[],"spec":{"topic":"太空简报"}}`,
			wantNil:   false,
			wantSet:   true,
			wantDaily: true,
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			var input PlanInput
			if err := json.Unmarshal([]byte(testCase.payload), &input); err != nil {
				t.Fatalf("decode payload: %v", err)
			}
			if (input.Weekdays == nil) != testCase.wantNil {
				t.Fatalf("weekdays pointer = %v, want nil=%t", input.Weekdays, testCase.wantNil)
			}
			draft, err := NormalizePlan(SkillDailyBrief, input, now)
			if err != nil {
				t.Fatalf("normalize plan: %v", err)
			}
			if draft.WeekdaysSet != testCase.wantSet {
				t.Fatalf("weekdays set = %t, want %t", draft.WeekdaysSet, testCase.wantSet)
			}
			if len(draft.Weekdays) != 0 {
				t.Fatalf("weekdays = %v, want empty", draft.Weekdays)
			}
			if testCase.wantDaily {
				want, err := NextDaily("08:30", "UTC", now)
				if err != nil {
					t.Fatal(err)
				}
				if draft.NextRunAt == nil || !draft.NextRunAt.Equal(want) {
					t.Fatalf("next run = %v, want daily %s", draft.NextRunAt, want)
				}
			}
		})
	}
}

func TestWeekdaysValidation(t *testing.T) {
	cases := []struct {
		name     string
		weekdays []int
	}{
		{"below range", []int{0}},
		{"above range", []int{8}},
		{"duplicate", []int{2, 2}},
		{"too many", []int{1, 2, 3, 4, 5, 6, 7, 1}},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			weekdays := testCase.weekdays
			_, err := NormalizePlan(SkillDailyBrief, PlanInput{
				Enabled:  true,
				Time:     "08:30",
				Timezone: "UTC",
				Weekdays: &weekdays,
				Spec:     Spec{Topic: "太空简报"},
			}, time.Now())
			if !errors.Is(err, ErrValidation) {
				t.Fatalf("err = %v, want ErrValidation", err)
			}
			if ValidationMessage(err) == "" {
				t.Fatal("expected a user-facing validation message")
			}
		})
	}

	if _, err := NextOccurrence("08:30", "UTC", []int{0}, time.Now()); !errors.Is(err, ErrValidation) {
		t.Fatalf("next occurrence err = %v, want ErrValidation", err)
	}
}
