package httpapi

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/employee"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

const (
	patPrefix               = "deos_pat_"
	desktopMaxTokenName     = 60
	desktopMaxTitleRunes    = 80
	desktopMaxInputRunes    = 4000
	desktopTaskTimeout      = 3 * time.Minute
	desktopDefaultTokenDays = 90
	desktopMaxTokenDays     = 365
	desktopEventPollEvery   = time.Second
	desktopHeartbeatEvery   = 15 * time.Second
)

// generatePersonalToken 生成 deos_pat_ 前缀的随机令牌，并返回原文、哈希与可展示前缀。
// 原文只在创建响应中出现一次，数据库仅保存 SHA-256 哈希。
func generatePersonalToken() (raw, hash, prefix string, err error) {
	buffer := make([]byte, 32)
	if _, err = rand.Read(buffer); err != nil {
		return "", "", "", fmt.Errorf("generate token: %w", err)
	}
	raw = patPrefix + base64.RawURLEncoding.EncodeToString(buffer)
	hash = PATTokenHash(raw)
	prefix = raw[:len(patPrefix)+6]
	return raw, hash, prefix, nil
}

func normalizeDesktopScopes(raw []string) ([]string, error) {
	if len(raw) == 0 {
		return []string{
			domain.DesktopScopeTaskRead,
			domain.DesktopScopeTaskWrite,
			domain.DesktopScopeEventsRead,
		}, nil
	}
	allowed := make(map[string]bool, len(domain.DesktopSupportedScopes))
	for _, scope := range domain.DesktopSupportedScopes {
		allowed[scope] = true
	}
	seen := make(map[string]bool, len(raw))
	result := make([]string, 0, len(raw))
	for _, scope := range raw {
		scope = strings.TrimSpace(scope)
		if scope == "" || seen[scope] {
			continue
		}
		if !allowed[scope] {
			return nil, fmt.Errorf("不支持的作用域 %s", scope)
		}
		seen[scope] = true
		result = append(result, scope)
	}
	if len(result) == 0 {
		return nil, errors.New("至少需要一个作用域")
	}
	return result, nil
}

type desktopTokenRequest struct {
	Name           string   `json:"name"`
	Scopes         []string `json:"scopes"`
	ExpiresInDays  int      `json:"expiresInDays"`
	DailyTaskLimit int      `json:"dailyTaskLimit"`
}

func (m *desktopHandlers) listDesktopTokens(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.DesktopScopeTokenManage) {
		return
	}
	items, err := m.store.ListPersonalAccessTokens(r.Context(), orgID, claims.Subject)
	if err != nil {
		m.writeStoreError(w, r, err, "TOKEN_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (m *desktopHandlers) createDesktopToken(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.DesktopScopeTokenManage) {
		return
	}

	var req desktopTokenRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" || len([]rune(name)) > desktopMaxTokenName {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "令牌名称需为 1-60 字", traceIDFrom(r.Context()))
		return
	}
	scopes, err := normalizeDesktopScopes(req.Scopes)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}
	days := req.ExpiresInDays
	if days == 0 {
		days = desktopDefaultTokenDays
	}
	if days < 1 || days > desktopMaxTokenDays {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "有效期需在 1-365 天之间", traceIDFrom(r.Context()))
		return
	}
	expiresAt := time.Now().UTC().Add(time.Duration(days) * 24 * time.Hour)
	if req.DailyTaskLimit < 0 || req.DailyTaskLimit > 10000 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "每日任务上限需在 0-10000 之间", traceIDFrom(r.Context()))
		return
	}

	raw, hash, prefix, err := generatePersonalToken()
	if err != nil {
		m.logger.Error("generate personal token", "err", err, "trace_id", traceIDFrom(r.Context()))
		writeError(w, http.StatusInternalServerError, "INTERNAL", "internal error", traceIDFrom(r.Context()))
		return
	}
	token, err := m.store.CreatePersonalAccessToken(
		r.Context(), orgID, claims.Subject, claims.Subject, traceIDFrom(r.Context()),
		domain.PATInput{
			Name:           name,
			Scopes:         scopes,
			DailyTaskLimit: req.DailyTaskLimit,
			ExpiresAt:      &expiresAt,
			TokenHash:      hash,
			TokenPrefix:    prefix,
		},
	)
	if err != nil {
		m.writeStoreError(w, r, err, "TOKEN_NOT_FOUND")
		return
	}
	token.Token = raw
	writeJSON(w, http.StatusCreated, token)
}

