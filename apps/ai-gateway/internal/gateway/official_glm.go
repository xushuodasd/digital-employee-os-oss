package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	_ "image/jpeg"
	"slices"
	"strings"
)

type glmTool struct {
	Type      string                     `json:"type"`
	Function  map[string]json.RawMessage `json:"function,omitempty"`
	WebSearch *glmSearch                 `json:"web_search,omitempty"`
}

type glmSearch struct {
	Enable         bool   `json:"enable"`
	Engine         string `json:"search_engine"`
	Intent         string `json:"search_intent"`
	IncludeResults bool   `json:"search_result"`
}

func glmSearchCalls(payload json.RawMessage) int {
	var sources []struct {
		Link string `json:"link"`
	}
	if json.Unmarshal(payload, &sources) != nil {
		return 0
	}
	// Each integrated search yields one list of sources for a single search.
	for _, source := range sources {
		if source.Link != "" {
			return 1
		}
	}
	return 0
}

func glmChatPayload(model string, req *ChatRequest, stream bool) (string, map[string]any, error) {
	if err := validateGLMImages(model, req.officialFiles); err != nil {
		return "", nil, err
	}
	payload := map[string]any{"model": model, "messages": nativeMessages(req, false), "stream": stream}
	if req.MaxTokens > 0 {
		payload["max_tokens"] = req.MaxTokens
	}
	if req.Temperature != nil {
		if *req.Temperature > 1 {
			return "", nil, invalidNative("GLM temperature must be at most 1")
		}
		payload["temperature"] = *req.Temperature
	}
	if req.officialCapability == "reasoning" {
		payload["thinking"] = map[string]any{"type": "enabled"}
	}
	tools, err := glmFunctionTools(req)
	if err != nil {
		return "", nil, err
	}
	if req.officialCapability == "web_search" {
		tools = append(tools, glmTool{Type: "web_search", WebSearch: &glmSearch{
			Enable: true, Engine: "search_std", Intent: "false", IncludeResults: true,
		}})
	}
	if len(tools) > 0 {
		payload["tools"] = tools
	}
	return "/api/paas/v4/chat/completions", payload, nil
}

func validateGLMImages(model string, files []OfficialFile) error {
	if len(files) > 0 && model == "glm-4v-flash" {
		return invalidNative("GLM-4V-Flash requires an image URL")
	}
	for _, file := range files {
		if (file.MimeType != "image/png" && file.MimeType != "image/jpeg") || len(file.Data) >= 5_000_000 {
			return invalidNative("GLM inline images must be JPEG or PNG and smaller than 5 MB")
		}
		info, format, err := image.DecodeConfig(bytes.NewReader(file.Data))
		if err != nil || "image/"+format != file.MimeType || info.Width > 6000 || info.Height > 6000 {
			return invalidNative("invalid GLM inline image or image dimensions")
		}
	}
	return nil
}

func glmFunctionTools(req *ChatRequest) ([]glmTool, error) {
	switch strings.TrimSpace(string(req.ToolChoice)) {
	case `"none"`:
		return nil, nil
	case "", `"auto"`:
	default:
		return nil, invalidNative("GLM supports only automatic function selection")
	}

	return chatFunctionTools(req)
}

func chatFunctionTools(req *ChatRequest) ([]glmTool, error) {
	var tools []glmTool
	if len(req.Tools) > 0 && json.Unmarshal(req.Tools, &tools) != nil {
		return nil, invalidNative("invalid tool definitions")
	}
	if len(req.Functions) > 0 {
		var functions []map[string]json.RawMessage
		if json.Unmarshal(req.Functions, &functions) != nil {
			return nil, invalidNative("invalid function definitions")
		}
		for _, function := range functions {
			tools = append(tools, glmTool{Type: "function", Function: function})
		}
	}
	for _, tool := range tools {
		var name string
		if tool.Type != "function" || json.Unmarshal(tool.Function["name"], &name) != nil || name == "" {
			return nil, invalidNative("only caller functions may be declared")
		}
	}
	return tools, nil
}

func rewriteChatFunctionNames(payload map[string]any) (functionAliases, error) {
	aliases := make(functionAliases)
	tools, _ := payload["tools"].([]glmTool)
	for _, tool := range tools {
		if tool.Type != "function" {
			continue
		}
		var name string
		if err := json.Unmarshal(tool.Function["name"], &name); err != nil {
			return nil, invalidNative("invalid GLM function name")
		}
		alias, err := aliases.register(name)
		if err != nil {
			return nil, err
		}
		tool.Function["name"], _ = json.Marshal(alias)
	}
	if selected, ok := payload["tool_choice"].(map[string]any); ok {
		if fn, ok := selected["function"].(map[string]any); ok {
			if name, ok := fn["name"].(string); ok {
				alias, err := aliases.register(name)
				if err != nil {
					return nil, err
				}
				fn["name"] = alias
			}
		}
	}
	messages, _ := payload["messages"].([]any)
	for i, message := range messages {
		switch message := message.(type) {
		case Message:
			calls, err := aliases.rewriteGLMHistory(message.ToolCalls)
			if err != nil {
				return nil, err
			}
			message.ToolCalls = calls
			messages[i] = message
		case map[string]any:
			if calls, ok := message["tool_calls"].([]ToolCall); ok {
				calls, err := aliases.rewriteGLMHistory(calls)
				if err != nil {
					return nil, err
				}
				message["tool_calls"] = calls
			}
		}
	}
	return aliases, nil
}

