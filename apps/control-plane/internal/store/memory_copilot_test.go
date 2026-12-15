package store

import (
	"context"
	"errors"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestMemoryCopilotConversationLifecycle(t *testing.T) {
	ctx := context.Background()
	memory := NewMemory()

	orgID := "00000000-0000-0000-0000-000000000001"
	ownerID := "00000000-0000-0000-0000-000000000002"
	otherID := "00000000-0000-0000-0000-000000000003"

	conversation, err := memory.CreateConversation(ctx, orgID, ownerID, "测试会话", "deos-fast", "trace-create")
	if err != nil {
		t.Fatalf("create conversation: %v", err)
	}
	if conversation.Title != "测试会话" || conversation.Model != "deos-fast" {
		t.Fatalf("unexpected conversation: %+v", conversation)
	}

	updated, err := memory.AppendCopilotTurn(ctx, orgID, ownerID, domain.CopilotTurnInput{
		ConversationID:   conversation.ID,
		Model:            "deos-reason",
		UserMessage:      "帮我总结本周标讯",
		AssistantMessage: "本周新增 12 条标讯。",
		TraceID:          "trace-1",
		PromptTokens:     120,
		CompletionTokens: 40,
		CostMicros:       560,
	})
	if err != nil {
		t.Fatalf("append turn: %v", err)
	}
	if updated.MessageCount != 2 || updated.TotalTokens != 160 || updated.CostMicros != 560 {
		t.Fatalf("unexpected aggregate: %+v", updated)
	}

	detail, err := memory.GetConversation(ctx, orgID, ownerID, conversation.ID)
	if err != nil {
		t.Fatalf("get conversation: %v", err)
	}
	if len(detail.Messages) != 2 {
		t.Fatalf("messages = %d, want 2", len(detail.Messages))
	}
	if detail.Messages[0].Role != "user" || detail.Messages[1].Role != "assistant" {
		t.Fatalf("unexpected roles: %+v", detail.Messages)
	}

	if _, err := memory.GetConversation(ctx, orgID, otherID, conversation.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("other user should not read conversation, got %v", err)
	}
	if _, err := memory.AppendCopilotTurn(ctx, orgID, otherID, domain.CopilotTurnInput{
		ConversationID: conversation.ID,
		UserMessage:    "越权写入",
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("other user should not append, got %v", err)
	}

	list, err := memory.ListConversations(ctx, orgID, ownerID, 10)
	if err != nil {
		t.Fatalf("list conversations: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("owner conversations = %d, want 2 (seed + created)", len(list))
	}

	if err := memory.DeleteConversation(ctx, orgID, otherID, conversation.ID, "trace-x"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("other user should not delete, got %v", err)
	}
	if err := memory.DeleteConversation(ctx, orgID, ownerID, conversation.ID, "trace-delete"); err != nil {
		t.Fatalf("delete conversation: %v", err)
	}
	if _, err := memory.GetConversation(ctx, orgID, ownerID, conversation.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("deleted conversation should be gone, got %v", err)
	}
}

func TestMemoryCopilotChatCreatesConversation(t *testing.T) {
	ctx := context.Background()
	memory := NewMemory()
	orgID := "00000000-0000-0000-0000-000000000001"
	ownerID := "00000000-0000-0000-0000-000000000002"

	conversation, err := memory.AppendCopilotTurn(ctx, orgID, ownerID, domain.CopilotTurnInput{
		Model:            "deos-fast",
		UserMessage:      "帮我起草一份周报，包含风险与下周计划",
		AssistantMessage: "草稿如下。",
		TraceID:          "trace-new",
		PromptTokens:     10,
		CompletionTokens: 5,
		CostMicros:       60,
	})
	if err != nil {
		t.Fatalf("append new turn: %v", err)
	}
	if conversation.ID == "" {
		t.Fatal("conversation id is empty")
	}
	if conversation.Title != "帮我起草一份周报，包含风险与下周计划" {
		t.Fatalf("title = %q", conversation.Title)
	}
	if conversation.MessageCount != 2 {
		t.Fatalf("message count = %d", conversation.MessageCount)
	}
}
