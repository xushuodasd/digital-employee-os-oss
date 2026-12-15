package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func memberByEmail(t *testing.T, router http.Handler, token, email string) domain.User {
	t.Helper()
	recorder := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/members", token, "", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("list members status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var body struct {
		Items []domain.User `json:"items"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode members: %v", err)
	}
	for _, item := range body.Items {
		if item.Email == email {
			return item
		}
	}
	t.Fatalf("member %s not found", email)
	return domain.User{}
}

func TestMemberAndRoleManagement(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")
	base := "/v1/orgs/" + demoOrgID

	permissions := doJSON(t, router, http.MethodGet, base+"/permissions", owner.Token, "", nil)
	if permissions.Code != http.StatusOK {
		t.Fatalf("permissions status = %d, body = %s", permissions.Code, permissions.Body.String())
	}
	if !containsString(owner.User.Permissions, string(domain.PermissionMemberManage)) {
		t.Fatalf("owner permissions missing member.manage: %v", owner.User.Permissions)
	}

	created := doJSON(t, router, http.MethodPost, base+"/members", owner.Token, "", map[string]any{
		"email": "sales@deos.local", "displayName": "销售一", "password": "sales1234",
		"department": "华东销售部", "dataScope": "department",
		"roles": []map[string]any{{"roleId": "viewer"}},
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create member status = %d, body = %s", created.Code, created.Body.String())
	}
	sales := memberByEmail(t, router, owner.Token, "sales@deos.local")
	if sales.Department != "华东销售部" || sales.DataScope != "department" {
		t.Fatalf("unexpected member: %+v", sales)
	}

	role := doJSON(t, router, http.MethodPost, base+"/roles", owner.Token, "", map[string]any{
		"id": "custom_audit_read", "name": "审计观察员", "description": "只读角色",
		"permissions": []string{string(domain.PermissionRoleRead), string(domain.PermissionBillingRead)},
	})
	if role.Code != http.StatusCreated {
		t.Fatalf("create role status = %d, body = %s", role.Code, role.Body.String())
	}

	expiry := time.Now().UTC().Add(time.Hour)
	updated := doJSON(t, router, http.MethodPatch, base+"/members/"+sales.ID, owner.Token, "", map[string]any{
		"roles": []map[string]any{
			{"roleId": "viewer"},
			{"roleId": "custom_audit_read", "expiresAt": expiry.Format(time.RFC3339)},
		},
	})
	if updated.Code != http.StatusOK {
		t.Fatalf("update roles status = %d, body = %s", updated.Code, updated.Body.String())
	}

	session := login(t, router, "sales@deos.local", "sales1234")
	if !containsString(session.User.Permissions, string(domain.PermissionRoleRead)) {
		t.Fatalf("custom role permission missing: %v", session.User.Permissions)
	}
	if recorder := doJSON(t, router, http.MethodGet, base+"/roles", session.Token, "", nil); recorder.Code != http.StatusOK {
		t.Fatalf("custom role read status = %d, body = %s", recorder.Code, recorder.Body.String())
	}

	// 临时授权到期后重新登录，自定义权限点立即消失。
	expired := time.Now().UTC().Add(-time.Minute)
	recorder := doJSON(t, router, http.MethodPatch, base+"/members/"+sales.ID, owner.Token, "", map[string]any{
		"roles": []map[string]any{
			{"roleId": "viewer"},
			{"roleId": "custom_audit_read", "expiresAt": expired.Format(time.RFC3339)},
		},
	})
	if recorder.Code != http.StatusOK {
		t.Fatalf("expire role status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	expiredSession := login(t, router, "sales@deos.local", "sales1234")
	if containsString(expiredSession.User.Permissions, string(domain.PermissionRoleRead)) {
		t.Fatalf("expired custom role still grants permission: %v", expiredSession.User.Permissions)
	}
	if recorder := doJSON(t, router, http.MethodGet, base+"/roles", expiredSession.Token, "", nil); recorder.Code != http.StatusForbidden {
		t.Fatalf("expired role read status = %d, want 403", recorder.Code)
	}

	// 不能移除最后一个 owner。
	lastOwner := doJSON(t, router, http.MethodPatch, base+"/members/"+owner.User.ID, owner.Token, "", map[string]any{
		"roles": []map[string]any{{"roleId": "viewer"}},
	})
	if lastOwner.Code != http.StatusBadRequest {
		t.Fatalf("last owner removal status = %d, body = %s", lastOwner.Code, lastOwner.Body.String())
	}
}

func TestHighRiskRoleChangeRequiresApproval(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")
	base := "/v1/orgs/" + demoOrgID

	created := doJSON(t, router, http.MethodPost, base+"/members", owner.Token, "", map[string]any{
		"email": "ops@deos.local", "displayName": "运维管理员", "password": "ops12345",
		"roles": []map[string]any{{"roleId": "admin"}},
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create admin status = %d, body = %s", created.Code, created.Body.String())
	}
	target := memberByEmail(t, router, owner.Token, "viewer@deos.local")

	admin := login(t, router, "ops@deos.local", "ops12345")
	pending := doJSON(t, router, http.MethodPatch, base+"/members/"+target.ID, admin.Token, "", map[string]any{
		"roles": []map[string]any{{"roleId": "owner"}},
	})
	if pending.Code != http.StatusAccepted {
		t.Fatalf("high-risk change status = %d, body = %s", pending.Code, pending.Body.String())
	}
	var pendingBody struct {
		Status   string          `json:"status"`
		Approval domain.Approval `json:"approval"`
	}
	if err := json.Unmarshal(pending.Body.Bytes(), &pendingBody); err != nil {
		t.Fatalf("decode pending approval: %v", err)
	}
	if pendingBody.Status != "pending_approval" || pendingBody.Approval.ID == "" {
		t.Fatalf("unexpected pending body: %+v", pendingBody)
	}

	approved := doJSON(t, router, http.MethodPost, base+"/approvals/"+pendingBody.Approval.ID+"/approve", owner.Token, "", nil)
	if approved.Code != http.StatusOK {
		t.Fatalf("approve status = %d, body = %s", approved.Code, approved.Body.String())
	}
	after := memberByEmail(t, router, owner.Token, "viewer@deos.local")
	if !containsString(after.Roles, "owner") {
		t.Fatalf("role change not applied after approval: %v", after.Roles)
	}
}

func TestOpportunityDataScope(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")
	base := "/v1/orgs/" + demoOrgID

	created := doJSON(t, router, http.MethodPost, base+"/members", owner.Token, "", map[string]any{
		"email": "solo@deos.local", "displayName": "独立销售", "password": "solo1234",
		"department": "华南销售部", "dataScope": "self",
		"roles": []map[string]any{{"roleId": "viewer"}},
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create member status = %d, body = %s", created.Code, created.Body.String())
	}

	ownerOpportunity := doJSON(t, router, http.MethodPost, base+"/opportunities", owner.Token, "", map[string]any{
		"title": "所有者商机",
	})
	if ownerOpportunity.Code != http.StatusCreated {
		t.Fatalf("owner opportunity status = %d, body = %s", ownerOpportunity.Code, ownerOpportunity.Body.String())
	}

	solo := login(t, router, "solo@deos.local", "solo1234")
	createdBySolo := doJSON(t, router, http.MethodPost, base+"/opportunities", solo.Token, "", map[string]any{
		"title": "独立销售商机",
	})
	if createdBySolo.Code != http.StatusCreated {
		t.Fatalf("solo opportunity status = %d, body = %s", createdBySolo.Code, createdBySolo.Body.String())
	}

	list := doJSON(t, router, http.MethodGet, base+"/opportunities", solo.Token, "", nil)
	if list.Code != http.StatusOK {
		t.Fatalf("solo list status = %d, body = %s", list.Code, list.Body.String())
	}
	var listBody struct {
		Items []domain.Opportunity `json:"items"`
	}
	if err := json.Unmarshal(list.Body.Bytes(), &listBody); err != nil {
		t.Fatalf("decode opportunities: %v", err)
	}
	if len(listBody.Items) != 1 || listBody.Items[0].Title != "独立销售商机" {
		t.Fatalf("data scope list = %+v", listBody.Items)
	}

	var ownerBody domain.Opportunity
	if err := json.Unmarshal(ownerOpportunity.Body.Bytes(), &ownerBody); err != nil {
		t.Fatalf("decode owner opportunity: %v", err)
	}
	denied := doJSON(t, router, http.MethodGet, base+"/opportunities/"+ownerBody.ID, solo.Token, "", nil)
	if denied.Code != http.StatusForbidden {
		t.Fatalf("out-of-scope detail status = %d, body = %s", denied.Code, denied.Body.String())
	}
}