func (a functionAliases) rewriteGLMHistory(history []ToolCall) ([]ToolCall, error) {
	calls := slices.Clone(history)
	for i := range calls {
		alias, err := a.register(calls[i].Function.Name)
		if err != nil {
			return nil, err
		}
		calls[i].Function.Name = alias
	}
	return calls, nil
}

func (n nativeUpstream) glmParseFile(ctx context.Context, model string, file OfficialFile) (MediaOutput, OfficialUsage, string, error) {
	if model != "glm-ocr" {
		return MediaOutput{}, nil, "", invalidNative("unsupported GLM file parsing model")
	}
	return n.glmOCR(ctx, file)
}

func (n nativeUpstream) glmOCR(ctx context.Context, file OfficialFile) (MediaOutput, OfficialUsage, string, error) {
	switch file.MimeType {
	case "image/jpeg", "image/png":
		if len(file.Data) > 10_000_000 {
			return MediaOutput{}, nil, "", invalidNative("GLM OCR images must be at most 10 MB")
		}
	case "application/pdf":
	default:
		return MediaOutput{}, nil, "", invalidNative("unsupported GLM OCR file type")
	}

	res, err := n.postJSON(ctx, "/api/paas/v4/layout_parsing", map[string]string{"model": "glm-ocr", "file": file.dataURI()}, false, nil)
	if err != nil {
		return MediaOutput{}, nil, "", err
	}
	defer res.Body.Close()

	var result struct {
		ID       string                    `json:"id"`
		Text     *string                   `json:"md_results"`
		Usage    chatCompletionsTokenUsage `json:"usage"`
		DataInfo struct {
			Pages int `json:"num_pages"`
		} `json:"data_info"`
	}
	if err := decodeNativeJSON(res.Body, &result); err != nil {
		return MediaOutput{}, nil, "", err
	}
	if result.Text == nil || result.ID == "" || result.DataInfo.Pages < 0 || result.DataInfo.Pages > 100 {
		return MediaOutput{}, nil, "", invalidNative("invalid GLM OCR result")
	}
	usage := chatUsageUnits(result.Usage.tokenUsage())
	usage["call"] = 1
	if result.DataInfo.Pages > 0 {
		usage["page"] = float64(result.DataInfo.Pages)
	}
	return MediaOutput{Text: *result.Text}, usage, result.ID, nil
}

func (n nativeUpstream) glmTranscribe(ctx context.Context, model string, file OfficialFile) (MediaOutput, OfficialUsage, string, error) {
	duration := wavSeconds(file.Data)
	if duration <= 0 || duration > 30 {
		return MediaOutput{}, nil, "", invalidNative("GLM transcription requires WAV audio of at most 30 seconds")
	}
	res, err := n.multipart(ctx, "/api/paas/v4/audio/transcriptions", file, map[string]string{"model": model})
	if err != nil {
		return MediaOutput{}, nil, "", err
	}
	defer res.Body.Close()

	var result struct {
		ID        string  `json:"id"`
		RequestID string  `json:"request_id"`
		Text      *string `json:"text"`
	}
	if err := decodeNativeJSON(res.Body, &result); err != nil {
		return MediaOutput{}, nil, "", err
	}
	if result.Text == nil {
		return MediaOutput{}, nil, "", invalidNative("GLM transcription did not return text")
	}
	if result.ID == "" {
		result.ID = result.RequestID
	}
	// GLM returns a transcript without duration, so use the validated WAV length.
	return MediaOutput{Text: *result.Text}, OfficialUsage{"call": 1, "minute": duration / 60}, result.ID, nil
}

func glmFinishReason(reason *string) (*string, error) {
	if reason == nil {
		return nil, nil
	}
	switch *reason {
	case "network_error":
		return nil, &UpstreamError{Kind: kindServer, Message: "GLM inference failed", Retryable: true}
	case "model_context_window_exceeded":
		return nil, invalidNative("GLM context window exceeded")
	case "sensitive":
		filtered := "content_filter"
		return &filtered, nil
	default:
		return reason, nil
	}
}