func (m *desktopHandlers) revokeDesktopToken(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.DesktopScopeTokenManage) {
		return
	}
	tokenID := r.PathValue("tokenId")
	if _, err := uuid.Parse(tokenID); err != nil {
		writeError(w, http.StatusNotFound, "TOKEN_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	if err := m.store.RevokePersonalAccessToken(
		r.Context(), orgID, claims.Subject, tokenID, claims.Subject, traceIDFrom(r.Context()),
	); err != nil {
		m.writeStoreError(w, r, err, "TOKEN_NOT_FOUND")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type desktopEmployeeOption struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	RoleTitle string   `json:"roleTitle"`
	Model     string   `json:"model"`
	Enabled   bool     `json:"enabled"`
	Tools     []string `json:"tools"`
}

// listDesktopEmployees 为桌面端提供精简的员工选择列表，不下发系统提示词等配置。
func (m *desktopHandlers) listDesktopEmployees(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.DesktopScopeTaskRead) {
		return
	}
	employees, err := m.store.ListEmployees(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
		return
	}
	items := make([]desktopEmployeeOption, 0, len(employees))
	for _, item := range employees {
		items = append(items, desktopEmployeeOption{
			ID: item.ID, Name: item.Name, RoleTitle: item.RoleTitle,
			Model: item.Model, Enabled: item.Enabled, Tools: item.Tools,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

type desktopTaskRequest struct {
	EmployeeID string `json:"employeeId"`
	Title      string `json:"title"`
	Input      string `json:"input"`
	Model      string `json:"model"`
}

// desktopTaskTitle 用首行内容生成默认标题，避免桌面端每次都要填标题。
func desktopTaskTitle(input string) string {
	line := strings.TrimSpace(strings.SplitN(input, "\n", 2)[0])
	runes := []rune(line)
	if len(runes) > 24 {
		return string(runes[:24]) + "…"
	}
	return line
}

func (m *desktopHandlers) createDesktopTask(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.DesktopScopeTaskWrite) {
		return
	}
	if !m.checkPilotAdmission(w, r, orgID, claims.Subject) {
		return
	}

	isQiyaoTask := strings.HasSuffix(r.Pattern, "/qiyao/tasks")
	if isQiyaoTask {
		w.Header().Set("Deprecation", "true")
		w.Header().Set("Link", fmt.Sprintf("<%s>; rel=\"successor-version\"", "/v1/orgs/"+orgID+"/desktop/tasks"))
	}

	var req desktopTaskRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if isQiyaoTask && strings.TrimSpace(req.EmployeeID) != "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "七曜云任务当前只支持文本处理", traceIDFrom(r.Context()))
		return
	}
	input := strings.TrimSpace(req.Input)
	if len([]rune(input)) > desktopMaxInputRunes {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "input 最多 4000 字", traceIDFrom(r.Context()))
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

	requestedModel := strings.TrimSpace(req.Model)
	employeeID := strings.TrimSpace(req.EmployeeID)
	title := strings.TrimSpace(req.Title)
	if title == "" {
		title = desktopTaskTitle(input)
	}
	if len([]rune(title)) > desktopMaxTitleRunes {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "title 最多 80 字", traceIDFrom(r.Context()))
		return
	}

	var source, key string
	var metadata json.RawMessage
	if isQiyaoTask {
		source = qiyaoTaskSource
		id, err := uuid.Parse(r.Header.Get("Idempotency-Key"))
		if err != nil {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "Idempotency-Key must be a UUID", traceIDFrom(r.Context()))
			return
		}
		key = source + ":" + id.String()
		existing, err := m.store.FindDesktopTaskByIdempotencyKey(r.Context(), orgID, claims.Subject, key)
		if err == nil {
			writeQiyaoTaskReplay(w, r, existing, requestedModel, input, title, employeeID)
			return
		}
		if !errors.Is(err, store.ErrNotFound) {
			m.writeStoreError(w, r, err, "DESKTOP_TASK_NOT_FOUND")
			return
		}
		if !m.allowRate(orgID, claims.Subject, "qiyao.task", rateQiyaoTask) {
			w.Header().Set("Retry-After", "60")
			writeError(w, http.StatusTooManyRequests, "RATE_LIMITED", "too many task submissions", traceIDFrom(r.Context()))
			return
		}
		metadata, _ = json.Marshal(qiyaoTaskMetadata{RequestedModel: &requestedModel})
	}
	model := requestedModel
	switch {
	case isQiyaoTask && model == "":
		model = m.qiyaoDefaultModel(r, orgID, claims.Subject)
	default:
		if model == "" && selected != nil {
			model = selected.Model
		}
		model, ok = m.resolveCopilotModel(w, r, model)
		if !ok {
			return
		}
	}
	task, replayed, err := m.store.CreateDesktopTask(
		r.Context(), orgID, claims.Subject,
		domain.DesktopTaskInput{
			EmployeeID:     employeeID,
			Title:          title,
			Input:          input,
			Model:          model,
			Source:         source,
			IdempotencyKey: key,
			Metadata:       metadata,
		},
		traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "EMPLOYEE_NOT_FOUND")
		return
	}
	if replayed {
		writeQiyaoTaskReplay(w, r, task, requestedModel, input, title, employeeID)
		return
	}

	// 桌面任务同样以调用者身份签发短期 JWT，保证网关计费与审计归属一致。
	issueToken := m.auth.Issue
	if isQiyaoTask {
		issueToken = m.auth.IssueGatewayTask
	}
	token, _, err := issueToken(domain.LoginUser{
		ID: claims.Subject, OrgID: orgID, Roles: claims.Roles,
	})
	if err != nil {
		m.logger.Error("issue desktop task token", "err", err, "task_id", task.ID)
		writeError(w, http.StatusInternalServerError, "INTERNAL", "internal error", traceIDFrom(r.Context()))
		return
	}

	go m.executeDesktopTask(task, selected, token)
	writeJSON(w, http.StatusAccepted, task)
}

