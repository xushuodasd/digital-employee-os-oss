package domain

import (
	"testing"
	"time"
)

func TestNormalizeDashboardQuery(t *testing.T) {
	now := time.Date(2026, 11, 26, 15, 30, 0, 0, time.UTC)

	query, window := NormalizeDashboardQuery(DashboardQuery{Days: 7, Scope: "department"}, now)
	if query.Scope != "department" || query.IncludeOrg {
		t.Fatalf("unexpected normalized query: %+v", query)
	}
	if window.Days != 7 || window.Label != "近 7 天" {
		t.Fatalf("unexpected window: %+v", window)
	}
	if want := time.Date(2026, 11, 20, 0, 0, 0, 0, time.UTC); !window.From.Equal(want) {
		t.Fatalf("from = %s, want %s", window.From, want)
	}

	all, window := NormalizeDashboardQuery(DashboardQuery{Days: 30, Scope: "all"}, now)
	if !all.IncludeOrg || window.Days != 30 {
		t.Fatalf("all scope should include org metrics: %+v", all)
	}

	fallback, _ := NormalizeDashboardQuery(DashboardQuery{Days: 45, Scope: "unknown"}, now)
	if fallback.Days != DashboardDefaultDays || fallback.Scope != "all" || !fallback.IncludeOrg {
		t.Fatalf("unexpected fallback: %+v", fallback)
	}
	if DashboardDaysAllowed(45) || !DashboardDaysAllowed(90) {
		t.Fatal("unexpected allowed days")
	}
}

func TestBuildDashboardTrendZeroFills(t *testing.T) {
	now := time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC)
	_, window := NormalizeDashboardQuery(DashboardQuery{Days: 7, Scope: "all"}, now)
	trend := BuildDashboardTrend(window, DashboardTrendInput{
		WonAmountYuan:    map[string]int64{"2026-11-26": 1_200_000},
		AICostMicros:     map[string]int64{"2026-11-25": 400_000},
		ApprovalDecided:  map[string]int{"2026-11-24": 2},
		NewOpportunities: map[string]int{"2026-11-26": 1},
		ClosedCount:      map[string]int{"2026-11-26": 1},
	})
	if len(trend) != 7 {
		t.Fatalf("trend length = %d", len(trend))
	}
	if trend[0].Date != "2026-11-20" || trend[6].Date != "2026-11-26" {
		t.Fatalf("unexpected range: %s..%s", trend[0].Date, trend[6].Date)
	}
	last := trend[6]
	if last.WonAmountYuan != 1_200_000 || last.NewOpportunities != 1 || last.ClosedCount != 1 {
		t.Fatalf("unexpected last point: %+v", last)
	}
	if trend[5].AICostMicros != 400_000 || trend[4].ApprovalDecided != 2 {
		t.Fatalf("unexpected filled points: %+v %+v", trend[5], trend[4])
	}
	if trend[0].WonAmountYuan != 0 {
		t.Fatalf("expected zero fill: %+v", trend[0])
	}
}

func TestDashboardPermissionRoleMapping(t *testing.T) {
	cases := map[string]bool{
		"owner":      true,
		"admin":      true,
		"viewer":     true,
		"auditor":    true,
		"manager":    true,
		"sysadmin":   false,
		"secadmin":   false,
		"auditadmin": false,
	}
	for role, allowed := range cases {
		t.Run(role, func(t *testing.T) {
			got := HasPermission(EffectivePermissions([]string{role}, nil), string(PermissionDashboardRead))
			if got != allowed {
				t.Fatalf("role %s dashboard.read = %v, want %v", role, got, allowed)
			}
		})
	}
}
