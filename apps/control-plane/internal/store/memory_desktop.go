package store

import (
	"context"
	"encoding/json"
	"sort"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

func clonePersonalAccessToken(token domain.PersonalAccessToken) domain.PersonalAccessToken {
	cloned := token
	cloned.Scopes = append([]string(nil), token.Scopes...)
	if token.ExpiresAt != nil {
		value := *token.ExpiresAt
		cloned.ExpiresAt = &value
	}
	if token.LastUsedAt != nil {
		value := *token.LastUsedAt
		cloned.LastUsedAt = &value
	}
	if token.RevokedAt != nil {
		value := *token.RevokedAt
		cloned.RevokedAt = &value
	}
	return cloned
}

func cloneDesktopTask(task domain.DesktopTask) domain.DesktopTask {
	cloned := task
	if task.Steps != nil {
		cloned.Steps = append([]domain.EmployeeRunStep(nil), task.Steps...)
	}
	if task.Metadata != nil {
		cloned.Metadata = append(json.RawMessage(nil), task.Metadata...)
	}
	if task.StartedAt != nil {
		value := *task.StartedAt
		cloned.StartedAt = &value
	}
	if task.FinishedAt != nil {
		value := *task.FinishedAt
		cloned.FinishedAt = &value
	}
	return cloned
}

func cloneDesktopWebhook(webhook domain.DesktopWebhook) domain.DesktopWebhook {
	cloned := webhook
	cloned.Events = append([]string(nil), webhook.Events...)
	if webhook.LastDeliveryAt != nil {
		value := *webhook.LastDeliveryAt
		cloned.LastDeliveryAt = &value
	}
	return cloned
}

func (m *Memory) CreatePersonalAccessToken(
	_ context.Context,
	orgID, userID, actorID, traceID string,
	input domain.PATInput,
) (domain.PersonalAccessToken, error) {
	name := strings.TrimSpace(input.Name)
	if name == "" || input.TokenHash == "" || input.TokenPrefix == "" {
		return domain.PersonalAccessToken{}, ErrValidation
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	if _, exists := m.patHashIndex[input.TokenHash]; exists {
		return domain.PersonalAccessToken{}, ErrConflict
	}
	now := time.Now().UTC()
	token := domain.PersonalAccessToken{
		ID:             uuid.NewString(),
		OrgID:          orgID,
		UserID:         userID,
		Name:           name,
		TokenPrefix:    input.TokenPrefix,
		Scopes:         append([]string(nil), input.Scopes...),
		DailyTaskLimit: input.DailyTaskLimit,
		ExpiresAt:      input.ExpiresAt,
		CreatedAt:      now,
	}
	m.personalTokens[token.ID] = token
	m.patHashIndex[input.TokenHash] = token.ID
	m.addAuditLocked(orgID, actorID, "pat.create", "personal_access_token", token.ID, "", traceID)
	return clonePersonalAccessToken(token), nil
}

func (m *Memory) ListPersonalAccessTokens(
	_ context.Context,
	orgID, userID string,
) ([]domain.PersonalAccessToken, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	items := make([]domain.PersonalAccessToken, 0)
	for _, token := range m.personalTokens {
		if token.OrgID != orgID || token.UserID != userID {
			continue
		}
		items = append(items, clonePersonalAccessToken(token))
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].CreatedAt.After(items[j].CreatedAt)
	})
	return items, nil
}

func (m *Memory) RevokePersonalAccessToken(
	_ context.Context,
	orgID, userID, tokenID, actorID, traceID string,
) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	token, ok := m.personalTokens[tokenID]
	if !ok || token.OrgID != orgID || token.UserID != userID {
		return ErrNotFound
	}
	if token.RevokedAt == nil {
		now := time.Now().UTC()
		token.RevokedAt = &now
		m.personalTokens[tokenID] = token
		m.addAuditLocked(orgID, actorID, "pat.revoke", "personal_access_token", tokenID, "", traceID)
	}
	return nil
}

