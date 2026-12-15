package gateway

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/deos/ai-gateway/internal/config"
)

const maxOfficialUpstreamBody = 24 << 20
const maxOfficialSearchCalls = 8
const qwenMultimodalPath = "/api/v1/services/aigc/multimodal-generation/generation"
const officialToolsHeaderTimeout = 90 * time.Second
const officialToolsAttemptTimeout = 120 * time.Second

func newOfficialHTTPClient() *http.Client {
	dialer := &net.Dialer{Timeout: 8 * time.Second, KeepAlive: 30 * time.Second}
	client := &http.Client{
		Transport: &http.Transport{
			ForceAttemptHTTP2:     true,
			TLSHandshakeTimeout:   10 * time.Second,
			IdleConnTimeout:       60 * time.Second,
			MaxIdleConnsPerHost:   16,
			ResponseHeaderTimeout: 30 * time.Second,
			DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
				host, port, err := net.SplitHostPort(address)
				if err != nil {
					return nil, errors.New("invalid upstream address")
				}
				var addresses []netip.Addr
				if ip, parseErr := netip.ParseAddr(host); parseErr == nil {
					addresses = []netip.Addr{ip.Unmap()}
				} else {
					addresses, err = net.DefaultResolver.LookupNetIP(ctx, "ip", host)
					if err != nil {
						return nil, errors.New("unable to resolve upstream address")
					}
				}
				var dialErr = errors.New("upstream must resolve to a public address")
				for _, ip := range addresses {
					if !publicUpstreamIP(ip.Unmap()) {
						continue
					}
					var conn net.Conn
					conn, dialErr = dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
					if dialErr == nil {
						return conn, nil
					}
				}
				return nil, dialErr
			},
		},
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
	}
	base := client.Transport.(*http.Transport)
	configureOfficialTransport(base)
	// Reuse the same hardened dialer and proxy settings for both pools.
	tools := base.Clone()
	tools.ResponseHeaderTimeout = officialToolsHeaderTimeout
	client.Transport = &officialTransport{Transport: base, tools: tools}
	return client
}

type officialTransport struct {
	*http.Transport
	tools *http.Transport
}

func (t *officialTransport) CloseIdleConnections() {
	t.Transport.CloseIdleConnections()
	t.tools.CloseIdleConnections()
}

func officialToolsHTTPClient(client *http.Client) *http.Client {
	transport, ok := client.Transport.(*officialTransport)
	if !ok {
		return client
	}
	toolsClient := *client
	toolsClient.Transport = transport.tools
	return &toolsClient
}

var nonPublicUpstreamRanges = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("64:ff9b::/96"),
	netip.MustParsePrefix("64:ff9b:1::/48"),
	netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"),
}

func publicUpstreamIP(ip netip.Addr) bool {
	return ip.IsGlobalUnicast() && !ip.IsPrivate() &&
		!slices.ContainsFunc(nonPublicUpstreamRanges, func(r netip.Prefix) bool { return r.Contains(ip) })
}

type nativeUpstream struct {
	target         config.OfficialTarget
	client         *http.Client
	attemptTimeout time.Duration
}

func (n nativeUpstream) ID() string { return n.target.ID }

func (n nativeUpstream) Timeout() time.Duration {
	if n.attemptTimeout > 0 {
		return n.attemptTimeout
	}
	return 45 * time.Second
}

func (n nativeUpstream) Chat(ctx context.Context, model string, req *ChatRequest) (*Result, error) {
	return n.chat(ctx, model, req, nil)
}

func (n nativeUpstream) ChatStream(ctx context.Context, model string, req *ChatRequest, sink StreamSink) (*Result, error) {
	return n.chat(ctx, model, req, sink)
}

func (n nativeUpstream) requiresChatStream(req *ChatRequest) bool {
	return n.target.Protocol == "qwen" && (req.officialCapability == "reasoning" || req.officialCapability == "file_parse")
}

