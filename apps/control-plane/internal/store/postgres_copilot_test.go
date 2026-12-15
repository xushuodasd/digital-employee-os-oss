package store

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestPostgresCopilotConversationFlow(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	conversation, err := st.CreateConversation(
		ctx, testOrgID, testUserID, "PG 会话", "deos-fast", "pg-trace-create",
	)
	if err != nil {
		t.Fatalf("create conversation: %v", err)
	}

	updated, err := st.AppendCopilotTurn(ctx, testOrgID, testUserID, domain.CopilotTurnInput{
		ConversationID:   conversation.ID,
		Model:            "deos-reason",
		UserMessage:      "总结本周风险",
		AssistantMessage: "本周有两个风险。",
		TraceID:          "pg-trace-1",
		PromptTokens:     30,
		CompletionTokens: 12,
		CostMicros:       240,
	})
	if err != nil {
		t.Fatalf("append turn: %v", err)
	}
	if updated.MessageCount != 2 || updated.TotalTokens != 42 || updated.CostMicros != 240 {
		t.Fatalf("unexpected aggregate: %+v", updated)
	}

	detail, err := st.GetConversation(ctx, testOrgID, testUserID, conversation.ID)
	if err != nil {
		t.Fatalf("get conversation: %v", err)
	}
	if len(detail.Messages) != 2 || detail.Messages[1].Role != "assistant" {
		t.Fatalf("unexpected messages: %+v", detail.Messages)
	}

	if _, err := st.GetConversation(ctx, testOrgID, testViewerID, conversation.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("viewer should not read conversation, got %v", err)
	}
	if _, err := st.GetConversation(ctx, testOtherOrg, testUserID, conversation.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("other tenant should not read conversation, got %v", err)
	}

	list, err := st.ListConversations(ctx, testOrgID, testUserID, 10)
	if err != nil {
		t.Fatalf("list conversations: %v", err)
	}
	if len(list) != 1 {
		t.Fatalf("conversations = %d, want 1", len(list))
	}

	if err := st.DeleteConversation(ctx, testOrgID, testUserID, conversation.ID, "pg-trace-delete"); err != nil {
		t.Fatalf("delete conversation: %v", err)
	}
	if _, err := st.GetConversation(ctx, testOrgID, testUserID, conversation.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("deleted conversation should be gone, got %v", err)
	}
}

func TestPostgresCopilotToolCallFlow(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	conversation, err := st.CreateConversation(
		ctx, testOrgID, testUserID, "工具调用", "deos-fast", "pg-tool-create",
	)
	if err != nil {
		t.Fatalf("create conversation: %v", err)
	}

	call, err := st.CreateToolCall(ctx, testOrgID, testUserID, domain.ToolCallInput{
		ConversationID: conversation.ID,
		Tool:           "bids.search",
		Risk:           "low",
		Status:         domain.ToolCallPending,
		Arguments:      json.RawMessage(`{"keyword":"AI"}`),
		TraceID:        "pg-tool-1",
	})
	if err != nil {
		t.Fatalf("create tool call: %v", err)
	}
	if call.Status != domain.ToolCallPending || call.Risk != "low" {
		t.Fatalf("unexpected tool call: %+v", call)
	}

	updated, err := st.UpdateToolCall(
		ctx, testOrgID, testUserID, call.ID, domain.ToolCallExecuted,
		json.RawMessage(`{"count":1}`), "", "pg-tool-2",
	)
	if err != nil {
		t.Fatalf("update tool call: %v", err)
	}
	if updated.Status != domain.ToolCallExecuted || updated.DecidedAt == nil {
		t.Fatalf("unexpected updated call: %+v", updated)
	}
	if string(updated.Result) != `{"count": 1}` && string(updated.Result) != `{"count":1}` {
		t.Fatalf("result = %s", updated.Result)
	}

	detail, err := st.GetConversation(ctx, testOrgID, testUserID, conversation.ID)
	if err != nil {
		t.Fatalf("get conversation: %v", err)
	}
	if len(detail.ToolCalls) != 1 || detail.ToolCalls[0].ID != call.ID {
		t.Fatalf("conversation tool calls = %+v", detail.ToolCalls)
	}

	if _, err := st.GetToolCall(ctx, testOrgID, testViewerID, call.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("viewer should not read tool call, got %v", err)
	}
	if _, err := st.GetToolCall(ctx, testOtherOrg, testUserID, call.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("other tenant should not read tool call, got %v", err)
	}

	if err := st.DeleteConversation(ctx, testOrgID, testUserID, conversation.ID, "pg-tool-delete"); err != nil {
		t.Fatalf("delete conversation: %v", err)
	}
	if _, err := st.GetToolCall(ctx, testOrgID, testUserID, call.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("tool call should cascade on delete, got %v", err)
	}
}

func TestPostgresCopilotCreatesConversationOnFirstTurn(t *testing.T) {
	st, _, ctx := setupPostgres(t)

	conversation, err := st.AppendCopilotTurn(ctx, testOrgID, testUserID, domain.CopilotTurnInput{
		Model:            "deos-fast",
		UserMessage:      "帮我整理一份项目周报",
		AssistantMessage: "周报草稿已生成。",
		TraceID:          "pg-trace-new",
		PromptTokens:     8,
		CompletionTokens: 6,
		CostMicros:       80,
	})
	if err != nil {
		t.Fatalf("append first turn: %v", err)
	}
	if conversation.ID == "" || conversation.Title != "帮我整理一份项目周报" {
		t.Fatalf("unexpected conversation: %+v", conversation)
	}
	if conversation.MessageCount != 2 {
		t.Fatalf("message count = %d", conversation.MessageCount)
	}
}