func (m *Memory) ResolvePersonalAccessToken(
	_ context.Context,
	tokenHash string,
) (domain.PATPrincipal, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	tokenID, ok := m.patHashIndex[tokenHash]
	if !ok {
		return domain.PATPrincipal{}, ErrNotFound
	}
	token, ok := m.personalTokens[tokenID]
	if !ok || token.RevokedAt != nil {
		return domain.PATPrincipal{}, ErrNotFound
	}
	now := time.Now().UTC()
	if token.ExpiresAt != nil && !token.ExpiresAt.After(now) {
		return domain.PATPrincipal{}, ErrNotFound
	}
	user, ok := m.users[token.UserID]
	if !ok || user.OrgID != token.OrgID {
		return domain.PATPrincipal{}, ErrNotFound
	}
	token.LastUsedAt = &now
	m.personalTokens[tokenID] = token
	roles := m.effectiveRoleIDs(user)
	return domain.PATPrincipal{
		TokenID:         token.ID,
		OrgID:           token.OrgID,
		UserID:          token.UserID,
		Name:            token.Name,
		Scopes:          append([]string(nil), token.Scopes...),
		Roles:           roles,
		RolePermissions: m.customPermissions(roles, user.OrgID),
		Department:      user.Department,
		DataScope:       dataScope(user.DataScope),
		RolesValidUntil: domain.RolesValidUntil(user.RoleAssignments, now),
		DailyTaskLimit:  token.DailyTaskLimit,
	}, nil
}

func desktopTaskKey(orgID, userID, key string) string {
	return orgID + "\x00" + userID + "\x00" + key
}

func (m *Memory) CreateDesktopTask(
	_ context.Context,
	orgID, userID string,
	input domain.DesktopTaskInput,
	traceID string,
) (domain.DesktopTask, bool, error) {
	if strings.TrimSpace(input.Input) == "" {
		return domain.DesktopTask{}, false, ErrValidation
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	if input.IdempotencyKey != "" {
		if taskID, ok := m.desktopTaskKeys[desktopTaskKey(orgID, userID, input.IdempotencyKey)]; ok {
			task, ok := m.desktopTasks[taskID]
			if ok {
				return cloneDesktopTask(task), true, nil
			}
		}
	}

	employeeName := ""
	employeeID := strings.TrimSpace(input.EmployeeID)
	if employeeID != "" {
		employee, ok := m.employees[employeeID]
		if !ok || employee.OrgID != orgID {
			return domain.DesktopTask{}, false, ErrNotFound
		}
		employeeName = employee.Name
	}
	source := strings.TrimSpace(input.Source)
	if source == "" {
		source = "desktop-api"
	}
	metadata := input.Metadata
	if len(metadata) == 0 {
		metadata = json.RawMessage(`{}`)
	}
	now := time.Now().UTC()
	task := domain.DesktopTask{
		ID:             uuid.NewString(),
		OrgID:          orgID,
		UserID:         userID,
		EmployeeID:     employeeID,
		EmployeeName:   employeeName,
		Title:          strings.TrimSpace(input.Title),
		Input:          strings.TrimSpace(input.Input),
		Model:          input.Model,
		Status:         domain.DesktopTaskQueued,
		Steps:          []domain.EmployeeRunStep{},
		TraceID:        traceID,
		Source:         source,
		ExternalID:     strings.TrimSpace(input.ExternalID),
		Metadata:       metadata,
		IdempotencyKey: input.IdempotencyKey,
		PATTokenID:     input.PATTokenID,
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	m.desktopTasks[task.ID] = task
	if input.IdempotencyKey != "" {
		m.desktopTaskKeys[desktopTaskKey(orgID, userID, input.IdempotencyKey)] = task.ID
	}
	m.addAuditLocked(orgID, userID, "desktop.task.create", "desktop_task", task.ID, "", traceID)
	return cloneDesktopTask(task), false, nil
}

func (m *Memory) FindDesktopTaskByIdempotencyKey(
	_ context.Context,
	orgID, userID, idempotencyKey string,
) (domain.DesktopTask, error) {
	if idempotencyKey == "" {
		return domain.DesktopTask{}, ErrNotFound
	}
	m.mu.RLock()
	defer m.mu.RUnlock()

	taskID, ok := m.desktopTaskKeys[desktopTaskKey(orgID, userID, idempotencyKey)]
	if !ok {
		return domain.DesktopTask{}, ErrNotFound
	}
	task, ok := m.desktopTasks[taskID]
	if !ok {
		return domain.DesktopTask{}, ErrNotFound
	}
	return cloneDesktopTask(task), nil
}

func (m *Memory) CountDesktopTasksSince(
	_ context.Context,
	orgID, userID, patTokenID string,
	since time.Time,
) (int, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	count := 0
	for _, task := range m.desktopTasks {
		if task.OrgID != orgID || task.UserID != userID {
			continue
		}
		if patTokenID != "" && task.PATTokenID != patTokenID {
			continue
		}
		if patTokenID == "" && task.PATTokenID != "" {
			continue
		}
		if task.CreatedAt.Before(since) {
			continue
		}
		count++
	}
	return count, nil
}

func (m *Memory) ListDesktopTasks(
	_ context.Context,
	orgID, userID, status string,
	limit int,
) ([]domain.DesktopTask, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	items := make([]domain.DesktopTask, 0)
	for _, task := range m.desktopTasks {
		if task.OrgID != orgID || task.UserID != userID {
			continue
		}
		if status != "" && task.Status != status {
			continue
		}
		items = append(items, cloneDesktopTask(task))
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].CreatedAt.After(items[j].CreatedAt)
	})
	if limit > 0 && len(items) > limit {
		items = items[:limit]
	}
	return items, nil
}

