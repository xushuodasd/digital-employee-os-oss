package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

const conversationColumns = `id, org_id, user_id, title, model, message_count,
	prompt_tokens, completion_tokens, cost_micros,
	last_message_at, created_at, updated_at`

func scanConversation(row pgx.Row) (domain.Conversation, error) {
	var conversation domain.Conversation
	err := row.Scan(
		&conversation.ID,
		&conversation.OrgID,
		&conversation.UserID,
		&conversation.Title,
		&conversation.Model,
		&conversation.MessageCount,
		&conversation.PromptTokens,
		&conversation.CompletionTokens,
		&conversation.CostMicros,
		&conversation.LastMessageAt,
		&conversation.CreatedAt,
		&conversation.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.Conversation{}, ErrNotFound
	}
	if err != nil {
		return domain.Conversation{}, err
	}
	conversation.TotalTokens = conversation.PromptTokens + conversation.CompletionTokens
	return conversation, nil
}

func (p *Postgres) ListConversations(
	ctx context.Context,
	orgID, userID string,
	limit int,
) ([]domain.Conversation, error) {
	items := make([]domain.Conversation, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT `+conversationColumns+`
			FROM copilot_conversations
			WHERE org_id = $1 AND user_id = $2
			ORDER BY last_message_at DESC
			LIMIT $3
		`, orgID, userID, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			conversation, err := scanConversation(rows)
			if err != nil {
				return err
			}
			items = append(items, conversation)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list conversations: %w", err)
	}
	return items, nil
}

func (p *Postgres) GetConversation(
	ctx context.Context,
	orgID, userID, conversationID string,
) (domain.Conversation, error) {
	var conversation domain.Conversation
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		conversation, err = scanConversation(tx.QueryRow(ctx, `
			SELECT `+conversationColumns+`
			FROM copilot_conversations
			WHERE id = $1 AND org_id = $2 AND user_id = $3
		`, conversationID, orgID, userID))
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `
			SELECT id, conversation_id, role, content, model, trace_id,
			       prompt_tokens, completion_tokens, cost_micros, error_code, created_at
			FROM copilot_messages
			WHERE conversation_id = $1 AND org_id = $2 AND user_id = $3
			ORDER BY seq
		`, conversationID, orgID, userID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var message domain.ConversationMessage
			if err := rows.Scan(
				&message.ID,
				&message.ConversationID,
				&message.Role,
				&message.Content,
				&message.Model,
				&message.TraceID,
				&message.PromptTokens,
				&message.CompletionTokens,
				&message.CostMicros,
				&message.ErrorCode,
				&message.CreatedAt,
			); err != nil {
				return err
			}
			conversation.Messages = append(conversation.Messages, message)
		}
		if err := rows.Err(); err != nil {
			return err
		}

		toolRows, err := tx.Query(ctx, `
			SELECT `+toolCallColumns+`
			FROM copilot_tool_calls
			WHERE conversation_id = $1 AND org_id = $2 AND user_id = $3
			ORDER BY created_at
		`, conversationID, orgID, userID)
		if err != nil {
			return err
		}
		defer toolRows.Close()
		for toolRows.Next() {
			call, err := scanToolCall(toolRows)
			if err != nil {
				return err
			}
			conversation.ToolCalls = append(conversation.ToolCalls, call)
		}
		return toolRows.Err()
	})
	if errors.Is(err, ErrNotFound) {
		return domain.Conversation{}, ErrNotFound
	}
	if err != nil {
		return domain.Conversation{}, fmt.Errorf("get conversation: %w", err)
	}
	return conversation, nil
}

func (p *Postgres) CreateConversation(
	ctx context.Context,
	orgID, userID, title, model, traceID string,
) (domain.Conversation, error) {
	title = strings.TrimSpace(title)
	if title == "" {
		title = "新对话"
	}
	model = normalizeCopilotModel(model)

	var conversation domain.Conversation
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		conversation, err = scanConversation(tx.QueryRow(ctx, `
			INSERT INTO copilot_conversations (org_id, user_id, title, model)
			VALUES ($1, $2, $3, $4)
			RETURNING `+conversationColumns,
			orgID, userID, title, model,
		))
		if err != nil {
			return err
		}
		return insertAudit(
			ctx, tx, orgID, userID,
			"copilot.conversation.create", "conversation", conversation.ID, "", traceID,
		)
	})
	if err != nil {
		return domain.Conversation{}, fmt.Errorf("create conversation: %w", err)
	}
	return conversation, nil
}

func (p *Postgres) DeleteConversation(
	ctx context.Context,
	orgID, userID, conversationID, traceID string,
) error {
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			DELETE FROM copilot_conversations
			WHERE id = $1 AND org_id = $2 AND user_id = $3
		`, conversationID, orgID, userID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return insertAudit(
			ctx, tx, orgID, userID,
			"copilot.conversation.delete", "conversation", conversationID, "", traceID,
		)
	})
	if errors.Is(err, ErrNotFound) {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("delete conversation: %w", err)
	}
	return nil
}

