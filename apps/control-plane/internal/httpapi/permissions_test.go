package httpapi

import (
	"net/http"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestPermissionMatrix(t *testing.T) {
	router, manager := newTestRouter()

	roles := []string{"owner", "admin", "viewer", "auditor", "sysadmin", "secadmin", "auditadmin", "platform"}
	tokens := make(map[string]string, len(roles))
	for _, role := range roles {
		orgID := demoOrgID
		if role == "platform" {
			orgID = platformOrgID
		}
		token, _, err := manager.Issue(domain.LoginUser{
			ID:    "perm-" + role,
			OrgID: orgID,
			Roles: []string{role},
		})
		if err != nil {
			t.Fatalf("issue %s token: %v", role, err)
		}
		tokens[role] = token
	}
	otherToken, _, err := manager.Issue(domain.LoginUser{
		ID:    "perm-other",
		OrgID: otherOrgID,
		Roles: []string{"owner"},
	})
	if err != nil {
		t.Fatalf("issue other token: %v", err)
	}

	base := "/v1/orgs/" + demoOrgID
	all := []string{"owner", "admin", "viewer", "auditor", "sysadmin", "secadmin", "auditadmin"}
	platform := []string{"platform"}
	sysAdmin := []string{"owner", "admin", "sysadmin"}
	secAdmin := []string{"owner", "admin", "secadmin"}
	business := []string{"owner", "admin", "viewer"}
	audit := []string{"owner", "admin", "auditor", "auditadmin"}
	reconcile := []string{"owner", "admin", "auditor", "auditadmin", "secadmin"}
	governance := []string{"owner", "admin"}

	cases := []struct {
		name    string
		method  string
		path    string
		key     string
		body    any
		allowed []string
	}{
		{"apps read", http.MethodGet, base + "/apps", "", nil, all},
		{"platform apps read", http.MethodGet, "/v1/platform/apps", "", nil, platform},
		{"platform app status", http.MethodPut, "/v1/platform/apps/bid-radar/status", "",
			map[string]any{"status": "published"}, platform},
		{"app detail", http.MethodGet, base + "/apps/bid-radar", "", nil, all},
		{"app review", http.MethodPost, base + "/apps/bid-radar/reviews", "",
			map[string]any{"rating": 5, "comment": "权限矩阵"}, business},
		{"app upgrade", http.MethodPost, base + "/apps/bid-radar/upgrade", "",
			map[string]any{"scopes": []string{}}, sysAdmin},
		{"app subscribe", http.MethodPost, base + "/apps/copilot/subscribe", "", nil, secAdmin},
		{"app subscription cancel", http.MethodDelete, base + "/apps/copilot/subscription", "", nil, governance},
		{"app subscription refund", http.MethodPost, base + "/apps/copilot/subscription/refund", "", nil, governance},
		{"bids read", http.MethodGet, base + "/bids", "", nil, all},
		{"opportunities read", http.MethodGet, base + "/opportunities", "", nil, all},
		{"opportunity summary", http.MethodGet, base + "/opportunities/summary", "", nil, all},
		{"opportunity detail", http.MethodGet,
			base + "/opportunities/00000000-0000-0000-0000-0000000000ff", "", nil, all},
		{"opportunity create", http.MethodPost, base + "/opportunities", "",
			map[string]any{"title": "权限矩阵商机"}, business},
		{"opportunity update", http.MethodPut,
			base + "/opportunities/00000000-0000-0000-0000-0000000000ff", "",
			map[string]any{"title": "权限矩阵商机"}, business},
		{"opportunity stage", http.MethodPost,
			base + "/opportunities/00000000-0000-0000-0000-0000000000ff/stage", "",
			map[string]any{"stage": "qualified"}, business},
		{"opportunity activity", http.MethodPost,
			base + "/opportunities/00000000-0000-0000-0000-0000000000ff/activities", "",
			map[string]any{"kind": "note", "content": "权限矩阵"}, business},
		{"opportunity delete", http.MethodDelete,
			base + "/opportunities/00000000-0000-0000-0000-0000000000ff", "", nil, business},
		{"members read", http.MethodGet, base + "/members", "", nil, all},
		{"approvals read", http.MethodGet, base + "/approvals", "", nil, all},
		{"approval policies read", http.MethodGet, base + "/approval-policies", "", nil, all},
		{"approval policy update", http.MethodPut, base + "/approval-policies/payment", "",
			map[string]any{"highRisk": true, "minApprovers": 2}, governance},
		{"decks read", http.MethodGet, base + "/decks", "", nil, all},
		{"wallet read", http.MethodGet, base + "/billing/wallet", "", nil, all},
		{"ledger read", http.MethodGet, base + "/billing/ledger", "", nil, all},
		{"budgets read", http.MethodGet, base + "/billing/budgets", "", nil, all},
		{"summary read", http.MethodGet, base + "/billing/summary", "", nil, all},
		{"reconciliation read", http.MethodGet,
			base + "/billing/reconciliation?from=2026-11-01&to=2026-12-01", "", nil, reconcile},
		{"audit read", http.MethodGet, base + "/audit", "", nil, audit},
		{"audit verify", http.MethodGet, base + "/audit/verify", "", nil, audit},
		{"audit anchor", http.MethodGet, base + "/audit/anchor", "", nil, audit},
		{"platform audit read", http.MethodGet, "/v1/orgs/" + platformOrgID + "/audit", "", nil, platform},
		{"platform audit verify", http.MethodGet, "/v1/orgs/" + platformOrgID + "/audit/verify", "", nil, platform},
		{"platform audit anchor", http.MethodGet, "/v1/orgs/" + platformOrgID + "/audit/anchor", "", nil, platform},

		{"install app", http.MethodPost, base + "/apps/bid-radar/install", "perm-install",
			map[string]any{"version": "1.0.0", "scopes": []string{}}, sysAdmin},
		{"uninstall app", http.MethodDelete, base + "/apps/bid-radar", "", nil, sysAdmin},
		{"create grant", http.MethodPost, base + "/apps/bid-radar/grants", "",
			map[string]any{"subjectId": "perm-viewer", "scopes": []string{"bids:read"}}, sysAdmin},
		{"topup", http.MethodPost, base + "/billing/topup", "perm-topup",
			map[string]any{"amountMicros": 1000}, secAdmin},
		{"upsert budget", http.MethodPost, base + "/billing/budgets", "",
			map[string]any{"scope": "tenant", "scopeId": "", "limitMicros": 1000000}, secAdmin},
		{"delete budget", http.MethodDelete, base + "/billing/budgets/fake", "", nil, secAdmin},
		{"reconciliation check", http.MethodPost, base + "/billing/reconciliation/check", "",
			map[string]any{"from": "2026-11-01", "to": "2026-12-01", "items": []any{}}, reconcile},

		{"follow bid", http.MethodPost, base + "/bids/demo:1/follow", "",
			map[string]any{"status": "following"}, business},
		{"unfollow bid", http.MethodDelete, base + "/bids/demo:1/follow", "", nil, business},
		{"create approval", http.MethodPost, base + "/approvals", "",
			map[string]any{"title": "权限矩阵"}, business},
		{"submit approval", http.MethodPost, base + "/approvals/fake/submit", "", nil, business},
		{"approve approval", http.MethodPost, base + "/approvals/fake/approve", "",
			map[string]any{"comment": "ok"}, business},
		{"reject approval", http.MethodPost, base + "/approvals/fake/reject", "",
			map[string]any{"comment": "no"}, business},
		{"cancel approval", http.MethodPost, base + "/approvals/fake/cancel", "", nil, business},
		{"approval summary", http.MethodGet, base + "/approvals/summary", "", nil, all},
		{"approval templates read", http.MethodGet, base + "/approval-templates", "", nil, all},
		{"approval template create", http.MethodPost, base + "/approval-templates", "",
			map[string]any{"name": "权限矩阵模板", "kind": "general"}, business},
		{"approval template delete", http.MethodDelete, base + "/approval-templates/fake", "", nil, business},
		{"approval add approver", http.MethodPost, base + "/approvals/fake/add-approver", "",
			map[string]any{"approverId": viewerID}, business},
		{"approval transfer", http.MethodPost, base + "/approvals/fake/transfer", "",
			map[string]any{"toUserId": viewerID}, business},
		{"approval remind", http.MethodPost, base + "/approvals/fake/remind", "", nil, business},
		{"approval comment", http.MethodPost, base + "/approvals/fake/comments", "",
			map[string]any{"body": "权限矩阵留言"}, business},
		{"approval batch", http.MethodPost, base + "/approvals/batch", "",
			map[string]any{"ids": []string{"fake"}, "action": "approve"}, business},
		{"create deck", http.MethodPost, base + "/decks", "",
			map[string]any{"title": "权限矩阵"}, business},
		{"update deck", http.MethodPut, base + "/decks/fake", "",
			map[string]any{"title": "权限矩阵"}, business},

		{"copilot conversations read", http.MethodGet, base + "/copilot/conversations", "", nil, business},
		{"copilot conversation create", http.MethodPost, base + "/copilot/conversations", "",
			map[string]any{"title": "权限矩阵"}, business},
		{"copilot conversation detail", http.MethodGet,
			base + "/copilot/conversations/00000000-0000-0000-0000-0000000000c1", "", nil, business},
		{"copilot conversation delete", http.MethodDelete,
			base + "/copilot/conversations/00000000-0000-0000-0000-0000000000c1", "", nil, business},
		{"copilot models", http.MethodGet, base + "/copilot/models", "", nil, business},
		{"copilot chat", http.MethodPost, base + "/copilot/chat", "",
			map[string]any{"message": "权限矩阵", "stream": false}, business},

		{"employees read", http.MethodGet, base + "/employees", "", nil, business},
		{"employee summary read", http.MethodGet, base + "/employees/summary", "", nil, business},
		{"employee detail", http.MethodGet, base + "/employees/00000000-0000-0000-0000-00000000e001", "", nil, business},
		{"employee runs read", http.MethodGet, base + "/employee-runs", "", nil, business},
		{"employee run detail", http.MethodGet, base + "/employee-runs/00000000-0000-0000-0000-00000000f001", "", nil, business},
		{"employee create", http.MethodPost, base + "/employees", "", employeeBody("权限矩阵员工"), governance},
		{"employee update", http.MethodPut, base + "/employees/00000000-0000-0000-0000-00000000e001", "",
			employeeBody("权限矩阵员工"), governance},
		{"employee run", http.MethodPost, base + "/employees/00000000-0000-0000-0000-00000000e001/run", "",
			map[string]any{}, governance},
		{"employee delete", http.MethodDelete, base + "/employees/00000000-0000-0000-0000-0000000000ff", "", nil, governance},
		{"employee billing overview", http.MethodGet, base + "/billing/employees?month=2026-11", "", nil, all},
		{"employee billing detail", http.MethodGet,
			base + "/employees/00000000-0000-0000-0000-00000000e001/billing?month=2026-11", "", nil, all},

		{"agent tasks read", http.MethodGet, base + "/agent/tasks", "", nil, business},
		{"agent task detail", http.MethodGet,
			base + "/agent/tasks/00000000-0000-0000-0000-0000000000ff", "", nil, business},
		{"agent task create", http.MethodPost, base + "/agent/tasks", "perm-agent",
			map[string]any{"input": "权限矩阵 Agent 任务"}, business},
		{"agent task cancel", http.MethodPost,
			base + "/agent/tasks/00000000-0000-0000-0000-0000000000ff/cancel", "", nil, business},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			for _, role := range roles {
				recorder := doJSON(t, router, testCase.method, testCase.path, tokens[role], testCase.key, testCase.body)
				if containsRole(testCase.allowed, role) {
					if recorder.Code == http.StatusUnauthorized || recorder.Code == http.StatusForbidden {
						t.Fatalf("%s should be allowed for %s, got %d: %s",
							testCase.name, role, recorder.Code, recorder.Body.String())
					}
					continue
				}
				if recorder.Code != http.StatusForbidden {
					t.Fatalf("%s should be forbidden for %s, got %d: %s",
						testCase.name, role, recorder.Code, recorder.Body.String())
				}
			}

			crossTenant := doJSON(t, router, testCase.method, testCase.path, otherToken, testCase.key, testCase.body)
			if crossTenant.Code != http.StatusForbidden {
				t.Fatalf("%s cross-tenant expected 403, got %d", testCase.name, crossTenant.Code)
			}
			unauthenticated := doJSON(t, router, testCase.method, testCase.path, "", testCase.key, testCase.body)
			if unauthenticated.Code != http.StatusUnauthorized {
				t.Fatalf("%s unauthenticated expected 401, got %d", testCase.name, unauthenticated.Code)
			}
		})
	}
}

