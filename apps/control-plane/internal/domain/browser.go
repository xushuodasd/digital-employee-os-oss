package domain

import (
	"encoding/json"
	"time"
)

// 浏览器会话状态机：
//
//	creating   设备已收到创建任务，正在拉起浏览器
//	active     AI 独占操作，页面状态持续上报
//	paused     AI 主动暂停，等待真人确认
//	taken_over 真人接管中，AI 动作需排队等待
//	closed     会话结束，CDP 端点失效
const (
	BrowserSessionCreating  = "creating"
	BrowserSessionActive    = "active"
	BrowserSessionPaused    = "paused"
	BrowserSessionTakenOver = "taken_over"
	BrowserSessionClosed    = "closed"
)

// IsTerminalBrowserSession 判断会话是否已结束。
func IsTerminalBrowserSession(status string) bool {
	return status == BrowserSessionClosed
}

// BrowserSession 是 AI 与真人共享的本机浏览器会话。
// CDP 端点由设备上报，控制面只做状态编排与访问控制，不代理浏览器流量。
type BrowserSession struct {
	ID          string          `json:"id"`
	OrgID       string          `json:"-"`
	DeviceID    string          `json:"deviceId"`
	TaskID      string          `json:"taskId,omitempty"`
	CreatedBy   string          `json:"createdBy"`
	Status      string          `json:"status"`
	CDPEndpoint string          `json:"cdpEndpoint,omitempty"`
	WSURL       string          `json:"wsUrl,omitempty"`
	CurrentURL  string          `json:"currentUrl,omitempty"`
	Title       string          `json:"title,omitempty"`
	Viewport    json.RawMessage `json:"viewport,omitempty"`
	TakeoverBy  string          `json:"takeoverBy,omitempty"`
	TakeoverAt  *time.Time      `json:"takeoverAt,omitempty"`
	ClosedAt    *time.Time      `json:"closedAt,omitempty"`
	CreatedAt   time.Time       `json:"createdAt"`
	UpdatedAt   time.Time       `json:"updatedAt"`
}

// BrowserSessionInput 是租户侧创建会话的入参。
type BrowserSessionInput struct {
	DeviceID   string
	TaskID     string
	CurrentURL string
	Viewport   json.RawMessage
}

// BrowserSessionReport 是设备侧上报的会话状态。
type BrowserSessionReport struct {
	Status      string
	CDPEndpoint string
	WSURL       string
	CurrentURL  string
	Title       string
	Viewport    json.RawMessage
}

// BrowserViewport 是页面视口尺寸，设备上报与前端内嵌视图共用。
type BrowserViewport struct {
	Width  int `json:"width"`
	Height int `json:"height"`
}
