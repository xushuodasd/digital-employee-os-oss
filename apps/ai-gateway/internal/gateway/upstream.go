package gateway

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/deos/ai-gateway/internal/config"
)

// Upstream is a provider adapter. Implementations must return *UpstreamError
// so the router can decide retry and fallback.
type Upstream interface {
	ID() string
	Timeout() time.Duration
	Chat(ctx context.Context, model string, req *ChatRequest) (*Result, error)
	ChatStream(ctx context.Context, model string, req *ChatRequest, sink StreamSink) (*Result, error)
}

const maxUpstreamErrorBody = 4096

// OpenAI adapts any OpenAI-compatible chat completions endpoint.
type OpenAI struct {
	id      string
	baseURL string
	apiKey  string
	timeout time.Duration
	client  *http.Client
}

func NewOpenAI(u config.Upstream) *OpenAI {
	return &OpenAI{
		id:      u.ID,
		baseURL: strings.TrimRight(u.BaseURL, "/"),
		apiKey:  u.APIKey,
		timeout: u.Timeout(),
		client:  &http.Client{},
	}
}

func (o *OpenAI) ID() string { return o.id }

func (o *OpenAI) Timeout() time.Duration { return o.timeout }

func (o *OpenAI) Chat(ctx context.Context, model string, req *ChatRequest) (*Result, error) {
	payload := *req
	payload.Model = model
	payload.Stream = false
	payload.StreamOptions = nil

	resp, err := o.do(ctx, &payload, false)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var body ChatResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&body); err != nil {
		return nil, &UpstreamError{Kind: kindBadResponse, Message: "decode completion", Err: err}
	}
	if len(body.Choices) == 0 {
		return nil, &UpstreamError{Kind: kindBadResponse, Message: "empty choices"}
	}
	body.Usage.Normalize()
	choice := body.Choices[0]
	return &Result{
		ID:           body.ID,
		Model:        body.Model,
		Created:      body.Created,
		Content:      choice.Message.Content,
		FinishReason: choice.FinishReason,
		Usage:        body.Usage,
		ToolCalls:    choice.Message.ToolCalls,
	}, nil
}