func (n nativeUpstream) chat(ctx context.Context, model string, req *ChatRequest, sink StreamSink) (*Result, error) {
	stream := sink != nil || n.requiresChatStream(req)
	path, payload, err := n.chatPayload(model, req, stream)
	if err != nil {
		return nil, err
	}
	var aliases functionAliases
	switch n.target.Protocol {
	case "openai":
		aliases, err = rewriteOpenAIFunctionNames(payload)
	case "glm", "openai_compatible":
		aliases, err = rewriteChatFunctionNames(payload)
	}
	if err != nil {
		return nil, err
	}
	res, err := n.postJSON(ctx, path, payload, stream, nil)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if n.target.Protocol == "openai" || n.target.Protocol == "deepseek" {
		if stream {
			return parseResponsesStream(res.Body, model, n.target.Protocol, aliases, sink)
		}
		var body responsesOutput
		if err := decodeNativeJSON(res.Body, &body); err != nil {
			return nil, err
		}
		return body.result(model, n.target.Protocol, aliases)
	}
	if stream {
		return n.parseChoicesStream(res.Body, model, req.officialCapability, aliases, sink)
	}
	var body nativeChoices
	if err := decodeNativeJSON(res.Body, &body); err != nil {
		return nil, err
	}
	chunk, err := body.chunk(n.target.Protocol)
	if err != nil {
		return nil, err
	}
	tokens, err := body.tokenUsage(n.target.Protocol)
	if err != nil {
		return nil, err
	}
	if n.target.Protocol == "openai_compatible" && !tokens.reported() {
		return nil, invalidNative("upstream omitted token usage")
	}
	if len(chunk.Choices) == 0 {
		return nil, invalidNative("upstream returned no completion")
	}
	choice := chunk.Choices[0]
	out := &Result{ID: chunk.ID, Model: model, Content: choice.Delta.Content, ToolCalls: choice.Delta.ToolCalls,
		Usage: tokens.summary(), officialTokens: tokens}
	for i := range out.ToolCalls {
		out.ToolCalls[i].Function.Name = aliases.original(out.ToolCalls[i].Function.Name)
	}
	body.applyQwenUsage(n.target.Protocol, out)
	if n.target.Protocol == "glm" && req.officialCapability == "web_search" {
		out.SearchCalls = glmSearchCalls(body.WebSearch)
	}
	if choice.FinishReason != nil {
		out.FinishReason = *choice.FinishReason
	}
	return out, nil
}

// Compatible provider URLs are API roots. Only a bare origin implies /v1.
func compatibleResource(base, resource string) string {
	u, err := url.Parse(base)
	if err == nil && strings.Trim(u.Path, "/") == "" {
		return "/v1" + resource
	}
	return resource
}

func nativeURL(base, route string) (string, error) {
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return "", errors.New("invalid upstream origin")
	}
	path := strings.TrimRight(u.Path, "/")
	for _, prefix := range []string{"/api/paas/v4", "/api/v1", "/v1", "/v4"} {
		if strings.HasSuffix(path, prefix) && strings.HasPrefix(route, prefix+"/") {
			route = strings.TrimPrefix(route, prefix)
			break
		}
	}
	u.Path = path + route
	return u.String(), nil
}

func (n nativeUpstream) postJSON(ctx context.Context, path string, data any, stream bool, headers http.Header) (*http.Response, error) {
	body, err := json.Marshal(data)
	if err != nil {
		return nil, invalidNative("could not encode upstream request")
	}
	return n.request(ctx, http.MethodPost, path, bytes.NewReader(body), "application/json", stream, headers)
}

func (n nativeUpstream) request(ctx context.Context, method, path string, body io.Reader, mediaType string, stream bool, headers http.Header) (*http.Response, error) {
	endpoint, err := nativeURL(n.target.URL, path)
	if err != nil {
		return nil, invalidNative("invalid upstream origin")
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, body)
	if err != nil {
		return nil, invalidNative("could not build upstream request")
	}
	for key, values := range headers {
		for _, value := range values {
			req.Header.Add(key, value)
		}
	}
	if mediaType != "" {
		req.Header.Set("Content-Type", mediaType)
	}
	req.Header.Set("Authorization", "Bearer "+n.target.APIKey)
	if stream {
		req.Header.Set("Accept", "text/event-stream")
		if n.target.Protocol == "qwen" {
			req.Header.Set("X-DashScope-SSE", "enable")
		}
	}
	res, err := n.client.Do(req)
	if err != nil {
		safe := transportError(err)
		// Prevent a transport error from exposing the configured URL or key.
		safe.Err = nil
		return nil, safe
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		res.Body.Close()
		return nil, httpError(res.StatusCode, []byte("upstream rejected the request"))
	}
	return res, nil
}