type qiyaoTaskMetadata struct {
	RequestedModel *string `json:"requestedModel"`
}

func writeQiyaoTaskReplay(w http.ResponseWriter, r *http.Request, task domain.DesktopTask, requestedModel, input, title, employeeID string) {
	// Older tasks only recorded the resolved model.
	modelConflicts := requestedModel != "" && task.Model != requestedModel
	var metadata qiyaoTaskMetadata
	if json.Unmarshal(task.Metadata, &metadata) == nil && metadata.RequestedModel != nil {
		modelConflicts = requestedModel != *metadata.RequestedModel
	}
	if task.Source != qiyaoTaskSource || task.Input != input || modelConflicts || task.EmployeeID != employeeID || task.Title != title {
		writeError(w, http.StatusConflict, "IDEMPOTENCY_CONFLICT", "idempotency key is already used by a different task", traceIDFrom(r.Context()))
		return
	}
	w.Header().Set("Idempotent-Replay", "true")
	writeJSON(w, http.StatusOK, task)
}

func (m *desktopHandlers) executeDesktopTask(
	task domain.DesktopTask,
	selected *domain.DigitalEmployee,
	token string,
) {
	ctx, cancel := context.WithTimeout(context.Background(), desktopTaskTimeout)
	m.desktopCancels.Store(task.ID, cancel)
	defer func() {
		cancel()
		m.desktopCancels.Delete(task.ID)
	}()

	started, err := m.store.StartDesktopTask(ctx, task.OrgID, task.ID)
	if err != nil {
		m.logger.Warn("desktop task start failed", "task_id", task.ID, "err", err)
		return
	}

	input := employee.ExecutionInput{
		OrgID:   task.OrgID,
		UserID:  task.UserID,
		Model:   task.Model,
		Input:   task.Input,
		TraceID: started.TraceID,
	}
	if selected != nil {
		input.SystemPrompt = selected.SystemPrompt
		input.Instruction = selected.Instruction
		input.Tools = selected.Tools
	} else {
		input.SystemPrompt = "你是 DEOS 桌面协作助手。请用中文输出可直接使用的结果，不要编造数据。"
		input.Tools = []string{"bids.search", "approvals.list"}
	}

	var result domain.EmployeeRunResult
	if task.Source == qiyaoTaskSource {
		input.Tools = nil
		if m.qiyaoWorker == nil {
			result = employee.NewExecutor(m.aiGatewayURL, nil).Run(ctx, token, input)
		} else {
			result = m.qiyaoWorker.Run(ctx, token, input)
		}
	} else {
		result = employee.NewExecutor(m.aiGatewayURL, employeeToolbox{handlers: m.Handlers}).Run(ctx, token, input)
	}

	finishCtx, cancelFinish := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancelFinish()
	outcome := domain.DesktopTaskResult{
		Status:           result.Status,
		Output:           result.Output,
		ErrorMessage:     result.ErrorMessage,
		ErrorCode:        result.ErrorCode,
		PromptTokens:     result.PromptTokens,
		CompletionTokens: result.CompletionTokens,
		CostMicros:       result.CostMicros,
		Steps:            result.Steps,
		TraceID:          result.TraceID,
	}
	updated, err := m.store.FinishDesktopTask(finishCtx, task.OrgID, task.ID, outcome)
	if err != nil && !errors.Is(err, store.ErrConflict) && outcome.Status == domain.DesktopTaskAwaitingConfirmation {
		m.logger.Warn("desktop task confirmation finish failed", "task_id", task.ID, "err", err)
		outcome.Status = domain.DesktopTaskFailed
		outcome.ErrorMessage = "无法保存操作确认，任务未完成"
		outcome.Output = ""
		for index := range outcome.Steps {
			if outcome.Steps[index].RequiresConfirmation {
				outcome.Steps[index].Status = domain.RunFailed
			}
		}
		failCtx, cancelFail := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		updated, err = m.store.FinishDesktopTask(failCtx, task.OrgID, task.ID, outcome)
		cancelFail()
	}
	if errors.Is(err, store.ErrConflict) {
		// 任务已被取消，保留终态，不再覆盖。
		return
	}
	if err != nil {
		m.logger.Warn("desktop task finish failed", "task_id", task.ID, "err", err)
		return
	}
	m.writeDesktopTaskArtifact(updated)
	m.deliverDesktopWebhooks(updated)
}