func (p *Postgres) AppendCopilotTurn(
	ctx context.Context,
	orgID, userID string,
	input domain.CopilotTurnInput,
) (domain.Conversation, error) {
	model := normalizeCopilotModel(input.Model)
	var conversation domain.Conversation

	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		if input.ConversationID == "" {
			conversation, err = scanConversation(tx.QueryRow(ctx, `
				INSERT INTO copilot_conversations (org_id, user_id, title, model)
				VALUES ($1, $2, $3, $4)
				RETURNING `+conversationColumns,
				orgID, userID, ConversationTitle(input.UserMessage), model,
			))
			if err != nil {
				return err
			}
		} else {
			conversation, err = scanConversation(tx.QueryRow(ctx, `
				SELECT `+conversationColumns+`
				FROM copilot_conversations
				WHERE id = $1 AND org_id = $2 AND user_id = $3
				FOR UPDATE
			`, input.ConversationID, orgID, userID))
			if err != nil {
				return err
			}
		}

		if _, err := tx.Exec(ctx, `
			INSERT INTO copilot_messages
				(conversation_id, org_id, user_id, role, content, model, trace_id)
			VALUES ($1, $2, $3, 'user', $4, $5, $6)
		`, conversation.ID, orgID, userID, input.UserMessage, model, input.TraceID); err != nil {
			return err
		}

		added := 1
		if input.AssistantMessage != "" || input.ErrorCode != "" {
			if _, err := tx.Exec(ctx, `
				INSERT INTO copilot_messages
					(conversation_id, org_id, user_id, role, content, model, trace_id,
					 prompt_tokens, completion_tokens, cost_micros, error_code)
				VALUES ($1, $2, $3, 'assistant', $4, $5, $6, $7, $8, $9, $10)
			`, conversation.ID, orgID, userID, input.AssistantMessage, model, input.TraceID,
				input.PromptTokens, input.CompletionTokens, input.CostMicros, input.ErrorCode,
			); err != nil {
				return err
			}
			added = 2
		}

		conversation, err = scanConversation(tx.QueryRow(ctx, `
			UPDATE copilot_conversations
			SET message_count = message_count + $2,
			    prompt_tokens = prompt_tokens + $3,
			    completion_tokens = completion_tokens + $4,
			    cost_micros = cost_micros + $5,
			    model = $6,
			    last_message_at = now(),
			    updated_at = now()
			WHERE id = $1 AND org_id = $7 AND user_id = $8
			RETURNING `+conversationColumns,
			conversation.ID, added, input.PromptTokens, input.CompletionTokens,
			input.CostMicros, model, orgID, userID,
		))
		if err != nil {
			return err
		}
		return insertAudit(
			ctx, tx, orgID, userID,
			"copilot.chat", "conversation", conversation.ID, "", input.TraceID,
		)
	})
	if errors.Is(err, ErrNotFound) {
		return domain.Conversation{}, ErrNotFound
	}
	if err != nil {
		return domain.Conversation{}, fmt.Errorf("append copilot turn: %w", err)
	}
	return conversation, nil
}

const toolCallColumns = `id, org_id, user_id, conversation_id, tool, risk, status,
	arguments, result, error_message, trace_id, created_at, decided_at`

