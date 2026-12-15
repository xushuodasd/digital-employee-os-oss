package store

import (
	"context"
	"errors"
)

var (
	ErrNotFound            = errors.New("not found")
	ErrConflict            = errors.New("conflict")
	ErrForbidden           = errors.New("forbidden")
	ErrSelfApproval        = errors.New("self approval")
	ErrValidation          = errors.New("validation")
	ErrIdempotencyConflict = errors.New("idempotency key conflict")
	ErrInsufficientBalance = errors.New("insufficient balance")
	ErrBudgetExceeded      = errors.New("budget exceeded")
	ErrTooFrequent         = errors.New("too frequent")
	ErrCoreVersionTooLow   = errors.New("core version too low")
	ErrCoreAppProtected    = errors.New("core app is protected")
	ErrPayloadTooLarge     = errors.New("payload too large")
	ErrQuotaExceeded       = errors.New("quota exceeded")
	ErrVersionConflict     = errors.New("version conflict")
)

// AuditRecord 是动作级审计的写入入参；Payload 只用于计算哈希，不入库原文。
type AuditRecord struct {
	OrgID        string
	ActorID      string
	Action       string
	ResourceType string
	ResourceID   string
	TraceID      string
	IP           string
	Payload      []byte
}

// Store 按业务域拆分为多个窄接口，调用方可以只依赖自己实际使用的能力。
// 具体实现（Memory/Postgres）仍然满足组合后的完整接口。
type Store interface {
	CollaborationStore
	WorkspaceAIKeyStore
	IdentityStore
	AppStore
	AuditStore
	BidStore
	OpportunityStore
	ApprovalStore
	DeckStore
	CopilotStore
	BillingStore
	ReportStore
	EmployeeStore
	EmployeeRunStore
	DesktopTaskStore
	DesktopWebhookStore
	WorkBuddyStore
	BrowserStore
	WorkspaceStore
	PersonalAppStore
	ConfirmationStore
	NotificationStore

	Ping(ctx context.Context) error
}
