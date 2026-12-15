package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

const (
	copilotDefaultModel   = "deos-fast"
	copilotHistoryLimit   = 20
	copilotMaxMessageRune = 8000
	// copilotMaxToolRounds 限制一次问答内最多执行几轮工具，避免模型死循环。
	copilotMaxToolRounds = 3
	copilotSystemPrompt  = "你是 DEOS 数字员工 Copilot，服务于企业租户。请用中文回答，围绕标讯、审批、周报与办公协作给出可执行建议。" +
		"不要编造系统里不存在的数据；涉及合同、付款、数据导出等高风险操作时，提醒用户先在审批中心提交审批。"
)

type copilotChatRequest struct {
	ConversationID string `json:"conversationId"`
	Message        string `json:"message"`
	Model          string `json:"model"`
	Stream         *bool  `json:"stream"`
}

type copilotUsage struct {
	PromptTokens     int    `json:"promptTokens"`
	CompletionTokens int    `json:"completionTokens"`
	TotalTokens      int    `json:"totalTokens"`
	CostMicros       int64  `json:"costMicros"`
	Model            string `json:"model"`
	Upstream         string `json:"upstream,omitempty"`
	LatencyMS        int64  `json:"latencyMs,omitempty"`
}

type copilotChatResponse struct {
	ConversationID string                     `json:"conversationId"`
	Message        domain.ConversationMessage `json:"message"`
	Usage          copilotUsage               `json:"usage"`
	TraceID        string                     `json:"traceId"`
	ToolCalls      []domain.ToolCall          `json:"toolCalls,omitempty"`
}

type copilotModel struct {
	ID              string `json:"id"`
	DisplayName     string `json:"displayName"`
	MaxOutputTokens int    `json:"maxOutputTokens,omitempty"`
}

func (m *desktopHandlers) requireCopilotAccess(w http.ResponseWriter, r *http.Request) bool {
	return m.requirePermission(w, r, string(domain.PermissionCopilotUse))
}

func (m *desktopHandlers) listConversations(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	limit := parseIntDefault(r.URL.Query().Get("limit"), 30)
	if limit < 1 || limit > 100 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "limit must be between 1 and 100", traceIDFrom(r.Context()))
		return
	}
	items, err := m.store.ListConversations(r.Context(), orgID, claims.Subject, limit)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

type createConversationRequest struct {
	Title string `json:"title"`
	Model string `json:"model"`
}

func (m *desktopHandlers) createConversation(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	var req createConversationRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	title := strings.TrimSpace(req.Title)
	if len([]rune(title)) > 60 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "title must be at most 60 characters", traceIDFrom(r.Context()))
		return
	}
	model, ok := m.resolveCopilotModel(w, r, req.Model)
	if !ok {
		return
	}
	conversation, err := m.store.CreateConversation(
		r.Context(), orgID, claims.Subject, title, model, traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, conversation)
}

