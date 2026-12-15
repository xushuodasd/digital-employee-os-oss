package store

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func TestMemoryReportLifecycle(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	templates, err := st.ListReportTemplates(ctx, testOrgID)
	if err != nil || len(templates) == 0 {
		t.Fatalf("templates = %v, err = %v", templates, err)
	}
	if !templates[0].IsDefault || len(templates[0].Sections) == 0 {
		t.Fatalf("unexpected default template: %+v", templates[0])
	}

	weekly, created, err := st.CreateReport(ctx, testOrgID, testUserID, "trace-report-1", domain.ReportCreate{
		Kind: domain.ReportKindWeekly,
	})
	if err != nil {
		t.Fatalf("create weekly report: %v", err)
	}
	if !created {
		t.Fatal("first weekly report should be created")
	}
	if !strings.Contains(weekly.Title, "周") || weekly.Status != domain.ReportStatusReady {
		t.Fatalf("unexpected report: %+v", weekly)
	}
	if len(weekly.Content.Sections) == 0 || weekly.Summary == "" {
		t.Fatalf("empty content: %+v", weekly.Content)
	}
	if weekly.Metrics.Sales.OpenCount == 0 {
		t.Fatalf("expected seeded pipeline in metrics: %+v", weekly.Metrics.Sales)
	}

	replayed, created, err := st.CreateReport(ctx, testOrgID, testUserID, "trace-report-2", domain.ReportCreate{
		Kind: domain.ReportKindWeekly,
	})
	if err != nil {
		t.Fatalf("replay weekly report: %v", err)
	}
	if created || replayed.ID != weekly.ID {
		t.Fatalf("weekly report should be idempotent: created=%v id=%s", created, replayed.ID)
	}

	manual, created, err := st.CreateReport(ctx, testOrgID, testUserID, "trace-report-3", domain.ReportCreate{
		Kind:  domain.ReportKindManual,
		From:  "2026-11-01",
		To:    "2026-11-15",
		Title: "11 月上半月经营汇报",
	})
	if err != nil {
		t.Fatalf("create manual report: %v", err)
	}
	if !created || manual.Title != "11 月上半月经营汇报" {
		t.Fatalf("unexpected manual report: %+v", manual)
	}

	list, err := st.ListReports(ctx, testOrgID, domain.ReportFilter{})
	if err != nil {
		t.Fatalf("list reports: %v", err)
	}
	if list.Total < 2 || len(list.Items) < 2 {
		t.Fatalf("list = %+v", list)
	}
	if list.Items[0].Metrics.Sales.OpenCount != 0 {
		t.Fatalf("list item should omit metrics: %+v", list.Items[0].Metrics)
	}

	detail, err := st.GetReport(ctx, testOrgID, manual.ID)
	if err != nil || detail.ID != manual.ID {
		t.Fatalf("get report: %v", err)
	}

	schedule, err := st.UpdateReportSchedule(ctx, testOrgID, testUserID, "trace-settings", false, true)
	if err != nil || schedule.WeeklyEnabled || !schedule.MonthlyEnabled {
		t.Fatalf("update schedule: %+v, err = %v", schedule, err)
	}
	schedules, err := st.ListAllReportSchedules(ctx)
	if err != nil || len(schedules) == 0 {
		t.Fatalf("list schedules: %v, err = %v", schedules, err)
	}

	template, err := st.CreateReportTemplate(ctx, testOrgID, testUserID, "trace-template", domain.ReportTemplateInput{
		Name: "周报精简版", Kind: domain.ReportKindWeekly,
		Sections: []string{domain.ReportSectionKPI, domain.ReportSectionRisks},
	})
	if err != nil {
		t.Fatalf("create template: %v", err)
	}
	if _, err := st.CreateReportTemplate(ctx, testOrgID, testUserID, "trace-template", domain.ReportTemplateInput{
		Name: "周报精简版", Kind: domain.ReportKindWeekly, Sections: domain.DefaultReportSections(),
	}); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate template err = %v, want ErrConflict", err)
	}
	updated, err := st.UpdateReportTemplate(ctx, testOrgID, template.ID, testUserID, "trace-template", domain.ReportTemplateInput{
		Name: "周报精简版", Kind: "all", Sections: []string{domain.ReportSectionKPI}, IsDefault: true,
	})
	if err != nil || updated.Kind != "all" || !updated.IsDefault {
		t.Fatalf("update template: %+v, err = %v", updated, err)
	}
	if err := st.DeleteReportTemplate(ctx, testOrgID, template.ID, testUserID, "trace-template"); err != nil {
		t.Fatalf("delete template: %v", err)
	}

	channel, err := st.CreateReportChannel(ctx, testOrgID, testUserID, "trace-channel", domain.ReportChannelInput{
		Name: "飞书经营群", Type: domain.ReportChannelFeishu,
		TargetURL: "https://example.com/hook", Secret: "secret", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create channel: %v", err)
	}
	if !channel.HasSecret || channel.Secret != "secret" {
		t.Fatalf("channel secret not stored: %+v", channel)
	}

	delivery, err := st.CreateReportDelivery(
		ctx, testOrgID, weekly.ID, channel.ID, testUserID, "trace-delivery",
	)
	if err != nil {
		t.Fatalf("create delivery: %v", err)
	}
	pending, err := st.ListPendingReportDeliveries(ctx, time.Now().UTC(), 10)
	if err != nil || len(pending) != 1 {
		t.Fatalf("pending deliveries = %+v, err = %v", pending, err)
	}
	claimed, err := st.ClaimReportDelivery(ctx, testOrgID, delivery.ID, time.Now().UTC())
	if err != nil || !claimed {
		t.Fatalf("claim delivery = %v, err = %v", claimed, err)
	}
	if err := st.FinishReportDelivery(
		ctx, testOrgID, delivery.ID, domain.ReportDeliverySent, "",
	); err != nil {
		t.Fatalf("finish delivery: %v", err)
	}
	deliveries, err := st.ListReportDeliveries(ctx, testOrgID, weekly.ID)
	if err != nil || len(deliveries) != 1 || deliveries[0].Status != domain.ReportDeliverySent {
		t.Fatalf("deliveries = %+v, err = %v", deliveries, err)
	}
}
