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

func (m *Memory) seedConversations() {
	now := time.Now().UTC()
	conversation := domain.Conversation{
		ID:               "00000000-0000-0000-0000-0000000000c1",
		OrgID:            "00000000-0000-0000-0000-000000000001",
		UserID:           "00000000-0000-0000-0000-000000000002",
		Title:            "本周标讯与周报",
		Model:            "deos-fast",
		MessageCount:     2,
		PromptTokens:     320,
		CompletionTokens: 180,
		CostMicros:       1840,
		LastMessageAt:    now.Add(-30 * time.Minute),
		CreatedAt:        now.Add(-35 * time.Minute),
		UpdatedAt:        now.Add(-30 * time.Minute),
	}
	m.conversations[conversation.ID] = conversation
	m.conversationMsgs[conversation.ID] = []domain.ConversationMessage{
		{
			ID:             "00000000-0000-0000-0000-0000000000c2",
			ConversationID: conversation.ID,
			Role:           "user",
			Content:        "总结本周标讯，并给出一份周报草稿。",
			Model:          "deos-fast",
			TraceID:        "seed-copilot-1",
			CreatedAt:      now.Add(-35 * time.Minute),
		},
		{
			ID:               "00000000-0000-0000-0000-0000000000c3",
			ConversationID:   conversation.ID,
			Role:             "assistant",
			Content:          "本周新增 12 条标讯，其中 3 条高匹配：政务云 AI 中台（预算 860 万）、政策计算器（420 万）与数据治理平台。周报草稿包含 3 个进展、2 个风险与下周计划，可在 Web PPT 中直接生成演示稿。",
			Model:            "deos-fast",
			TraceID:          "seed-copilot-1",
			PromptTokens:     320,
			CompletionTokens: 180,
			CostMicros:       1840,
			CreatedAt:        now.Add(-30 * time.Minute),
		},
	}
}

func cloneConversation(conversation domain.Conversation) domain.Conversation {
	cloned := conversation
	cloned.TotalTokens = conversation.PromptTokens + conversation.CompletionTokens
	if conversation.Messages != nil {
		cloned.Messages = append([]domain.ConversationMessage(nil), conversation.Messages...)
	}
	return cloned
}

func (m *Memory) ListConversations(
	_ context.Context,
	orgID, userID string,
	limit int,
) ([]domain.Conversation, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	items := make([]domain.Conversation, 0)
	for _, conversation := range m.conversations {
		if conversation.OrgID != orgID || conversation.UserID != userID {
			continue
		}
		item := cloneConversation(conversation)
		item.Messages = nil
		items = append(items, item)
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].LastMessageAt.After(items[j].LastMessageAt)
	})
	if limit > 0 && len(items) > limit {
		items = items[:limit]
	}
	return items, nil
}

func (m *Memory) GetConversation(
	_ context.Context,
	orgID, userID, conversationID string,
) (domain.Conversation, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	conversation, ok := m.conversations[conversationID]
	if !ok || conversation.OrgID != orgID || conversation.UserID != userID {
		return domain.Conversation{}, ErrNotFound
	}
	conversation.Messages = append(
		[]domain.ConversationMessage(nil), m.conversationMsgs[conversationID]...,
	)
	conversation.ToolCalls = m.toolCallsForLocked(orgID, userID, conversationID)
	return cloneConversation(conversation), nil
}

func (m *Memory) toolCallsForLocked(orgID, userID, conversationID string) []domain.ToolCall {
	items := make([]domain.ToolCall, 0)
	for _, call := range m.toolCalls {
		if call.OrgID != orgID || call.UserID != userID || call.ConversationID != conversationID {
			continue
		}
		items = append(items, cloneToolCall(call))
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].CreatedAt.Before(items[j].CreatedAt)
	})
	return items
}

func cloneToolCall(call domain.ToolCall) domain.ToolCall {
	cloned := call
	cloned.Arguments = append(json.RawMessage(nil), call.Arguments...)
	if call.Result != nil {
		cloned.Result = append(json.RawMessage(nil), call.Result...)
	}
	if call.DecidedAt != nil {
		decided := *call.DecidedAt
		cloned.DecidedAt = &decided
	}
	return cloned
}

func (m *Memory) CreateToolCall(
	_ context.Context,
	orgID, userID string,
	input domain.ToolCallInput,
) (domain.ToolCall, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	conversation, ok := m.conversations[input.ConversationID]
	if !ok || conversation.OrgID != orgID || conversation.UserID != userID {
		return domain.ToolCall{}, ErrNotFound
	}
	arguments := input.Arguments
	if len(arguments) == 0 || string(arguments) == "null" {
		arguments = json.RawMessage(`{}`)
	}
	call := domain.ToolCall{
		ID:             uuid.NewString(),
		OrgID:          orgID,
		UserID:         userID,
		ConversationID: input.ConversationID,
		Tool:           input.Tool,
		Risk:           input.Risk,
		Status:         input.Status,
		Arguments:      append(json.RawMessage(nil), arguments...),
		TraceID:        input.TraceID,
		CreatedAt:      time.Now().UTC(),
	}
	m.toolCalls[call.ID] = call
	m.addAuditLocked(
		orgID, userID, "copilot.tool.request", "tool_call", call.ID, "", input.TraceID,
	)
	return cloneToolCall(call), nil
}

