package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

const (
	// agentSpecVersion 是 Agent Gateway 的契约版本，响应会原样回传，便于外部 Agent 做版本判定。
	agentSpecVersion       = "agent-gateway/v1"
	agentMaxIdempotencyLen = 128
	agentMaxMetadataBytes  = 4096
)

// agentUsage 是任务用量的统一结构，与计费中心的货币微单位保持一致。
type agentUsage struct {
	PromptTokens     int   `json:"promptTokens"`
	CompletionTokens int   `json:"completionTokens"`
	TotalTokens      int   `json:"totalTokens"`
	CostMicros       int64 `json:"costMicros"`
}

type agentTaskEnvelope struct {
	SpecVersion string             `json:"specVersion"`
	Task        domain.DesktopTask `json:"task"`
	Usage       agentUsage         `json:"usage"`
}

type agentTaskList struct {
	SpecVersion string              `json:"specVersion"`
	Items       []agentTaskEnvelope `json:"items"`
}

func newAgentTaskEnvelope(task domain.DesktopTask) agentTaskEnvelope {
	return agentTaskEnvelope{
		SpecVersion: agentSpecVersion,
		Task:        task,
		Usage: agentUsage{
			PromptTokens:     task.PromptTokens,
			CompletionTokens: task.CompletionTokens,
			TotalTokens:      task.PromptTokens + task.CompletionTokens,
			CostMicros:       task.CostMicros,
		},
	}
}

type agentTaskRequest struct {
	EmployeeID string          `json:"employeeId"`
	Title      string          `json:"title"`
	Input      string          `json:"input"`
	Model      string          `json:"model"`
	ExternalID string          `json:"externalId"`
	Metadata   json.RawMessage `json:"metadata"`
}

// normalizeAgentMetadata 校验元数据必须是 JSON 对象且不超过 4KB，避免把任意大对象写进任务表。
func normalizeAgentMetadata(raw json.RawMessage) (json.RawMessage, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return json.RawMessage(`{}`), nil
	}
	if len(raw) > agentMaxMetadataBytes {
		return nil, errors.New("metadata 最多 4KB")
	}
	if !json.Valid(raw) || !strings.HasPrefix(trimmed, "{") {
		return nil, errors.New("metadata 必须是 JSON 对象")
	}
	return raw, nil
}

func (m *desktopHandlers) createAgentTask(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.AgentScopeTaskWrite) {
		return
	}

	var req agentTaskRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	input := strings.TrimSpace(req.Input)
	if len([]rune(input)) > desktopMaxInputRunes {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "input 最多 4000 字", traceIDFrom(r.Context()))
		return
	}
	externalID := strings.TrimSpace(req.ExternalID)
	if len([]rune(externalID)) > agentMaxIdempotencyLen {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "externalId 最多 128 字", traceIDFrom(r.Context()))
		return
	}
	idempotencyKey := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idempotencyKey == "" {
		idempotencyKey = externalID
	}
	if len([]rune(idempotencyKey)) > agentMaxIdempotencyLen {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "Idempotency-Key 最多 128 字", traceIDFrom(r.Context()))
		return
	}
	metadata, err := normalizeAgentMetadata(req.Metadata)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}

	var selected *domain.DigitalEmployee
	if employeeID := strings.TrimSpace(req.EmployeeID); employeeID != "" {
		if _, err := uuid.Parse(employeeID); err != nil {
			writeError(w, http.StatusNotFound, "EMPLOYEE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
			return
		}
		item, err := m.store.GetEmployee(r.Context(), orgID, employeeID)
		if err != nil {
			m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
			return
		}
		selected = &item
		if input == "" {
			input = strings.TrimSpace(item.Instruction)
		}
	}
	if input == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "input 不能为空", traceIDFrom(r.Context()))
		return
	}

	model := strings.TrimSpace(req.Model)
	if model == "" && selected != nil {
		model = selected.Model
	}
	model, ok = m.resolveCopilotModel(w, r, model)
	if !ok {
		return
	}
	title := strings.TrimSpace(req.Title)
	if title == "" {
		title = desktopTaskTitle(input)
	}
	if len([]rune(title)) > desktopMaxTitleRunes {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "title 最多 80 字", traceIDFrom(r.Context()))
		return
	}

	// 幂等重放优先返回原任务：重放不产生新任务，也不消耗每日额度。
	if idempotencyKey != "" {
		existing, err := m.store.FindDesktopTaskByIdempotencyKey(
			r.Context(), orgID, claims.Subject, idempotencyKey,
		)
		if err == nil {
			w.Header().Set("Idempotent-Replay", "true")
			writeJSON(w, http.StatusOK, newAgentTaskEnvelope(existing))
			return
		}
		if !errors.Is(err, store.ErrNotFound) {
			m.writeStoreError(w, r, err, "AGENT_TASK_NOT_FOUND")
			return
		}
	}

	// 每令牌日限额只作用于个人令牌；JWT 会话调用沿用组织预算与计费约束。
	principal := patPrincipalFrom(r.Context())
	patTokenID := ""
	if principal != nil {
		patTokenID = principal.TokenID
		if principal.DailyTaskLimit > 0 {
			since := time.Now().UTC().Truncate(24 * time.Hour)
			count, err := m.store.CountDesktopTasksSince(r.Context(), orgID, claims.Subject, patTokenID, since)
			if err != nil {
				m.writeStoreError(w, r, err, "AGENT_TASK_NOT_FOUND")
				return
			}
			if count >= principal.DailyTaskLimit {
				writeError(w, http.StatusTooManyRequests, "DAILY_TASK_LIMIT_EXCEEDED",
					"当前令牌今日任务已达上限", traceIDFrom(r.Context()))
				return
			}
		}
	}

	task, replayed, err := m.store.CreateDesktopTask(
		r.Context(), orgID, claims.Subject,
		domain.DesktopTaskInput{
			EmployeeID:     strings.TrimSpace(req.EmployeeID),
			Title:          title,
			Input:          input,
			Model:          model,
			Source:         "agent-gateway",
			ExternalID:     externalID,
			IdempotencyKey: idempotencyKey,
			Metadata:       metadata,
			PATTokenID:     patTokenID,
		},
		traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
		return
	}
	if replayed {
		w.Header().Set("Idempotent-Replay", "true")
		writeJSON(w, http.StatusOK, newAgentTaskEnvelope(task))
		return
	}

	token, _, err := m.auth.Issue(domain.LoginUser{
		ID: claims.Subject, OrgID: orgID, Roles: claims.Roles,
	})
	if err != nil {
		m.logger.Error("issue agent task token", "err", err, "task_id", task.ID)
		writeError(w, http.StatusInternalServerError, "INTERNAL", "internal error", traceIDFrom(r.Context()))
		return
	}
	go m.executeDesktopTask(task, selected, token)
	writeJSON(w, http.StatusAccepted, newAgentTaskEnvelope(task))
}

