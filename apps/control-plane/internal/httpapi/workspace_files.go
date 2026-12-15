package httpapi

import (
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
	"github.com/google/uuid"
)

func (m *workspaceHandlers) listWorkspaceFiles(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return
	}
	if m.workspaceVolumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_UNAVAILABLE",
			"workspace volumes are not configured", traceIDFrom(r.Context()))
		return
	}
	volume, err := workspace.EnsureVolume(r.Context(), m.workspaceVolumes, ws)
	if err != nil {
		m.writeVolumeProxyError(w, r, err)
		return
	}
	items, err := m.workspaceVolumes.ListFiles(r.Context(), volume.ID, ws.OrgID, r.URL.Query().Get("path"))
	if err != nil {
		m.writeVolumeProxyError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items": items,
		"usage": volume.Usage,
		"quota": map[string]any{
			"hardQuota": volume.HardQuota,
			"mode":      volume.QuotaMode,
		},
	})
}

func (m *workspaceHandlers) mkdirWorkspaceFile(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return
	}
	if m.workspaceVolumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_UNAVAILABLE",
			"workspace volumes are not configured", traceIDFrom(r.Context()))
		return
	}
	var req struct {
		Path string `json:"path"`
	}
	if err := decodeJSON(w, r, &req); err != nil || req.Path == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "path is required", traceIDFrom(r.Context()))
		return
	}
	volume, err := workspace.EnsureVolume(r.Context(), m.workspaceVolumes, ws)
	if err != nil {
		m.writeVolumeProxyError(w, r, err)
		return
	}
	if err := m.workspaceVolumes.Mkdir(r.Context(), volume.ID, ws.OrgID, req.Path); err != nil {
		m.writeVolumeProxyError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *workspaceHandlers) renameWorkspaceFile(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return
	}
	if m.workspaceVolumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_UNAVAILABLE",
			"workspace volumes are not configured", traceIDFrom(r.Context()))
		return
	}
	var req struct {
		From string `json:"from"`
		To   string `json:"to"`
	}
	if err := decodeJSON(w, r, &req); err != nil ||
		req.From == "" || req.To == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "from and to are required", traceIDFrom(r.Context()))
		return
	}
	if err := m.workspaceVolumes.Rename(
		r.Context(), firstNonEmpty(ws.VolumeID, ws.ID), ws.OrgID, req.From, req.To,
	); err != nil {
		m.writeVolumeProxyError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *workspaceHandlers) deleteWorkspaceFile(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return
	}
	if m.workspaceVolumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_UNAVAILABLE",
			"workspace volumes are not configured", traceIDFrom(r.Context()))
		return
	}
	path := r.URL.Query().Get("path")
	if path == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "path is required", traceIDFrom(r.Context()))
		return
	}
	if err := m.workspaceVolumes.DeleteFile(r.Context(), firstNonEmpty(ws.VolumeID, ws.ID), ws.OrgID, path); err != nil {
		m.writeVolumeProxyError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *workspaceHandlers) downloadWorkspaceFile(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return
	}
	if m.workspaceVolumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_UNAVAILABLE",
			"workspace volumes are not configured", traceIDFrom(r.Context()))
		return
	}
	body, size, err := m.workspaceVolumes.Download(
		r.Context(), firstNonEmpty(ws.VolumeID, ws.ID), ws.OrgID, r.URL.Query().Get("path"),
	)
	if err != nil {
		m.writeVolumeProxyError(w, r, err)
		return
	}
	defer body.Close()
	w.Header().Set("Content-Type", "application/octet-stream")
	if size >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	}
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, body)
}

func (m *workspaceHandlers) uploadWorkspaceFile(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return
	}
	if m.workspaceVolumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_UNAVAILABLE",
			"workspace volumes are not configured", traceIDFrom(r.Context()))
		return
	}
	path := r.URL.Query().Get("path")
	if path == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "path is required", traceIDFrom(r.Context()))
		return
	}
	conditions := r.Header.Values("If-None-Match")
	if len(conditions) > 0 && (len(conditions) != 1 || strings.TrimSpace(conditions[0]) != "*") {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "If-None-Match must be *", traceIDFrom(r.Context()))
		return
	}
	upload := m.workspaceVolumes.Upload
	if r.Method == http.MethodPost || len(conditions) > 0 {
		upload = m.workspaceVolumes.UploadIfAbsent
	}
	r.Body = http.MaxBytesReader(w, r.Body, (32<<20)+1)
	extendReadDeadline(w)
	size := r.ContentLength
	if size < 0 {
		size = 0
	}
	volume, err := workspace.EnsureVolume(r.Context(), m.workspaceVolumes, ws)
	if err != nil {
		m.writeVolumeProxyError(w, r, err)
		return
	}
	if err := upload(
		r.Context(), volume.ID, ws.OrgID, path, r.Body, size,
	); err != nil {
		m.writeVolumeProxyError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *workspaceHandlers) loadOwnedWorkspace(w http.ResponseWriter, r *http.Request) (domain.Workspace, bool) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return domain.Workspace{}, false
	}
	workspaceID := r.PathValue("workspaceId")
	if _, err := uuid.Parse(workspaceID); err != nil {
		writeError(w, http.StatusNotFound, "WORKSPACE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return domain.Workspace{}, false
	}
	item, err := m.store.GetWorkspace(r.Context(), orgID, workspaceID)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return domain.Workspace{}, false
	}
	allowed, accessErr := m.store.UserCanAccessWorkspace(r.Context(), orgID, workspaceID, claims.Subject)
	if accessErr != nil {
		m.writeStoreError(w, r, accessErr, "WORKSPACE_NOT_FOUND")
		return domain.Workspace{}, false
	}
	if !allowed {
		writeError(w, http.StatusNotFound, "WORKSPACE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return domain.Workspace{}, false
	}
	return item, true
}

func (m *workspaceHandlers) writeVolumeProxyError(w http.ResponseWriter, r *http.Request, err error) {
	traceID := traceIDFrom(r.Context())
	switch {
	case errors.Is(err, nodeagent.ErrNotFound):
		writeError(w, http.StatusNotFound, "FILE_NOT_FOUND", "not found", traceID)
	case errors.Is(err, nodeagent.ErrConflict):
		writeError(w, http.StatusConflict, "CONFLICT", err.Error(), traceID)
	case errors.Is(err, nodeagent.ErrInvalid):
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceID)
	case errors.Is(err, nodeagent.ErrFileExists):
		writeError(w, http.StatusPreconditionFailed, "FILE_EXISTS", "file already exists", traceID)
	case errors.Is(err, nodeagent.ErrQuota):
		writeError(w, http.StatusInsufficientStorage, "QUOTA_EXCEEDED", err.Error(), traceID)
	default:
		m.logger.Error("workspace file proxy failed", "err", err, "trace_id", traceID)
		writeError(w, http.StatusInternalServerError, "INTERNAL", "internal error", traceID)
	}
}
