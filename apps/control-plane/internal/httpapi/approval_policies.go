package httpapi

import (
	"net/http"

	"github.com/deos/control-plane/internal/domain"
)

type approvalPolicyBody struct {
	HighRisk     bool `json:"highRisk"`
	MinApprovers int  `json:"minApprovers"`
}

func (m *governanceHandlers) listApprovalPolicies(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	policies, err := m.store.ListApprovalPolicies(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": policies})
}

func (m *governanceHandlers) upsertApprovalPolicy(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionApprovalPolicyManage)) {
		return
	}

	var body approvalPolicyBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	kind := domain.NormalizeApprovalKind(r.PathValue("kind"))
	if err := domain.ValidateApprovalPolicyInput(kind, body.HighRisk, body.MinApprovers); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}

	policy, err := m.store.UpsertApprovalPolicy(
		r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()),
		domain.ApprovalPolicy{Kind: kind, HighRisk: body.HighRisk, MinApprovers: body.MinApprovers},
	)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, policy)
}
