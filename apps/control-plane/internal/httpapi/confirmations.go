package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

type taskConfirmationDecisionRequest struct {
	Decision string `json:"decision"`
	Note     string `json:"note"`
}

func (m *desktopHandlers) listTaskConfirmations(w http.ResponseWriter, r *http.Request) {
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
	status := strings.TrimSpace(r.URL.Query().Get("status"))
	switch status {
	case "", domain.ConfirmationPending, domain.ConfirmationApproved,
		domain.ConfirmationRejected, domain.ConfirmationExpired:
	default:
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid status filter", traceIDFrom(r.Context()))
		return
	}
	items, err := m.store.ListTaskConfirmations(r.Context(), orgID, claims.Subject, status, limit)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (m *desktopHandlers) decideTaskConfirmation(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.DesktopScopeTaskWrite) {
		return
	}
	confirmationID := strings.TrimSpace(r.PathValue("confirmationId"))
	if _, err := uuid.Parse(confirmationID); err != nil {
		writeError(w, http.StatusNotFound, "CONFIRMATION_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	var req taskConfirmationDecisionRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	decision := strings.TrimSpace(req.Decision)
	if decision != domain.ConfirmationApproved && decision != domain.ConfirmationRejected {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "decision must be approved or rejected", traceIDFrom(r.Context()))
		return
	}
	if len([]rune(req.Note)) > 1000 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "note 最多 1000 字", traceIDFrom(r.Context()))
		return
	}

	item, task, err := m.store.DecideTaskConfirmation(
		r.Context(), orgID, confirmationID, claims.Subject, decision, req.Note,
	)
	if err != nil {
		if errors.Is(err, store.ErrConflict) {
			writeError(w, http.StatusConflict, "CONFIRMATION_NOT_PENDING",
				"confirmation already decided or expired", traceIDFrom(r.Context()))
			return
		}
		m.writeStoreError(w, r, err, "CONFIRMATION_NOT_FOUND")
		return
	}
	if task != nil {
		m.writeDesktopTaskArtifact(*task)
	}
	writeJSON(w, http.StatusOK, item)
}