func (m *Memory) GetDesktopTask(
	_ context.Context,
	orgID, userID, taskID string,
) (domain.DesktopTask, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	task, ok := m.desktopTasks[taskID]
	if !ok || task.OrgID != orgID || task.UserID != userID {
		return domain.DesktopTask{}, ErrNotFound
	}
	return cloneDesktopTask(task), nil
}

func (m *Memory) StartDesktopTask(_ context.Context, orgID, taskID string) (domain.DesktopTask, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	task, ok := m.desktopTasks[taskID]
	if !ok || task.OrgID != orgID {
		return domain.DesktopTask{}, ErrNotFound
	}
	if task.Status != domain.DesktopTaskQueued && task.Status != domain.DesktopTaskRunning {
		return domain.DesktopTask{}, ErrConflict
	}
	now := time.Now().UTC()
	if task.StartedAt == nil {
		task.StartedAt = &now
	}
	task.Status = domain.DesktopTaskRunning
	task.UpdatedAt = now
	m.desktopTasks[taskID] = task
	return cloneDesktopTask(task), nil
}

func (m *Memory) FinishDesktopTask(
	_ context.Context,
	orgID, taskID string,
	result domain.DesktopTaskResult,
) (domain.DesktopTask, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	task, ok := m.desktopTasks[taskID]
	if !ok || task.OrgID != orgID {
		return domain.DesktopTask{}, ErrNotFound
	}
	if task.Status != domain.DesktopTaskQueued && task.Status != domain.DesktopTaskRunning {
		// 任务已被取消或已结束时，忽略迟到的执行结果，避免覆盖终态。
		return cloneDesktopTask(task), ErrConflict
	}
	now := time.Now().UTC()
	if result.Status == domain.DesktopTaskAwaitingConfirmation {
		index, step, err := desktopConfirmationStep(result.Steps)
		if err != nil {
			return domain.DesktopTask{}, err
		}
		if _, err := m.createTaskConfirmationLocked(orgID, taskID, task.UserID, step.Tool, step.Detail, index, now.Add(24*time.Hour)); err != nil {
			return domain.DesktopTask{}, err
		}
	}
	task.Status = result.Status
	task.Output = result.Output
	task.ErrorMessage = result.ErrorMessage
	task.ErrorCode = result.ErrorCode
	task.PromptTokens = result.PromptTokens
	task.CompletionTokens = result.CompletionTokens
	task.CostMicros = result.CostMicros
	task.Steps = append([]domain.EmployeeRunStep(nil), result.Steps...)
	if result.TraceID != "" {
		task.TraceID = result.TraceID
	}
	if result.Status == domain.DesktopTaskAwaitingConfirmation {
		task.FinishedAt = nil
	} else {
		task.FinishedAt = &now
	}
	task.UpdatedAt = now
	m.desktopTasks[taskID] = task

	action := "desktop.task.finish"
	switch result.Status {
	case domain.DesktopTaskFailed:
		action = "desktop.task.fail"
	case domain.DesktopTaskAwaitingConfirmation:
		action = "desktop.task.await_confirmation"
	}
	m.addAuditLocked(orgID, task.UserID, action, "desktop_task", taskID, "", task.TraceID)
	m.emitDesktopTaskNotificationLocked(task)
	return cloneDesktopTask(task), nil
}

