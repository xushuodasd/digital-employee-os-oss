package domain

import (
	"encoding/json"
	"time"
)

// Conversation 是一段 Copilot 对话。会话按 org + user 双重隔离：
// 列表与详情查询都会带上当前用户，管理员也无法读取他人的对话。
type Conversation struct {
	ID               string                `json:"id"`
	OrgID            string                `json:"orgId"`
	UserID           string                `json:"userId"`
	Title            string                `json:"title"`
	Model            string                `json:"model"`
	MessageCount     int                   `json:"messageCount"`
	PromptTokens     int64                 `json:"promptTokens"`
	CompletionTokens int64                 `json:"completionTokens"`
	TotalTokens      int64                 `json:"totalTokens"`
	CostMicros       int64                 `json:"costMicros"`
	LastMessageAt    time.Time             `json:"lastMessageAt"`
	CreatedAt        time.Time             `json:"createdAt"`
	UpdatedAt        time.Time             `json:"updatedAt"`
	Messages         []ConversationMessage `json:"messages,omitempty"`
	ToolCalls        []ToolCall            `json:"toolCalls,omitempty"`
}

// ConversationMessage 是会话中的一条消息。助手消息可能带 errorCode，
// 表示上游失败或部分输出被截断。
type ConversationMessage struct {
	ID               string    `json:"id"`
	ConversationID   string    `json:"conversationId"`
	Role             string    `json:"role"`
	Content          string    `json:"content"`
	Model            string    `json:"model"`
	TraceID          string    `json:"traceId"`
	PromptTokens     int       `json:"promptTokens"`
	CompletionTokens int       `json:"completionTokens"`
	CostMicros       int64     `json:"costMicros"`
	ErrorCode        string    `json:"errorCode,omitempty"`
	CreatedAt        time.Time `json:"createdAt"`
}

// Copilot 工具调用状态。低危只读工具自动执行；高危写操作先进入 pending，
// 必须由发起人确认后才执行，拒绝则记录 rejected。
const (
	ToolCallPending  = "pending"
	ToolCallExecuted = "executed"
	ToolCallRejected = "rejected"
	ToolCallFailed   = "failed"
)

// ToolCall 是一次受控工具调用的审计记录。参数与结果都以 JSON 保存，
// 便于前端还原卡片，也便于审计时核对模型到底申请了什么。
type ToolCall struct {
	ID             string          `json:"id"`
	OrgID          string          `json:"-"`
	UserID         string          `json:"-"`
	ConversationID string          `json:"conversationId"`
	Tool           string          `json:"tool"`
	Risk           string          `json:"risk"`
	Status         string          `json:"status"`
	Arguments      json.RawMessage `json:"arguments"`
	Result         json.RawMessage `json:"result,omitempty"`
	ErrorMessage   string          `json:"errorMessage,omitempty"`
	TraceID        string          `json:"traceId"`
	CreatedAt      time.Time       `json:"createdAt"`
	DecidedAt      *time.Time      `json:"decidedAt,omitempty"`
}

// ToolCallInput 是创建工具调用记录所需字段。
type ToolCallInput struct {
	ConversationID string
	Tool           string
	Risk           string
	Status         string
	Arguments      json.RawMessage
	TraceID        string
}

// CopilotTurnInput 描述一次问答落库所需的全部信息。
// ConversationID 为空时表示新建会话；Title 仅用于新建时的标题。
type CopilotTurnInput struct {
	ConversationID   string
	Title            string
	Model            string
	UserMessage      string
	AssistantMessage string
	TraceID          string
	PromptTokens     int
	CompletionTokens int
	CostMicros       int64
	ErrorCode        string
}
