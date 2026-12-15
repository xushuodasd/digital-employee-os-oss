package httpapi

import (
	"net/http"

	"github.com/deos/control-plane/internal/domain"
)

// dashboard 返回经营看板聚合指标。
// 数据范围来自令牌：非 all 范围只返回销售指标，组织级指标需全部范围。
func (m *appHandlers) dashboard(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionDashboardRead)) {
		return
	}
	days := parseIntDefault(r.URL.Query().Get("days"), domain.DashboardDefaultDays)
	if !domain.DashboardDaysAllowed(days) {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "days must be 7, 30 or 90", traceIDFrom(r.Context()))
		return
	}

	result, err := m.store.Dashboard(r.Context(), orgID, domain.DashboardQuery{
		Days:       days,
		Scope:      claims.DataScope,
		ViewerID:   claims.Subject,
		Department: claims.Department,
	})
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, result)
}