func (m *desktopHandlers) writeDesktopTaskArtifact(task domain.DesktopTask) {
	if m.taskArtifacts == nil || task.Status != domain.DesktopTaskSucceeded || strings.TrimSpace(task.Output) == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := m.taskArtifacts.WriteTaskOutput(ctx, task); err != nil {
		m.logger.Warn("write task artifact failed", "task_id", task.ID, "err", err)
	}
}

func (m *desktopHandlers) listDesktopTasks(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.DesktopScopeTaskRead) {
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
		m.writeStoreError(w, r, err, "DESKTOP_TASK_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (m *desktopHandlers) getDesktopTask(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.DesktopScopeTaskRead) {
		return
	}
	taskID := r.PathValue("taskId")
	if _, err := uuid.Parse(taskID); err != nil {
		writeError(w, http.StatusNotFound, "DESKTOP_TASK_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	task, err := m.store.GetDesktopTask(r.Context(), orgID, claims.Subject, taskID)
	if err != nil {
		m.writeStoreError(w, r, err, "DESKTOP_TASK_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, task)
}

func (m *desktopHandlers) cancelDesktopTask(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.DesktopScopeTaskWrite) {
		return
	}
	taskID := r.PathValue("taskId")
	if _, err := uuid.Parse(taskID); err != nil {
		writeError(w, http.StatusNotFound, "DESKTOP_TASK_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	task, err := m.store.CancelDesktopTask(
		r.Context(), orgID, claims.Subject, taskID, traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "DESKTOP_TASK_NOT_FOUND")
		return
	}
	if cancel, ok := m.desktopCancels.Load(taskID); ok {
		if cancelFunc, ok := cancel.(context.CancelFunc); ok {
			cancelFunc()
		}
	}
	writeJSON(w, http.StatusOK, task)
}

// streamDesktopTask 通过 SSE 推送任务状态变化：先发送当前快照，终态时发送 end 事件。
// 采用轮询数据库而非内存事件总线，多实例部署与进程重启后仍能拿到最终状态。
func (m *desktopHandlers) streamDesktopTask(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	if !m.requireTokenScope(w, r, domain.DesktopScopeEventsRead) {
		return
	}
	taskID := r.PathValue("taskId")
	if _, err := uuid.Parse(taskID); err != nil {
		writeError(w, http.StatusNotFound, "DESKTOP_TASK_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	m.streamTaskState(w, r, orgID, claims.Subject, taskID, "DESKTOP_TASK_NOT_FOUND")
}

// streamTaskState 是桌面协作与 Agent Gateway 共用的任务事件流实现，鉴权与错误码由调用方决定。
func (m *desktopHandlers) streamTaskState(
	w http.ResponseWriter,
	r *http.Request,
	orgID, userID, taskID, notFoundCode string,
) {
	task, err := m.store.GetDesktopTask(r.Context(), orgID, userID, taskID)
	if err != nil {
		m.writeStoreError(w, r, err, notFoundCode)
		return
	}
	if _, ok := w.(http.Flusher); !ok {
		writeError(w, http.StatusInternalServerError, "STREAM_UNSUPPORTED", "streaming unsupported", traceIDFrom(r.Context()))
		return
	}
	flush := streamFlush(w)

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	send := func(event string, payload any) bool {
		body, err := json.Marshal(payload)
		if err != nil {
			return false
		}
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, body); err != nil {
			return false
		}
		_ = flush()
		return true
	}

	lastUpdated := task.UpdatedAt
	if !send("task", task) {
		return
	}
	if domain.IsTerminalDesktopTask(task.Status) {
		send("end", task)
		return
	}

	poll := time.NewTicker(desktopEventPollEvery)
	heartbeat := time.NewTicker(desktopHeartbeatEvery)
	defer poll.Stop()
	defer heartbeat.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-heartbeat.C:
			if _, err := fmt.Fprint(w, ": ping\n\n"); err != nil {
				return
			}
			_ = flush()
		case <-poll.C:
			current, err := m.store.GetDesktopTask(r.Context(), orgID, userID, taskID)
			if err != nil {
				send("error", map[string]string{
					"code": notFoundCode, "message": "任务不存在或已删除",
				})
				return
			}
			if current.UpdatedAt.After(lastUpdated) {
				lastUpdated = current.UpdatedAt
				if !send("task", current) {
					return
				}
			}
			if domain.IsTerminalDesktopTask(current.Status) {
				send("end", current)
				return
			}
		}
	}
}

type desktopWebhookRequest struct {
	URL    string   `json:"url"`
	Events []string `json:"events"`
}

func (m *desktopHandlers) listDesktopWebhooks(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionDesktopWebhook)) {
		return
	}
	if !m.requireTokenScope(w, r, domain.DesktopScopeWebhookManage) {
		return
	}
	items, err := m.store.ListDesktopWebhooks(r.Context(), orgID, claims.Subject)
	if err != nil {
		m.writeStoreError(w, r, err, "WEBHOOK_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (m *desktopHandlers) createDesktopWebhook(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionDesktopWebhook)) {
		return
	}
	if !m.requireTokenScope(w, r, domain.DesktopScopeWebhookManage) {
		return
	}

	var req desktopWebhookRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	url := strings.TrimSpace(req.URL)
	if err := validateWebhookURL(url, m.webhookAllowPrivate); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}
	events, err := normalizeWebhookEvents(req.Events)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}
	secret, err := generateWebhookSecret()
	if err != nil {
		m.logger.Error("generate webhook secret", "err", err)
		writeError(w, http.StatusInternalServerError, "INTERNAL", "internal error", traceIDFrom(r.Context()))
		return
	}
	webhook, err := m.store.CreateDesktopWebhook(
		r.Context(), orgID, claims.Subject,
		domain.DesktopWebhookInput{URL: url, Events: events},
		secret, traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "WEBHOOK_NOT_FOUND")
		return
	}
	webhook.Secret = secret
	writeJSON(w, http.StatusCreated, webhook)
}