func invalidNative(message string) *UpstreamError {
	return &UpstreamError{Kind: kindBadResponse, Message: message}
}

func decodeNativeJSON(body io.Reader, target any) error {
	if err := json.NewDecoder(io.LimitReader(body, maxOfficialUpstreamBody)).Decode(target); err != nil {
		return invalidNative("invalid upstream response")
	}
	return nil
}

func (n nativeUpstream) chatPayload(model string, req *ChatRequest, stream bool) (string, map[string]any, error) {
	switch n.target.Protocol {
	case "openai", "deepseek":
		payload := map[string]any{"model": model, "input": responseInput(req, n.target.Protocol == "openai"), "stream": stream, "store": false}
		if req.MaxTokens > 0 {
			payload["max_output_tokens"] = req.MaxTokens
		}
		if n.target.Protocol == "deepseek" && req.Temperature != nil && req.officialCapability != "reasoning" {
			payload["temperature"] = *req.Temperature
		}
		tools, err := responseTools(req)
		if err != nil {
			return "", nil, err
		}
		if req.officialCapability == "web_search" {
			tools = append(tools, map[string]any{"type": "web_search"})
			if n.target.Protocol == "openai" {
				payload["max_tool_calls"] = maxOfficialSearchCalls
			}
		}
		if len(tools) > 0 {
			payload["tools"] = tools
		}
		if len(req.ToolChoice) > 0 {
			var selection any
			if err := json.Unmarshal(req.ToolChoice, &selection); err != nil {
				return "", nil, invalidNative("invalid tool choice")
			}
			if tool, ok := selection.(map[string]any); ok {
				if function, ok := tool["function"].(map[string]any); ok {
					selection = map[string]any{"type": "function", "name": function["name"]}
				}
			}
			payload["tool_choice"] = selection
		}
		if req.officialCapability == "reasoning" {
			payload["reasoning"] = map[string]any{"effort": "high"}
		}
		return "/v1/responses", payload, nil
	case "openai_compatible":
		payload := map[string]any{"model": model, "messages": nativeMessages(req, false), "stream": stream}
		if req.MaxTokens > 0 {
			payload["max_tokens"] = req.MaxTokens
		}
		if req.Temperature != nil {
			payload["temperature"] = *req.Temperature
		}
		if stream {
			payload["stream_options"] = StreamOptions{IncludeUsage: true}
		}
		tools, err := chatFunctionTools(req)
		if err != nil {
			return "", nil, err
		}
		if len(tools) > 0 {
			payload["tools"] = tools
		}
		if len(req.ToolChoice) > 0 {
			var choice any
			if err := json.Unmarshal(req.ToolChoice, &choice); err != nil {
				return "", nil, invalidNative("invalid tool choice")
			}
			payload["tool_choice"] = choice
		}
		return compatibleResource(n.target.URL, "/chat/completions"), payload, nil
	case "glm":
		return glmChatPayload(model, req, stream)
	case "qwen":
		qwenMultimodal := len(req.officialFiles) > 0 || qwenMultimodalModel(model)
		messages := nativeMessages(req, qwenMultimodal)
		params := map[string]any{}
		if req.MaxTokens > 0 {
			params["max_tokens"] = req.MaxTokens
		}
		if req.Temperature != nil {
			params["temperature"] = *req.Temperature
		}
		if len(req.Tools) > 0 {
			params["tools"] = req.Tools
		}
		if len(req.ToolChoice) > 0 {
			params["tool_choice"] = req.ToolChoice
		}
		if len(req.Functions) > 0 {
			var functions, tools []json.RawMessage
			if json.Unmarshal(req.Functions, &functions) != nil ||
				(len(req.Tools) > 0 && json.Unmarshal(req.Tools, &tools) != nil) {
				return "", nil, invalidNative("invalid function definitions")
			}
			for _, function := range functions {
				tool, err := json.Marshal(map[string]any{"type": "function", "function": function})
				if err != nil {
					return "", nil, invalidNative("invalid function definition")
				}
				tools = append(tools, tool)
			}
			params["tools"] = tools
		}
		if req.MaxTokens > 0 && qwenHasCompletionLimit(model) {
			delete(params, "max_tokens")
			params["max_completion_tokens"] = req.MaxTokens
		}
		params["result_format"] = "message"
		if stream {
			params["incremental_output"] = true
		}
		switch req.officialCapability {
		case "reasoning":
			params["enable_thinking"] = true
			if req.MaxTokens > 1 && !qwenHasCompletionLimit(model) &&
				!strings.HasPrefix(model, "qwq") && !strings.HasPrefix(model, "qvq") {
				params["thinking_budget"] = req.MaxTokens / 2
				params["max_tokens"] = req.MaxTokens - req.MaxTokens/2
			}
		case "tools":
			// Only set this switch for known hybrid models that allow forced function calls.
			if qwenHasCompletionLimit(model) && !strings.HasPrefix(model, "qwen3.7-plus") &&
				model != "qwen3.7-max-preview" && model != "qwen3.7-max-2026-05-17" {
				params["enable_thinking"] = false
			}
		case "web_search":
			params["enable_search"] = true
			params["search_options"] = map[string]bool{"forced_search": true, "enable_source": true}
		}
		api := "/api/v1/services/aigc/text-generation/generation"
		if qwenMultimodal {
			api = qwenMultimodalPath
		}
		return api, map[string]any{"model": model, "input": map[string]any{"messages": messages}, "parameters": params}, nil
	default:
		return "", nil, invalidNative("unsupported upstream protocol")
	}
}

