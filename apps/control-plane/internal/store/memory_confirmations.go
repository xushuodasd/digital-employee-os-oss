package store

import (
	"context"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

func desktopConfirmationStep(steps []domain.EmployeeRunStep) (int, domain.EmployeeRunStep, error) {
	for index, step := range steps {
		if step.RequiresConfirmation {
			if strings.TrimSpace(step.Tool) == "" {
				break
			}
			return index, step, nil
		}
	}
	return 0, domain.EmployeeRunStep{}, ErrValidation
}

func (m *Memory) CreateTaskConfirmation(
	_ context.Context,
	orgID, taskID, userID, tool, action string,
	stepIndex int,
	expiresAt time.Time,
) (domain.TaskConfirmation, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.createTaskConfirmationLocked(orgID, taskID, userID, tool, action, stepIndex, expiresAt)
}

func (m *Memory) createTaskConfirmationLocked(orgID, taskID, userID, tool, action string, stepIndex int, expiresAt time.Time) (domain.TaskConfirmation, error) {
	if strings.TrimSpace(orgID) == "" || strings.TrimSpace(taskID) == "" || strings.TrimSpace(userID) == "" ||
		strings.TrimSpace(tool) == "" || stepIndex < 0 {
		return domain.TaskConfirmation{}, ErrValidation
	}
	if m.taskConfirmations == nil {
		m.taskConfirmations = make(map[string]domain.TaskConfirmation)
	}
	for _, item := range m.taskConfirmations {
		if item.TaskID == taskID && item.StepIndex == stepIndex {
			return cloneConfirmation(item), nil
		}
	}
	now := time.Now().UTC()
	item := domain.TaskConfirmation{
		ID:        uuid.NewString(),
		OrgID:     orgID,
		TaskID:    taskID,
		UserID:    userID,
		StepIndex: stepIndex,
		Tool:      tool,
		Action:    action,
		Status:    domain.ConfirmationPending,
		ExpiresAt: expiresAt.UTC(),
		CreatedAt: now,
	}
	m.taskConfirmations[item.ID] = item
	return cloneConfirmation(item), nil
}

func (m *Memory) ListTaskConfirmations(
	_ context.Context,
	orgID, userID, status string,
	limit int,
) ([]domain.TaskConfirmation, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	now := time.Now().UTC()
	items := make([]domain.TaskConfirmation, 0)
	for id, item := range m.taskConfirmations {
		if item.OrgID != orgID || item.UserID != userID {
			continue
		}
		if item.Status == domain.ConfirmationPending && now.After(item.ExpiresAt) {
			item.Status = domain.ConfirmationExpired
			item.DecidedAt = &now
			m.taskConfirmations[id] = item
		}
		if status != "" && item.Status != status {
			continue
		}
		items = append(items, cloneConfirmation(item))
	}
	if len(items) > limit {
		items = items[:limit]
	}
	return items, nil
}

func (m *Memory) DecideTaskConfirmation(
	_ context.Context,
	orgID, confirmationID, actorID, decision, note string,
) (domain.TaskConfirmation, *domain.DesktopTask, error) {
	if decision != domain.ConfirmationApproved && decision != domain.ConfirmationRejected {
		return domain.TaskConfirmation{}, nil, ErrValidation
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	item, ok := m.taskConfirmations[confirmationID]
	if !ok || item.OrgID != orgID || item.UserID != actorID {
		return domain.TaskConfirmation{}, nil, ErrNotFound
	}
	now := time.Now().UTC()
	if item.Status == domain.ConfirmationPending && now.After(item.ExpiresAt) {
		item.Status = domain.ConfirmationExpired
		item.DecidedAt = &now
		m.taskConfirmations[confirmationID] = item
		return domain.TaskConfirmation{}, nil, ErrConflict
	}
	if item.Status != domain.ConfirmationPending {
		return domain.TaskConfirmation{}, nil, ErrConflict
	}
	item.Status = decision
	item.DecidedBy = actorID
	item.DecisionNote = strings.TrimSpace(note)
	item.DecidedAt = &now
	m.taskConfirmations[confirmationID] = item

	var updated *domain.DesktopTask
	if task, ok := m.desktopTasks[item.TaskID]; ok && task.OrgID == orgID &&
		task.Status == domain.DesktopTaskAwaitingConfirmation {
		if decision == domain.ConfirmationApproved {
			task.Status = domain.DesktopTaskSucceeded
			if strings.TrimSpace(task.Output) == "" {
				task.Output = "已批准高风险操作确认：" + item.Tool
			} else {
				task.Output = strings.TrimSpace(task.Output) + "\n已批准高风险操作确认：" + item.Tool
			}
		} else {
			task.Status = domain.DesktopTaskFailed
			task.ErrorMessage = "已拒绝高风险操作确认：" + item.Tool
			task.ErrorCode = "CONFIRMATION_REJECTED"
		}
		task.FinishedAt = &now
		task.UpdatedAt = now
		m.desktopTasks[item.TaskID] = task
		m.addAuditLocked(orgID, actorID, "desktop.task.confirmation."+decision,
			"desktop_task", item.TaskID, item.ID, task.TraceID)
		m.emitDesktopTaskNotificationLocked(task)
		updated = &task
	}
	return cloneConfirmation(item), updated, nil
}

func cloneConfirmation(item domain.TaskConfirmation) domain.TaskConfirmation {
	cloned := item
	if item.DecidedAt != nil {
		value := *item.DecidedAt
		cloned.DecidedAt = &value
	}
	return cloned
}
