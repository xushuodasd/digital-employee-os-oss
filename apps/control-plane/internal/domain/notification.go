package domain

import "time"

const (
	NotificationTaskSucceeded            = "task.succeeded"
	NotificationTaskFailed               = "task.failed"
	NotificationTaskAwaitingConfirmation = "task.awaiting_confirmation"
	NotificationTaskCancelled            = "task.cancelled"
)

// CloudAgentRunRef points a notification at the exact cloud agent run that
// produced it. It is only exposed through the existing run detail endpoint when
// the current actor still owns both the notification and the run's personal
// workspace.
type CloudAgentRunRef struct {
	WorkspaceID string `json:"workspaceId"`
	RunID       string `json:"runId"`
}

// UserNotification is a durable inbox event for one account in one org.
type UserNotification struct {
	ID            string            `json:"id"`
	OrgID         string            `json:"orgId"`
	UserID        string            `json:"userId"`
	Kind          string            `json:"kind"`
	TaskID        string            `json:"taskId,omitempty"`
	Title         string            `json:"title"`
	Body          string            `json:"body,omitempty"`
	ArtifactPath  string            `json:"artifactPath,omitempty"`
	CloudAgentRun *CloudAgentRunRef `json:"cloudAgentRun,omitempty"`
	Read          bool              `json:"read"`
	CreatedAt     time.Time         `json:"createdAt"`
}

// NotificationKindForDesktopTask maps a desktop task status to an inbox kind.
func NotificationKindForDesktopTask(status string) string {
	switch status {
	case DesktopTaskSucceeded:
		return NotificationTaskSucceeded
	case DesktopTaskFailed:
		return NotificationTaskFailed
	case DesktopTaskAwaitingConfirmation:
		return NotificationTaskAwaitingConfirmation
	case DesktopTaskCancelled:
		return NotificationTaskCancelled
	default:
		return ""
	}
}