func TestAuditorCannotDecideOrWrite(t *testing.T) {
	router, manager := newTestRouter()
	auditorToken, _, err := manager.Issue(domain.LoginUser{
		ID:    "auditor-1",
		OrgID: demoOrgID,
		Roles: []string{"auditor"},
	})
	if err != nil {
		t.Fatalf("issue auditor token: %v", err)
	}
	if recorder := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/audit", auditorToken, "", nil); recorder.Code != http.StatusOK {
		t.Fatalf("auditor audit read = %d", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals", auditorToken, "",
		map[string]any{"title": "x"}); recorder.Code != http.StatusForbidden {
		t.Fatalf("auditor create approval = %d, want 403", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/decks", auditorToken, "",
		map[string]any{"title": "x"}); recorder.Code != http.StatusForbidden {
		t.Fatalf("auditor create deck = %d, want 403", recorder.Code)
	}
}

func containsRole(roles []string, role string) bool {
	for _, candidate := range roles {
		if candidate == role {
			return true
		}
	}
	return false
}

func TestThreeAdminSeparation(t *testing.T) {
	router, manager := newTestRouter()
	tokens := make(map[string]string)
	for _, role := range []string{"sysadmin", "secadmin", "auditadmin"} {
		token, _, err := manager.Issue(domain.LoginUser{
			ID:    "three-" + role,
			OrgID: demoOrgID,
			Roles: []string{role},
		})
		if err != nil {
			t.Fatalf("issue %s token: %v", role, err)
		}
		tokens[role] = token
	}
	base := "/v1/orgs/" + demoOrgID

	// 系统管理员：可安装/授权，但不能充值或读审计。
	if recorder := doJSON(t, router, http.MethodPost, base+"/apps/bid-radar/install", tokens["sysadmin"],
		"three-install", map[string]any{"version": "1.0.0", "scopes": []string{}}); recorder.Code != http.StatusCreated {
		t.Fatalf("sysadmin install = %d: %s", recorder.Code, recorder.Body.String())
	}
	if recorder := doJSON(t, router, http.MethodPost, base+"/billing/topup", tokens["sysadmin"],
		"three-topup-1", map[string]any{"amountMicros": 1000}); recorder.Code != http.StatusForbidden {
		t.Fatalf("sysadmin topup = %d, want 403", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodGet, base+"/audit", tokens["sysadmin"], "", nil); recorder.Code != http.StatusForbidden {
		t.Fatalf("sysadmin audit = %d, want 403", recorder.Code)
	}

	// 安全管理员：可充值/改预算与对账，但不能安装应用或读审计。
	if recorder := doJSON(t, router, http.MethodPost, base+"/billing/topup", tokens["secadmin"],
		"three-topup-2", map[string]any{"amountMicros": 1000}); recorder.Code != http.StatusOK {
		t.Fatalf("secadmin topup = %d: %s", recorder.Code, recorder.Body.String())
	}
	if recorder := doJSON(t, router, http.MethodPost, base+"/billing/reconciliation/check", tokens["secadmin"],
		"", map[string]any{"from": "2026-11-01", "to": "2026-12-01", "items": []any{}}); recorder.Code != http.StatusOK {
		t.Fatalf("secadmin reconciliation = %d: %s", recorder.Code, recorder.Body.String())
	}
	if recorder := doJSON(t, router, http.MethodPost, base+"/apps/bid-radar/install", tokens["secadmin"],
		"three-install-2", map[string]any{"version": "1.0.0", "scopes": []string{}}); recorder.Code != http.StatusForbidden {
		t.Fatalf("secadmin install = %d, want 403", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodGet, base+"/audit", tokens["secadmin"], "", nil); recorder.Code != http.StatusForbidden {
		t.Fatalf("secadmin audit = %d, want 403", recorder.Code)
	}

	// 审计管理员：可读审计/对账，但不能安装或充值。
	if recorder := doJSON(t, router, http.MethodGet, base+"/audit", tokens["auditadmin"], "", nil); recorder.Code != http.StatusOK {
		t.Fatalf("auditadmin audit = %d: %s", recorder.Code, recorder.Body.String())
	}
	if recorder := doJSON(t, router, http.MethodPost, base+"/billing/reconciliation/check", tokens["auditadmin"],
		"", map[string]any{"from": "2026-11-01", "to": "2026-12-01", "items": []any{}}); recorder.Code != http.StatusOK {
		t.Fatalf("auditadmin reconciliation = %d: %s", recorder.Code, recorder.Body.String())
	}
	if recorder := doJSON(t, router, http.MethodPost, base+"/apps/bid-radar/install", tokens["auditadmin"],
		"three-install-3", map[string]any{"version": "1.0.0", "scopes": []string{}}); recorder.Code != http.StatusForbidden {
		t.Fatalf("auditadmin install = %d, want 403", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodPost, base+"/billing/topup", tokens["auditadmin"],
		"three-topup-3", map[string]any{"amountMicros": 1000}); recorder.Code != http.StatusForbidden {
		t.Fatalf("auditadmin topup = %d, want 403", recorder.Code)
	}
}