func qwenHasCompletionLimit(model string) bool {
	for _, prefix := range []string{"qwen4-max", "qwen3.8-max", "qwen3.8-flash", "qwen3.7-max",
		"qwen3.7-plus", "qwen3.7-flash", "qwen3.6-plus", "qwen3.6-flash", "qwen3.5-plus", "qwen3.5-flash"} {
		if model == prefix || strings.HasPrefix(model, prefix+"-") {
			return true
		}
	}
	return false
}

func qwenMultimodalModel(model string) bool {
	for _, key := range []string{"-vl", "omni", "qvq", "qwen3.5", "qwen3.6", "qwen3.7-flash", "qwen3.7-plus", "qwen3.7-max-2026-06-08", "qwen3.8", "qwen4", "qwen-mm"} {
		if strings.Contains(model, key) {
			return true
		}
	}
	return false
}

func responseInput(req *ChatRequest, openAI bool) []any {
	input := make([]any, 0, len(req.Messages)+len(req.officialFiles))
	for index, message := range req.Messages {
		if message.Role == "tool" {
			input = append(input, map[string]any{"type": "function_call_output", "call_id": message.ToolCallID, "output": message.Content})
			continue
		}
		if message.Content != "" {
			if index == len(req.Messages)-1 && len(req.officialFiles) > 0 {
				content := []any{map[string]any{"type": "input_text", "text": message.Content}}
				for _, file := range req.officialFiles {
					part := map[string]any{"type": "input_image", "image_url": file.dataURI()}
					if file.MimeType == "application/pdf" || !strings.HasPrefix(file.MimeType, "image/") {
						part = map[string]any{"type": "input_file", "filename": file.Name, "file_data": file.dataURI()}
					} else if openAI {
						part["detail"] = "auto"
					}
					content = append(content, part)
				}
				input = append(input, map[string]any{"type": "message", "role": message.Role, "content": content})
			} else {
				input = append(input, map[string]any{"type": "message", "role": message.Role, "content": message.Content})
			}
		}
		for _, tool := range message.ToolCalls {
			input = append(input, map[string]any{"type": "function_call", "call_id": tool.ID,
				"name": tool.Function.Name, "arguments": tool.Function.Arguments})
		}
	}
	return input
}