func (m *desktopHandlers) deleteDesktopWebhook(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionDesktopWebhook)) {
		return
	}
	if !m.requireTokenScope(w, r, domain.DesktopScopeWebhookManage) {
		return
	}
	webhookID := r.PathValue("webhookId")
	if _, err := uuid.Parse(webhookID); err != nil {
		writeError(w, http.StatusNotFound, "WEBHOOK_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	if err := m.store.DeleteDesktopWebhook(
		r.Context(), orgID, claims.Subject, webhookID, traceIDFrom(r.Context()),
	); err != nil {
		m.writeStoreError(w, r, err, "WEBHOOK_NOT_FOUND")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func normalizeWebhookEvents(raw []string) ([]string, error) {
	if len(raw) == 0 {
		return []string{domain.DesktopEventTaskFinished}, nil
	}
	allowed := make(map[string]bool, len(domain.DesktopSupportedEvents))
	for _, event := range domain.DesktopSupportedEvents {
		allowed[event] = true
	}
	seen := make(map[string]bool, len(raw))
	result := make([]string, 0, len(raw))
	for _, event := range raw {
		event = strings.TrimSpace(event)
		if event == "" || seen[event] {
			continue
		}
		if !allowed[event] {
			return nil, fmt.Errorf("不支持的事件 %s", event)
		}
		seen[event] = true
		result = append(result, event)
	}
	if len(result) == 0 {
		return nil, errors.New("至少需要订阅一个事件")
	}
	return result, nil
}
