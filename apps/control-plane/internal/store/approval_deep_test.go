package store

import (
	"context"
	"errors"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

const testMemberID = "00000000-0000-0000-0000-000000000004"

func TestMemoryApprovalTemplatesAndFilters(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	template, err := st.CreateApprovalTemplate(ctx, testOrgID, testUserID, "trace-template-1", domain.ApprovalTemplateInput{
		Name:      "常规用印",
		Kind:      "general",
		Title:     "用印申请：",
		Summary:   "说明用途",
		Mode:      "any",
		Approvers: []string{testViewerID},
	})
	if err != nil {
		t.Fatalf("create template: %v", err)
	}
	if template.CreatedByName != "Demo Owner" || len(template.Approvers) != 1 {
		t.Fatalf("unexpected template: %+v", template)
	}
	if _, err := st.CreateApprovalTemplate(ctx, testOrgID, testUserID, "trace-template-2", domain.ApprovalTemplateInput{
		Name: "常规用印",
		Kind: "general",
	}); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate template err = %v, want ErrConflict", err)
	}

	approval, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-filter-1", domain.ApprovalCreate{
		Kind:      "general",
		Title:     "周报审批",
		Summary:   "本周进展",
		Mode:      "any",
		Approvers: []string{testViewerID},
		Submit:    true,
	})
	if err != nil {
		t.Fatalf("create approval: %v", err)
	}
	if approval.SubmittedAt == nil {
		t.Fatalf("submitted approval missing submittedAt")
	}

	mine, err := st.ListApprovals(ctx, testOrgID, domain.ApprovalFilter{Scope: "mine", ViewerID: testViewerID})
	if err != nil {
		t.Fatalf("list mine: %v", err)
	}
	if mine.Total != 1 || mine.Items[0].ID != approval.ID {
		t.Fatalf("unexpected mine list: %+v", mine)
	}
	created, err := st.ListApprovals(ctx, testOrgID, domain.ApprovalFilter{Scope: "created", ViewerID: testUserID})
	if err != nil || created.Total != 1 {
		t.Fatalf("unexpected created list: %+v err=%v", created, err)
	}
	memberMine, err := st.ListApprovals(ctx, testOrgID, domain.ApprovalFilter{Scope: "mine", ViewerID: testMemberID})
	if err != nil || memberMine.Total != 0 {
		t.Fatalf("member mine = %+v err=%v", memberMine, err)
	}
	searched, err := st.ListApprovals(ctx, testOrgID, domain.ApprovalFilter{Query: "周报", Limit: 10})
	if err != nil || searched.Total != 1 {
		t.Fatalf("search result = %+v err=%v", searched, err)
	}
	empty, err := st.ListApprovals(ctx, testOrgID, domain.ApprovalFilter{Status: "approved"})
	if err != nil || empty.Total != 0 {
		t.Fatalf("approved filter = %+v err=%v", empty, err)
	}

	templates, err := st.ListApprovalTemplates(ctx, testOrgID)
	if err != nil || len(templates) != 1 {
		t.Fatalf("templates = %+v err=%v", templates, err)
	}
	if err := st.DeleteApprovalTemplate(ctx, testOrgID, template.ID, testUserID, "trace-template-3"); err != nil {
		t.Fatalf("delete template: %v", err)
	}
	templates, err = st.ListApprovalTemplates(ctx, testOrgID)
	if err != nil || len(templates) != 0 {
		t.Fatalf("templates after delete = %+v err=%v", templates, err)
	}
}

func TestMemoryApprovalAddTransferCommentRemind(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	approval, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-deep-1", domain.ApprovalCreate{
		Kind:      "general",
		Title:     "加签测试",
		Mode:      "any",
		Approvers: []string{testViewerID},
		Submit:    true,
	})
	if err != nil {
		t.Fatalf("create approval: %v", err)
	}
	added, err := st.AddApprovalApprover(ctx, testOrgID, approval.ID, testUserID, true, testMemberID, "补充交付审批", "trace-deep-2")
	if err != nil {
		t.Fatalf("add approver: %v", err)
	}
	if len(added.Steps) != 2 {
		t.Fatalf("steps = %d, want 2", len(added.Steps))
	}
	if _, err := st.AddApprovalApprover(ctx, testOrgID, approval.ID, testUserID, true, testMemberID, "", "trace-deep-3"); !errors.Is(err, ErrValidation) {
		t.Fatalf("duplicate approver err = %v, want ErrValidation", err)
	}

	commented, err := st.AddApprovalComment(ctx, testOrgID, approval.ID, testViewerID, "已收到，请补充预算明细。", "trace-deep-4")
	if err != nil {
		t.Fatalf("add comment: %v", err)
	}
	if len(commented.Comments) != 1 || commented.Comments[0].AuthorName != "Demo Viewer" {
		t.Fatalf("unexpected comments: %+v", commented.Comments)
	}

	reminded, err := st.RemindApproval(ctx, testOrgID, approval.ID, testUserID, true, "trace-deep-5")
	if err != nil {
		t.Fatalf("remind: %v", err)
	}
	if reminded.LastRemindedAt == nil {
		t.Fatalf("lastRemindedAt not set")
	}
	if _, err := st.RemindApproval(ctx, testOrgID, approval.ID, testUserID, true, "trace-deep-6"); !errors.Is(err, ErrTooFrequent) {
		t.Fatalf("second remind err = %v, want ErrTooFrequent", err)
	}

	summary, err := st.ApprovalSummary(ctx, testOrgID, testMemberID)
	if err != nil {
		t.Fatalf("summary: %v", err)
	}
	if summary.Pending != 1 || summary.PendingMine != 1 {
		t.Fatalf("unexpected summary: %+v", summary)
	}

	transfer, err := st.CreateApproval(ctx, testOrgID, testUserID, "trace-deep-7", domain.ApprovalCreate{
		Kind:      "general",
		Title:     "转交测试",
		Mode:      "any",
		Approvers: []string{testViewerID},
		Submit:    true,
	})
	if err != nil {
		t.Fatalf("create transfer approval: %v", err)
	}
	transferred, err := st.TransferApprovalStep(ctx, testOrgID, transfer.ID, testViewerID, testMemberID, "请假转交", "trace-deep-8")
	if err != nil {
		t.Fatalf("transfer: %v", err)
	}
	if transferred.Steps[0].ApproverID != testMemberID {
		t.Fatalf("transfer target = %s, want %s", transferred.Steps[0].ApproverID, testMemberID)
	}
	if _, err := st.TransferApprovalStep(ctx, testOrgID, transfer.ID, testViewerID, testMemberID, "", "trace-deep-9"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("transfer without pending step err = %v, want ErrForbidden", err)
	}
}