func responseTools(req *ChatRequest) ([]map[string]any, error) {
	var tools []map[string]any
	if len(req.Tools) > 0 && json.Unmarshal(req.Tools, &tools) != nil {
		return nil, invalidNative("invalid tool definitions")
	}
	if len(req.Functions) > 0 {
		var functions []map[string]any
		if json.Unmarshal(req.Functions, &functions) != nil {
			return nil, invalidNative("invalid function definitions")
		}
		for _, function := range functions {
			tools = append(tools, map[string]any{"type": "function", "function": function})
		}
	}
	for i, tool := range tools {
		function, ok := tool["function"].(map[string]any)
		if tool["type"] != "function" || !ok {
			return nil, invalidNative("only caller functions may be declared")
		}
		function["type"] = "function"
		if _, ok := function["strict"]; !ok {
			function["strict"] = false
		}
		tools[i] = function
	}
	return tools, nil
}

func nativeMessages(req *ChatRequest, qwenMultimodal bool) []any {
	out := make([]any, 0, len(req.Messages))
	for index, message := range req.Messages {
		isLast := index == len(req.Messages)-1 && len(req.officialFiles) > 0
		if !isLast && !qwenMultimodal {
			out = append(out, message)
			continue
		}
		content := []any{map[string]any{"type": "text", "text": message.Content}}
		if qwenMultimodal {
			content = []any{map[string]any{"text": message.Content}}
		}
		var files []OfficialFile
		if isLast {
			files = req.officialFiles
		}
		for _, file := range files {
			if qwenMultimodal && file.MimeType == "application/pdf" {
				content = append(content, map[string]string{"file_data": file.dataURI(), "filename": file.Name})
				continue
			}
			kind := "image"
			if strings.HasPrefix(file.MimeType, "video/") {
				kind = "video"
			}
			if qwenMultimodal && req.officialCapability == "video_understanding" && len(files) == 4 {
				frames := make([]string, 0, len(req.officialFiles))
				for _, frame := range req.officialFiles {
					frames = append(frames, frame.dataURI())
				}
				content = append(content, map[string]any{"video": frames})
				break
			}
			if qwenMultimodal {
				content = append(content, map[string]any{kind: file.dataURI()})
			} else {
				content = append(content, map[string]any{"type": kind + "_url", kind + "_url": map[string]string{"url": file.dataURI()}})
			}
		}
		formatted := map[string]any{"role": message.Role, "content": content}
		if len(message.ToolCalls) > 0 {
			formatted["tool_calls"] = message.ToolCalls
		}
		if message.ToolCallID != "" {
			formatted["tool_call_id"] = message.ToolCallID
		}
		out = append(out, formatted)
	}
	return out
}

type responseItem struct {
	Type      string          `json:"type"`
	ID        string          `json:"id"`
	Status    string          `json:"status"`
	Name      string          `json:"name"`
	CallID    string          `json:"call_id"`
	Arguments string          `json:"arguments"`
	Action    json.RawMessage `json:"action"`
	Content   []struct {
		Type        string            `json:"type"`
		Text        string            `json:"text"`
		Annotations []json.RawMessage `json:"annotations"`
	} `json:"content"`
}

type responsesOutput struct {
	ID        string          `json:"id"`
	Status    string          `json:"status"`
	CreatedAt int64           `json:"created_at"`
	Output    []responseItem  `json:"output"`
	ToolUsage json.RawMessage `json:"tool_usage"`
	Usage     struct {
		Input         *int `json:"input_tokens"`
		Output        *int `json:"output_tokens"`
		Total         *int `json:"total_tokens"`
		ServerToolUse struct {
			ToolSearch int `json:"tool_search"`
		} `json:"server_tool_use"`
	} `json:"usage"`
}

