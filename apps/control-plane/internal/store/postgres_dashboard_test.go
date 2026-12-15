package store

import (
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestPostgresDashboardAggregates(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	dashboard, err := st.Dashboard(ctx, testOrgID, domain.DashboardQuery{Days: 30, Scope: "all"})
	if err != nil {
		t.Fatalf("dashboard: %v", err)
	}
	if dashboard.Range.Days != 30 || len(dashboard.Trend) != 30 {
		t.Fatalf("unexpected range/trend: %+v", dashboard.Range)
	}
	if !dashboard.OrgMetricsVisible || !dashboard.Cost.Visible || !dashboard.Approvals.Visible {
		t.Fatalf("org metrics should be visible: %+v", dashboard)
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
	if dashboard.Activity.BidVisible != true {
		t.Fatalf("bid metrics should be visible for all scope")
	}

	scoped, err := st.Dashboard(ctx, testOrgID, domain.DashboardQuery{
		Days:       7,
		Scope:      "self",
		ViewerID:   "00000000-0000-0000-0000-000000000003",
		Department: "华东销售部",
	})
	if err != nil {
		t.Fatalf("scoped dashboard: %v", err)
	}
	if scoped.OrgMetricsVisible || scoped.Cost.Visible || scoped.Approvals.Visible {
		t.Fatalf("org metrics should be hidden for self scope: %+v", scoped)
	}
	if scoped.Sales.OpenCount != 0 {
		t.Fatalf("self scope should not see other owners' pipeline: %+v", scoped.Sales)
	}
	if len(scoped.Trend) != 7 {
		t.Fatalf("scoped trend days = %d", len(scoped.Trend))
	}
}