func (o *OpenAI) ChatStream(ctx context.Context, model string, req *ChatRequest, sink StreamSink) (*Result, error) {
	payload := *req
	payload.Model = model
	payload.Stream = true
	payload.StreamOptions = &StreamOptions{IncludeUsage: true}

	resp, err := o.do(ctx, &payload, true)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	result := &Result{Model: model}
	var content strings.Builder
	// Tool calls stream as fragments keyed by index; names and arguments are
	// concatenated in arrival order.
	toolCalls := make(map[int]*ToolCall)
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" {
			continue
		}
		if data == "[DONE]" {
			break
		}
		var chunk ChatChunk
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			return nil, &UpstreamError{Kind: kindBadResponse, Message: "decode stream chunk", Err: err}
		}
		if chunk.Error != nil {
			return nil, &UpstreamError{Kind: kindBadResponse, Message: chunk.Error.Message}
		}
		if chunk.ID != "" {
			result.ID = chunk.ID
		}
		if chunk.Model != "" {
			result.Model = chunk.Model
		}
		if chunk.Usage != nil {
			chunk.Usage.Normalize()
			result.Usage = *chunk.Usage
		}
		if len(chunk.Choices) == 0 {
			// Usage-only chunk: captured above, not forwarded.
			continue
		}
		choice := chunk.Choices[0]
		if choice.FinishReason != nil && *choice.FinishReason != "" {
			result.FinishReason = *choice.FinishReason
		}
		content.WriteString(choice.Delta.Content)
		for _, fragment := range choice.Delta.ToolCalls {
			index := 0
			if fragment.Index != nil {
				index = *fragment.Index
			}
			current, ok := toolCalls[index]
			if !ok {
				current = &ToolCall{Type: "function"}
				toolCalls[index] = current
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
		if err := sink(chunk); err != nil {
			return nil, &UpstreamError{Kind: kindCanceled, Message: "client closed stream", Err: err}
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, transportError(err)
	}
	result.Content = content.String()
	result.ToolCalls = sortedToolCalls(toolCalls)
	result.Usage.Normalize()
	return result, nil
}

func sortedToolCalls(calls map[int]*ToolCall) []ToolCall {
	if len(calls) == 0 {
		return nil
	}
	indexes := make([]int, 0, len(calls))
	for index := range calls {
		indexes = append(indexes, index)
	}
	sort.Ints(indexes)
	result := make([]ToolCall, 0, len(indexes))
	for _, index := range indexes {
		call := calls[index]
		// Index is not meaningful outside the delta stream.
		call.Index = nil
		result = append(result, *call)
	}
	return result
}

func (o *OpenAI) do(ctx context.Context, payload *ChatRequest, stream bool) (*http.Response, error) {
	var requestBody any = payload
	if payload.maxTokensField == config.MaxCompletionTokensField {
		request := *payload
		request.MaxTokens = 0
		requestBody = struct {
			*ChatRequest
			MaxCompletionTokens int `json:"max_completion_tokens"`
		}{ChatRequest: &request, MaxCompletionTokens: payload.MaxTokens}
	}
	raw, err := json.Marshal(requestBody)
	if err != nil {
		return nil, &UpstreamError{Kind: kindBadResponse, Message: "encode request", Err: err}
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, o.baseURL+"/chat/completions", bytes.NewReader(raw))
	if err != nil {
		return nil, &UpstreamError{Kind: kindBadResponse, Message: "build request", Err: err}
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+o.apiKey)
	if stream {
		httpReq.Header.Set("Accept", "text/event-stream")
	}

	resp, err := o.client.Do(httpReq)
	if err != nil {
		return nil, transportError(err)
	}
	if resp.StatusCode != http.StatusOK {
		defer resp.Body.Close()
		body, _ := io.ReadAll(io.LimitReader(resp.Body, maxUpstreamErrorBody))
		return nil, httpError(resp.StatusCode, body)
	}
	return resp, nil
}

func transportError(err error) *UpstreamError {
	if errors.Is(err, context.DeadlineExceeded) {
		return &UpstreamError{Kind: kindTimeout, Message: "upstream timeout", Retryable: true, Err: err}
	}
	if errors.Is(err, context.Canceled) {
		return &UpstreamError{Kind: kindCanceled, Message: "request canceled", Err: err}
	}
	return &UpstreamError{Kind: kindNetwork, Message: "upstream network error", Retryable: true, Err: err}
}

func httpError(status int, body []byte) *UpstreamError {
	message := upstreamErrorMessage(body)
	switch {
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return &UpstreamError{Kind: kindAuth, Status: status, Message: message}
	case status == http.StatusRequestTimeout || status == http.StatusGatewayTimeout:
		return &UpstreamError{Kind: kindTimeout, Status: status, Message: message, Retryable: true}
	case status == http.StatusTooManyRequests:
		return &UpstreamError{Kind: kindRateLimit, Status: status, Message: message, Retryable: true}
	case status >= 500:
		return &UpstreamError{Kind: kindServer, Status: status, Message: message, Retryable: true}
	default:
		return &UpstreamError{Kind: kindBadResponse, Status: status, Message: message}
	}
}

func upstreamErrorMessage(body []byte) string {
	var envelope struct {
		Error APIError `json:"error"`
	}
	if err := json.Unmarshal(body, &envelope); err == nil && envelope.Error.Message != "" {
		return truncate(envelope.Error.Message, 256)
	}
	return truncate(string(body), 256)
}

// Mock is a deterministic local upstream. It keeps the gateway usable without
// any real model credentials and is the default fallback in dev.
type Mock struct {
	id      string
	latency time.Duration
}

func NewMock(u config.Upstream) *Mock {
	return &Mock{id: u.ID, latency: time.Duration(u.LatencyMS) * time.Millisecond}
}

func (m *Mock) ID() string { return m.id }

func (m *Mock) Timeout() time.Duration { return 5 * time.Second }

func (m *Mock) Chat(ctx context.Context, model string, req *ChatRequest) (*Result, error) {
	if err := m.wait(ctx); err != nil {
		return nil, err
	}
	if call := mockToolCall(req); call != nil {
		return &Result{
			ID:           "chatcmpl-mock",
			Model:        model,
			Created:      time.Now().Unix(),
			FinishReason: "tool_calls",
			ToolCalls:    []ToolCall{*call},
			Usage:        mockUsage(req.Messages, call.Function.Arguments),
		}, nil
	}
	content := mockContent(req.Messages)
	return &Result{
		ID:           "chatcmpl-mock",
		Model:        model,
		Created:      time.Now().Unix(),
		Content:      content,
		FinishReason: "stop",
		Usage:        mockUsage(req.Messages, content),
	}, nil
}

func (m *Mock) ChatStream(ctx context.Context, model string, req *ChatRequest, sink StreamSink) (*Result, error) {
	if err := m.wait(ctx); err != nil {
		return nil, err
	}
	created := time.Now().Unix()

	role := ChatChunk{
		ID:      "chatcmpl-mock",
		Object:  "chat.completion.chunk",
		Created: created,
		Model:   model,
		Choices: []ChunkChoice{{Index: 0, Delta: Delta{Role: "assistant"}}},
	}
	if err := sink(role); err != nil {
		return nil, &UpstreamError{Kind: kindCanceled, Message: "client closed stream", Err: err}
	}

	if call := mockToolCall(req); call != nil {
		index := 0
		call.Index = &index
		toolChunk := ChatChunk{
			ID:      "chatcmpl-mock",
			Object:  "chat.completion.chunk",
			Created: created,
			Model:   model,
			Choices: []ChunkChoice{{Index: 0, Delta: Delta{ToolCalls: []ToolCall{*call}}}},
		}
		if err := sink(toolChunk); err != nil {
			return nil, &UpstreamError{Kind: kindCanceled, Message: "client closed stream", Err: err}
		}
		finish := "tool_calls"
		last := ChatChunk{
			ID:      "chatcmpl-mock",
			Object:  "chat.completion.chunk",
			Created: created,
			Model:   model,
			Choices: []ChunkChoice{{Index: 0, Delta: Delta{}, FinishReason: &finish}},
		}
		if err := sink(last); err != nil {
			return nil, &UpstreamError{Kind: kindCanceled, Message: "client closed stream", Err: err}
		}
		call.Index = nil
		return &Result{
			ID:           "chatcmpl-mock",
			Model:        model,
			Created:      created,
			FinishReason: finish,
			ToolCalls:    []ToolCall{*call},
			Usage:        mockUsage(req.Messages, call.Function.Arguments),
		}, nil
	}

	content := mockContent(req.Messages)

	runes := []rune(content)
	for start := 0; start < len(runes); start += 8 {
		end := start + 8
		if end > len(runes) {
			end = len(runes)
		}
		chunk := ChatChunk{
			ID:      "chatcmpl-mock",
			Object:  "chat.completion.chunk",
			Created: created,
			Model:   model,
			Choices: []ChunkChoice{{Index: 0, Delta: Delta{Content: string(runes[start:end])}}},
		}
		if err := sink(chunk); err != nil {
			return nil, &UpstreamError{Kind: kindCanceled, Message: "client closed stream", Err: err}
		}
	}

	stop := "stop"
	last := ChatChunk{
		ID:      "chatcmpl-mock",
		Object:  "chat.completion.chunk",
		Created: created,
		Model:   model,
		Choices: []ChunkChoice{{Index: 0, Delta: Delta{}, FinishReason: &stop}},
	}
	if err := sink(last); err != nil {
		return nil, &UpstreamError{Kind: kindCanceled, Message: "client closed stream", Err: err}
	}

	return &Result{
		ID:           "chatcmpl-mock",
		Model:        model,
		Created:      created,
		Content:      content,
		FinishReason: stop,
		Usage:        mockUsage(req.Messages, content),
	}, nil
}

func (m *Mock) wait(ctx context.Context) error {
	if m.latency <= 0 {
		return nil
	}
	timer := time.NewTimer(m.latency)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return transportError(ctx.Err())
	case <-timer.C:
		return nil
	}
}