func scanToolCall(row pgx.Row) (domain.ToolCall, error) {
	var call domain.ToolCall
	var arguments, result []byte
	err := row.Scan(
		&call.ID,
		&call.OrgID,
		&call.UserID,
		&call.ConversationID,
		&call.Tool,
		&call.Risk,
		&call.Status,
		&arguments,
		&result,
		&call.ErrorMessage,
		&call.TraceID,
		&call.CreatedAt,
		&call.DecidedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.ToolCall{}, ErrNotFound
	}
	if err != nil {
		return domain.ToolCall{}, err
	}
	call.Arguments = json.RawMessage(arguments)
	if len(result) > 0 {
		call.Result = json.RawMessage(result)
	}
	return call, nil
}

func (p *Postgres) CreateToolCall(
	ctx context.Context,
	orgID, userID string,
	input domain.ToolCallInput,
) (domain.ToolCall, error) {
	arguments := input.Arguments
	if len(arguments) == 0 || string(arguments) == "null" {
		arguments = json.RawMessage(`{}`)
	}

	var call domain.ToolCall
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM copilot_conversations
				WHERE id = $1 AND org_id = $2 AND user_id = $3
			)
		`, input.ConversationID, orgID, userID).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return ErrNotFound
		}

		var err error
		call, err = scanToolCall(tx.QueryRow(ctx, `
			INSERT INTO copilot_tool_calls
				(org_id, user_id, conversation_id, tool, risk, status, arguments, trace_id)
			VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
			RETURNING `+toolCallColumns,
			orgID, userID, input.ConversationID, input.Tool, input.Risk,
			input.Status, string(arguments), input.TraceID,
		))
		if err != nil {
			return err
		}
		return insertAudit(
			ctx, tx, orgID, userID,
			"copilot.tool.request", "tool_call", call.ID, "", input.TraceID,
		)
	})
	if errors.Is(err, ErrNotFound) {
		return domain.ToolCall{}, ErrNotFound
	}
	if err != nil {
		return domain.ToolCall{}, fmt.Errorf("create tool call: %w", err)
	}
	return call, nil
}

func (p *Postgres) GetToolCall(
	ctx context.Context,
	orgID, userID, toolCallID string,
) (domain.ToolCall, error) {
	var call domain.ToolCall
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		call, err = scanToolCall(tx.QueryRow(ctx, `
			SELECT `+toolCallColumns+`
			FROM copilot_tool_calls
			WHERE id = $1 AND org_id = $2 AND user_id = $3
		`, toolCallID, orgID, userID))
		return err
	})
	if errors.Is(err, ErrNotFound) {
		return domain.ToolCall{}, ErrNotFound
	}
	if err != nil {
		return domain.ToolCall{}, fmt.Errorf("get tool call: %w", err)
	}
	return call, nil
}

func (p *Postgres) UpdateToolCall(
	ctx context.Context,
	orgID, userID, toolCallID, status string,
	result json.RawMessage,
	errorMessage, traceID string,
) (domain.ToolCall, error) {
	var resultArg any
	if len(result) > 0 {
		resultArg = string(result)
	}

	var call domain.ToolCall
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		call, err = scanToolCall(tx.QueryRow(ctx, `
			UPDATE copilot_tool_calls
			SET status = $4,
			    result = $5::jsonb,
			    error_message = $6,
			    trace_id = $7,
			    decided_at = now()
			WHERE id = $1 AND org_id = $2 AND user_id = $3
			RETURNING `+toolCallColumns,
			toolCallID, orgID, userID, status, resultArg, errorMessage, traceID,
		))
		if err != nil {
			return err
		}
		return insertAudit(
			ctx, tx, orgID, userID,
			toolCallAuditAction(status), "tool_call", toolCallID, "", traceID,
		)
	})
	if errors.Is(err, ErrNotFound) {
		return domain.ToolCall{}, ErrNotFound
	}
	if err != nil {
		return domain.ToolCall{}, fmt.Errorf("update tool call: %w", err)
	}
	return call, nil
}