func (m *Memory) CancelDesktopTask(
	_ context.Context,
	orgID, userID, taskID, traceID string,
) (domain.DesktopTask, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	task, ok := m.desktopTasks[taskID]
	if !ok || task.OrgID != orgID || task.UserID != userID {
		return domain.DesktopTask{}, ErrNotFound
	}
	if domain.IsTerminalDesktopTask(task.Status) {
		return domain.DesktopTask{}, ErrConflict
	}
	now := time.Now().UTC()
	task.Status = domain.DesktopTaskCancelled
	task.ErrorMessage = "任务已取消"
	task.FinishedAt = &now
	task.UpdatedAt = now
	m.desktopTasks[taskID] = task
	m.addAuditLocked(orgID, userID, "desktop.task.cancel", "desktop_task", taskID, "", traceID)
	m.emitDesktopTaskNotificationLocked(task)
	return cloneDesktopTask(task), nil
}

func (m *Memory) CreateDesktopWebhook(
	_ context.Context,
	orgID, userID string,
	input domain.DesktopWebhookInput,
	secret, traceID string,
) (domain.DesktopWebhook, error) {
	if strings.TrimSpace(input.URL) == "" || secret == "" || len(input.Events) == 0 {
		return domain.DesktopWebhook{}, ErrValidation
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	webhook := domain.DesktopWebhook{
		ID:        uuid.NewString(),
		OrgID:     orgID,
		UserID:    userID,
		URL:       strings.TrimSpace(input.URL),
		Secret:    secret,
		Events:    append([]string(nil), input.Events...),
		Enabled:   true,
		CreatedAt: time.Now().UTC(),
	}
	m.desktopWebhooks[webhook.ID] = webhook
	m.addAuditLocked(orgID, userID, "desktop.webhook.create", "desktop_webhook", webhook.ID, "", traceID)
	return cloneDesktopWebhook(webhook), nil
}

func (m *Memory) ListDesktopWebhooks(
	_ context.Context,
	orgID, userID string,
) ([]domain.DesktopWebhook, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	items := make([]domain.DesktopWebhook, 0)
	for _, webhook := range m.desktopWebhooks {
		if webhook.OrgID != orgID || webhook.UserID != userID {
			continue
		}
		item := cloneDesktopWebhook(webhook)
		item.Secret = ""
		items = append(items, item)
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].CreatedAt.After(items[j].CreatedAt)
	})
	return items, nil
}

func (m *Memory) DeleteDesktopWebhook(
	_ context.Context,
	orgID, userID, webhookID, traceID string,
) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	webhook, ok := m.desktopWebhooks[webhookID]
	if !ok || webhook.OrgID != orgID || webhook.UserID != userID {
		return ErrNotFound
	}
	delete(m.desktopWebhooks, webhookID)
	m.addAuditLocked(orgID, userID, "desktop.webhook.delete", "desktop_webhook", webhookID, "", traceID)
	return nil
}

func (m *Memory) ListActiveDesktopWebhooks(
	_ context.Context,
	orgID string,
) ([]domain.DesktopWebhook, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	items := make([]domain.DesktopWebhook, 0)
	for _, webhook := range m.desktopWebhooks {
		if webhook.OrgID != orgID || !webhook.Enabled {
			continue
		}
		items = append(items, cloneDesktopWebhook(webhook))
	}
	return items, nil
}

func (m *Memory) RecordDesktopWebhookDelivery(
	_ context.Context,
	orgID, webhookID string,
	status int,
	errMessage string,
) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	webhook, ok := m.desktopWebhooks[webhookID]
	if !ok || webhook.OrgID != orgID {
		return ErrNotFound
	}
	now := time.Now().UTC()
	webhook.LastDeliveryAt = &now
	webhook.LastStatus = status
	webhook.LastError = errMessage
	m.desktopWebhooks[webhookID] = webhook
	return nil
}
