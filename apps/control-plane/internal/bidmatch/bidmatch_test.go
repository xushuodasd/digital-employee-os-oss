package bidmatch

import (
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func ptrInt64(value int64) *int64 { return &value }

func ptrTime(value time.Time) *time.Time { return &value }

func TestScoreHighMatch(t *testing.T) {
	now := time.Date(2026, 11, 23, 10, 0, 0, 0, time.UTC)
	notice := domain.BidNotice{
		Title:       "某市政务云 AI 中台建设项目",
		Summary:     "包含数据治理与智能问答",
		Region:      "浙江·杭州",
		BudgetYuan:  ptrInt64(8_600_000),
		PublishedAt: now.Add(-2 * time.Hour),
		DeadlineAt:  ptrTime(now.Add(6 * time.Hour)),
	}

	match := Score(notice, DefaultProfile("org-1"), now)

	if match.Level != LevelHigh {
		t.Fatalf("level = %s, want %s", match.Level, LevelHigh)
	}
	if match.Score < 80 || match.Score > 99 {
		t.Fatalf("score = %d, want 80..99", match.Score)
	}
	if len(match.Reasons) == 0 || len(match.Reasons) > 3 {
		t.Fatalf("unexpected reasons: %v", match.Reasons)
	}
}

func TestScoreLowSignal(t *testing.T) {
	now := time.Date(2026, 11, 23, 10, 0, 0, 0, time.UTC)
	notice := domain.BidNotice{
		Title:       "办公用品配送服务",
		Region:      "黑龙江",
		BudgetYuan:  ptrInt64(100_000),
		PublishedAt: now.Add(-30 * 24 * time.Hour),
		DeadlineAt:  ptrTime(now.Add(-24 * time.Hour)),
	}

	match := Score(notice, DefaultProfile("org-1"), now)

	if match.Level != LevelWatch {
		t.Fatalf("level = %s, want %s", match.Level, LevelWatch)
	}
	if match.Score >= 60 {
		t.Fatalf("score = %d, want below 60", match.Score)
	}
}

func TestScoreMatchesRegionPrefix(t *testing.T) {
	now := time.Date(2026, 11, 23, 10, 0, 0, 0, time.UTC)
	notice := domain.BidNotice{
		Title:       "工单分拨平台",
		Region:      "四川·成都",
		PublishedAt: now,
	}

	match := Score(notice, DefaultProfile("org-1"), now)

	found := false
	for _, reason := range match.Reasons {
		if reason == "区域匹配：四川·成都" {
			found = true
		}
	}
	if !found {
		t.Fatalf("reasons missing region match: %v", match.Reasons)
	}
}

func TestLevelBoundaries(t *testing.T) {
	cases := []struct {
		score int
		level string
	}{
		{80, LevelHigh},
		{79, LevelFollow},
		{60, LevelFollow},
		{59, LevelWatch},
	}
	for _, testCase := range cases {
		if got := levelFor(testCase.score); got != testCase.level {
			t.Fatalf("levelFor(%d) = %s, want %s", testCase.score, got, testCase.level)
		}
	}
}