func (m *desktopHandlers) listAgentTasks(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.AgentScopeTaskRead) {
		return
	}
	limit := parseIntDefault(r.URL.Query().Get("limit"), 30)
	if limit < 1 || limit > 100 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "limit must be between 1 and 100", traceIDFrom(r.Context()))
		return
	}
	status := strings.TrimSpace(r.URL.Query().Get("status"))
	switch status {
	case "", domain.DesktopTaskQueued, domain.DesktopTaskRunning,
		domain.DesktopTaskSucceeded, domain.DesktopTaskFailed, domain.DesktopTaskCancelled:
	default:
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid status", traceIDFrom(r.Context()))
		return
	}
	items, err := m.store.ListDesktopTasks(r.Context(), orgID, claims.Subject, status, limit)
	if err != nil {
		m.writeStoreError(w, r, err, "AGENT_TASK_NOT_FOUND")
		return
	}
	envelopes := make([]agentTaskEnvelope, 0, len(items))
	for _, item := range items {
		envelopes = append(envelopes, newAgentTaskEnvelope(item))
	}
	writeJSON(w, http.StatusOK, agentTaskList{SpecVersion: agentSpecVersion, Items: envelopes})
}

func (m *desktopHandlers) getAgentTask(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.AgentScopeTaskRead) {
		return
	}
	taskID := r.PathValue("taskId")
	if _, err := uuid.Parse(taskID); err != nil {
		writeError(w, http.StatusNotFound, "AGENT_TASK_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	task, err := m.store.GetDesktopTask(r.Context(), orgID, claims.Subject, taskID)
	if err != nil {
		m.writeStoreError(w, r, err, "AGENT_TASK_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, newAgentTaskEnvelope(task))
}

func (m *desktopHandlers) cancelAgentTask(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.AgentScopeTaskWrite) {
		return
	}
	taskID := r.PathValue("taskId")
	if _, err := uuid.Parse(taskID); err != nil {
		writeError(w, http.StatusNotFound, "AGENT_TASK_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	task, err := m.store.CancelDesktopTask(
		r.Context(), orgID, claims.Subject, taskID, traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "AGENT_TASK_NOT_FOUND")
		return
	}
	if cancel, ok := m.desktopCancels.Load(taskID); ok {
		if cancelFunc, ok := cancel.(context.CancelFunc); ok {
			cancelFunc()
		}
	}
	writeJSON(w, http.StatusOK, newAgentTaskEnvelope(task))
}

func (m *desktopHandlers) streamAgentTask(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.AgentScopeEventsRead) {
		return
	}
	taskID := r.PathValue("taskId")
	if _, err := uuid.Parse(taskID); err != nil {
		writeError(w, http.StatusNotFound, "AGENT_TASK_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	m.streamTaskState(w, r, orgID, claims.Subject, taskID, "AGENT_TASK_NOT_FOUND")
}
