package store

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

func (m *Memory) CreateUserNotification(
	_ context.Context,
	orgID, userID, kind, taskID, title, body, artifactPath string,
) (domain.UserNotification, error) {
	orgID = strings.TrimSpace(orgID)
	userID = strings.TrimSpace(userID)
	kind = strings.TrimSpace(kind)
	title = strings.TrimSpace(title)
	if orgID == "" || userID == "" || kind == "" || title == "" {
		return domain.UserNotification{}, ErrValidation
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.userNotifications == nil {
		m.userNotifications = make(map[string]domain.UserNotification)
	}
	item := domain.UserNotification{
		ID:           uuid.NewString(),
		OrgID:        orgID,
		UserID:       userID,
		Kind:         kind,
		TaskID:       strings.TrimSpace(taskID),
		Title:        title,
		Body:         strings.TrimSpace(body),
		ArtifactPath: strings.TrimSpace(artifactPath),
		CreatedAt:    time.Now().UTC(),
	}
	m.userNotifications[item.ID] = item
	return item, nil
}

func (m *Memory) ListUserNotifications(
	_ context.Context,
	orgID, userID, cursor string,
	limit int,
) ([]domain.UserNotification, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	items := make([]domain.UserNotification, 0)
	for _, item := range m.userNotifications {
		if item.OrgID != orgID || item.UserID != userID {
			continue
		}
		items = append(items, cloneUserNotification(item))
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].CreatedAt.Equal(items[j].CreatedAt) {
			return items[i].ID > items[j].ID
		}
		return items[i].CreatedAt.After(items[j].CreatedAt)
	})
	if cursor != "" {
		filtered := make([]domain.UserNotification, 0, len(items))
		found := false
		for _, item := range items {
			if found {
				filtered = append(filtered, item)
				continue
			}
			if item.ID == cursor {
				found = true
			}
		}
		items = filtered
	}
	nextCursor := ""
	if len(items) > limit {
		nextCursor = items[limit-1].ID
		items = items[:limit]
	}
	for index := range items {
		if m.notificationReads != nil && m.notificationReads[orgID+"|"+userID+"|"+items[index].ID] {
			items[index].Read = true
		}
	}
	return items, nextCursor, nil
}

func (m *Memory) MarkUserNotificationsRead(
	_ context.Context,
	orgID, userID string,
	ids []string,
) (int, error) {
	if strings.TrimSpace(orgID) == "" || strings.TrimSpace(userID) == "" {
		return 0, ErrValidation
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.notificationReads == nil {
		m.notificationReads = make(map[string]bool)
	}
	count := 0
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		item, ok := m.userNotifications[id]
		if !ok || item.OrgID != orgID || item.UserID != userID {
			continue
		}
		key := orgID + "|" + userID + "|" + id
		if !m.notificationReads[key] {
			m.notificationReads[key] = true
			count++
		}
	}
	return count, nil
}

func cloneUserNotification(item domain.UserNotification) domain.UserNotification {
	return item
}

func (m *Memory) emitDesktopTaskNotificationLocked(task domain.DesktopTask) {
	kind := domain.NotificationKindForDesktopTask(task.Status)
	if kind == "" {
		return
	}
	if m.userNotifications == nil {
		m.userNotifications = make(map[string]domain.UserNotification)
	}
	body := strings.TrimSpace(task.Output)
	if task.Status == domain.DesktopTaskFailed && task.ErrorMessage != "" {
		body = task.ErrorMessage
	}
	title := strings.TrimSpace(task.Title)
	if title == "" {
		title = "桌面任务"
	}
	item := domain.UserNotification{
		ID:        uuid.NewString(),
		OrgID:     task.OrgID,
		UserID:    task.UserID,
		Kind:      kind,
		TaskID:    task.ID,
		Title:     title,
		Body:      body,
		CreatedAt: time.Now().UTC(),
	}
	if task.Status == domain.DesktopTaskSucceeded && strings.TrimSpace(task.Output) != "" {
		item.ArtifactPath = "tasks/" + task.ID + "/output.txt"
	}
	m.userNotifications[item.ID] = item
}
