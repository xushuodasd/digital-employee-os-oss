package store

import (
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/testdb"
)

func TestPostgresReporting(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	templates, err := st.ListReportTemplates(ctx, testOrgID)
	if err != nil || len(templates) == 0 {
		t.Fatalf("templates = %v, err = %v", templates, err)
	}

	report, created, err := st.CreateReport(ctx, testOrgID, testUserID, "trace-pg-report", domain.ReportCreate{
		Kind: domain.ReportKindWeekly,
	})
	if err != nil {
		t.Fatalf("create weekly report: %v", err)
	}
	if !created || report.Title == "" || len(report.Content.Sections) == 0 {
		t.Fatalf("unexpected report: created=%v report=%+v", created, report)
	}
	if report.Metrics.Sales.OpenCount == 0 {
		t.Fatalf("expected seeded pipeline: %+v", report.Metrics.Sales)
	}

	replayed, created, err := st.CreateReport(ctx, testOrgID, testUserID, "trace-pg-report-2", domain.ReportCreate{
		Kind: domain.ReportKindWeekly,
	})
	if err != nil || created || replayed.ID != report.ID {
		t.Fatalf("weekly idempotency: created=%v id=%s err=%v", created, replayed.ID, err)
	}

	manual, created, err := st.CreateReport(ctx, testOrgID, testUserID, "trace-pg-report-3", domain.ReportCreate{
		Kind: domain.ReportKindManual, From: "2026-11-01", To: "2026-11-15",
	})
	if err != nil || !created || manual.Title == "" {
		t.Fatalf("manual report: created=%v err=%v", created, err)
	}

	list, err := st.ListReports(ctx, testOrgID, domain.ReportFilter{Kind: domain.ReportKindMonthly})
	if err != nil || list.Total != 0 {
		t.Fatalf("monthly list = %+v, err = %v", list, err)
	}
	list, err = st.ListReports(ctx, testOrgID, domain.ReportFilter{})
	if err != nil || list.Total < 2 || len(list.Items) < 2 {
		t.Fatalf("report list = %+v, err = %v", list, err)
	}
	if list.Items[0].Metrics.Sales.OpenCount != 0 {
		t.Fatalf("list item should omit metrics")
	}

	detail, err := st.GetReport(ctx, testOrgID, report.ID)
	if err != nil || detail.ID != report.ID {
		t.Fatalf("get report: %v", err)
	}

	template, err := st.CreateReportTemplate(ctx, testOrgID, testUserID, "trace-pg-template", domain.ReportTemplateInput{
		Name: "PG 周报模板", Kind: domain.ReportKindWeekly,
		Sections: []string{domain.ReportSectionKPI, domain.ReportSectionConclusion},
	})
	if err != nil {
		t.Fatalf("create template: %v", err)
	}
	if _, err := st.CreateReportTemplate(ctx, testOrgID, testUserID, "trace-pg-template", domain.ReportTemplateInput{
		Name: "PG 周报模板", Kind: domain.ReportKindWeekly, Sections: domain.DefaultReportSections(),
	}); err != ErrConflict {
		t.Fatalf("duplicate template err = %v, want ErrConflict", err)
	}
	if err := st.DeleteReportTemplate(ctx, testOrgID, template.ID, testUserID, "trace-pg-template"); err != nil {
		t.Fatalf("delete template: %v", err)
	}

	channel, err := st.CreateReportChannel(ctx, testOrgID, testUserID, "trace-pg-channel", domain.ReportChannelInput{
		Name: "PG 飞书群", Type: domain.ReportChannelFeishu,
		TargetURL: "https://example.com/hook", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create channel: %v", err)
	}
	if channel.HasSecret {
		t.Fatalf("channel should not have secret")
	}

	delivery, err := st.CreateReportDelivery(
		ctx, testOrgID, report.ID, channel.ID, testUserID, "trace-pg-delivery",
	)
	if err != nil {
		t.Fatalf("create delivery: %v", err)
	}

	// 管理员连接跨租户扫描待投递记录，验证调度器入口可用。
	adminPool := testdb.Owner(t)
	admin := NewPostgres(adminPool)

	schedules, err := admin.ListAllReportSchedules(ctx)
	if err != nil {
		t.Fatalf("list schedules: %v", err)
	}
	foundSchedule := false
	for _, schedule := range schedules {
		if schedule.OrgID == testOrgID {
			foundSchedule = schedule.WeeklyEnabled && schedule.MonthlyEnabled
		}
	}
	if !foundSchedule {
		t.Fatalf("demo schedule missing: %+v", schedules)
	}

	pending, err := admin.ListPendingReportDeliveries(ctx, time.Now().UTC(), 50)
	if err != nil {
		t.Fatalf("list pending deliveries: %v", err)
	}
	foundJob := false
	for _, job := range pending {
		if job.Delivery.ID == delivery.ID {
			foundJob = true
			if job.Channel.TargetURL != channel.TargetURL || job.Title == "" {
				t.Fatalf("unexpected job: %+v", job)
			}
		}
	}
	if !foundJob {
		t.Fatalf("delivery not found in pending jobs: %+v", pending)
	}
	claimed, err := admin.ClaimReportDelivery(ctx, testOrgID, delivery.ID, time.Now().UTC())
	if err != nil || !claimed {
		t.Fatalf("claim delivery = %v, err = %v", claimed, err)
	}
	if err := admin.FinishReportDelivery(
		ctx, testOrgID, delivery.ID, domain.ReportDeliverySent, "",
	); err != nil {
		t.Fatalf("finish delivery: %v", err)
	}
	deliveries, err := st.ListReportDeliveries(ctx, testOrgID, report.ID)
	if err != nil || len(deliveries) != 1 || deliveries[0].Status != domain.ReportDeliverySent {
		t.Fatalf("deliveries = %+v, err = %v", deliveries, err)
	}

	schedule, err := st.UpdateReportSchedule(ctx, testOrgID, testUserID, "trace-pg-settings", false, true)
	if err != nil || schedule.WeeklyEnabled || !schedule.MonthlyEnabled {
		t.Fatalf("update schedule: %+v, err = %v", schedule, err)
	}
	// 恢复演示租户默认设置，避免影响其他用例。
	if _, err := st.UpdateReportSchedule(ctx, testOrgID, testUserID, "trace-pg-settings", true, true); err != nil {
		t.Fatalf("restore schedule: %v", err)
	}
}