func (o responsesOutput) result(model, protocol string, aliases functionAliases) (*Result, error) {
	if o.Status != "completed" && o.Status != "incomplete" {
		return nil, invalidNative("upstream did not complete the response")
	}
	tokens := officialTokenUsage{input: o.Usage.Input, output: o.Usage.Output, total: o.Usage.Total}
	result := &Result{ID: o.ID, Model: model, Created: o.CreatedAt, FinishReason: "stop",
		Usage: tokens.summary(), officialTokens: tokens}
	if o.Status == "incomplete" {
		result.FinishReason = "length"
	}
	var content strings.Builder
	searched := make(map[string]bool)
	for _, item := range o.Output {
		switch item.Type {
		case "web_search_call":
			if protocol != "openai" && item.Status == "completed" && item.ID != "" {
				searched[item.ID] = true
			}
		case "function_call":
			result.ToolCalls = append(result.ToolCalls, ToolCall{ID: item.CallID, Type: "function",
				Function: ToolFunction{Name: aliases.original(item.Name), Arguments: item.Arguments}})
			result.FinishReason = "tool_calls"
		case "message":
			for _, part := range item.Content {
				if part.Type == "output_text" {
					content.WriteString(part.Text)
				}
			}
		}
	}
	result.Content = content.String()
	result.SearchCalls = max(len(searched), o.Usage.ServerToolUse.ToolSearch)
	if protocol == "openai" {
		var err error
		result.SearchCalls, err = openAIWebSearchRequests(o)
		if err != nil {
			return nil, err
		}
		result.Sources = openAIWebSearchSources(o)
	}
	if result.SearchCalls < 0 || result.SearchCalls > maxOfficialSearchCalls {
		return nil, invalidNative("upstream reported an invalid search count")
	}
	return result, nil
}

func parseResponsesStream(body io.Reader, model, protocol string, aliases functionAliases, sink StreamSink) (*Result, error) {
	var result *Result
	callIndexes := make(map[int]int)
	err := nativeSSE(body, func(data []byte) error {
		var event struct {
			Type     string          `json:"type"`
			Delta    string          `json:"delta"`
			Index    int             `json:"output_index"`
			Item     responseItem    `json:"item"`
			Response responsesOutput `json:"response"`
		}
		if json.Unmarshal(data, &event) != nil {
			return invalidNative("invalid upstream stream event")
		}
		index := event.Index
		choice := ChunkChoice{Index: 0}
		chunk := ChatChunk{Model: model}
		switch event.Type {
		case "response.output_text.delta":
			if event.Delta == "" {
				return nil
			}
			choice.Delta.Content = event.Delta
		case "response.output_item.added":
			if event.Item.Type != "function_call" {
				return nil
			}
			if protocol == "openai" {
				// Responses indexes all output items, including reasoning and
				// hosted tools. The gateway indexes only caller tool calls.
				if _, exists := callIndexes[event.Index]; !exists {
					callIndexes[event.Index] = len(callIndexes)
				}
				index = callIndexes[event.Index]
			}
			choice.Delta.ToolCalls = []ToolCall{{Index: &index, ID: event.Item.CallID, Type: "function", Function: ToolFunction{Name: aliases.original(event.Item.Name)}}}
		case "response.function_call_arguments.delta":
			if protocol == "openai" {
				var exists bool
				index, exists = callIndexes[event.Index]
				if !exists {
					return invalidNative("upstream streamed arguments without a function call")
				}
			}
			choice.Delta.ToolCalls = []ToolCall{{Index: &index, Function: ToolFunction{Arguments: event.Delta}}}
		case "response.completed", "response.incomplete":
			var err error
			result, err = event.Response.result(model, protocol, aliases)
			if err != nil {
				return err
			}
			choice.FinishReason = &result.FinishReason
			chunk.Sources = result.Sources
		case "response.failed", "error":
			return &UpstreamError{Kind: kindServer, Message: "upstream stream failed", Retryable: true}
		default:
			return nil
		}
		chunk.Choices = []ChunkChoice{choice}
		return streamNativeChoice(sink, chunk)
	})
	if err != nil {
		return nil, err
	}
	if result == nil {
		return nil, &UpstreamError{Kind: kindServer, Message: "upstream stream ended without usage", Retryable: true}
	}
	return result, nil
}

type nativeChoices struct {
	WebSearch json.RawMessage `json:"web_search"`
	ID        string          `json:"id"`
	RequestID string          `json:"request_id"`
	Code      string          `json:"code"`
	Error     *APIError       `json:"error"`
	Choices   []nativeChoice  `json:"choices"`
	Output    struct {
		Choices    []nativeChoice `json:"choices"`
		SearchInfo struct {
			Results []struct {
				URL string `json:"url"`
			} `json:"search_results"`
		} `json:"search_info"`
	} `json:"output"`
	Usage struct {
		chatCompletionsTokenUsage
		Input   *int `json:"input_tokens"`
		Output  *int `json:"output_tokens"`
		Plugins struct {
			PDF struct {
				Count int `json:"count"`
			} `json:"pdf_page_parser"`
		} `json:"plugins"`
	} `json:"usage"`
}

