package queue

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestNormalizePlanDailyBrief(t *testing.T) {
	now := time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)
	draft, err := NormalizePlan(SkillDailyBrief, PlanInput{
		Enabled:  true,
		Time:     "08:30",
		Timezone: "Asia/Shanghai",
		Spec: Spec{
			Topic:      "  太空简报  ",
			SourcePath: "inbox/./news.csv",
			Recipient:  "digest@example.test",
		},
	}, now)
	if err != nil {
		t.Fatalf("normalize plan: %v", err)
	}
	if draft.Skill != SkillDailyBrief || !draft.Enabled || draft.Time != "08:30" || draft.Timezone != "Asia/Shanghai" {
		t.Fatalf("unexpected draft: %+v", draft)
	}
	if draft.NextRunAt == nil {
		t.Fatal("enabled plan must have a next run")
	}
	location, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	if local := draft.NextRunAt.In(location); local.Hour() != 8 || local.Minute() != 30 {
		t.Fatalf("next run local = %s", local)
	}

	var spec Spec
	if err := json.Unmarshal(draft.Spec, &spec); err != nil {
		t.Fatalf("decode snapshot: %v", err)
	}
	if spec.Topic != "太空简报" {
		t.Fatalf("topic not trimmed: %q", spec.Topic)
	}
	if spec.SourcePath != "inbox/news.csv" {
		t.Fatalf("source path not cleaned: %q", spec.SourcePath)
	}
}

func TestNormalizePlanDisabledClearsNextRun(t *testing.T) {
	draft, err := NormalizePlan(SkillCSVSummary, PlanInput{
		Enabled:  false,
		Time:     "23:59",
		Timezone: "UTC",
		Spec:     Spec{SourcePath: "reports/sales.csv"},
	}, time.Now())
	if err != nil {
		t.Fatalf("normalize plan: %v", err)
	}
	if draft.NextRunAt != nil {
		t.Fatalf("disabled plan next run = %v", draft.NextRunAt)
	}
}

func TestNormalizePlanRejectsInvalidInput(t *testing.T) {
	now := time.Now()
	validDaily := PlanInput{
		Enabled: true, Time: "08:30", Timezone: "Asia/Shanghai", Spec: Spec{Topic: "太空"},
	}
	cases := []struct {
		name  string
		skill string
		input PlanInput
	}{
		{"unknown skill", "shell", validDaily},
		{"empty timezone", "daily-brief", func() PlanInput {
			input := validDaily
			input.Timezone = ""
			return input
		}()},
		{"local timezone", "daily-brief", func() PlanInput {
			input := validDaily
			input.Timezone = "Local"
			return input
		}()},
		{"bad timezone", "daily-brief", func() PlanInput {
			input := validDaily
			input.Timezone = "Mars/Olympus"
			return input
		}()},
		{"bad clock", "daily-brief", func() PlanInput {
			input := validDaily
			input.Time = "8:30"
			return input
		}()},
		{"missing topic", "daily-brief", func() PlanInput {
			input := validDaily
			input.Spec.Topic = "  "
			return input
		}()},
		{"multi-line topic", "daily-brief", func() PlanInput {
			input := validDaily
			input.Spec.Topic = "a\nb"
			return input
		}()},
		{"absolute source", "daily-brief", func() PlanInput {
			input := validDaily
			input.Spec.SourcePath = "/etc/passwd"
			return input
		}()},
		{"traversal source", "daily-brief", func() PlanInput {
			input := validDaily
			input.Spec.SourcePath = "../secrets.txt"
			return input
		}()},
		{"backslash source", "daily-brief", func() PlanInput {
			input := validDaily
			input.Spec.SourcePath = `inbox\news.csv`
			return input
		}()},
		{"invalid recipient", "daily-brief", func() PlanInput {
			input := validDaily
			input.Spec.Recipient = "not-an-address"
			return input
		}()},
		{"csv missing source", "csv-summary", PlanInput{
			Enabled: true, Time: "08:30", Timezone: "UTC", Spec: Spec{Topic: "汇总"},
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := NormalizePlan(tc.skill, tc.input, now)
			if !errors.Is(err, ErrValidation) {
				t.Fatalf("err = %v, want ErrValidation", err)
			}
			if ValidationMessage(err) == "" || strings.HasPrefix(ValidationMessage(err), ErrValidation.Error()) {
				t.Fatalf("unexpected validation message %q", ValidationMessage(err))
			}
		})
	}
}

func TestNextDailyStrictlyAfter(t *testing.T) {
	at := time.Date(2026, 12, 2, 8, 30, 0, 0, time.UTC)
	next, err := NextDaily("08:30", "UTC", at)
	if err != nil {
		t.Fatal(err)
	}
	want := time.Date(2026, 12, 3, 8, 30, 0, 0, time.UTC)
	if !next.Equal(want) {
		t.Fatalf("next = %s, want %s", next, want)
	}
}

func TestValidSkillAndEffectKey(t *testing.T) {
	if !ValidSkill("daily-brief") || !ValidSkill("csv-summary") {
		t.Fatal("expected V0 skills to be valid")
	}
	if ValidSkill("shell") {
		t.Fatal("unknown skill accepted")
	}
	if got := EffectKey("run-1", "email:user@example.test"); got != "run-1:email:user@example.test" {
		t.Fatalf("effect key = %q", got)
	}
}