// mockToolCall deterministically maps Chinese intent keywords to offered
// tools. It makes the offline dev stack and E2E tests exercise the same tool
// loop as a real model without needing credentials.
func mockToolCall(req *ChatRequest) *ToolCall {
	if len(req.Tools) == 0 {
		return nil
	}
	if strings.Contains(strings.ToLower(string(req.ToolChoice)), "none") {
		return nil
	}
	if len(req.Messages) > 0 {
		last := req.Messages[len(req.Messages)-1]
		if last.Role == "tool" || len(last.ToolCalls) > 0 {
			return nil
		}
	}
	offered := make(map[string]bool)
	var tools []struct {
		Function struct {
			Name string `json:"name"`
		} `json:"function"`
	}
	if err := json.Unmarshal(req.Tools, &tools); err != nil {
		return nil
	}
	for _, tool := range tools {
		offered[tool.Function.Name] = true
	}

	prompt := strings.ToLower(lastUserContent(req.Messages))
	rules := []struct {
		keywords []string
		name     string
		args     string
	}{
		{[]string{"关注", "跟进"}, "bids.follow", `{"bidId":"demo-notice-001","status":"following","note":"Copilot 建议关注"}`},
		{[]string{"周报", "演示", "幻灯片", "ppt"}, "decks.create", `{"title":"Copilot 自动生成演示稿","theme":"default","slides":[{"title":"本周进展","bullets":["标讯跟踪 12 条","审批协同 3 项","AI 用量与成本"]},{"title":"下周计划","bullets":["重点标讯跟进","风险项复盘"]}]}`},
		{[]string{"审批"}, "approvals.list", `{"limit":5}`},
		{[]string{"标讯", "查", "搜索", "找"}, "bids.search", `{"keyword":"AI","limit":5}`},
	}
	for _, rule := range rules {
		if !offered[rule.name] {
			continue
		}
		for _, keyword := range rule.keywords {
			if strings.Contains(prompt, keyword) {
				return &ToolCall{
					ID:   "call_" + strings.ReplaceAll(rule.name, ".", "_"),
					Type: "function",
					Function: ToolFunction{
						Name:      rule.name,
						Arguments: rule.args,
					},
				}
			}
		}
	}
	return nil
}

func lastUserContent(messages []Message) string {
	for index := len(messages) - 1; index >= 0; index-- {
		if messages[index].Role == "user" {
			return messages[index].Content
		}
	}
	return ""
}

func mockContent(messages []Message) string {
	if len(messages) > 0 && messages[len(messages)-1].Role == "tool" {
		return "工具执行完成，结果已整理。"
	}
	for i := len(messages) - 1; i >= 0; i-- {
		if messages[i].Role == "user" {
			prompt := truncate(messages[i].Content, 80)
			if prompt == "" {
				break
			}
			return "（模拟回复）" + prompt
		}
	}
	return "（模拟回复）已收到请求。"
}

func mockUsage(messages []Message, content string) Usage {
	prompt := 0
	for _, message := range messages {
		prompt += 4 + utf8.RuneCountInString(message.Content)/4
	}
	completion := utf8.RuneCountInString(content)/4 + 1
	return Usage{PromptTokens: prompt, CompletionTokens: completion, TotalTokens: prompt + completion}
}
