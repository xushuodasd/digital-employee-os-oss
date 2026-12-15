package domain

import "time"

const (
	ConfirmationPending  = "pending"
	ConfirmationApproved = "approved"
	ConfirmationRejected = "rejected"
	ConfirmationExpired  = "expired"
)

// TaskConfirmation is a durable approval gate for a high-risk tool step.
type TaskConfirmation struct {
	ID           string     `json:"id"`
	OrgID        string     `json:"orgId"`
	TaskID       string     `json:"taskId"`
	UserID       string     `json:"userId"`
	StepIndex    int        `json:"stepIndex"`
	Tool         string     `json:"tool"`
	Action       string     `json:"action"`
	Status       string     `json:"status"`
	DecidedBy    string     `json:"decidedBy,omitempty"`
	DecisionNote string     `json:"decisionNote,omitempty"`
	ExpiresAt    time.Time  `json:"expiresAt"`
	DecidedAt    *time.Time `json:"decidedAt,omitempty"`
	CreatedAt    time.Time  `json:"createdAt"`
}