type chatCompletionsTokenUsage struct {
	Prompt     *int `json:"prompt_tokens"`
	Completion *int `json:"completion_tokens"`
	Total      *int `json:"total_tokens"`
}

func (u chatCompletionsTokenUsage) tokenUsage() officialTokenUsage {
	return officialTokenUsage{input: u.Prompt, output: u.Completion, total: u.Total}
}

func (b nativeChoices) tokenUsage(protocol string) (officialTokenUsage, error) {
	if protocol == "qwen" {
		return officialTokenUsage{input: b.Usage.Input, output: b.Usage.Output, total: b.Usage.Total}, nil
	}
	tokens := b.Usage.chatCompletionsTokenUsage.tokenUsage()
	if protocol == "openai_compatible" {
		total := tokens.summary().TotalTokens
		if tokens.input == nil && tokens.output == nil && total <= 0 {
			return officialTokenUsage{}, nil
		}
		if total <= 0 || len(chatUsageUnits(tokens)) != 2 {
			return officialTokenUsage{}, invalidNative("upstream omitted valid token usage")
		}
	}
	return tokens, nil
}

func (b nativeChoices) applyQwenUsage(protocol string, result *Result) {
	if protocol != "qwen" {
		return
	}
	// DashScope's plugin search count records intent, even when retrieval
	// fails or is skipped. One turbo search is billable when it returns sources.
	for _, source := range b.Output.SearchInfo.Results {
		if source.URL != "" {
			result.SearchCalls = 1
			break
		}
	}
	result.PDFPages = max(result.PDFPages, b.Usage.Plugins.PDF.Count)
}

type nativeChoice struct {
	Delta        json.RawMessage `json:"delta"`
	Message      json.RawMessage `json:"message"`
	FinishReason *string         `json:"finish_reason"`
}

func (b nativeChoices) chunk(protocol string) (ChatChunk, error) {
	if b.Error != nil || b.Code != "" {
		return ChatChunk{}, invalidNative("upstream returned an error")
	}
	choices := b.Choices
	if protocol == "qwen" {
		choices = b.Output.Choices
	}
	id := b.ID
	if id == "" {
		id = b.RequestID
	}
	out := ChatChunk{ID: id, Choices: make([]ChunkChoice, 0, len(choices))}
	for _, choice := range choices {
		payload := choice.Delta
		if len(payload) == 0 {
			payload = choice.Message
		}
		var raw struct {
			Role      string          `json:"role"`
			Content   json.RawMessage `json:"content"`
			ToolCalls []ToolCall      `json:"tool_calls"`
		}
		if len(payload) > 0 && json.Unmarshal(payload, &raw) != nil {
			return ChatChunk{}, invalidNative("invalid upstream message")
		}
		var content string
		if len(raw.Content) != 0 && json.Unmarshal(raw.Content, &content) != nil {
			var blocks []struct {
				Text string `json:"text"`
			}
			if json.Unmarshal(raw.Content, &blocks) != nil {
				return ChatChunk{}, invalidNative("invalid upstream text")
			}
			var text strings.Builder
			for _, block := range blocks {
				text.WriteString(block.Text)
			}
			content = text.String()
		}
		reason := choice.FinishReason
		if protocol == "glm" {
			var err error
			reason, err = glmFinishReason(reason)
			if err != nil {
				return ChatChunk{}, err
			}
		}
		out.Choices = append(out.Choices, ChunkChoice{Index: len(out.Choices), FinishReason: reason,
			Delta: Delta{Role: raw.Role, Content: content, ToolCalls: raw.ToolCalls}})
	}
	return out, nil
}

