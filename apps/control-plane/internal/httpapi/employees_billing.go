package httpapi

import (
	"net/http"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

// 员工账单与计费汇总共用 billing.read 权限。
func (m *employeeHandlers) requireBillingRead(w http.ResponseWriter, r *http.Request) bool {
	return m.requirePermission(w, r, string(domain.PermissionBillingRead))
}

// parseBillingMonth 解析 YYYY-MM，默认当前 UTC 自然月。
// 账期固定为 [月初 00:00 UTC, 下月初 00:00 UTC)，与计费中心的对账口径一致。
func parseBillingMonth(raw string) (string, time.Time, time.Time, error) {
	month := raw
	if month == "" {
		month = time.Now().UTC().Format("2006-01")
	}
	parsed, err := time.Parse("2006-01", month)
	if err != nil {
		return "", time.Time{}, time.Time{}, err
	}
	from := time.Date(parsed.Year(), parsed.Month(), 1, 0, 0, 0, 0, time.UTC)
	return from.Format("2006-01"), from, from.AddDate(0, 1, 0), nil
}

func (m *employeeHandlers) employeeBillingOverview(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	if !m.requireBillingRead(w, r) {
		return
	}
	month, from, to, err := parseBillingMonth(r.URL.Query().Get("month"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"month must be YYYY-MM", traceIDFrom(r.Context()))
		return
	}
	overview, err := m.store.EmployeeBillingOverview(r.Context(), orgID, from, to)
	if err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
		return
	}
	overview.Month = month
	overview.From = from
	overview.To = to
	writeJSON(w, http.StatusOK, overview)
}

func (m *employeeHandlers) employeeBillingDetail(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	if !m.requireBillingRead(w, r) {
		return
	}
	employeeID := r.PathValue("employeeId")
	if _, err := uuid.Parse(employeeID); err != nil {
		writeError(w, http.StatusNotFound, "EMPLOYEE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	month, from, to, err := parseBillingMonth(r.URL.Query().Get("month"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"month must be YYYY-MM", traceIDFrom(r.Context()))
		return
	}
	detail, err := m.store.EmployeeBillingDetail(r.Context(), orgID, employeeID, from, to)
	if err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
		return
	}
	detail.Month = month
	detail.From = from
	detail.To = to
	writeJSON(w, http.StatusOK, detail)
}
