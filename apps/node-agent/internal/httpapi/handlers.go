package httpapi

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/deos/node-agent/internal/runtime"
)

func (h *Handlers) health(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *Handlers) ready(w http.ResponseWriter, r *http.Request) {
	info := h.manager.NodeInfo()
	writeJSON(w, http.StatusOK, map[string]string{"status": "ready", "nodeId": info.NodeID, "backend": info.Backend})
}

func (h *Handlers) nodeInfo(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, h.manager.NodeInfo())
}

func (h *Handlers) metrics(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, h.manager.Metrics())
}

func (h *Handlers) listWorkloads(w http.ResponseWriter, r *http.Request) {
	orgID := r.URL.Query().Get("orgId")
	items, err := h.manager.List(orgID)
	if err != nil {
		h.writeManagerError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (h *Handlers) createWorkload(w http.ResponseWriter, r *http.Request) {
	var spec runtime.Spec
	if err := decodeJSON(w, r, &spec); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	view, err := h.mutateWorkload(r, spec.OrgID, spec.ID, func() (runtime.View, error) {
		return h.manager.CreateContext(r.Context(), spec)
	})
	if err != nil {
		h.writeManagerError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, view)
}

func (h *Handlers) getWorkload(w http.ResponseWriter, r *http.Request) {
	view, err := h.manager.Get(r.PathValue("id"), r.URL.Query().Get("orgId"))
	if err != nil {
		h.writeManagerError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (h *Handlers) startWorkload(w http.ResponseWriter, r *http.Request) {
	id, orgID := r.PathValue("id"), r.URL.Query().Get("orgId")
	view, err := h.mutateWorkload(r, orgID, id, func() (runtime.View, error) {
		return h.manager.StartContext(r.Context(), id, orgID)
	})
	if err != nil {
		h.writeManagerError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (h *Handlers) stopWorkload(w http.ResponseWriter, r *http.Request) {
	id, orgID := r.PathValue("id"), r.URL.Query().Get("orgId")
	view, err := h.mutateWorkload(r, orgID, id, func() (runtime.View, error) {
		return h.manager.Stop(id, orgID)
	})
	if err != nil {
		h.writeManagerError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (h *Handlers) sleepWorkload(w http.ResponseWriter, r *http.Request) {
	id, orgID := r.PathValue("id"), r.URL.Query().Get("orgId")
	view, err := h.mutateWorkload(r, orgID, id, func() (runtime.View, error) {
		return h.manager.Sleep(id, orgID)
	})
	if err != nil {
		h.writeManagerError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (h *Handlers) wakeWorkload(w http.ResponseWriter, r *http.Request) {
	id, orgID := r.PathValue("id"), r.URL.Query().Get("orgId")
	view, err := h.mutateWorkload(r, orgID, id, func() (runtime.View, error) {
		return h.manager.Wake(id, orgID)
	})
	if err != nil {
		h.writeManagerError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (h *Handlers) deleteWorkload(w http.ResponseWriter, r *http.Request) {
	id, orgID := r.PathValue("id"), r.URL.Query().Get("orgId")
	_, err := h.mutateWorkload(r, orgID, id, func() (runtime.View, error) {
		return runtime.View{}, h.manager.Delete(id, orgID)
	})
	if err != nil {
		h.writeManagerError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

const workspaceGenerationHeader = "X-Deos-Workspace-Generation"

func (h *Handlers) setWorkspaceGeneration(w http.ResponseWriter, r *http.Request) {
	generation, err := strconv.ParseInt(r.Header.Get(workspaceGenerationHeader), 10, 64)
	if err != nil {
		h.writeManagerError(w, r, runtime.ErrInvalid)
		return
	}
	err = h.manager.WithWorkspaceGeneration(r.Context(), r.URL.Query().Get("orgId"), r.PathValue("id"),
		&generation, func() error { return nil })
	if err != nil {
		h.writeManagerError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handlers) mutateWorkload(r *http.Request, orgID, id string, mutate func() (runtime.View, error)) (runtime.View, error) {
	raw := r.Header.Get(workspaceGenerationHeader)
	var generation *int64
	if raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil {
			return runtime.View{}, runtime.ErrInvalid
		}
		generation = &parsed
	}
	var view runtime.View
	err := h.manager.WithWorkspaceGeneration(r.Context(), orgID, id, generation, func() error {
		var err error
		view, err = mutate()
		return err
	})
	return view, err
}

func (h *Handlers) writeManagerError(w http.ResponseWriter, r *http.Request, err error) {
	traceID := traceIDFrom(r.Context())
	switch {
	case errors.Is(err, runtime.ErrWorkspaceGenerationSuperseded):
		writeError(w, http.StatusConflict, "WORKSPACE_GENERATION_SUPERSEDED", err.Error(), traceID)
	case errors.Is(err, runtime.ErrWorkspaceGenerationRequired):
		writeError(w, http.StatusConflict, "WORKSPACE_GENERATION_REQUIRED", err.Error(), traceID)
	case errors.Is(err, runtime.ErrNotFound):
		writeError(w, http.StatusNotFound, "NOT_FOUND", "workload not found", traceID)
	case errors.Is(err, runtime.ErrCapacity):
		writeError(w, http.StatusConflict, "CAPACITY_EXCEEDED", err.Error(), traceID)
	case errors.Is(err, runtime.ErrShutdown):
		writeError(w, http.StatusServiceUnavailable, "SHUTTING_DOWN", err.Error(), traceID)
	case errors.Is(err, runtime.ErrConflict):
		writeError(w, http.StatusConflict, "CONFLICT", err.Error(), traceID)
	case errors.Is(err, runtime.ErrInvalid):
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceID)
	default:
		h.logger.Error("request failed", "err", err, "trace_id", traceID)
		writeError(w, http.StatusInternalServerError, "INTERNAL", "internal error", traceID)
	}
}
