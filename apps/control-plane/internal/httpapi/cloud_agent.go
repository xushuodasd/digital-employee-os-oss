package httpapi

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/cloudagent/queue"
	"github.com/google/uuid"
)

// WithCloudAgent enables the 七曜巡星 control-plane slice. When the store is
// absent every agent endpoint returns 503 rather than falling back to a runner.
func WithCloudAgent(st *queue.Store) Option {
	return func(h *Handlers) {
		h.cloudAgentStore = st
	}
}

func (m *desktopHandlers) cloudAgentAccess(w http.ResponseWriter, r *http.Request) *auth.Claims {
	claims, ok := m.requireOrg(w, r, r.PathValue("orgId"))
	if !ok {
		return nil
	}
	if m.cloudAgentStore == nil {
		writeError(w, http.StatusServiceUnavailable, "CLOUD_AGENT_UNAVAILABLE",
			"云端 Agent 执行服务尚未配置", traceIDFrom(r.Context()))
		return nil
	}
	if _, err := uuid.Parse(r.PathValue("workspaceId")); err != nil {
		writeError(w, http.StatusNotFound, "WORKSPACE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return nil
	}
	w.Header().Set("Cache-Control", "no-store")
	return claims
}

func (m *desktopHandlers) writeCloudAgentError(w http.ResponseWriter, r *http.Request, err error) {
	traceID := traceIDFrom(r.Context())
	switch {
	case errors.Is(err, queue.ErrValidation):
		writeError(w, http.StatusUnprocessableEntity, "INVALID_CLOUD_AGENT_INPUT",
			queue.ValidationMessage(err), traceID)
	case errors.Is(err, queue.ErrWorkspaceForbidden):
		// Personal-workspace ownership and team workspaces both collapse to 404
		// so callers cannot probe other users' workspace ids.
		writeError(w, http.StatusNotFound, "WORKSPACE_NOT_FOUND", "not found", traceID)
	case errors.Is(err, queue.ErrRunNotFound):
		writeError(w, http.StatusNotFound, "CLOUD_AGENT_RUN_NOT_FOUND", "not found", traceID)
	case errors.Is(err, queue.ErrPlanRequired):
		writeError(w, http.StatusConflict, "CLOUD_AGENT_PLAN_REQUIRED", err.Error(), traceID)
	case errors.Is(err, queue.ErrPlanChanged):
		writeError(w, http.StatusConflict, "CLOUD_AGENT_PLAN_CHANGED", err.Error(), traceID)
	case errors.Is(err, queue.ErrQueueFull):
		writeError(w, http.StatusTooManyRequests, "CLOUD_AGENT_QUEUE_FULL", err.Error(), traceID)
	case errors.Is(err, queue.ErrRunTerminal):
		writeError(w, http.StatusConflict, "CLOUD_AGENT_RUN_TERMINAL", err.Error(), traceID)
	default:
		m.writeStoreError(w, r, err, "CLOUD_AGENT_NOT_FOUND")
	}
}

// cloudAgentPlans serves GET (list) and PUT (upsert) for one skill.
func (m *desktopHandlers) cloudAgentPlans(w http.ResponseWriter, r *http.Request) {
	claims := m.cloudAgentAccess(w, r)
	if claims == nil {
		return
	}
	workspaceID := r.PathValue("workspaceId")

	if r.Method == http.MethodGet {
		plans, err := m.cloudAgentStore.ListPlans(r.Context(), claims.OrgID, workspaceID, claims.Subject)
		if err != nil {
			m.writeCloudAgentError(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": plans})
		return
	}

	var input queue.PlanInput
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST",
			"Agent 计划格式无效", traceIDFrom(r.Context()))
		return
	}
	draft, err := queue.NormalizePlan(r.PathValue("skill"), input, time.Now().UTC())
	if err != nil {
		m.writeCloudAgentError(w, r, err)
		return
	}
	// A configured recipient must be the authenticated workspace owner's own
	// account email. The comparison happens server-side and the error never
	// echoes the address, so callers cannot probe account emails.
	if recipient := strings.TrimSpace(input.Spec.Recipient); recipient != "" {
		owner, err := m.store.GetUser(r.Context(), claims.OrgID, claims.Subject)
		if err != nil {
			m.writeCloudAgentError(w, r, err)
			return
		}
		if owner.Status != "active" {
			m.writeCloudAgentError(w, r, queue.ErrWorkspaceForbidden)
			return
		}
		if !strings.EqualFold(recipient, owner.Email) {
			m.writeCloudAgentError(w, r, fmt.Errorf("%w: recipient must match the workspace owner's account email",
				queue.ErrValidation))
			return
		}
	}
	plan, err := m.cloudAgentStore.UpsertPlan(
		r.Context(), claims.OrgID, workspaceID, claims.Subject, claims.Subject,
		traceIDFrom(r.Context()), draft,
	)
	if err != nil {
		m.writeCloudAgentError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"plan": plan})
}

// cloudAgentRuns serves GET (latest runs) and POST (manual run-now).
func (m *desktopHandlers) cloudAgentRuns(w http.ResponseWriter, r *http.Request) {
	claims := m.cloudAgentAccess(w, r)
	if claims == nil {
		return
	}
	workspaceID := r.PathValue("workspaceId")

	if r.Method == http.MethodGet {
		limit := parseIntDefault(r.URL.Query().Get("limit"), queue.DefaultRunListLimit)
		if limit < 1 || limit > queue.MaxRunListLimit {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
				"limit must be between 1 and 100", traceIDFrom(r.Context()))
			return
		}
		runs, err := m.cloudAgentStore.ListRuns(
			r.Context(), claims.OrgID, workspaceID, claims.Subject,
			r.URL.Query().Get("skill"), limit,
		)
		if err != nil {
			m.writeCloudAgentError(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": runs})
		return
	}

	clientKey := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if clientKey == "" || utf8.RuneCountInString(clientKey) > 128 || strings.ContainsRune(clientKey, '\x00') {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST",
			"Idempotency-Key is required and must be at most 128 characters", traceIDFrom(r.Context()))
		return
	}
	var input queue.RunInput
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST",
			"Agent 运行请求格式无效", traceIDFrom(r.Context()))
		return
	}
	run, err := m.cloudAgentStore.EnqueueManual(
		r.Context(), claims.OrgID, workspaceID, claims.Subject, claims.Subject,
		traceIDFrom(r.Context()), input.Skill, clientKey, input.ExpectedPlan,
	)
	if err != nil {
		m.writeCloudAgentError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, run)
}

func (m *desktopHandlers) cloudAgentRun(w http.ResponseWriter, r *http.Request) {
	claims := m.cloudAgentAccess(w, r)
	if claims == nil {
		return
	}
	run, err := m.cloudAgentStore.GetRun(
		r.Context(), claims.OrgID, r.PathValue("workspaceId"), claims.Subject, r.PathValue("runId"),
	)
	if err != nil {
		m.writeCloudAgentError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, run)
}

func (m *desktopHandlers) cloudAgentCancelRun(w http.ResponseWriter, r *http.Request) {
	claims := m.cloudAgentAccess(w, r)
	if claims == nil {
		return
	}
	run, err := m.cloudAgentStore.CancelRun(
		r.Context(), claims.OrgID, r.PathValue("workspaceId"), claims.Subject, claims.Subject,
		traceIDFrom(r.Context()), r.PathValue("runId"),
	)
	if err != nil {
		m.writeCloudAgentError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, run)
}
