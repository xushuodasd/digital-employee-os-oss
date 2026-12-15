package httpapi

import (
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/deos/node-agent/internal/volume"
)

func (h *Handlers) ensureVolume(w http.ResponseWriter, r *http.Request) {
	if h.volumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_DISABLED", "volume root is not configured", traceIDFrom(r.Context()))
		return
	}
	var req volume.EnsureRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	view, err := h.volumes.Ensure(req)
	if err != nil {
		h.writeVolumeError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (h *Handlers) getVolume(w http.ResponseWriter, r *http.Request) {
	if h.volumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_DISABLED", "volume root is not configured", traceIDFrom(r.Context()))
		return
	}
	view, err := h.volumes.Get(r.PathValue("id"), r.URL.Query().Get("orgId"))
	if err != nil {
		h.writeVolumeError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (h *Handlers) listVolumeFiles(w http.ResponseWriter, r *http.Request) {
	if h.volumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_DISABLED", "volume root is not configured", traceIDFrom(r.Context()))
		return
	}
	items, err := h.volumes.List(r.PathValue("id"), r.URL.Query().Get("orgId"), r.URL.Query().Get("path"))
	if err != nil {
		h.writeVolumeError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handlers) mkdirVolumeFile(w http.ResponseWriter, r *http.Request) {
	if h.volumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_DISABLED", "volume root is not configured", traceIDFrom(r.Context()))
		return
	}
	var req struct {
		Path string `json:"path"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if err := h.volumes.Mkdir(r.PathValue("id"), r.URL.Query().Get("orgId"), req.Path); err != nil {
		h.writeVolumeError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handlers) renameVolumeFile(w http.ResponseWriter, r *http.Request) {
	if h.volumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_DISABLED", "volume root is not configured", traceIDFrom(r.Context()))
		return
	}
	var req struct {
		From string `json:"from"`
		To   string `json:"to"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if err := h.volumes.Rename(r.PathValue("id"), r.URL.Query().Get("orgId"), req.From, req.To); err != nil {
		h.writeVolumeError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handlers) deleteVolumeFile(w http.ResponseWriter, r *http.Request) {
	if h.volumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_DISABLED", "volume root is not configured", traceIDFrom(r.Context()))
		return
	}
	path := r.URL.Query().Get("path")
	if path == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "path is required", traceIDFrom(r.Context()))
		return
	}
	if err := h.volumes.Delete(r.PathValue("id"), r.URL.Query().Get("orgId"), path); err != nil {
		h.writeVolumeError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handlers) downloadVolumeFile(w http.ResponseWriter, r *http.Request) {
	if h.volumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_DISABLED", "volume root is not configured", traceIDFrom(r.Context()))
		return
	}
	file, info, err := h.volumes.OpenRead(r.PathValue("id"), r.URL.Query().Get("orgId"), r.URL.Query().Get("path"))
	if err != nil {
		h.writeVolumeError(w, r, err)
		return
	}
	defer file.Close()
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, file)
}

func (h *Handlers) uploadVolumeFile(w http.ResponseWriter, r *http.Request) {
	if h.volumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_DISABLED", "volume root is not configured", traceIDFrom(r.Context()))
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
	writeFile := h.volumes.WriteFile
	if r.Method == http.MethodPost || len(conditions) > 0 {
		writeFile = h.volumes.WriteFileIfAbsent
	}
	r.Body = http.MaxBytesReader(w, r.Body, volume.MaxUploadBytes+1)
	sizeHint := r.ContentLength
	if sizeHint < 0 {
		sizeHint = 0
	}
	if err := writeFile(r.PathValue("id"), r.URL.Query().Get("orgId"), path, r.Body, sizeHint); err != nil {
		h.writeVolumeError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handlers) writeVolumeError(w http.ResponseWriter, r *http.Request, err error) {
	traceID := traceIDFrom(r.Context())
	switch {
	case errors.Is(err, volume.ErrNotFound):
		writeError(w, http.StatusNotFound, "VOLUME_NOT_FOUND", "not found", traceID)
	case errors.Is(err, volume.ErrConflict):
		writeError(w, http.StatusConflict, "CONFLICT", err.Error(), traceID)
	case errors.Is(err, volume.ErrInvalid), errors.Is(err, volume.ErrNotADirectory), errors.Is(err, volume.ErrForbiddenPath):
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceID)
	case errors.Is(err, volume.ErrFileExists):
		writeError(w, http.StatusPreconditionFailed, "FILE_EXISTS", err.Error(), traceID)
	case errors.Is(err, volume.ErrExists):
		writeError(w, http.StatusConflict, "ALREADY_EXISTS", err.Error(), traceID)
	case errors.Is(err, volume.ErrQuota):
		writeError(w, http.StatusInsufficientStorage, "QUOTA_EXCEEDED", err.Error(), traceID)
	default:
		h.logger.Error("volume request failed", "err", err, "trace_id", traceID)
		writeError(w, http.StatusInternalServerError, "INTERNAL", "internal error", traceID)
	}
}
