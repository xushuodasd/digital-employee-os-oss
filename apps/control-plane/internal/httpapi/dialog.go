package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
	"github.com/google/uuid"
)

// WithCloudAgentDialog enables the conversational 七曜巡星 API. The legacy
// plan/run store is independent: dialog-only deployments register this option
// without WithCloudAgent, and a missing dialog store answers 503 instead of
// executing through a fallback.
func WithCloudAgentDialog(st *dialogstore.Store) Option {
	return func(h *Handlers) {
		h.cloudAgentDialog = st
	}
}

// cloudAgentDialogAccess authenticates the org, requires the conversational
// feature to be configured, and never exposes workspace existence outside the
// caller's own personal workspace. Only the dialog store participates in this
// gate so plan/run APIs can stay disabled in a same-stack dialog deployment.
func (m *desktopHandlers) cloudAgentDialogAccess(w http.ResponseWriter, r *http.Request) *auth.Claims {
	claims, ok := m.requireOrg(w, r, r.PathValue("orgId"))
	if !ok {
		return nil
	}
	if m.cloudAgentDialog == nil {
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

func (m *desktopHandlers) writeAgentDialogError(w http.ResponseWriter, r *http.Request, err error) {
	traceID := traceIDFrom(r.Context())
	switch {
	case errors.Is(err, dialogstore.ErrValidation):
		writeError(w, http.StatusUnprocessableEntity, "INVALID_AGENT_DIALOG_INPUT",
			dialogstore.ValidationMessage(err), traceID)
	case errors.Is(err, dialogstore.ErrWorkspaceForbidden):
		// Personal-workspace ownership and team workspaces collapse to 404 so
		// callers cannot probe other users' workspace ids.
		writeError(w, http.StatusNotFound, "WORKSPACE_NOT_FOUND", "not found", traceID)
	case errors.Is(err, dialogstore.ErrConversationNotFound), errors.Is(err, dialogstore.ErrPersonalAppNotFound):
		writeError(w, http.StatusNotFound, "AGENT_CONVERSATION_NOT_FOUND", "not found", traceID)
	case errors.Is(err, dialogstore.ErrPersonalAppBuildUnavailable):
		writeError(w, http.StatusServiceUnavailable, "PERSONAL_APP_BUILD_UNAVAILABLE",
			"个人应用构建服务尚未启用", traceID)
	case errors.Is(err, dialogstore.ErrConversationArchived):
		writeError(w, http.StatusConflict, "AGENT_CONVERSATION_ARCHIVED",
			"该会话已归档，请先恢复后再发送", traceID)
	case errors.Is(err, dialogstore.ErrTurnActive):
		writeError(w, http.StatusConflict, "AGENT_TURN_ACTIVE",
			"该会话仍有进行中的回合，请等待完成后再发送", traceID)
	case errors.Is(err, dialogstore.ErrIdempotencyConflict):
		writeError(w, http.StatusConflict, "IDEMPOTENCY_CONFLICT",
			"Idempotency-Key 已用于不同的消息", traceID)
	case errors.Is(err, dialogstore.ErrQueueFull):
		writeError(w, http.StatusTooManyRequests, "AGENT_QUEUE_FULL",
			"工作区待处理回合已达上限，请稍后再试", traceID)
	default:
		m.logger.Error("agent dialog request failed", "err", err, "trace_id", traceID)
		writeError(w, http.StatusInternalServerError, "INTERNAL", "internal error", traceID)
	}
}

func agentDialogIdempotencyKey(w http.ResponseWriter, r *http.Request) (string, bool) {
	key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if key == "" || utf8.RuneCountInString(key) > 128 || strings.ContainsRune(key, '\x00') {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST",
			"Idempotency-Key is required and must be at most 128 characters", traceIDFrom(r.Context()))
		return "", false
	}
	return key, true
}

type agentDialogMessageInput struct {
	Message   string                     `json:"message"`
	Directory string                     `json:"directory"`
	Images    []dialogstore.ProgramImage `json:"images"`
}

// agentConversations serves GET (recent list) and POST (start a conversation).
func (m *desktopHandlers) agentConversations(w http.ResponseWriter, r *http.Request) {
	claims := m.cloudAgentDialogAccess(w, r)
	if claims == nil {
		return
	}
	workspaceID := r.PathValue("workspaceId")

	if r.Method == http.MethodGet {
		// Unknown status values are rejected here so the store never turns them
		// into a 422; only the two list projections are valid.
		status := dialogstore.ConversationStatus(r.URL.Query().Get("status"))
		switch status {
		case "", dialogstore.ConversationStatusActive, dialogstore.ConversationStatusArchived:
		default:
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
				"status must be active or archived", traceIDFrom(r.Context()))
			return
		}
		limit := parseIntDefault(r.URL.Query().Get("limit"), dialogstore.DefaultConversationListLimit)
		if limit < 1 || limit > dialogstore.MaxConversationListLimit {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
				"limit must be between 1 and 100", traceIDFrom(r.Context()))
			return
		}
		items, err := m.cloudAgentDialog.ListConversations(
			r.Context(), claims.OrgID, workspaceID, claims.Subject, limit, status,
		)
		if err != nil {
			m.writeAgentDialogError(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items})
		return
	}

	// A turn spends paid official-model credits: gate it exactly like the
	// official model API. The GET branch above stays readable to the owner.
	if !m.requirePaidModelAdmission(w, r, claims.OrgID, claims.Subject) {
		return
	}
	key, ok := agentDialogIdempotencyKey(w, r)
	if !ok {
		return
	}
	var input agentDialogMessageInput
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST",
			"Agent 消息格式无效", traceIDFrom(r.Context()))
		return
	}
	turn, err := m.cloudAgentDialog.CreateConversationWithImages(
		r.Context(), claims.OrgID, workspaceID, claims.Subject, claims.Subject,
		traceIDFrom(r.Context()), key, input.Message, input.Directory, input.Images,
	)
	if err != nil {
		m.writeAgentDialogError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, turn)
}