func (m *Memory) GetToolCall(
	_ context.Context,
	orgID, userID, toolCallID string,
) (domain.ToolCall, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	call, ok := m.toolCalls[toolCallID]
	if !ok || call.OrgID != orgID || call.UserID != userID {
		return domain.ToolCall{}, ErrNotFound
	}
	return cloneToolCall(call), nil
}

func (m *Memory) UpdateToolCall(
	_ context.Context,
	orgID, userID, toolCallID, status string,
	result json.RawMessage,
	errorMessage, traceID string,
) (domain.ToolCall, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	call, ok := m.toolCalls[toolCallID]
	if !ok || call.OrgID != orgID || call.UserID != userID {
		return domain.ToolCall{}, ErrNotFound
	}
	call.Status = status
	call.ErrorMessage = errorMessage
	call.TraceID = traceID
	if len(result) > 0 {
		call.Result = append(json.RawMessage(nil), result...)
	}
	now := time.Now().UTC()
	call.DecidedAt = &now
	m.toolCalls[toolCallID] = call
	m.addAuditLocked(
		orgID, userID, toolCallAuditAction(status), "tool_call", toolCallID, "", traceID,
	)
	return cloneToolCall(call), nil
}

func toolCallAuditAction(status string) string {
	switch status {
	case domain.ToolCallExecuted:
		return "copilot.tool.call"
	case domain.ToolCallRejected:
		return "copilot.tool.reject"
	default:
		return "copilot.tool.fail"
	}
}

func (m *Memory) CreateConversation(
	_ context.Context,
	orgID, userID, title, model, traceID string,
) (domain.Conversation, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	title = strings.TrimSpace(title)
	if title == "" {
		title = "新对话"
	}
	model = normalizeCopilotModel(model)
	now := time.Now().UTC()
	conversation := domain.Conversation{
		ID:            uuid.NewString(),
		OrgID:         orgID,
		UserID:        userID,
		Title:         title,
		Model:         model,
		LastMessageAt: now,
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	m.conversations[conversation.ID] = conversation
	m.addAuditLocked(orgID, userID, "copilot.conversation.create", "conversation", conversation.ID, "", traceID)
	return cloneConversation(conversation), nil
}

func (m *Memory) DeleteConversation(
	_ context.Context,
	orgID, userID, conversationID, traceID string,
) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	conversation, ok := m.conversations[conversationID]
	if !ok || conversation.OrgID != orgID || conversation.UserID != userID {
		return ErrNotFound
	}
	delete(m.conversations, conversationID)
	delete(m.conversationMsgs, conversationID)
	for id, call := range m.toolCalls {
		if call.ConversationID == conversationID {
			delete(m.toolCalls, id)
		}
	}
	m.addAuditLocked(orgID, userID, "copilot.conversation.delete", "conversation", conversationID, "", traceID)
	return nil
}

func (m *Memory) AppendCopilotTurn(
	_ context.Context,
	orgID, userID string,
	input domain.CopilotTurnInput,
) (domain.Conversation, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	now := time.Now().UTC()
	var conversation domain.Conversation
	if input.ConversationID == "" {
		conversation = domain.Conversation{
			ID:        uuid.NewString(),
			OrgID:     orgID,
			UserID:    userID,
			Title:     ConversationTitle(input.UserMessage),
			Model:     normalizeCopilotModel(input.Model),
			CreatedAt: now,
			UpdatedAt: now,
		}
	} else {
		existing, ok := m.conversations[input.ConversationID]
		if !ok || existing.OrgID != orgID || existing.UserID != userID {
			return domain.Conversation{}, ErrNotFound
		}
		conversation = existing
	}

	messages := m.conversationMsgs[conversation.ID]
	messages = append(messages, domain.ConversationMessage{
		ID:             uuid.NewString(),
		ConversationID: conversation.ID,
		Role:           "user",
		Content:        input.UserMessage,
		Model:          conversation.Model,
		TraceID:        input.TraceID,
		CreatedAt:      now,
	})
	if input.AssistantMessage != "" || input.ErrorCode != "" {
		messages = append(messages, domain.ConversationMessage{
			ID:               uuid.NewString(),
			ConversationID:   conversation.ID,
			Role:             "assistant",
			Content:          input.AssistantMessage,
			Model:            normalizeCopilotModel(input.Model),
			TraceID:          input.TraceID,
			PromptTokens:     input.PromptTokens,
			CompletionTokens: input.CompletionTokens,
			CostMicros:       input.CostMicros,
			ErrorCode:        input.ErrorCode,
			CreatedAt:        now,
		})
	}
	m.conversationMsgs[conversation.ID] = messages

	conversation.MessageCount = len(messages)
	conversation.PromptTokens += int64(input.PromptTokens)
	conversation.CompletionTokens += int64(input.CompletionTokens)
	conversation.CostMicros += input.CostMicros
	conversation.LastMessageAt = now
	conversation.UpdatedAt = now
	if input.Model != "" {
		conversation.Model = normalizeCopilotModel(input.Model)
	}
	m.conversations[conversation.ID] = conversation

	m.addAuditLocked(orgID, userID, "copilot.chat", "conversation", conversation.ID, "", input.TraceID)
	return cloneConversation(conversation), nil
}

func normalizeCopilotModel(model string) string {
	model = strings.TrimSpace(model)
	if model == "" {
		return "deos-fast"
	}
	return model
}