func (m *desktopHandlers) getConversation(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	conversationID := r.PathValue("conversationId")
	if _, err := uuid.Parse(conversationID); err != nil {
		writeError(w, http.StatusNotFound, "CONVERSATION_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	conversation, err := m.store.GetConversation(r.Context(), orgID, claims.Subject, conversationID)
	if err != nil {
		m.writeStoreError(w, r, err, "CONVERSATION_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, conversation)
}

func (m *desktopHandlers) deleteConversation(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	conversationID := r.PathValue("conversationId")
	if _, err := uuid.Parse(conversationID); err != nil {
		writeError(w, http.StatusNotFound, "CONVERSATION_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	if err := m.store.DeleteConversation(
		r.Context(), orgID, claims.Subject, conversationID, traceIDFrom(r.Context()),
	); err != nil {
		m.writeStoreError(w, r, err, "CONVERSATION_NOT_FOUND")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// listCopilotModels 代理 AI 网关的模型目录。网关不可用时返回内置清单并标记
// gatewayAvailable=false，避免前端因为依赖服务波动而无法选择模型。
func (m *desktopHandlers) listCopilotModels(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok || !m.requireCopilotAccess(w, r) {
		return
	}

	items := m.fetchCopilotModels(r)
	available := items != nil
	if !available {
		items = []copilotModel{
			{ID: "deos-fast", DisplayName: "快速摘要", MaxOutputTokens: 2048},
			{ID: "deos-reason", DisplayName: "深度推理", MaxOutputTokens: 8192},
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "gatewayAvailable": available})
}

// fetchCopilotModels returns nil when the gateway catalog cannot be read.
func (m *desktopHandlers) fetchCopilotModels(r *http.Request) []copilotModel {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, m.aiGatewayURL+"/v1/models", nil)
	if err != nil {
		return nil
	}
	token := rawTokenFrom(r.Context())
	if patPrincipalFrom(r.Context()) != nil {
		claims := claimsFrom(r.Context())
		token, _, err = m.auth.Issue(domain.LoginUser{
			ID: claims.Subject, OrgID: claims.OrgID, Roles: claims.Roles,
		})
		if err != nil {
			return nil
		}
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := m.httpClient.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}

	var payload struct {
		Data []struct {
			ID   string `json:"id"`
			Deos struct {
				DisplayName     string   `json:"display_name"`
				MaxOutputTokens int      `json:"max_output_tokens"`
				Candidates      []string `json:"candidates"`
			} `json:"deos"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&payload); err != nil || len(payload.Data) == 0 {
		return nil
	}

	items := make([]copilotModel, 0, len(payload.Data))
	for _, item := range payload.Data {
		if !modelAdapterIDPattern.MatchString(item.ID) || (item.Deos.Candidates != nil && len(item.Deos.Candidates) == 0) {
			continue
		}
		items = append(items, copilotModel{
			ID:              item.ID,
			DisplayName:     item.Deos.DisplayName,
			MaxOutputTokens: item.Deos.MaxOutputTokens,
		})
	}
	return items
}

func (m *desktopHandlers) copilotChat(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}

	var req copilotChatRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	message := strings.TrimSpace(req.Message)
	if message == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "message is required", traceIDFrom(r.Context()))
		return
	}
	if len([]rune(message)) > copilotMaxMessageRune {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "message is too long", traceIDFrom(r.Context()))
		return
	}
	model, ok := m.resolveCopilotModel(w, r, req.Model)
	if !ok {
		return
	}

	conversationID := strings.TrimSpace(req.ConversationID)
	history := make([]domain.ConversationMessage, 0)
	if conversationID == "" {
		conversation, err := m.store.CreateConversation(
			r.Context(), orgID, claims.Subject, store.ConversationTitle(message), model, traceIDFrom(r.Context()),
		)
		if err != nil {
			m.writeStoreError(w, r, err, "NOT_FOUND")
			return
		}
		conversationID = conversation.ID
	} else {
		if _, err := uuid.Parse(conversationID); err != nil {
			writeError(w, http.StatusNotFound, "CONVERSATION_NOT_FOUND", "not found", traceIDFrom(r.Context()))
			return
		}
		conversation, err := m.store.GetConversation(r.Context(), orgID, claims.Subject, conversationID)
		if err != nil {
			m.writeStoreError(w, r, err, "CONVERSATION_NOT_FOUND")
			return
		}
		history = conversation.Messages
	}

	messages := buildGatewayMessages(history, message)
	tools := gatewayToolsForRoles(claims.Roles)

	stream := true
	if req.Stream != nil {
		stream = *req.Stream
	}
	if stream {
		m.streamCopilotChat(
			w, r, orgID, claims.Subject, claims.Roles, conversationID, message, model, messages, tools,
		)
		return
	}
	m.replyCopilotChat(
		w, r, orgID, claims.Subject, claims.Roles, conversationID, message, model, messages, tools,
	)
}

// replyCopilotChat 处理非流式问答。工具循环与流式路径一致：低危工具自动执行，
// 高危工具停在 pending 等待用户确认；超过最大轮次后不再继续调用模型。
func (m *desktopHandlers) replyCopilotChat(
	w http.ResponseWriter,
	r *http.Request,
	orgID, userID string,
	roles []string,
	conversationID, message, model string,
	messages []gatewayMessage,
	tools []gatewayTool,
) {
	traceID := traceIDFrom(r.Context())
	var content strings.Builder
	var usage copilotUsage
	toolCalls := make([]domain.ToolCall, 0)
	errorCode := ""

	for round := 0; round <= copilotMaxToolRounds; round++ {
		payload := gatewayChatPayload{Model: model, Messages: messages, Tools: tools}
		resp, gerr := m.postGateway(r.Context(), rawTokenFrom(r.Context()), payload)
		if gerr != nil {
			m.writeGatewayFailure(w, r, gerr)
			return
		}

		var result gatewayChatResponse
		if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&result); err != nil {
			resp.Body.Close()
			writeError(w, http.StatusBadGateway, "AI_GATEWAY_ERROR", "invalid gateway response", traceID)
			return
		}
		resp.Body.Close()

		roundUsage := copilotUsageFromGateway(result)
		usage.PromptTokens += roundUsage.PromptTokens
		usage.CompletionTokens += roundUsage.CompletionTokens
		usage.TotalTokens += roundUsage.TotalTokens
		usage.CostMicros += roundUsage.CostMicros
		if roundUsage.Upstream != "" {
			usage.Upstream = roundUsage.Upstream
		}
		usage.LatencyMS += roundUsage.LatencyMS
		if result.Deos != nil && result.Deos.TraceID != "" {
			traceID = result.Deos.TraceID
		}
		if result.Error != nil {
			errorCode = gatewayErrorCode(result.Error)
		}
		if len(result.Choices) == 0 {
			break
		}

		roundContent := result.Choices[0].Message.Content
		content.WriteString(roundContent)
		calls := normalizeToolCalls(result.Choices[0].Message.ToolCalls)
		if len(calls) == 0 || round == copilotMaxToolRounds {
			break
		}

		messages = append(messages, gatewayMessage{
			Role: "assistant", Content: roundContent, ToolCalls: calls,
		})
		waiting := false
		for _, call := range calls {
			record, toolContent := m.resolveToolCall(
				r.Context(), orgID, userID, roles, conversationID, traceID, call,
			)
			toolCalls = append(toolCalls, record)
			if record.Status == domain.ToolCallPending {
				waiting = true
			}
			messages = append(messages, gatewayMessage{
				Role: "tool", ToolCallID: call.ID, Content: toolContent,
			})
		}
		if waiting {
			if content.Len() == 0 {
				content.WriteString(pendingToolNotice(toolCalls))
			}
			break
		}
	}

	usage.Model = model
	if usage.TotalTokens == 0 {
		usage.TotalTokens = usage.PromptTokens + usage.CompletionTokens
	}
	assistantContent := content.String()

	if _, err := m.store.AppendCopilotTurn(r.Context(), orgID, userID, domain.CopilotTurnInput{
		ConversationID:   conversationID,
		Model:            model,
		UserMessage:      message,
		AssistantMessage: assistantContent,
		TraceID:          traceID,
		PromptTokens:     usage.PromptTokens,
		CompletionTokens: usage.CompletionTokens,
		CostMicros:       usage.CostMicros,
		ErrorCode:        errorCode,
	}); err != nil {
		m.writeStoreError(w, r, err, "CONVERSATION_NOT_FOUND")
		return
	}

	writeJSON(w, http.StatusOK, copilotChatResponse{
		ConversationID: conversationID,
		Message: domain.ConversationMessage{
			ConversationID:   conversationID,
			Role:             "assistant",
			Content:          assistantContent,
			Model:            model,
			TraceID:          traceID,
			PromptTokens:     usage.PromptTokens,
			CompletionTokens: usage.CompletionTokens,
			CostMicros:       usage.CostMicros,
			ErrorCode:        errorCode,
			CreatedAt:        time.Now().UTC(),
		},
		Usage:     usage,
		TraceID:   traceID,
		ToolCalls: toolCalls,
	})
}

// normalizeToolCalls 保证每个工具调用都有 ID：上游偶尔省略 ID，
// 但 assistant.tool_calls 与 tool.tool_call_id 必须严格对应。
func normalizeToolCalls(calls []gatewayToolCall) []gatewayToolCall {
	result := make([]gatewayToolCall, 0, len(calls))
	for _, call := range calls {
		if strings.TrimSpace(call.Function.Name) == "" {
			continue
		}
		if call.Type == "" {
			call.Type = "function"
		}
		if call.ID == "" {
			call.ID = "call_" + uuid.NewString()
		}
		result = append(result, call)
	}
	return result
}

// resolveToolCall 落库并（按风险）执行一次工具调用，返回记录与回填给模型的内容。
func (m *desktopHandlers) resolveToolCall(
	ctx context.Context,
	orgID, userID string,
	roles []string,
	conversationID, traceID string,
	call gatewayToolCall,
) (domain.ToolCall, string) {
	spec, known := copilotToolByName(call.Function.Name)
	risk := toolRiskHigh
	if known {
		risk = spec.Risk
	}
	arguments := json.RawMessage(call.Function.Arguments)
	if len(arguments) == 0 || string(arguments) == "null" || !json.Valid(arguments) {
		arguments = json.RawMessage(`{}`)
	}

	record, err := m.store.CreateToolCall(ctx, orgID, userID, domain.ToolCallInput{
		ConversationID: conversationID,
		Tool:           call.Function.Name,
		Risk:           risk,
		Status:         domain.ToolCallPending,
		Arguments:      arguments,
		TraceID:        traceID,
	})
	if err != nil {
		failed := domain.ToolCall{
			ConversationID: conversationID,
			Tool:           call.Function.Name,
			Risk:           risk,
			Status:         domain.ToolCallFailed,
			Arguments:      arguments,
			ErrorMessage:   "创建工具调用记录失败",
			TraceID:        traceID,
			CreatedAt:      time.Now().UTC(),
		}
		m.logger.Error("create tool call", "err", err, "trace_id", traceID)
		return failed, string(toolFailureResult(failed.ErrorMessage))
	}

	if !known {
		return m.failToolCall(ctx, orgID, userID, record, "未知工具，已拒绝执行", traceID)
	}
	if risk == toolRiskHigh {
		return record, string(toolFailureResult("该操作需要用户确认后才会执行"))
	}

	result, runErr := m.runCopilotTool(ctx, orgID, userID, roles, record.Tool, arguments)
	if runErr != nil {
		return m.failToolCall(ctx, orgID, userID, record, storeErrorText(runErr), traceID)
	}
	updated, err := m.store.UpdateToolCall(
		ctx, orgID, userID, record.ID, domain.ToolCallExecuted, result, "", traceID,
	)
	if err != nil {
		m.logger.Error("update tool call", "err", err, "trace_id", traceID)
		return record, string(result)
	}
	return updated, string(result)
}

func (m *desktopHandlers) failToolCall(
	ctx context.Context,
	orgID, userID string,
	record domain.ToolCall,
	message, traceID string,
) (domain.ToolCall, string) {
	updated, err := m.store.UpdateToolCall(
		ctx, orgID, userID, record.ID, domain.ToolCallFailed,
		toolFailureResult(message), message, traceID,
	)
	if err != nil {
		m.logger.Error("fail tool call", "err", err, "trace_id", traceID)
		record.Status = domain.ToolCallFailed
		record.ErrorMessage = message
		return record, string(toolFailureResult(message))
	}
	return updated, string(toolFailureResult(message))
}

func pendingToolNotice(calls []domain.ToolCall) string {
	for _, call := range calls {
		if call.Status != domain.ToolCallPending {
			continue
		}
		label := call.Tool
		if spec, ok := copilotToolByName(call.Tool); ok {
			label = spec.Label
		}
		return "准备执行「" + label + "」，这是高风险操作，需要你确认后才会真正执行。"
	}
	return ""
}

func (m *desktopHandlers) streamCopilotChat(
	w http.ResponseWriter,
	r *http.Request,
	orgID, userID string,
	roles []string,
	conversationID, message, model string,
	messages []gatewayMessage,
	tools []gatewayTool,
) {
	payload := gatewayChatPayload{
		Model:         model,
		Messages:      messages,
		Tools:         tools,
		Stream:        true,
		StreamOptions: &gatewayStreamOptions{IncludeUsage: true},
	}
	resp, gerr := m.postGateway(r.Context(), rawTokenFrom(r.Context()), payload)
	if gerr != nil {
		m.writeGatewayFailure(w, r, gerr)
		return
	}

	flusher := streamFlush(w)
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	traceID := traceIDFrom(r.Context())
	if err := writeCopilotEvent(w, "meta", map[string]string{
		"conversationId": conversationID,
		"traceId":        traceID,
		"model":          model,
	}); err != nil {
		resp.Body.Close()
		return
	}
	_ = flusher()

	var content strings.Builder // 整个回合返回给用户的文本
	var usage copilotUsage      // 多轮工具调用的 token 与成本累加
	var streamErr *gatewayErrorBody
	var scanErr error
	clientGone := false

	// consume 读取一轮网关 SSE，返回本轮文本、用量、工具调用与元信息。
	consume := func(resp *http.Response) (string, copilotUsage, []gatewayToolCall, *gatewayMeta, *gatewayErrorBody) {
		var roundContent strings.Builder
		var roundUsage copilotUsage
		var meta *gatewayMeta
		var roundErr *gatewayErrorBody
		calls := make(map[int]*gatewayToolCall)

		scanner := bufio.NewScanner(resp.Body)
		scanner.Buffer(make([]byte, 64*1024), 1<<20)
		event := ""
		dataLines := make([]string, 0, 1)
		dispatch := func() {
			if len(dataLines) == 0 {
				return
			}
			data := strings.Join(dataLines, "\n")
			dataLines = dataLines[:0]
			if data == "[DONE]" {
				return
			}
			switch event {
			case "error":
				var payload gatewayErrorBody
				if err := json.Unmarshal([]byte(data), &payload); err == nil {
					roundErr = &payload
				}
			case "deos":
				var value gatewayMeta
				if err := json.Unmarshal([]byte(data), &value); err == nil {
					meta = &value
				}
			default:
				var chunk gatewayChatChunk
				if err := json.Unmarshal([]byte(data), &chunk); err != nil {
					return
				}
				if chunk.Error != nil {
					roundErr = &gatewayErrorBody{Code: chunk.Error.Code, Message: chunk.Error.Message}
					return
				}
				if chunk.Usage != nil {
					roundUsage.PromptTokens = chunk.Usage.PromptTokens
					roundUsage.CompletionTokens = chunk.Usage.CompletionTokens
					roundUsage.TotalTokens = chunk.Usage.TotalTokens
				}
				for _, choice := range chunk.Choices {
					for _, fragment := range choice.Delta.ToolCalls {
						index := 0
						if fragment.Index != nil {
							index = *fragment.Index
						}
						current, ok := calls[index]
						if !ok {
							current = &gatewayToolCall{Type: "function"}
							calls[index] = current
						}
						if fragment.ID != "" {
							current.ID = fragment.ID
						}
						if fragment.Type != "" {
							current.Type = fragment.Type
						}
						current.Function.Name += fragment.Function.Name
						current.Function.Arguments += fragment.Function.Arguments
					}
					if choice.Delta.Content == "" {
						continue
					}
					roundContent.WriteString(choice.Delta.Content)
					content.WriteString(choice.Delta.Content)
					if err := writeCopilotEvent(w, "delta", map[string]string{
						"text": choice.Delta.Content,
					}); err != nil {
						clientGone = true
						return
					}
				}
				_ = flusher()
			}
		}

		for scanner.Scan() {
			if clientGone {
				break
			}
			line := scanner.Text()
			switch {
			case line == "":
				dispatch()
				event = ""
			case strings.HasPrefix(line, "event:"):
				event = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
			case strings.HasPrefix(line, "data:"):
				dataLines = append(dataLines, strings.TrimSpace(strings.TrimPrefix(line, "data:")))
			}
			if r.Context().Err() != nil {
				clientGone = true
			}
		}
		if !clientGone {
			dispatch()
		}
		if err := scanner.Err(); err != nil && r.Context().Err() == nil {
			scanErr = err
		}
		return roundContent.String(), roundUsage, normalizeToolCalls(sortedGatewayToolCalls(calls)), meta, roundErr
	}

	for round := 0; ; round++ {
		text, roundUsage, calls, meta, roundErr := consume(resp)
		resp.Body.Close()

		usage.PromptTokens += roundUsage.PromptTokens
		usage.CompletionTokens += roundUsage.CompletionTokens
		usage.TotalTokens += roundUsage.TotalTokens
		usage.CostMicros += roundUsage.CostMicros
		if meta != nil {
			if meta.TraceID != "" {
				traceID = meta.TraceID
			}
			if meta.Upstream != "" {
				usage.Upstream = meta.Upstream
			}
			usage.LatencyMS += meta.LatencyMS
			usage.CostMicros += meta.CostMicros
		}
		if roundErr != nil {
			streamErr = roundErr
		}
		if clientGone || len(calls) == 0 || round == copilotMaxToolRounds {
			break
		}

		messages = append(messages, gatewayMessage{
			Role: "assistant", Content: text, ToolCalls: calls,
		})
		waiting := false
		pending := make([]domain.ToolCall, 0)
		for _, call := range calls {
			record, toolContent := m.resolveToolCall(
				r.Context(), orgID, userID, roles, conversationID, traceID, call,
			)
			if err := writeCopilotEvent(w, "tool_request", newToolEvent(record)); err != nil {
				clientGone = true
				break
			}
			if record.Status == domain.ToolCallPending {
				waiting = true
				pending = append(pending, record)
			} else if err := writeCopilotEvent(w, "tool_result", newToolEvent(record)); err != nil {
				clientGone = true
				break
			}
			messages = append(messages, gatewayMessage{
				Role: "tool", ToolCallID: call.ID, Content: toolContent,
			})
		}
		_ = flusher()
		if clientGone {
			break
		}
		if waiting {
			if content.Len() == 0 {
				notice := pendingToolNotice(pending)
				if notice != "" {
					content.WriteString(notice)
					_ = writeCopilotEvent(w, "delta", map[string]string{"text": notice})
					_ = flusher()
				}
			}
			break
		}

		next := gatewayChatPayload{
			Model:         model,
			Messages:      messages,
			Tools:         tools,
			Stream:        true,
			StreamOptions: &gatewayStreamOptions{IncludeUsage: true},
		}
		resp, gerr = m.postGateway(r.Context(), rawTokenFrom(r.Context()), next)
		if gerr != nil {
			streamErr = &gatewayErrorBody{Code: gerr.code, Message: gerr.message}
			break
		}
	}

	usage.Model = model
	if usage.TotalTokens == 0 {
		usage.TotalTokens = usage.PromptTokens + usage.CompletionTokens
	}

	errorCode := ""
	if streamErr != nil {
		errorCode = strings.ToLower(strings.TrimSpace(streamErr.Code))
		if errorCode == "" {
			errorCode = "upstream_error"
		}
	} else if scanErr != nil {
		errorCode = "upstream_stream_error"
	}

	if !clientGone {
		_ = writeCopilotEvent(w, "usage", usage)
		_ = flusher()
	}

	persistCtx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
	_, persistErr := m.store.AppendCopilotTurn(persistCtx, orgID, userID, domain.CopilotTurnInput{
		ConversationID:   conversationID,
		Model:            model,
		UserMessage:      message,
		AssistantMessage: content.String(),
		TraceID:          traceID,
		PromptTokens:     usage.PromptTokens,
		CompletionTokens: usage.CompletionTokens,
		CostMicros:       usage.CostMicros,
		ErrorCode:        errorCode,
	})
	cancel()

	if clientGone {
		return
	}
	if persistErr != nil {
		m.logger.Error("persist copilot turn", "err", persistErr, "trace_id", traceID)
		_ = writeCopilotEvent(w, "error", gatewayErrorBody{
			Code:    "PERSIST_FAILED",
			Message: "回复已生成，但保存会话失败",
			TraceID: traceID,
		})
	} else if streamErr != nil {
		_ = writeCopilotEvent(w, "error", gatewayErrorBody{
			Code:    streamErr.Code,
			Message: streamErr.Message,
			TraceID: traceID,
		})
	}
	_, _ = io.WriteString(w, "data: [DONE]\n\n")
	_ = flusher()
}

// sortedGatewayToolCalls 按 index 还原上游流式分片。
func sortedGatewayToolCalls(calls map[int]*gatewayToolCall) []gatewayToolCall {
	if len(calls) == 0 {
		return nil
	}
	indexes := make([]int, 0, len(calls))
	for index := range calls {
		indexes = append(indexes, index)
	}
	sort.Ints(indexes)
	result := make([]gatewayToolCall, 0, len(indexes))
	for _, index := range indexes {
		call := calls[index]
		call.Index = nil
		result = append(result, *call)
	}
	return result
}

// approveToolCall 执行一个待确认的高危工具。仅发起人本人可确认，
// 且只能确认仍处于 pending 的记录，避免重复执行。
func (m *desktopHandlers) approveToolCall(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	record, ok := m.loadPendingToolCall(w, r, orgID, claims.Subject)
	if !ok {
		return
	}

	traceID := traceIDFrom(r.Context())
	result, runErr := m.runCopilotTool(
		r.Context(), orgID, claims.Subject, claims.Roles, record.Tool, record.Arguments,
	)
	if runErr != nil {
		message := storeErrorText(runErr)
		updated, err := m.store.UpdateToolCall(
			r.Context(), orgID, claims.Subject, record.ID,
			domain.ToolCallFailed, toolFailureResult(message), message, traceID,
		)
		if err != nil {
			m.writeStoreError(w, r, err, "TOOL_CALL_NOT_FOUND")
			return
		}
		writeJSON(w, http.StatusOK, newToolEvent(updated))
		return
	}

	updated, err := m.store.UpdateToolCall(
		r.Context(), orgID, claims.Subject, record.ID,
		domain.ToolCallExecuted, result, "", traceID,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "TOOL_CALL_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, newToolEvent(updated))
}

// rejectToolCall 拒绝一个待确认的高危工具，不会执行任何写操作。
func (m *desktopHandlers) rejectToolCall(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok || !m.requireCopilotAccess(w, r) {
		return
	}
	record, ok := m.loadPendingToolCall(w, r, orgID, claims.Subject)
	if !ok {
		return
	}
	updated, err := m.store.UpdateToolCall(
		r.Context(), orgID, claims.Subject, record.ID,
		domain.ToolCallRejected, nil, "", traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "TOOL_CALL_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, newToolEvent(updated))
}

func (m *desktopHandlers) loadPendingToolCall(
	w http.ResponseWriter,
	r *http.Request,
	orgID, userID string,
) (domain.ToolCall, bool) {
	toolCallID := strings.TrimSpace(r.PathValue("toolCallId"))
	if _, err := uuid.Parse(toolCallID); err != nil {
		writeError(w, http.StatusNotFound, "TOOL_CALL_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return domain.ToolCall{}, false
	}
	record, err := m.store.GetToolCall(r.Context(), orgID, userID, toolCallID)
	if err != nil {
		m.writeStoreError(w, r, err, "TOOL_CALL_NOT_FOUND")
		return domain.ToolCall{}, false
	}
	if record.Status != domain.ToolCallPending {
		writeError(
			w, http.StatusConflict, "TOOL_CALL_NOT_PENDING",
			"tool call is not awaiting confirmation", traceIDFrom(r.Context()),
		)
		return domain.ToolCall{}, false
	}
	return record, true
}

type copilotToolEvent struct {
	ID               string          `json:"id"`
	Tool             string          `json:"tool"`
	Label            string          `json:"label,omitempty"`
	Risk             string          `json:"risk"`
	Status           string          `json:"status"`
	Arguments        json.RawMessage `json:"arguments"`
	Result           json.RawMessage `json:"result,omitempty"`
	ErrorMessage     string          `json:"errorMessage,omitempty"`
	RequiresApproval bool            `json:"requiresApproval"`
}

func newToolEvent(record domain.ToolCall) copilotToolEvent {
	label := record.Tool
	if spec, ok := copilotToolByName(record.Tool); ok {
		label = spec.Label
	}
	return copilotToolEvent{
		ID:               record.ID,
		Tool:             record.Tool,
		Label:            label,
		Risk:             record.Risk,
		Status:           record.Status,
		Arguments:        record.Arguments,
		Result:           record.Result,
		ErrorMessage:     record.ErrorMessage,
		RequiresApproval: record.Risk == toolRiskHigh,
	}
}

func buildGatewayMessages(history []domain.ConversationMessage, message string) []gatewayMessage {
	messages := make([]gatewayMessage, 0, len(history)+2)
	messages = append(messages, gatewayMessage{Role: "system", Content: copilotSystemPrompt})
	start := 0
	if len(history) > copilotHistoryLimit {
		start = len(history) - copilotHistoryLimit
	}
	for _, item := range history[start:] {
		if item.Content == "" || (item.Role != "user" && item.Role != "assistant") {
			continue
		}
		messages = append(messages, gatewayMessage{Role: item.Role, Content: item.Content})
	}
	messages = append(messages, gatewayMessage{Role: "user", Content: message})
	return messages
}

func (m *desktopHandlers) postGateway(
	ctx context.Context,
	token string,
	payload gatewayChatPayload,
) (*http.Response, *gatewayRequestError) {
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, &gatewayRequestError{status: http.StatusBadGateway, code: "AI_GATEWAY_ERROR", message: "encode request"}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.aiGatewayURL+"/v1/chat/completions", bytes.NewReader(body))
	if err != nil {
		return nil, &gatewayRequestError{status: http.StatusBadGateway, code: "AI_GATEWAY_ERROR", message: "build request"}
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)

	resp, err := m.httpClient.Do(req)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			return nil, &gatewayRequestError{status: 499, code: "CLIENT_CANCELED", message: "request canceled"}
		}
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, &gatewayRequestError{status: http.StatusGatewayTimeout, code: "AI_GATEWAY_TIMEOUT", message: "AI 网关超时"}
		}
		return nil, &gatewayRequestError{
			status: http.StatusBadGateway, code: "AI_GATEWAY_UNAVAILABLE", message: "无法连接 AI 网关，请确认服务已启动",
		}
	}
	if resp.StatusCode < 300 {
		return resp, nil
	}
	defer resp.Body.Close()
	var payloadErr gatewayErrorBody
	_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&payloadErr)
	status, code := mapGatewayError(resp.StatusCode, payloadErr.Code)
	message := payloadErr.Message
	if message == "" {
		message = "AI 网关请求失败"
	}
	return nil, &gatewayRequestError{status: status, code: code, message: message}
}

func mapGatewayError(status int, code string) (int, string) {
	switch strings.ToLower(code) {
	case "pilot_required":
		return http.StatusForbidden, "PILOT_REQUIRED"
	case "pilot_expired":
		return http.StatusForbidden, "PILOT_EXPIRED"
	case "insufficient_balance":
		return http.StatusPaymentRequired, "INSUFFICIENT_BALANCE"
	case "budget_exceeded":
		return http.StatusPaymentRequired, "BUDGET_EXCEEDED"
	case "invalid_request":
		return http.StatusBadRequest, "AI_REQUEST_INVALID"
	}
	switch status {
	case http.StatusTooManyRequests:
		return status, "AI_RATE_LIMITED"
	case http.StatusUnauthorized, http.StatusForbidden:
		return http.StatusBadGateway, "AI_GATEWAY_AUTH_FAILED"
	}
	return http.StatusBadGateway, "AI_GATEWAY_ERROR"
}

func (m *desktopHandlers) writeGatewayFailure(w http.ResponseWriter, r *http.Request, err *gatewayRequestError) {
	if err.status == 499 {
		return
	}
	writeError(w, err.status, err.code, err.message, traceIDFrom(r.Context()))
}

func (m *desktopHandlers) resolveCopilotModel(w http.ResponseWriter, r *http.Request, raw string) (string, bool) {
	id := strings.TrimSpace(raw)
	switch id {
	case "":
		return copilotDefaultModel, true
	case "deos-fast", "deos-reason":
		return id, true
	}
	trace := traceIDFrom(r.Context())
	if modelAdapterIDPattern.MatchString(id) {
		models := m.fetchCopilotModels(r)
		if models == nil {
			writeError(w, http.StatusServiceUnavailable, "AI_GATEWAY_UNAVAILABLE", "model catalog is unavailable", trace)
			return "", false
		}
		for _, model := range models {
			if model.ID == id {
				return id, true
			}
		}
	}
	writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "unsupported model", trace)
	return "", false
}

func copilotUsageFromGateway(result gatewayChatResponse) copilotUsage {
	usage := copilotUsage{
		PromptTokens:     result.Usage.PromptTokens,
		CompletionTokens: result.Usage.CompletionTokens,
		TotalTokens:      result.Usage.TotalTokens,
	}
	if result.Deos != nil {
		if result.Deos.Upstream != "" {
			usage.Upstream = result.Deos.Upstream
		}
		usage.LatencyMS = result.Deos.LatencyMS
		usage.CostMicros = result.Deos.CostMicros
		if result.Deos.Usage.TotalTokens > 0 {
			usage.PromptTokens = result.Deos.Usage.PromptTokens
			usage.CompletionTokens = result.Deos.Usage.CompletionTokens
			usage.TotalTokens = result.Deos.Usage.TotalTokens
		}
	}
	if usage.TotalTokens == 0 {
		usage.TotalTokens = usage.PromptTokens + usage.CompletionTokens
	}
	return usage
}

func gatewayErrorCode(err *gatewayAPIError) string {
	if err == nil {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(err.Code))
}

func writeCopilotEvent(w io.Writer, event string, data any) error {
	raw, err := json.Marshal(data)
	if err != nil {
		return err
	}
	if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, raw); err != nil {
		return err
	}
	return nil
}

type gatewayMessage struct {
	Role       string            `json:"role"`
	Content    string            `json:"content"`
	ToolCalls  []gatewayToolCall `json:"tool_calls,omitempty"`
	ToolCallID string            `json:"tool_call_id,omitempty"`
}

type gatewayTool struct {
	Type     string              `json:"type"`
	Function gatewayToolFunction `json:"function"`
}

type gatewayToolFunction struct {
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	Parameters  map[string]any `json:"parameters"`
}

type gatewayToolCall struct {
	Index    *int   `json:"index,omitempty"`
	ID       string `json:"id,omitempty"`
	Type     string `json:"type,omitempty"`
	Function struct {
		Name      string `json:"name,omitempty"`
		Arguments string `json:"arguments,omitempty"`
	} `json:"function"`
}

type gatewayStreamOptions struct {
	IncludeUsage bool `json:"include_usage"`
}

type gatewayChatPayload struct {
	Model         string                `json:"model"`
	Messages      []gatewayMessage      `json:"messages"`
	Stream        bool                  `json:"stream,omitempty"`
	StreamOptions *gatewayStreamOptions `json:"stream_options,omitempty"`
	Tools         []gatewayTool         `json:"tools,omitempty"`
}

type gatewayUsage struct {
	PromptTokens     int `json:"prompt_tokens"`
	CompletionTokens int `json:"completion_tokens"`
	TotalTokens      int `json:"total_tokens"`
}

type gatewayAPIError struct {
	Message string `json:"message"`
	Code    string `json:"code"`
	Type    string `json:"type"`
}

type gatewayMeta struct {
	TraceID    string       `json:"trace_id"`
	Upstream   string       `json:"upstream"`
	LatencyMS  int64        `json:"latency_ms"`
	CostMicros int64        `json:"cost_micros"`
	Usage      gatewayUsage `json:"usage"`
}

type gatewayChatResponse struct {
	Model   string `json:"model"`
	Choices []struct {
		Message      gatewayMessage `json:"message"`
		FinishReason string         `json:"finish_reason"`
	} `json:"choices"`
	Usage gatewayUsage     `json:"usage"`
	Deos  *gatewayMeta     `json:"deos"`
	Error *gatewayAPIError `json:"error"`
}

type gatewayChatChunk struct {
	Choices []struct {
		Delta struct {
			Role      string            `json:"role"`
			Content   string            `json:"content"`
			ToolCalls []gatewayToolCall `json:"tool_calls"`
		} `json:"delta"`
		FinishReason *string `json:"finish_reason"`
	} `json:"choices"`
	Usage *gatewayUsage    `json:"usage"`
	Error *gatewayAPIError `json:"error"`
}

type gatewayErrorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	TraceID string `json:"traceId,omitempty"`
}

type gatewayRequestError struct {
	status  int
	code    string
	message string
}

func (e *gatewayRequestError) Error() string {
	return e.code + ": " + e.message
}
