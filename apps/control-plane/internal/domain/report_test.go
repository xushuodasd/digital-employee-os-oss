package domain

import (
	"strings"
	"testing"
	"time"
)

func TestPreviousReportPeriodWeekly(t *testing.T) {
	now := time.Date(2026, 11, 25, 10, 30, 0, 0, time.UTC) // 周三
	period, err := PreviousReportPeriod(ReportKindWeekly, now)
	if err != nil {
		t.Fatalf("weekly period: %v", err)
	}
	loc := ReportLocation()
	start := period.Start.In(loc)
	end := period.End.In(loc)
	if start.Weekday() != time.Monday || start.Format("2006-01-02") != "2026-11-16" {
		t.Fatalf("start = %s", start)
	}
	if end.Format("2006-01-02") != "2026-11-22" || end.Hour() != 23 {
		t.Fatalf("end = %s", end)
	}
	if !strings.Contains(period.Label, "第 47 周") {
		t.Fatalf("label = %s", period.Label)
	}
	if title := ReportTitle(period); title != "2026 年第 47 周经营周报" {
		t.Fatalf("title = %s", title)
	}
}

func TestPreviousReportPeriodMonthly(t *testing.T) {
	now := time.Date(2026, 11, 26, 1, 0, 0, 0, time.UTC)
	period, err := PreviousReportPeriod(ReportKindMonthly, now)
	if err != nil {
		t.Fatalf("monthly period: %v", err)
	}
	loc := ReportLocation()
	if got := period.Start.In(loc).Format("2006-01-02"); got != "2026-10-01" {
		t.Fatalf("start = %s", got)
	}
	if got := period.End.In(loc).Format("2006-01-02"); got != "2026-10-31" {
		t.Fatalf("end = %s", got)
	}
	if period.Label != "2026 年 10 月" {
		t.Fatalf("label = %s", period.Label)
	}
}

func TestManualReportPeriodValidation(t *testing.T) {
	period, err := ManualReportPeriod("2026-11-01", "2026-11-15")
	if err != nil {
		t.Fatalf("manual period: %v", err)
	}
	if period.Label != "2026-11-01 至 2026-11-15" {
		t.Fatalf("label = %s", period.Label)
	}
	if _, err := ManualReportPeriod("2026-11-15", "2026-11-01"); err == nil {
		t.Fatal("expected reversed dates to fail")
	}
	if _, err := ManualReportPeriod("2026/11/01", "2026-11-15"); err == nil {
		t.Fatal("expected invalid format to fail")
	}
	if _, err := ManualReportPeriod("2025-01-01", "2026-11-15"); err == nil {
		t.Fatal("expected range over 366 days to fail")
	}
}

func TestNormalizeReportSections(t *testing.T) {
	sections, err := NormalizeReportSections([]string{
		ReportSectionRisks, ReportSectionKPI, ReportSectionKPI, ReportSectionConclusion,
	})
	if err != nil {
		t.Fatalf("normalize sections: %v", err)
	}
	want := []string{ReportSectionKPI, ReportSectionRisks, ReportSectionConclusion}
	if len(sections) != len(want) {
		t.Fatalf("sections = %v", sections)
	}
	for index := range want {
		if sections[index] != want[index] {
			t.Fatalf("sections = %v, want %v", sections, want)
		}
	}
	if _, err := NormalizeReportSections([]string{"unknown"}); err == nil {
		t.Fatal("expected unknown section to fail")
	}
	if _, err := NormalizeReportSections(nil); err == nil {
		t.Fatal("expected empty sections to fail")
	}
}

func TestBuildReportContentAndMarkdown(t *testing.T) {
	period := ReportPeriod{
		Kind:  ReportKindWeekly,
		Label: "2026 年第 47 周（11-16 至 11-22）",
		Start: time.Date(2026, 11, 16, 0, 0, 0, 0, time.UTC),
		End:   time.Date(2026, 11, 22, 23, 59, 59, 0, time.UTC),
	}
	template := ReportTemplate{Name: "默认", Kind: "all", Sections: DefaultReportSections()}
	dashboard := Dashboard{
		Scope:             "all",
		OrgMetricsVisible: true,
		Sales: DashboardSales{
			OpenCount:          3,
			OpenAmountYuan:     8_600_000,
			WeightedAmountYuan: 5_200_000,
			WonCount:           2,
			WonAmountYuan:      2_400_000,
			LostCount:          1,
			WinRate:            66.7,
			Funnel: []OpportunityFunnelStage{
				{Stage: "proposal", Label: "方案", Count: 1, AmountYuan: 1_800_000},
			},
		},
		Cost: DashboardCost{
			Visible: true, AICostMicros: 1_250_000, AIRequests: 12,
			WalletAvailableMicros: 20_000_000, EmployeeRuns: 4, EmployeeSuccessRate: 75,
		},
		Approvals: DashboardApprovals{Visible: true, Pending: 2, Overdue: 1, Decided: 3},
		Activity:  DashboardActivity{NewOpportunities: 4, FollowUps: 9, StageAdvances: 3, BidVisible: true},
		Risks: []DashboardRisk{
			{Kind: DashboardRiskApprovalOverdue, Title: "合同审批", Detail: "待审批已超时 26 小时", Severity: "high"},
		},
	}
	content, summary := BuildReportContent(period, template, dashboard)
	if len(content.Sections) != len(DefaultReportSections())-1 {
		t.Fatalf("sections = %d", len(content.Sections))
	}
	if len(content.Conclusions) == 0 || summary == "" {
		t.Fatal("expected conclusions and summary")
	}
	report := Report{
		Title:       "2026 年第 47 周经营周报",
		Period:      period,
		Summary:     summary,
		Metrics:     dashboard,
		Content:     content,
		GeneratedAt: time.Date(2026, 11, 23, 9, 0, 0, 0, time.UTC),
	}
	markdown := RenderReportMarkdown(report)
	for _, needle := range []string{
		"# 2026 年第 47 周经营周报",
		"## 核心指标",
		"## 风险提醒",
		"## 结论与建议",
		"合同审批",
	} {
		if !strings.Contains(markdown, needle) {
			t.Fatalf("markdown missing %q:\n%s", needle, markdown)
		}
	}
}
