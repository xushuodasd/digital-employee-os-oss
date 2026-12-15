package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestTenantApprovalPolicyAPI(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")
	viewer := login(t, router, "viewer@deos.local", "viewer1234")
	base := "/v1/orgs/" + demoOrgID

	list := doJSON(t, router, http.MethodGet, base+"/approval-policies", viewer.Token, "", nil)
	if list.Code != http.StatusOK {
		t.Fatalf("list policies status = %d, body = %s", list.Code, list.Body.String())
	}
	var listed struct {
		Items []domain.ApprovalPolicy `json:"items"`
	}
	if err := json.Unmarshal(list.Body.Bytes(), &listed); err != nil {
		t.Fatalf("decode policies: %v", err)
	}
	if len(listed.Items) == 0 || listed.Items[0].Kind != "contract" || !listed.Items[0].HighRisk {
		t.Fatalf("expected contract default high risk: %+v", listed.Items)
	}

	forbidden := doJSON(t, router, http.MethodPut, base+"/approval-policies/payment", viewer.Token, "",
		map[string]any{"highRisk": false, "minApprovers": 0})
	if forbidden.Code != http.StatusForbidden {
		t.Fatalf("viewer policy update = %d, want 403", forbidden.Code)
	}

	invalid := doJSON(t, router, http.MethodPut, base+"/approval-policies/general", owner.Token, "",
		map[string]any{"highRisk": true, "minApprovers": 1})
	if invalid.Code != http.StatusBadRequest {
		t.Fatalf("invalid policy = %d, body = %s", invalid.Code, invalid.Body.String())
	}

	disabled := doJSON(t, router, http.MethodPut, base+"/approval-policies/payment", owner.Token, "",
		map[string]any{"highRisk": false, "minApprovers": 0})
	if disabled.Code != http.StatusOK {
		t.Fatalf("disable payment = %d, body = %s", disabled.Code, disabled.Body.String())
	}
	var payment domain.ApprovalPolicy
	if err := json.Unmarshal(disabled.Body.Bytes(), &payment); err != nil {
		t.Fatalf("decode payment policy: %v", err)
	}
	if payment.HighRisk || !payment.Configured {
		t.Fatalf("payment policy = %+v", payment)
	}

	single := doJSON(t, router, http.MethodPost, base+"/approvals", owner.Token, "", map[string]any{
		"kind": "payment", "title": "关闭双人后的付款", "mode": "any",
		"approvers": []string{viewerID}, "submit": true,
	})
	if single.Code != http.StatusCreated {
		t.Fatalf("single approver payment = %d, body = %s", single.Code, single.Body.String())
	}

	enabled := doJSON(t, router, http.MethodPut, base+"/approval-policies/general", owner.Token, "",
		map[string]any{"highRisk": true, "minApprovers": 2})
	if enabled.Code != http.StatusOK {
		t.Fatalf("enable general = %d, body = %s", enabled.Code, enabled.Body.String())
	}
	anyMode := doJSON(t, router, http.MethodPost, base+"/approvals", owner.Token, "", map[string]any{
		"kind": "general", "title": "高风险通用", "mode": "any",
		"approvers": []string{viewerID}, "submit": true,
	})
	if anyMode.Code != http.StatusBadRequest {
		t.Fatalf("general any mode = %d, body = %s", anyMode.Code, anyMode.Body.String())
	}
}

func TestAuditAnchorEndpoint(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")
	viewer := login(t, router, "viewer@deos.local", "viewer1234")
	base := "/v1/orgs/" + demoOrgID

	install := doJSON(t, router, http.MethodPost, base+"/apps/bid-radar/install", owner.Token,
		"anchor-install", map[string]any{"version": "1.0.0", "scopes": []string{}})
	if install.Code != http.StatusCreated {
		t.Fatalf("install status = %d, body = %s", install.Code, install.Body.String())
	}

	recorder := doJSON(t, router, http.MethodGet, base+"/audit/anchor", owner.Token, "", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("anchor status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var anchor auditAnchorResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &anchor); err != nil {
		t.Fatalf("decode anchor: %v", err)
	}
	if anchor.Algorithm != "sha256" || anchor.EntryCount < 1 || anchor.HeadHash == "" || anchor.LatestAt == nil {
		t.Fatalf("unexpected anchor: %+v", anchor)
	}
	if anchor.VerifyPath != "/v1/orgs/"+demoOrgID+"/audit/verify" {
		t.Fatalf("verify path = %s", anchor.VerifyPath)
	}

	verify := doJSON(t, router, http.MethodGet, base+"/audit/verify", owner.Token, "", nil)
	var verification domain.AuditVerification
	if err := json.Unmarshal(verify.Body.Bytes(), &verification); err != nil {
		t.Fatalf("decode verification: %v", err)
	}
	if verification.HeadHash != anchor.HeadHash || verification.Checked != anchor.EntryCount {
		t.Fatalf("anchor = %+v, verification = %+v", anchor, verification)
	}

	forbidden := doJSON(t, router, http.MethodGet, base+"/audit/anchor", viewer.Token, "", nil)
	if forbidden.Code != http.StatusForbidden {
		t.Fatalf("viewer anchor = %d, want 403", forbidden.Code)
	}
}
