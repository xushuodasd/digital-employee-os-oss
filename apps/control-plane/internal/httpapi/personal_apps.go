package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

const (
	personalAppRecordListDefaultLimit = 100
	personalAppRecordListMaxLimit     = 200
)

func (m *appHandlers) listPersonalApps(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	items, err := m.store.ListPersonalApps(r.Context(), orgID, claims.Subject)
	if err != nil {
		m.writeStoreError(w, r, err, "PERSONAL_APP_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (m *appHandlers) createPersonalApp(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}

	var req struct {
		WorkspaceID string `json:"workspaceId"`
		Name        string `json:"name"`
		Description string `json:"description"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	workspaceID := strings.TrimSpace(req.WorkspaceID)
	parsedWorkspaceID, err := uuid.Parse(workspaceID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "workspaceId must be a UUID", traceIDFrom(r.Context()))
		return
	}
	workspaceID = parsedWorkspaceID.String()

	item, err := m.store.CreatePersonalApp(
		r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()),
		domain.PersonalAppInput{
			WorkspaceID: workspaceID,
			Name:        req.Name,
			Description: req.Description,
		},
	)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, item)
}

func (m *appHandlers) getPersonalApp(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	appID := r.PathValue("appId")
	parsedAppID, err := uuid.Parse(appID)
	if err != nil {
		writeError(w, http.StatusNotFound, "PERSONAL_APP_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	item, err := m.store.GetPersonalApp(r.Context(), orgID, claims.Subject, parsedAppID.String())
	if err != nil {
		m.writeStoreError(w, r, err, "PERSONAL_APP_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (m *appHandlers) deletePersonalApp(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	appID := r.PathValue("appId")
	parsedAppID, err := uuid.Parse(appID)
	if err != nil {
		writeError(w, http.StatusNotFound, "PERSONAL_APP_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	if err := m.store.DeletePersonalApp(
		r.Context(), orgID, claims.Subject, parsedAppID.String(), traceIDFrom(r.Context()), m.stopPersonalProgram,
	); err != nil {
		if errors.Is(err, store.ErrPersonalAppBuildActive) {
			writeError(w, http.StatusConflict, "PERSONAL_APP_BUILD_ACTIVE", "finish or cancel the active build before deleting the app", traceIDFrom(r.Context()))
			return
		}
		if errors.Is(err, store.ErrPersonalProgramCleanup) {
			writeError(w, http.StatusServiceUnavailable, "PERSONAL_PROGRAM_CLEANUP_UNAVAILABLE", "could not stop the program; retry deletion", traceIDFrom(r.Context()))
			return
		}
		m.writeStoreError(w, r, err, "PERSONAL_APP_NOT_FOUND")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *appHandlers) listPersonalAppRecords(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	appID := r.PathValue("appId")
	parsedAppID, err := uuid.Parse(appID)
	if err != nil {
		writeError(w, http.StatusNotFound, "PERSONAL_APP_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	appID = parsedAppID.String()

	limit := parseIntDefault(r.URL.Query().Get("limit"), personalAppRecordListDefaultLimit)
	offset := parseIntDefault(r.URL.Query().Get("offset"), 0)
	if limit < 1 || limit > personalAppRecordListMaxLimit {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"limit must be between 1 and 200", traceIDFrom(r.Context()))
		return
	}
	if offset < 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"offset must be non-negative", traceIDFrom(r.Context()))
		return
	}

	items, err := m.store.ListPersonalAppRecords(r.Context(), orgID, claims.Subject, appID, limit, offset)
	if err != nil {
		m.writeStoreError(w, r, err, "PERSONAL_APP_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":  items,
		"limit":  limit,
		"offset": offset,
	})
}

func (m *appHandlers) getPersonalAppRecord(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	appID, recordID, ok := personalAppRecordIDs(w, r)
	if !ok {
		return
	}
	item, err := m.store.GetPersonalAppRecord(r.Context(), orgID, claims.Subject, appID, recordID)
	if err != nil {
		m.writeStoreError(w, r, err, "PERSONAL_APP_RECORD_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (m *appHandlers) createPersonalAppRecord(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	appID := r.PathValue("appId")
	parsedAppID, err := uuid.Parse(appID)
	if err != nil {
		writeError(w, http.StatusNotFound, "PERSONAL_APP_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	appID = parsedAppID.String()

	var req struct {
		Data json.RawMessage `json:"data"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writePersonalAppRecordBodyError(w, r, err)
		return
	}

	item, err := m.store.CreatePersonalAppRecord(
		r.Context(), orgID, claims.Subject, appID, traceIDFrom(r.Context()), req.Data,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "PERSONAL_APP_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, item)
}

func (m *appHandlers) updatePersonalAppRecord(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	appID, recordID, ok := personalAppRecordIDs(w, r)
	if !ok {
		return
	}

	var req struct {
		Data    json.RawMessage `json:"data"`
		Version int64           `json:"version"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writePersonalAppRecordBodyError(w, r, err)
		return
	}
	if req.Version <= 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"version must be a positive integer", traceIDFrom(r.Context()))
		return
	}

	item, err := m.store.UpdatePersonalAppRecord(
		r.Context(), orgID, claims.Subject, appID, recordID,
		traceIDFrom(r.Context()), req.Data, req.Version,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "PERSONAL_APP_RECORD_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (m *appHandlers) deletePersonalAppRecord(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	appID, recordID, ok := personalAppRecordIDs(w, r)
	if !ok {
		return
	}
	query := r.URL.Query()
	version, err := strconv.ParseInt(query.Get("version"), 10, 64)
	if err != nil || len(query["version"]) != 1 || version <= 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"version must be a positive integer", traceIDFrom(r.Context()))
		return
	}
	if err := m.store.DeletePersonalAppRecord(
		r.Context(), orgID, claims.Subject, appID, recordID, traceIDFrom(r.Context()), version,
	); err != nil {
		m.writeStoreError(w, r, err, "PERSONAL_APP_RECORD_NOT_FOUND")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// personalAppRecordIDs 校验路径中的两个 UUID，非法值统一按不存在处理。
func personalAppRecordIDs(w http.ResponseWriter, r *http.Request) (string, string, bool) {
	appID := r.PathValue("appId")
	parsedAppID, err := uuid.Parse(appID)
	if err != nil {
		writeError(w, http.StatusNotFound, "PERSONAL_APP_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return "", "", false
	}
	recordID := r.PathValue("recordId")
	parsedRecordID, err := uuid.Parse(recordID)
	if err != nil {
		writeError(w, http.StatusNotFound, "PERSONAL_APP_RECORD_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return "", "", false
	}
	return parsedAppID.String(), parsedRecordID.String(), true
}

// writePersonalAppRecordBodyError 将共享解码器的 1 MiB 上限也映射为 413，
// 避免超大记录被误报成普通参数错误。
func writePersonalAppRecordBodyError(w http.ResponseWriter, r *http.Request, err error) {
	var maxBytesError *http.MaxBytesError
	if errors.As(err, &maxBytesError) {
		writeError(w, http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE",
			"record data exceeds the size limit", traceIDFrom(r.Context()))
		return
	}
	writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
}
