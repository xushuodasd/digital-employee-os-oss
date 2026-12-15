package domain

import (
	"encoding/json"
	"time"
)

// WorkBuddy 设备状态：active 可接收任务，revoked 立即失效。
const (
	WorkBuddyDeviceActive  = "active"
	WorkBuddyDeviceRevoked = "revoked"
)

// WorkBuddy 任务状态机：queued -> running -> succeeded / failed / cancelled。
// 租约到期后由下一次领取自动回到 queued，用于断线重连。
const (
	WorkBuddyTaskQueued    = "queued"
	WorkBuddyTaskRunning   = "running"
	WorkBuddyTaskSucceeded = "succeeded"
	WorkBuddyTaskFailed    = "failed"
	WorkBuddyTaskCancelled = "cancelled"
)

// IsTerminalWorkBuddyTask 判断任务是否已结束。
func IsTerminalWorkBuddyTask(status string) bool {
	switch status {
	case WorkBuddyTaskSucceeded, WorkBuddyTaskFailed, WorkBuddyTaskCancelled:
		return true
	default:
		return false
	}
}

// WorkBuddyDevice 是配对后的本机客户端。令牌只保存哈希，列表只返回前缀之外的元数据。
type WorkBuddyDevice struct {
	ID           string          `json:"id"`
	OrgID        string          `json:"-"`
	UserID       string          `json:"userId"`
	Name         string          `json:"name"`
	Platform     string          `json:"platform"`
	AppVersion   string          `json:"appVersion"`
	Fingerprint  string          `json:"fingerprint,omitempty"`
	Status       string          `json:"status"`
	Capabilities json.RawMessage `json:"capabilities,omitempty"`
	LastSeenAt   *time.Time      `json:"lastSeenAt,omitempty"`
	PairedAt     *time.Time      `json:"pairedAt,omitempty"`
	RevokedAt    *time.Time      `json:"revokedAt,omitempty"`
	CreatedAt    time.Time       `json:"createdAt"`
}

// WorkBuddyDevicePrincipal 是设备令牌解析后的身份。
type WorkBuddyDevicePrincipal struct {
	DeviceID string
	OrgID    string
	UserID   string
}

// WorkBuddyPairingCode 是一次性配对码，原文只在创建响应中出现。
type WorkBuddyPairingCode struct {
	Code      string    `json:"code"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// WorkBuddyPairInput 是配对请求的存储入参，令牌与配对码均只传哈希。
type WorkBuddyPairInput struct {
	CodeHash     string
	Name         string
	Platform     string
	AppVersion   string
	Fingerprint  string
	Capabilities json.RawMessage
	TokenHash    string
	TokenPrefix  string
}

// WorkBuddyTask 是下发给设备执行的任务。Input/Result 为协议透传 JSON。
type WorkBuddyTask struct {
	ID           string          `json:"id"`
	OrgID        string          `json:"-"`
	DeviceID     string          `json:"deviceId"`
	CreatedBy    string          `json:"createdBy"`
	Kind         string          `json:"kind"`
	Status       string          `json:"status"`
	Input        json.RawMessage `json:"input"`
	Result       json.RawMessage `json:"result,omitempty"`
	ErrorMessage string          `json:"errorMessage,omitempty"`
	Attempts     int             `json:"attempts"`
	LeaseUntil   *time.Time      `json:"leaseUntil,omitempty"`
	StartedAt    *time.Time      `json:"startedAt,omitempty"`
	FinishedAt   *time.Time      `json:"finishedAt,omitempty"`
	CreatedAt    time.Time       `json:"createdAt"`
	UpdatedAt    time.Time       `json:"updatedAt"`
}

// WorkBuddyTaskInput 是创建任务的入参。
type WorkBuddyTaskInput struct {
	DeviceID string
	Kind     string
	Input    json.RawMessage
}

// WorkBuddyTaskEvent 是任务流式事件。seq 由设备递增，服务端按 (task_id, seq) 幂等去重。
type WorkBuddyTaskEvent struct {
	Seq       int64           `json:"seq"`
	Type      string          `json:"type"`
	Data      json.RawMessage `json:"data,omitempty"`
	CreatedAt time.Time       `json:"createdAt"`
}

// WorkBuddyTaskEventInput 是设备上报的事件。
type WorkBuddyTaskEventInput struct {
	Seq  int64
	Type string
	Data json.RawMessage
}

// WorkBuddyHeartbeat 是心跳响应，携带待办任务数与服务端时间，便于客户端校时。
type WorkBuddyHeartbeat struct {
	ServerTime       time.Time `json:"serverTime"`
	LastSeenAt       time.Time `json:"lastSeenAt"`
	QueuedTasks      int       `json:"queuedTasks"`
	RunningTasks     int       `json:"runningTasks"`
	HeartbeatSeconds int       `json:"heartbeatSeconds"`
}
