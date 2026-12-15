package store

import (
	"errors"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestPostgresApprovalDeepening(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	owner, err := st.LoginLookup(ctx, "demo@deos.local")
	if err != nil {
		t.Fatalf("login owner: %v", err)
	}
	viewer, err := st.LoginLookup(ctx, "viewer@deos.local")
	if err != nil {
		t.Fatalf("login viewer: %v", err)
	}
	member, err := st.LoginLookup(ctx, "member@deos.local")
	if err != nil {
		t.Fatalf("login member: %v", err)
	}

	template, err := st.CreateApprovalTemplate(ctx, testOrgID, owner.ID, "trace-pg-template-1", domain.ApprovalTemplateInput{
		Name:      "常规用印",
		Kind:      "general",
		Title:     "用印申请：",
		Summary:   "说明用途",
		Mode:      "any",
		Approvers: []string{viewer.ID},
	})
	if err != nil {
		t.Fatalf("create template: %v", err)
	}
	if template.CreatedByName == "" || len(template.Approvers) != 1 {
		t.Fatalf("unexpected template: %+v", template)
	}
	if _, err := st.CreateApprovalTemplate(ctx, testOrgID, owner.ID, "trace-pg-template-2", domain.ApprovalTemplateInput{
		Name: "常规用印",
		Kind: "general",
	}); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate template err = %v, want ErrConflict", err)
	}

	approval, err := st.CreateApproval(ctx, testOrgID, owner.ID, "trace-pg-deep-1", domain.ApprovalCreate{
		Kind:      "general",
		Title:     "审批深化集成",
		Summary:   "筛选与评论",
		Mode:      "any",
		Approvers: []string{viewer.ID},
		Submit:    true,
	})
	if err != nil {
		t.Fatalf("create approval: %v", err)
	}
	if approval.SubmittedAt == nil {
		t.Fatalf("submittedAt not set")
	}

	mine, err := st.ListApprovals(ctx, testOrgID, domain.ApprovalFilter{Scope: "mine", ViewerID: viewer.ID})
	if err != nil {
		t.Fatalf("list mine: %v", err)
	}
	if mine.Total != 1 || mine.Items[0].ID != approval.ID {
		t.Fatalf("unexpected mine list: %+v", mine)
	}
	searched, err := st.ListApprovals(ctx, testOrgID, domain.ApprovalFilter{Query: "集成", Status: "pending"})
	if err != nil || searched.Total != 1 {
		t.Fatalf("search = %+v err=%v", searched, err)
	}

	added, err := st.AddApprovalApprover(ctx, testOrgID, approval.ID, owner.ID, true, member.ID, "补充交付", "trace-pg-deep-2")
	if err != nil {
		t.Fatalf("add approver: %v", err)
	}
	if len(added.Steps) != 2 {
		t.Fatalf("steps = %d, want 2", len(added.Steps))
	}

	commented, err := st.AddApprovalComment(ctx, testOrgID, approval.ID, viewer.ID, "请补充预算", "trace-pg-deep-3")
	if err != nil {
		t.Fatalf("add comment: %v", err)
	}
	if len(commented.Comments) != 1 {
		t.Fatalf("comments = %d, want 1", len(commented.Comments))
	}

	reminded, err := st.RemindApproval(ctx, testOrgID, approval.ID, owner.ID, true, "trace-pg-deep-4")
	if err != nil {
		t.Fatalf("remind: %v", err)
	}
	if reminded.LastRemindedAt == nil {
		t.Fatalf("lastRemindedAt not set")
	}
	if _, err := st.RemindApproval(ctx, testOrgID, approval.ID, owner.ID, true, "trace-pg-deep-5"); !errors.Is(err, ErrTooFrequent) {
		t.Fatalf("second remind err = %v, want ErrTooFrequent", err)
	}

	summary, err := st.ApprovalSummary(ctx, testOrgID, member.ID)
	if err != nil {
		t.Fatalf("summary: %v", err)
	}
	if summary.Pending != 1 || summary.PendingMine != 1 || summary.OverdueThresholdHours != 24 {
		t.Fatalf("unexpected summary: %+v", summary)
	}

	transferSource, err := st.CreateApproval(ctx, testOrgID, owner.ID, "trace-pg-deep-6", domain.ApprovalCreate{
		Kind:      "general",
		Title:     "转交集成",
		Mode:      "any",
		Approvers: []string{viewer.ID},
		Submit:    true,
	})
	if err != nil {
		t.Fatalf("create transfer source: %v", err)
	}
	transferred, err := st.TransferApprovalStep(ctx, testOrgID, transferSource.ID, viewer.ID, member.ID, "请假", "trace-pg-deep-7")
	if err != nil {
		t.Fatalf("transfer: %v", err)
	}
	if transferred.Steps[0].ApproverID != member.ID {
		t.Fatalf("transfer target = %s, want %s", transferred.Steps[0].ApproverID, member.ID)
	}
	if _, err := st.TransferApprovalStep(ctx, testOrgID, transferSource.ID, viewer.ID, member.ID, "", "trace-pg-deep-8"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("transfer without step err = %v, want ErrForbidden", err)
	}

	templates, err := st.ListApprovalTemplates(ctx, testOrgID)
	if err != nil || len(templates) != 1 {
		t.Fatalf("templates = %+v err=%v", templates, err)
	}
	if err := st.DeleteApprovalTemplate(ctx, testOrgID, template.ID, owner.ID, "trace-pg-deep-9"); err != nil {
		t.Fatalf("delete template: %v", err)
	}
}