// agentConversation serves GET of one conversation transcript.
func (m *desktopHandlers) agentConversation(w http.ResponseWriter, r *http.Request) {
	claims := m.cloudAgentDialogAccess(w, r)
	if claims == nil {
		return
	}
	conversation, err := m.cloudAgentDialog.GetConversation(
		r.Context(), claims.OrgID, r.PathValue("workspaceId"), claims.Subject,
		r.PathValue("conversationId"),
	)
	if err != nil {
		m.writeAgentDialogError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, conversation)
}

// agentConversationMessages appends the next user turn to a conversation.
func (m *desktopHandlers) agentConversationMessages(w http.ResponseWriter, r *http.Request, buildEnabled bool) {
	claims := m.cloudAgentDialogAccess(w, r)
	if claims == nil {
		return
	}
	if !m.requirePaidModelAdmission(w, r, claims.OrgID, claims.Subject) {
		return
	}
	key, ok := agentDialogIdempotencyKey(w, r)
	if !ok {
		return
	}
	var input agentDialogMessageInput
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST",
			"Agent 消息格式无效", traceIDFrom(r.Context()))
		return
	}
	turn, err := m.cloudAgentDialog.AppendConversationMessage(
		r.Context(), claims.OrgID, r.PathValue("workspaceId"), claims.Subject, claims.Subject,
		traceIDFrom(r.Context()), r.PathValue("conversationId"), key, input.Message, buildEnabled, input.Images,
	)
	if err != nil {
		m.writeAgentDialogError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, turn)
}

type agentConversationPatchInput struct {
	Archived  *bool   `json:"archived"`
	Directory *string `json:"directory"`
}

// agentConversationPatch archives, restores, or rebinds the directory of one
// owned conversation. At least one field is required.
func (m *desktopHandlers) agentConversationPatch(w http.ResponseWriter, r *http.Request) {
	claims := m.cloudAgentDialogAccess(w, r)
	if claims == nil {
		return
	}
	var input agentConversationPatchInput
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST",
			"Agent 会话更新格式无效", traceIDFrom(r.Context()))
		return
	}
	if input.Archived == nil && input.Directory == nil {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST",
			"archived or directory is required", traceIDFrom(r.Context()))
		return
	}
	if err := m.cloudAgentDialog.PatchConversation(
		r.Context(), claims.OrgID, r.PathValue("workspaceId"), claims.Subject, claims.Subject,
		traceIDFrom(r.Context()), r.PathValue("conversationId"),
		dialogstore.ConversationPatch{Archived: input.Archived, Directory: input.Directory},
	); err != nil {
		m.writeAgentDialogError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// agentConversationDelete permanently removes one owned conversation. A live
// turn maps to 409 through the shared dialog error writer.
func (m *desktopHandlers) agentConversationDelete(w http.ResponseWriter, r *http.Request) {
	claims := m.cloudAgentDialogAccess(w, r)
	if claims == nil {
		return
	}
	if err := m.cloudAgentDialog.DeleteConversation(
		r.Context(), claims.OrgID, r.PathValue("workspaceId"), claims.Subject, claims.Subject,
		traceIDFrom(r.Context()), r.PathValue("conversationId"),
	); err != nil {
		m.writeAgentDialogError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
