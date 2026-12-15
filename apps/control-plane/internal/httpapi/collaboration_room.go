package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/cloudagent/queue"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

const maxRoomArtifactBytes = 32 << 20

func (m *appHandlers) collaborationRoomScope(w http.ResponseWriter, r *http.Request) (store.CollaborationRoomScope, bool) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return store.CollaborationRoomScope{}, false
	}
	scope := store.CollaborationRoomScope{OrgID: orgID, UserID: claims.Subject}
	if roomID := r.PathValue("roomId"); roomID != "" {
		id, err := uuid.Parse(roomID)
		if err != nil {
			m.writeStoreError(w, r, store.ErrNotFound, "COLLABORATION_ROOM_NOT_FOUND")
			return store.CollaborationRoomScope{}, false
		}
		scope.RoomID = id.String()
	}
	return scope, true
}

func decodeCollaborationJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 32<<10)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	err := decoder.Decode(dst)
	if err == nil {
		err = decoder.Decode(new(json.RawMessage))
		if err == io.EOF {
			return true
		}
	}
	var limit *http.MaxBytesError
	if errors.As(err, &limit) {
		writeError(w, http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE", "request exceeds 32 KiB", traceIDFrom(r.Context()))
	} else {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
	}
	return false
}

func (m *appHandlers) collaborationRooms(w http.ResponseWriter, r *http.Request) {
	scope, ok := m.collaborationRoomScope(w, r)
	if !ok {
		return
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		rooms, err := m.store.ListCollaborationRooms(r.Context(), scope.OrgID, scope.UserID)
		if err != nil {
			m.writeStoreError(w, r, err, "COLLABORATION_ROOM_NOT_FOUND")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"rooms": rooms})
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "GET, HEAD, POST")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var input struct {
		Name string `json:"name"`
	}
	if !decodeCollaborationJSON(w, r, &input) {
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" || utf8.RuneCountInString(input.Name) > 100 ||
		strings.ContainsFunc(input.Name, unicode.IsControl) {
		m.writeStoreError(w, r, store.ErrValidation, "COLLABORATION_ROOM_NOT_FOUND")
		return
	}
	room, err := m.store.CreateCollaborationRoom(r.Context(), scope.OrgID, scope.UserID, input.Name)
	if err != nil {
		m.writeStoreError(w, r, err, "COLLABORATION_ROOM_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"room": room})
}

func (m *appHandlers) collaborationMembers(w http.ResponseWriter, r *http.Request) {
	scope, ok := m.collaborationRoomScope(w, r)
	if !ok {
		return
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		members, err := m.store.ListCollaborationMembers(r.Context(), scope)
		if err != nil {
			m.writeStoreError(w, r, err, "COLLABORATION_ROOM_NOT_FOUND")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"members": members})
		return
	}
	if r.Method != http.MethodPut && r.Method != http.MethodDelete {
		w.Header().Set("Allow", "GET, HEAD, PUT, DELETE")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	target, err := uuid.Parse(r.PathValue("userId"))
	if err != nil {
		m.writeStoreError(w, r, store.ErrNotFound, "COLLABORATION_MEMBER_NOT_FOUND")
		return
	}
	err = m.store.SetCollaborationMember(r.Context(), scope, target.String(), r.Method == http.MethodPut)
	if errors.Is(err, store.ErrConflict) {
		writeError(w, http.StatusConflict, "ROOM_OWNER_REQUIRED", "the room owner cannot be removed", traceIDFrom(r.Context()))
		return
	}
	if err != nil {
		m.writeStoreError(w, r, err, "COLLABORATION_MEMBER_NOT_FOUND")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *appHandlers) collaborationMessages(w http.ResponseWriter, r *http.Request) {
	scope, ok := m.collaborationRoomScope(w, r)
	if !ok {
		return
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		limit := 50
		query := r.URL.Query()
		if query.Has("limit") {
			value, err := strconv.Atoi(query.Get("limit"))
			if err != nil || value < 1 || value > 100 {
				m.writeStoreError(w, r, store.ErrValidation, "COLLABORATION_ROOM_NOT_FOUND")
				return
			}
			limit = value
		}
		before := query.Get("before")
		if before != "" {
			id, err := uuid.Parse(before)
			if err != nil {
				m.writeStoreError(w, r, store.ErrNotFound, "COLLABORATION_MESSAGE_NOT_FOUND")
				return
			}
			before = id.String()
		}
		page, err := m.store.ListCollaborationMessages(r.Context(), scope, before, limit)
		if err != nil {
			m.writeStoreError(w, r, err, "COLLABORATION_ROOM_OR_MESSAGE_NOT_FOUND")
			return
		}
		writeJSON(w, http.StatusOK, page)
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "GET, HEAD, POST")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var input struct {
		Body     string `json:"body"`
		ClientID string `json:"clientId"`
	}
	if !decodeCollaborationJSON(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.Body) == "" || utf8.RuneCountInString(input.Body) > 4000 ||
		strings.ContainsRune(input.Body, 0) || strings.TrimSpace(input.ClientID) == "" ||
		utf8.RuneCountInString(input.ClientID) > 128 || strings.ContainsFunc(input.ClientID, unicode.IsControl) {
		m.writeStoreError(w, r, store.ErrValidation, "COLLABORATION_ROOM_NOT_FOUND")
		return
	}
	message, err := m.store.AppendCollaborationMessage(r.Context(), scope, input.Body, input.ClientID)
	if err != nil {
		m.writeStoreError(w, r, err, "COLLABORATION_ROOM_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"message": message})
}

func collaborationVolumeID(roomID string) string {
	return "collaboration-" + roomID
}

func (m *appHandlers) collaborationArtifacts(w http.ResponseWriter, r *http.Request) {
	scope, ok := m.collaborationRoomScope(w, r)
	if !ok {
		return
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		artifacts, err := m.store.ListCollaborationArtifacts(r.Context(), scope)
		if err != nil {
			m.writeStoreError(w, r, err, "COLLABORATION_ROOM_NOT_FOUND")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"artifacts": artifacts})
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "GET, HEAD, POST")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	m.shareCollaborationArtifact(w, r, scope)
}

func (m *appHandlers) shareCollaborationArtifact(w http.ResponseWriter, r *http.Request, scope store.CollaborationRoomScope) {
	var input struct {
		WorkspaceID string `json:"workspaceId"`
		Path        string `json:"path"`
		RunID       string `json:"runId"`
		ClientID    string `json:"clientId"`
	}
	if !decodeCollaborationJSON(w, r, &input) {
		return
	}
	if strings.TrimSpace(input.ClientID) == "" || utf8.RuneCountInString(input.ClientID) > 128 ||
		strings.ContainsFunc(input.ClientID, unicode.IsControl) {
		m.writeStoreError(w, r, store.ErrValidation, "COLLABORATION_ROOM_NOT_FOUND")
		return
	}
	if input.Path == "" || input.Path == "." || input.Path == ".." || len(input.Path) > 4096 ||
		path.IsAbs(input.Path) || strings.HasPrefix(input.Path, "../") || path.Clean(input.Path) != input.Path ||
		strings.ContainsRune(input.Path, '\\') || strings.ContainsFunc(input.Path, unicode.IsControl) {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "path must be a relative workspace file path", traceIDFrom(r.Context()))
		return
	}
	wsID, err := uuid.Parse(input.WorkspaceID)
	if err != nil {
		m.writeStoreError(w, r, store.ErrNotFound, "WORKSPACE_NOT_FOUND")
		return
	}
	// The source uses the same account and checks as the workspace file route.
	sourceReq := r.Clone(r.Context())
	sourceReq.SetPathValue("workspaceId", wsID.String())
	source, ok := m.loadOwnedWorkspace(w, sourceReq)
	if !ok {
		return
	}
	artifact := domain.CollaborationArtifact{
		Name: path.Base(input.Path), SourceWorkspaceID: source.ID,
		SourcePath: input.Path, SourceAuthorID: source.OwnerUserID,
	}
	if input.RunID != "" {
		runID, err := uuid.Parse(input.RunID)
		if err != nil || m.cloudAgentStore == nil {
			m.writeStoreError(w, r, store.ErrNotFound, "RUN_NOT_FOUND")
			return
		}
		run, err := m.cloudAgentStore.GetRun(r.Context(), scope.OrgID, source.ID, scope.UserID, runID.String())
		if err != nil {
			m.writeCloudAgentError(w, r, err)
			return
		}
		var result struct {
			Path string `json:"path"`
		}
		if run.OwnerID != scope.UserID || run.Status != queue.StatusSucceeded ||
			json.Unmarshal(run.Result, &result) != nil || result.Path != input.Path {
			m.writeStoreError(w, r, store.ErrNotFound, "RUN_ARTIFACT_NOT_FOUND")
			return
		}
		artifact.SourceRunID, artifact.SourceSkill, artifact.SourceAuthorID = run.ID, run.Skill, run.OwnerID
	}

	if m.workspaceVolumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_UNAVAILABLE", "workspace volumes are not configured", traceIDFrom(r.Context()))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	var volumeErr error
	saved, err := m.store.SaveCollaborationArtifact(ctx, scope, input.ClientID, artifact, func(fileID string) error {
		volumeErr = m.copyCollaborationArtifact(r.WithContext(ctx), scope, source, fileID, artifact.SourcePath)
		return volumeErr
	})
	if errors.Is(volumeErr, store.ErrPayloadTooLarge) {
		writeError(w, http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE", "shared file exceeds 32 MiB", traceIDFrom(r.Context()))
		return
	}
	if volumeErr != nil {
		m.writeVolumeProxyError(w, r, volumeErr)
		return
	}
	if err != nil {
		m.writeStoreError(w, r, err, "COLLABORATION_ROOM_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"artifact": saved})
}

func (m *appHandlers) copyCollaborationArtifact(
	r *http.Request, scope store.CollaborationRoomScope, source domain.Workspace, fileID, sourcePath string,
) error {
	ctx := r.Context()
	roomVolumeID := collaborationVolumeID(scope.RoomID)
	// Retry an interrupted publication with the existing immutable node copy.
	existing, _, err := m.workspaceVolumes.Download(ctx, roomVolumeID, scope.OrgID, fileID)
	if err == nil {
		return existing.Close()
	}
	if !errors.Is(err, nodeagent.ErrNotFound) {
		return err
	}
	body, size, err := m.workspaceVolumes.Download(ctx, firstNonEmpty(source.VolumeID, source.ID), scope.OrgID, sourcePath)
	if err != nil {
		return err
	}
	defer body.Close()
	if size > maxRoomArtifactBytes {
		return store.ErrPayloadTooLarge
	}
	if size < 0 {
		return errors.New("workspace file size unavailable")
	}
	_, err = m.workspaceVolumes.EnsureVolume(ctx, nodeagent.VolumeEnsureRequest{ID: roomVolumeID, OrgID: scope.OrgID})
	if err != nil {
		return err
	}
	err = m.workspaceVolumes.UploadIfAbsent(ctx, roomVolumeID, scope.OrgID, fileID, body, size)
	if !errors.Is(err, nodeagent.ErrFileExists) {
		return err
	}
	// An earlier request can finish the same reserved file after the probe.
	existing, _, err = m.workspaceVolumes.Download(ctx, roomVolumeID, scope.OrgID, fileID)
	if err != nil {
		return err
	}
	return existing.Close()
}

func (m *appHandlers) downloadCollaborationArtifact(w http.ResponseWriter, r *http.Request) {
	scope, ok := m.collaborationRoomScope(w, r)
	if !ok {
		return
	}
	id, err := uuid.Parse(r.PathValue("artifactId"))
	if err != nil {
		m.writeStoreError(w, r, store.ErrNotFound, "COLLABORATION_ARTIFACT_NOT_FOUND")
		return
	}
	artifact, err := m.store.GetCollaborationArtifact(r.Context(), scope, id.String())
	if err != nil {
		m.writeStoreError(w, r, err, "COLLABORATION_ARTIFACT_NOT_FOUND")
		return
	}
	if m.workspaceVolumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_UNAVAILABLE", "workspace volumes are not configured", traceIDFrom(r.Context()))
		return
	}
	body, size, err := m.workspaceVolumes.Download(r.Context(), collaborationVolumeID(scope.RoomID), scope.OrgID, artifact.ID)
	if err != nil {
		m.writeVolumeProxyError(w, r, err)
		return
	}
	defer body.Close()
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": artifact.Name}))
	if size >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	}
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, body)
}
