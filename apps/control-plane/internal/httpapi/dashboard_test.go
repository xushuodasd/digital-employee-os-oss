package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestDashboardAggregatesTenantMetrics(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")
	base := "/v1/orgs/" + demoOrgID

	recorder := doJSON(t, router, http.MethodGet, base+"/dashboard?days=30", owner.Token, "", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("dashboard status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var dashboard domain.Dashboard
	if err := json.Unmarshal(recorder.Body.Bytes(), &dashboard); err != nil {
		t.Fatalf("decode dashboard: %v", err)
	}
	if dashboard.Range.Days != 30 || len(dashboard.Trend) != 30 {
		t.Fatalf("unexpected range/trend: %+v", dashboard.Range)
	}
	if !dashboard.OrgMetricsVisible || !dashboard.Cost.Visible || !dashboard.Approvals.Visible {
		t.Fatalf("org metrics should be visible for owner: %+v", dashboard)
	}
	if dashboard.Sales.OpenCount == 0 || dashboard.Sales.OpenAmountYuan == 0 {
		t.Fatalf("expected seeded pipeline: %+v", dashboard.Sales)
	}
	if len(dashboard.Sales.Funnel) != len(domain.OpportunityStages) {
		t.Fatalf("funnel stages = %d", len(dashboard.Sales.Funnel))
	}
	if dashboard.Trend[29].Date == "" {
		t.Fatalf("trend date missing: %+v", dashboard.Trend[29])
	}
	if dashboard.Risks == nil {
		t.Fatal("risks should be an empty slice, not nil")
	}

	invalid := doJSON(t, router, http.MethodGet, base+"/dashboard?days=45", owner.Token, "", nil)
	if invalid.Code != http.StatusBadRequest {
		t.Fatalf("invalid days status = %d", invalid.Code)
	}
}

func TestDashboardPermissionAndDataScope(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")
	base := "/v1/orgs/" + demoOrgID

	created := doJSON(t, router, http.MethodPost, base+"/members", owner.Token, "", map[string]any{
		"email": "scoped@deos.local", "displayName": "范围成员", "password": "scoped1234",
		"dataScope": "self",
		"roles":     []map[string]any{{"roleId": "viewer"}},
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create scoped member status = %d, body = %s", created.Code, created.Body.String())
	}
	scoped := login(t, router, "scoped@deos.local", "scoped1234")
	dashboardRecorder := doJSON(t, router, http.MethodGet, base+"/dashboard?days=7", scoped.Token, "", nil)
	if dashboardRecorder.Code != http.StatusOK {
		t.Fatalf("scoped dashboard status = %d, body = %s", dashboardRecorder.Code, dashboardRecorder.Body.String())
	}
	var dashboard domain.Dashboard
	if err := json.Unmarshal(dashboardRecorder.Body.Bytes(), &dashboard); err != nil {
		t.Fatalf("decode scoped dashboard: %v", err)
	}
	if dashboard.OrgMetricsVisible || dashboard.Cost.Visible || dashboard.Approvals.Visible {
		t.Fatalf("org metrics should be hidden for self scope: %+v", dashboard)
	}
	if dashboard.Sales.OpenCount != 0 {
		t.Fatalf("self scope should not see other owners' pipeline: %+v", dashboard.Sales)
	}
	if dashboard.Scope != "self" || len(dashboard.Trend) != 7 {
		t.Fatalf("unexpected scope/trend: %s/%d", dashboard.Scope, len(dashboard.Trend))
	}

	role := doJSON(t, router, http.MethodPost, base+"/roles", owner.Token, "", map[string]any{
		"id": "custom_no_dashboard", "name": "无看板角色",
		"permissions": []string{string(domain.PermissionOpportunityWrite)},
	})
	if role.Code != http.StatusCreated {
		t.Fatalf("create role status = %d, body = %s", role.Code, role.Body.String())
	}
	noDash := doJSON(t, router, http.MethodPost, base+"/members", owner.Token, "", map[string]any{
		"email": "nodash@deos.local", "displayName": "无看板成员", "password": "nodash1234",
		"dataScope": "all",
		"roles":     []map[string]any{{"roleId": "custom_no_dashboard"}},
	})
	if noDash.Code != http.StatusCreated {
		t.Fatalf("create no-dashboard member status = %d, body = %s", noDash.Code, noDash.Body.String())
	}
	session := login(t, router, "nodash@deos.local", "nodash1234")
	forbidden := doJSON(t, router, http.MethodGet, base+"/dashboard", session.Token, "", nil)
	if forbidden.Code != http.StatusForbidden {
		t.Fatalf("expected 403 without dashboard.read, got %d", forbidden.Code)
	}
}
