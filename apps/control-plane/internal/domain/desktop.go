package domain

import (
	"encoding/json"
	"time"
)

// 桌面任务状态机：queued -> running -> succeeded / failed / awaiting_confirmation。
// awaiting_confirmation 为人工闸门，仍可取消；cancelled 为终态，执行器后续回写会被忽略。
const (
	DesktopTaskQueued               = "queued"
	DesktopTaskRunning              = "running"
	DesktopTaskAwaitingConfirmation = "awaiting_confirmation"
	DesktopTaskSucceeded            = "succeeded"
	DesktopTaskFailed               = "failed"
	DesktopTaskCancelled            = "cancelled"
)

// 个人访问令牌作用域。桌面端只能访问 /desktop/**，外部 Agent 只能访问 /agent/**，
// 均按作用域进一步收敛。
const (
	DesktopScopeTaskRead      = "desktop:task:read"
	DesktopScopeTaskWrite     = "desktop:task:write"
	DesktopScopeEventsRead    = "desktop:events:read"
	DesktopScopeWebhookManage = "desktop:webhook:manage"
	DesktopScopeTokenManage   = "desktop:token:manage"

	// Agent Gateway 作用域：外部 Agent 通过个人令牌调用 /agent/** 时使用。
	AgentScopeTaskRead   = "agent:task:read"
	AgentScopeTaskWrite  = "agent:task:write"
	AgentScopeEventsRead = "agent:task:events"
)

// DesktopEventTaskFinished 是当前唯一会触发回调的事件类型。
// 留出事件字段是为了后续扩展 task.started 等事件时保持契约兼容。
const DesktopEventTaskFinished = "task.finished"

// DesktopSupportedEvents 是回调可订阅的事件白名单。
var DesktopSupportedEvents = []string{DesktopEventTaskFinished}

// DesktopSupportedScopes 是个人令牌可申请的全部作用域。
var DesktopSupportedScopes = []string{
	DesktopScopeTaskRead,
	DesktopScopeTaskWrite,
	DesktopScopeEventsRead,
	DesktopScopeWebhookManage,
	DesktopScopeTokenManage,
	AgentScopeTaskRead,
	AgentScopeTaskWrite,
	AgentScopeEventsRead,
}

// PersonalAccessToken 是个人访问令牌的元数据。Token 字段只在创建响应中出现一次，
// 列表与后续查询都只返回前缀，数据库只保存 SHA-256 哈希。
type PersonalAccessToken struct {
	ID             string     `json:"id"`
	OrgID          string     `json:"-"`
	UserID         string     `json:"userId"`
	Name           string     `json:"name"`
	TokenPrefix    string     `json:"tokenPrefix"`
	Scopes         []string   `json:"scopes"`
	DailyTaskLimit int        `json:"dailyTaskLimit"`
	ExpiresAt      *time.Time `json:"expiresAt,omitempty"`
	LastUsedAt     *time.Time `json:"lastUsedAt,omitempty"`
	RevokedAt      *time.Time `json:"revokedAt,omitempty"`
	CreatedAt      time.Time  `json:"createdAt"`
	Token          string     `json:"token,omitempty"`
}

// PATPrincipal 是令牌解析后的调用者身份，用于构造请求上下文。
// Roles 来自用户角色表，保证令牌权限不会超过用户本身；
// DailyTaskLimit 是 Agent Gateway 的每令牌每日任务上限，0 表示不限制。
type PATPrincipal struct {
	TokenID         string
	OrgID           string
	UserID          string
	Name            string
	Scopes          []string
	Roles           []string
	RolePermissions []string
	Department      string
	DataScope       string
	RolesValidUntil *time.Time
	DailyTaskLimit  int
}

// PATInput 是创建个人令牌的存储入参。哈希与明文前缀由 HTTP 层生成，
// 存储层不接触令牌原文。
type PATInput struct {
	Name           string
	Scopes         []string
	DailyTaskLimit int
	ExpiresAt      *time.Time
	TokenHash      string
	TokenPrefix    string
}

// DesktopTask 是一次桌面端提交的任务。任务按 org + user 隔离，
// 可选择某个数字员工执行，也可使用内置的桌面助手配置。
type DesktopTask struct {
	ID               string            `json:"id"`
	OrgID            string            `json:"-"`
	UserID           string            `json:"userId"`
	EmployeeID       string            `json:"employeeId,omitempty"`
	EmployeeName     string            `json:"employeeName,omitempty"`
	Title            string            `json:"title"`
	Input            string            `json:"input"`
	Model            string            `json:"model"`
	Status           string            `json:"status"`
	Output           string            `json:"output"`
	ErrorMessage     string            `json:"errorMessage,omitempty"`
	ErrorCode        string            `json:"errorCode,omitempty"`
	PromptTokens     int               `json:"promptTokens"`
	CompletionTokens int               `json:"completionTokens"`
	CostMicros       int64             `json:"costMicros"`
	Steps            []EmployeeRunStep `json:"steps"`
	TraceID          string            `json:"traceId"`
	Source           string            `json:"source"`
	ExternalID       string            `json:"externalId,omitempty"`
	Metadata         json.RawMessage   `json:"metadata,omitempty"`
	StartedAt        *time.Time        `json:"startedAt,omitempty"`
	FinishedAt       *time.Time        `json:"finishedAt,omitempty"`
	CreatedAt        time.Time         `json:"createdAt"`
	UpdatedAt        time.Time         `json:"updatedAt"`

	// IdempotencyKey 与 PATTokenID 仅用于服务端幂等与限额统计，不对外返回。
	IdempotencyKey string `json:"-"`
	PATTokenID     string `json:"-"`
}

// DesktopTaskInput 是提交任务时的入参。Source 区分 desktop-api 与 agent-gateway；
// 幂等键在同一 org + user 下唯一，重复提交返回原任务。
type DesktopTaskInput struct {
	EmployeeID     string
	Title          string
	Input          string
	Model          string
	Source         string
	ExternalID     string
	IdempotencyKey string
	Metadata       json.RawMessage
	PATTokenID     string
}

// DesktopTaskResult 是执行结束时一次性写入的结果。
type DesktopTaskResult struct {
	Status           string
	Output           string
	ErrorMessage     string
	ErrorCode        string
	PromptTokens     int
	CompletionTokens int
	CostMicros       int64
	Steps            []EmployeeRunStep
	TraceID          string
}

// DesktopWebhook 是事件回调配置。Secret 仅在创建响应中返回一次，
// 列表接口会清空；签名使用该密钥对「时间戳.请求体」做 HMAC-SHA256。
type DesktopWebhook struct {
	ID             string     `json:"id"`
	OrgID          string     `json:"-"`
	UserID         string     `json:"userId"`
	URL            string     `json:"url"`
	Secret         string     `json:"secret,omitempty"`
	Events         []string   `json:"events"`
	Enabled        bool       `json:"enabled"`
	LastDeliveryAt *time.Time `json:"lastDeliveryAt,omitempty"`
	LastStatus     int        `json:"lastStatus,omitempty"`
	LastError      string     `json:"lastError,omitempty"`
	CreatedAt      time.Time  `json:"createdAt"`
}

// DesktopWebhookInput 是创建回调的入参。
type DesktopWebhookInput struct {
	URL    string
	Events []string
}

// IsTerminalDesktopTask 判断桌面任务是否已结束。
func IsTerminalDesktopTask(status string) bool {
	switch status {
	case DesktopTaskSucceeded, DesktopTaskFailed, DesktopTaskCancelled:
		return true
	default:
		return false
	}
}