func (n nativeUpstream) parseChoicesStream(body io.Reader, model, capability string, aliases functionAliases, sink StreamSink) (*Result, error) {
	result := &Result{Model: model}
	calls := make(map[int]*ToolCall)
	restoreNames := aliases.rewritesNames()
	sentNames := make(map[int]bool)
	var content strings.Builder
	err := nativeSSE(body, func(data []byte) error {
		var raw nativeChoices
		if json.Unmarshal(data, &raw) != nil {
			return invalidNative("invalid upstream stream event")
		}
		if n.target.Protocol == "glm" && capability == "web_search" {
			result.SearchCalls = max(result.SearchCalls, glmSearchCalls(raw.WebSearch))
		}
		chunk, err := raw.chunk(n.target.Protocol)
		if err != nil {
			return err
		}
		tokens, err := raw.tokenUsage(n.target.Protocol)
		if err != nil {
			return err
		}
		raw.applyQwenUsage(n.target.Protocol, result)
		if chunk.ID != "" {
			result.ID = chunk.ID
		}
		// A usage sample replaces the previous sample, even when it is partial.
		// Events without token counters may carry text or provider metadata.
		if tokens.reported() {
			result.officialTokens = tokens
		}
		if len(chunk.Choices) == 0 {
			return nil
		}
		choice := chunk.Choices[0]
		content.WriteString(choice.Delta.Content)
		if choice.FinishReason != nil && *choice.FinishReason != "" && *choice.FinishReason != "null" {
			result.FinishReason = *choice.FinishReason
		} else {
			chunk.Choices[0].FinishReason = nil
		}
		for position, fragment := range choice.Delta.ToolCalls {
			index := position
			if fragment.Index != nil {
				index = *fragment.Index
			}
			call := calls[index]
			if call == nil {
				call = &ToolCall{Type: "function"}
				calls[index] = call
			}
			if fragment.ID != "" {
				call.ID = fragment.ID
			}
			call.Function.Name += fragment.Function.Name
			call.Function.Arguments += fragment.Function.Arguments
			if restoreNames {
				function := &choice.Delta.ToolCalls[position].Function
				function.Name = ""
				if !sentNames[index] && call.Function.Name != "" &&
					(fragment.Function.Arguments != "" || aliases.completeName(call.Function.Name)) {
					function.Name = aliases.original(call.Function.Name)
					sentNames[index] = true
				}
			}
		}
		if restoreNames && chunk.Choices[0].FinishReason != nil {
			for index, call := range calls {
				if !sentNames[index] && call.Function.Name != "" {
					choice.Delta.ToolCalls = append(choice.Delta.ToolCalls, ToolCall{
						Index: &index, Function: ToolFunction{Name: aliases.original(call.Function.Name)},
					})
					sentNames[index] = true
				}
			}
			chunk.Choices[0].Delta.ToolCalls = choice.Delta.ToolCalls
		}
		if sink != nil && (choice.Delta.Content != "" || len(choice.Delta.ToolCalls) > 0 || chunk.Choices[0].FinishReason != nil) {
			return streamNativeChoice(sink, chunk)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if n.target.Protocol == "openai_compatible" && !result.officialTokens.reported() {
		return nil, invalidNative("upstream omitted stream token usage")
	}
	if result.FinishReason == "" {
		return nil, &UpstreamError{Kind: kindServer, Message: "upstream stream ended before completion", Retryable: true}
	}
	result.Content = content.String()
	result.Usage = result.officialTokens.summary()
	result.ToolCalls = sortedToolCalls(calls)
	for i := range result.ToolCalls {
		result.ToolCalls[i].Function.Name = aliases.original(result.ToolCalls[i].Function.Name)
	}
	return result, nil
}

func nativeSSE(body io.Reader, consume func([]byte) error) error {
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 64<<10), 2<<20)
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" {
			break
		}
		if data != "" {
			if err := consume([]byte(data)); err != nil {
				return err
			}
		}
	}
	if err := scanner.Err(); err != nil {
		upstream := transportError(err)
		upstream.Err = nil
		return upstream
	}
	return nil
}

func streamNativeChoice(sink StreamSink, chunk ChatChunk) error {
	if err := sink(chunk); err != nil {
		return &UpstreamError{Kind: kindCanceled, Message: "could not deliver upstream output", Err: err}
	}
	return nil
}
