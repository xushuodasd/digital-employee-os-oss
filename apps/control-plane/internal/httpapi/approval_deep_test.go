package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestApprovalDeepeningFlow(t *testing.T) {
	router, manager := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")
	viewer := login(t, router, "viewer@deos.local", "viewer1234")
	member := login(t, router, "member@deos.local", "member1234")

	template := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approval-templates", owner.Token, "", map[string]any{
		"name":      "常规用印",
		"kind":      "general",
		"title":     "用印申请：",
		"summary":   "说明用印材料与用途",
		"mode":      "any",
		"approvers": []string{viewerID},
	})
	if template.Code != http.StatusCreated {
		t.Fatalf("create template status = %d, body = %s", template.Code, template.Body.String())
	}
	var templateBody domain.ApprovalTemplate
	if err := json.Unmarshal(template.Body.Bytes(), &templateBody); err != nil {
		t.Fatalf("decode template: %v", err)
	}

	templates := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/approval-templates", viewer.Token, "", nil)
	if templates.Code != http.StatusOK || !bytes.Contains(templates.Body.Bytes(), []byte("常规用印")) {
		t.Fatalf("list templates status = %d, body = %s", templates.Code, templates.Body.String())
	}

	created := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals", owner.Token, "", map[string]any{
		"kind":      "general",
		"title":     "审批深化测试",
		"summary":   "验证筛选、评论、加签、催办与批量",
		"mode":      "any",
		"approvers": []string{viewerID},
		"submit":    true,
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create approval status = %d, body = %s", created.Code, created.Body.String())
	}
	var approval domain.Approval
	if err := json.Unmarshal(created.Body.Bytes(), &approval); err != nil {
		t.Fatalf("decode approval: %v", err)
	}

	mine := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/approvals?scope=mine&status=pending", viewer.Token, "", nil)
	if mine.Code != http.StatusOK {
		t.Fatalf("list mine status = %d, body = %s", mine.Code, mine.Body.String())
	}
	var mineBody domain.ApprovalList
	if err := json.Unmarshal(mine.Body.Bytes(), &mineBody); err != nil {
		t.Fatalf("decode mine list: %v", err)
	}
	if mineBody.Total != 1 || mineBody.Items[0].ID != approval.ID {
		t.Fatalf("unexpected mine list: %+v", mineBody)
	}

	otherMine := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/approvals?scope=mine", member.Token, "", nil)
	var otherMineBody domain.ApprovalList
	if err := json.Unmarshal(otherMine.Body.Bytes(), &otherMineBody); err != nil {
		t.Fatalf("decode member list: %v", err)
	}
	if otherMineBody.Total != 0 {
		t.Fatalf("member mine total = %d, want 0", otherMineBody.Total)
	}

	summary := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/approvals/summary", owner.Token, "", nil)
	if summary.Code != http.StatusOK {
		t.Fatalf("summary status = %d, body = %s", summary.Code, summary.Body.String())
	}
	var summaryBody domain.ApprovalSummary
	if err := json.Unmarshal(summary.Body.Bytes(), &summaryBody); err != nil {
		t.Fatalf("decode summary: %v", err)
	}
	if summaryBody.Pending != 1 || summaryBody.PendingMine != 0 {
		t.Fatalf("unexpected owner summary: %+v", summaryBody)
	}

	comment := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals/"+approval.ID+"/comments", viewer.Token, "", map[string]any{
		"body": "请补充预算明细。",
	})
	if comment.Code != http.StatusOK || !bytes.Contains(comment.Body.Bytes(), []byte("请补充预算明细")) {
		t.Fatalf("comment status = %d, body = %s", comment.Code, comment.Body.String())
	}

	added := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals/"+approval.ID+"/add-approver", owner.Token, "", map[string]any{
		"approverId": member.User.ID,
		"comment":    "补充交付审批",
	})
	if added.Code != http.StatusOK {
		t.Fatalf("add approver status = %d, body = %s", added.Code, added.Body.String())
	}
	var addedBody domain.Approval
	if err := json.Unmarshal(added.Body.Bytes(), &addedBody); err != nil {
		t.Fatalf("decode added: %v", err)
	}
	if len(addedBody.Steps) != 2 {
		t.Fatalf("steps = %d, want 2", len(addedBody.Steps))
	}

	reminded := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals/"+approval.ID+"/remind", owner.Token, "", nil)
	if reminded.Code != http.StatusOK {
		t.Fatalf("remind status = %d, body = %s", reminded.Code, reminded.Body.String())
	}
	again := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals/"+approval.ID+"/remind", owner.Token, "", nil)
	if again.Code != http.StatusTooManyRequests || !bytes.Contains(again.Body.Bytes(), []byte(`"code":"TOO_MANY_REQUESTS"`)) {
		t.Fatalf("second remind status = %d, body = %s", again.Code, again.Body.String())
	}

	transferSource := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals", owner.Token, "", map[string]any{
		"kind":      "general",
		"title":     "转交测试",
		"mode":      "any",
		"approvers": []string{viewerID},
		"submit":    true,
	})
	if transferSource.Code != http.StatusCreated {
		t.Fatalf("transfer source status = %d, body = %s", transferSource.Code, transferSource.Body.String())
	}
	var transferSourceBody domain.Approval
	if err := json.Unmarshal(transferSource.Body.Bytes(), &transferSourceBody); err != nil {
		t.Fatalf("decode transfer source: %v", err)
	}
	transferred := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals/"+transferSourceBody.ID+"/transfer", viewer.Token, "", map[string]any{
		"toUserId": member.User.ID,
		"comment":  "请假转交",
	})
	if transferred.Code != http.StatusOK || !bytes.Contains(transferred.Body.Bytes(), []byte("Demo Member")) {
		t.Fatalf("transfer status = %d, body = %s", transferred.Code, transferred.Body.String())
	}

	batchIDs := make([]string, 0, 2)
	for index := 0; index < 2; index++ {
		createdBatch := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals", owner.Token, "", map[string]any{
			"kind":      "general",
			"title":     "批量审批测试",
			"mode":      "any",
			"approvers": []string{viewerID},
			"submit":    true,
		})
		if createdBatch.Code != http.StatusCreated {
			t.Fatalf("create batch approval status = %d, body = %s", createdBatch.Code, createdBatch.Body.String())
		}
		var batchBody domain.Approval
		if err := json.Unmarshal(createdBatch.Body.Bytes(), &batchBody); err != nil {
			t.Fatalf("decode batch approval: %v", err)
		}
		batchIDs = append(batchIDs, batchBody.ID)
	}
	batch := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals/batch", viewer.Token, "", map[string]any{
		"ids":     batchIDs,
		"action":  "approve",
		"comment": "批量同意",
	})
	if batch.Code != http.StatusOK || !bytes.Contains(batch.Body.Bytes(), []byte(`"succeeded":2`)) {
		t.Fatalf("batch status = %d, body = %s", batch.Code, batch.Body.String())
	}

	deleted := doJSON(t, router, http.MethodDelete, "/v1/orgs/"+demoOrgID+"/approval-templates/"+templateBody.ID, owner.Token, "", nil)
	if deleted.Code != http.StatusNoContent {
		t.Fatalf("delete template status = %d, body = %s", deleted.Code, deleted.Body.String())
	}

	auditorToken := issueToken(t, manager, "auditor-test", "auditor")
	auditorComment := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals/"+approval.ID+"/comments", auditorToken, "", map[string]any{
		"body": "审计不应能留言",
	})
	if auditorComment.Code != http.StatusForbidden {
		t.Fatalf("auditor comment status = %d, want 403", auditorComment.Code)
	}

	readonly := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/approvals?scope=all&limit=200", auditorToken, "", nil)
	if readonly.Code != http.StatusOK {
		t.Fatalf("auditor read status = %d, body = %s", readonly.Code, readonly.Body.String())
	}
}
