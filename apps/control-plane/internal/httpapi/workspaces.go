package httpapi

import (
	"net/http"
	"strings"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
	"github.com/google/uuid"
)

func WithWorkspaceRuntime(runtime nodeagent.Runtime, volumes nodeagent.Volumes, profile workspace.Profile, nodeID, nodeBaseURL string) Option {
	return func(h *Handlers) {
		WithWorkspaceReconciler(&workspace.Reconciler{
			Store: h.store, Runtime: runtime, Volumes: volumes, Profile: profile, NodeID: nodeID,
		}, nodeBaseURL)(h)
	}
}

func WithWorkspaceReconciler(reconciler *workspace.Reconciler, nodeBaseURL string) Option {
	return func(h *Handlers) {
		h.workspaceReconciler = reconciler
		h.workspaceVolumes = reconciler.Volumes
		h.workspaceProfile = reconciler.Profile
		h.taskArtifacts = nil
		if reconciler.Volumes != nil {
			h.taskArtifacts = workspace.TaskArtifacts{
				Workspaces: h.store, Volumes: reconciler.Volumes, ProfileID: reconciler.Profile.ID,
			}
		}
		h.workspaceNodeBase = strings.TrimRight(strings.TrimSpace(nodeBaseURL), "/")
	}
}

func (m *workspaceHandlers) listWorkspaces(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	items, err := m.store.ListWorkspaces(r.Context(), orgID, claims.Subject)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":             items,
		"runtimeConfigured": m.workspaceRuntimeConfigured(),
	})
}

func (m *workspaceHandlers) workspaceRuntimeConfigured() bool {
	return m != nil && m.workspaceReconciler != nil && m.workspaceReconciler.Runtime != nil
}

func (m *workspaceHandlers) getWorkspace(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	workspaceID := r.PathValue("workspaceId")
	if _, err := uuid.Parse(workspaceID); err != nil {
		writeError(w, http.StatusNotFound, "WORKSPACE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	item, err := m.store.GetWorkspace(r.Context(), orgID, workspaceID)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	allowed, accessErr := m.store.UserCanAccessWorkspace(r.Context(), orgID, workspaceID, claims.Subject)
	if accessErr != nil {
		m.writeStoreError(w, r, accessErr, "WORKSPACE_NOT_FOUND")
		return
	}
	if !allowed {
		writeError(w, http.StatusNotFound, "WORKSPACE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (m *workspaceHandlers) createWorkspace(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	kind := domain.WorkspaceKindPersonal
	if r.Body != nil && r.ContentLength != 0 {
		var body struct {
			Kind string `json:"kind"`
		}
		if err := decodeJSON(w, r, &body); err != nil {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
			return
		}
		switch strings.TrimSpace(body.Kind) {
		case "", domain.WorkspaceKindPersonal:
			kind = domain.WorkspaceKindPersonal
		case domain.WorkspaceKindTeam:
			kind = domain.WorkspaceKindTeam
		default:
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "kind must be personal or team", traceIDFrom(r.Context()))
			return
		}
	}
	profileID := domain.WorkspaceRuntimeInteractiveDefault
	if m.workspaceProfile.ID != "" {
		profileID = m.workspaceProfile.ID
	}
	var (
		item    domain.Workspace
		created bool
		err     error
	)
	if kind == domain.WorkspaceKindTeam {
		item, created, err = m.store.EnsureTeamWorkspace(r.Context(), orgID, claims.Subject, profileID)
	} else {
		item, created, err = m.store.EnsurePersonalWorkspace(r.Context(), orgID, claims.Subject, profileID)
	}
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, status, item)
}

func (m *workspaceHandlers) listWorkspaceMembers(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	workspaceID := r.PathValue("workspaceId")
	if _, err := uuid.Parse(workspaceID); err != nil {
		writeError(w, http.StatusNotFound, "WORKSPACE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	allowed, err := m.store.UserCanAccessWorkspace(r.Context(), orgID, workspaceID, claims.Subject)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	if !allowed {
		writeError(w, http.StatusNotFound, "WORKSPACE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	items, err := m.store.ListWorkspaceMembers(r.Context(), orgID, workspaceID)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (m *workspaceHandlers) addWorkspaceMember(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	workspaceID := r.PathValue("workspaceId")
	if _, err := uuid.Parse(workspaceID); err != nil {
		writeError(w, http.StatusNotFound, "WORKSPACE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	var req struct {
		UserID string `json:"userId"`
		Role   string `json:"role"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if _, err := uuid.Parse(strings.TrimSpace(req.UserID)); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "userId must be a UUID", traceIDFrom(r.Context()))
		return
	}
	defer m.lockTerminalWorkspace(r)()
	item, err := m.store.AddWorkspaceMember(
		r.Context(), orgID, workspaceID, claims.Subject, req.UserID, req.Role,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, item)
}

func (m *workspaceHandlers) removeWorkspaceMember(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	workspaceID, err := uuid.Parse(r.PathValue("workspaceId"))
	if err != nil {
		writeError(w, http.StatusNotFound, "WORKSPACE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	userID, err := uuid.Parse(r.PathValue("userId"))
	if err != nil {
		writeError(w, http.StatusNotFound, "MEMBER_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	defer m.lockTerminalWorkspace(r)()
	if err := m.store.RemoveWorkspaceMember(r.Context(), orgID, workspaceID.String(), claims.Subject, userID.String()); err != nil {
		m.writeStoreError(w, r, err, "MEMBER_NOT_FOUND")
		return
	}
	if m.terminalHub != nil {
		m.terminalHub.RevokeMember(orgID, workspaceID.String(), userID.String())
	}
	if m.workspaceWebHub != nil {
		m.workspaceWebHub.revoke(orgID, workspaceID.String(), userID.String())
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *workspaceHandlers) startWorkspace(w http.ResponseWriter, r *http.Request) {
	m.mutateWorkspaceDesired(w, r, domain.WorkspaceDesiredRunning)
}

func (m *workspaceHandlers) stopWorkspace(w http.ResponseWriter, r *http.Request) {
	m.mutateWorkspaceDesired(w, r, domain.WorkspaceDesiredStopped)
}

func (m *workspaceHandlers) mutateWorkspaceDesired(w http.ResponseWriter, r *http.Request, desired string) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	workspaceID := r.PathValue("workspaceId")
	if _, err := uuid.Parse(workspaceID); err != nil {
		writeError(w, http.StatusNotFound, "WORKSPACE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	if !m.workspaceRuntimeConfigured() {
		writeError(w, http.StatusConflict, "WORKSPACE_RUNTIME_UNAVAILABLE",
			"工作区运行时未配置，请联系管理员启用工作区节点", traceIDFrom(r.Context()))
		return
	}
	item, err := m.store.SetWorkspaceDesiredState(r.Context(), orgID, workspaceID, claims.Subject, desired)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	reconciled, reconcileErr := m.workspaceReconciler.Reconcile(r.Context(), item.OrgID, item.ID)
	if reconcileErr != nil {
		// Desired state is already committed; return the latest observation including error.
		if reconciled.ID != "" {
			writeJSON(w, http.StatusOK, reconciled)
			return
		}
		m.logger.Warn("workspace reconcile failed",
			"workspace_id", workspaceID,
			"desired", desired,
			"err", reconcileErr,
			"trace_id", traceIDFrom(r.Context()),
		)
		writeJSON(w, http.StatusOK, item)
		return
	}
	writeJSON(w, http.StatusOK, reconciled)
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}
