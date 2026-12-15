package httpapi

import (
	"net/http"
	"strings"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

type markNotificationsReadRequest struct {
	IDs []string `json:"ids"`
}

func (m *desktopHandlers) listUserNotifications(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.DesktopScopeTaskRead) {
		return
	}
	limit := parseIntDefault(r.URL.Query().Get("limit"), 30)
	if limit < 1 || limit > 100 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "limit must be between 1 and 100", traceIDFrom(r.Context()))
		return
	}
	cursor := strings.TrimSpace(r.URL.Query().Get("cursor"))
	if cursor != "" {
		if _, err := uuid.Parse(cursor); err != nil {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid cursor", traceIDFrom(r.Context()))
			return
		}
	}
	items, nextCursor, err := m.store.ListUserNotifications(r.Context(), orgID, claims.Subject, cursor, limit)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	// The run pointer is an additive browser-account affordance. Personal
	// access tokens are task-scoped desktop credentials, and a control plane
	// without the cloud agent cannot serve the linked run, so both kinds keep
	// the field absent rather than advertising an unreachable or out-of-scope
	// resource.
	if patPrincipalFrom(r.Context()) != nil || m.cloudAgentStore == nil {
		for index := range items {
			items[index].CloudAgentRun = nil
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":      items,
		"nextCursor": nextCursor,
	})
}

func (m *desktopHandlers) markUserNotificationsRead(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.DesktopScopeTaskWrite) {
		return
	}
	var req markNotificationsReadRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if len(req.IDs) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"marked": 0})
		return
	}
	if len(req.IDs) > 100 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "ids 最多 100 条", traceIDFrom(r.Context()))
		return
	}
	for _, id := range req.IDs {
		if _, err := uuid.Parse(strings.TrimSpace(id)); err != nil {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid notification id", traceIDFrom(r.Context()))
			return
		}
	}
	marked, err := m.store.MarkUserNotificationsRead(r.Context(), orgID, claims.Subject, req.IDs)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"marked": marked})
}
