package dialogofficial

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
)

const (
	maxToolDeclarations      = 64
	maxToolDeclarationsBytes = 256 << 10
)

// ToolRunCompletion is the official gateway transport for the desktop Pi
// engine. Call it sequentially with a distinct step for each model turn and
// reuse the same step and payload when retrying that turn.
type ToolRunCompletion func(ctx context.Context, step int, messages, tools json.RawMessage) (ToolTurn, error)

// ToolRun contains the official model and limits selected at run setup.
type ToolRun struct {
	ModelID                 string
	ContextTokens           int
	MaxOutputTokens         int
	Complete                ToolRunCompletion
	DescribeReferenceImages ImageDescription
}

// ToolTurn is the structured response consumed by the Pi engine.
type ToolTurn struct {
	Text      string          `json:"text"`
	Model     string          `json:"model"`
	Finish    string          `json:"finish"`
	Reasoning string          `json:"reasoning,omitempty"`
	ToolCalls json.RawMessage `json:"toolCalls,omitempty"`
}

// ForToolRun pins the configured or default chat model and its limits before
// Pi starts. Every turn rechecks that the same platform model is eligible for
// tools, even when Pi makes a summarization request without tool declarations.
func (c *Client) ForToolRun(ctx context.Context, orgID, ownerID, runID string) (ToolRun, error) {
	if c == nil {
		return ToolRun{}, newError(CodeInvalidConfig, "the official dialog client is not configured")
	}
	model, err := discoverRunModel(ctx, c, orgID, ownerID, runID, c.configuredModel)
	if err != nil {
		return ToolRun{}, err
	}
	if !slices.Contains(model.Capabilities, "tools") {
		return ToolRun{}, newError(CodeModelUnavailable, "the selected dialog model is not enabled for tools")
	}
	return pinToolRun(c, orgID, ownerID, runID, model), nil
}

func pinToolRun(c modelRoute, orgID, ownerID, runID string, model catalogModel) ToolRun {
	maxTokens := tokenCap(model.MaxOutputTokens)
	complete := func(ctx context.Context, step int, messages, tools json.RawMessage) (ToolTurn, error) {
		if ctx == nil {
			return ToolTurn{}, newError(CodeInvalidInput, "a context is required")
		}
		if err := ctx.Err(); err != nil {
			return ToolTurn{}, err
		}
		if err := validateRunInput(orgID, ownerID, runID, step); err != nil {
			return ToolTurn{}, err
		}
		input, err := decodeToolInput(messages, tools)
		if err != nil {
			return ToolTurn{}, err
		}
		trace := newTraceID()
		catalog, err := c.discover(ctx, orgID, ownerID, trace)
		if err != nil {
			return ToolTurn{}, err
		}
		if _, err := selectToolModel(catalog, model.ID); err != nil {
			return ToolTurn{}, err
		}
		input.MaxTokens = maxTokens
		return c.invokeToolTurn(ctx, orgID, ownerID, model.ID, idempotencyKey(orgID, ownerID, runID, step), trace, input)
	}
	return ToolRun{
		ModelID: model.ID, ContextTokens: model.ContextTokens,
		MaxOutputTokens: maxTokens, Complete: complete,
		DescribeReferenceImages: pinImageDescription(c, orgID, ownerID, runID, model),
	}
}

func selectToolModel(catalog []catalogModel, configured string) (catalogModel, error) {
	model, err := selectModel(catalog, configured)
	if err != nil {
		return catalogModel{}, err
	}
	if !slices.Contains(model.Capabilities, "tools") {
		return catalogModel{}, newError(CodeModelUnavailable, "the selected dialog model is not enabled for tools")
	}
	return model, nil
}

type modelToolCall struct {
	ID       string `json:"id"`
	Type     string `json:"type,omitempty"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

// Match the existing gateway's text/tool message contract. In particular, the
// gateway does not accept the optional provider-specific reasoning_content in
// Pi's input history.
type toolMessage struct {
	Role       string          `json:"role"`
	Content    string          `json:"content"`
	ToolCalls  []modelToolCall `json:"tool_calls,omitempty"`
	ToolCallID string          `json:"tool_call_id,omitempty"`
}

type toolDeclaration struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Parameters  json.RawMessage `json:"parameters"`
}

type officialTool struct {
	Type     string          `json:"type"`
	Function toolDeclaration `json:"function"`
}

type toolInvocationInput struct {
	Messages  []toolMessage  `json:"messages"`
	Tools     []officialTool `json:"tools,omitempty"`
	MaxTokens int            `json:"max_tokens,omitempty"`
}

func decodeToolInput(messages, tools json.RawMessage) (toolInvocationInput, error) {
	var input toolInvocationInput
	if len(messages) > maxMessagesBytes || json.Unmarshal(messages, &input.Messages) != nil ||
		len(input.Messages) == 0 || len(input.Messages) > maxMessages {
		return toolInvocationInput{}, newError(CodeInvalidInput, "the tool history is invalid")
	}
	for _, message := range input.Messages {
		switch message.Role {
		case "system", "user":
			if strings.TrimSpace(message.Content) == "" {
				return toolInvocationInput{}, newError(CodeInvalidInput, "tool history message content is required")
			}
		case "assistant":
			if strings.TrimSpace(message.Content) == "" && len(message.ToolCalls) == 0 {
				return toolInvocationInput{}, newError(CodeInvalidInput, "tool history assistant message is empty")
			}
		case "tool":
			if strings.TrimSpace(message.ToolCallID) == "" {
				return toolInvocationInput{}, newError(CodeInvalidInput, "tool history result has no call identifier")
			}
		default:
			return toolInvocationInput{}, newError(CodeInvalidInput, "unsupported tool history message role")
		}
	}
	if len(tools) == 0 {
		return input, nil
	}
	var declarations []toolDeclaration
	if len(tools) > maxToolDeclarationsBytes || json.Unmarshal(tools, &declarations) != nil || len(declarations) > maxToolDeclarations {
		return toolInvocationInput{}, newError(CodeInvalidInput, "the tool declarations are invalid")
	}
	seen := make(map[string]bool, len(declarations))
	for _, declaration := range declarations {
		if !identityPattern.MatchString(declaration.Name) || seen[declaration.Name] ||
			!bytes.HasPrefix(bytes.TrimSpace(declaration.Parameters), []byte("{")) {
			return toolInvocationInput{}, newError(CodeInvalidInput, "a tool declaration is invalid")
		}
		seen[declaration.Name] = true
		input.Tools = append(input.Tools, officialTool{Type: "function", Function: declaration})
	}
	return input, nil
}

func (c *Client) invokeToolTurn(ctx context.Context, orgID, ownerID, model, key, trace string,
	input toolInvocationInput,
) (ToolTurn, error) {
	body, err := encodeToolRequest(model, input)
	if err != nil {
		return ToolTurn{}, err
	}
	req, err := c.newRequest(ctx, http.MethodPost, invocationsPath, body, orgID, ownerID, trace, key)
	if err != nil {
		return ToolTurn{}, err
	}
	resp, err := c.do(req)
	if err != nil {
		return ToolTurn{}, err
	}
	defer resp.Body.Close()
	return decodeToolTurn(resp, model, nil)
}

func encodeToolRequest(model string, input toolInvocationInput) ([]byte, error) {
	body, err := json.Marshal(struct {
		Model      string              `json:"model"`
		Capability string              `json:"capability"`
		Input      toolInvocationInput `json:"input"`
	}{Model: model, Capability: "tools", Input: input})
	if err != nil {
		return nil, newError(CodeInvalidInput, "could not encode the tool invocation")
	}
	return body, nil
}

type toolCompletion struct {
	modelAttribution
	Choices []struct {
		Message struct {
			toolMessage
			Reasoning string `json:"reasoning_content"`
		} `json:"message"`
		Finish string `json:"finish_reason"`
	} `json:"choices"`
}

func decodeToolTurn(resp *http.Response, model string, settled func(string, modelAttribution)) (ToolTurn, error) {
	if resp.StatusCode != http.StatusOK {
		return ToolTurn{}, statusError(resp)
	}
	if err := requireJSONResponse(resp); err != nil {
		return ToolTurn{}, err
	}
	var wire struct {
		toolCompletion
		Result *toolCompletion `json:"result"`
	}
	if err := decodeJSON(resp.Body, maxResponseBytes, &wire); err != nil {
		if failure := readFailure(err); failure != nil {
			return ToolTurn{}, failure
		}
		return ToolTurn{}, newError(CodeInvalidResponse, "the official tool response is invalid")
	}
	result := wire.toolCompletion
	if wire.Result != nil && len(result.Choices) == 0 {
		result = *wire.Result
	}
	if (wire.Model != "" && wire.Model != model) || (result.Model != "" && result.Model != model) {
		return ToolTurn{}, newError(CodeInvalidResponse, "the official tool response used an unexpected model")
	}
	if len(result.Choices) == 0 {
		return ToolTurn{}, newError(CodeInvalidResponse, "the official tool response has no choice")
	}
	choice := result.Choices[0]
	message := choice.Message
	if message.Role != "" && message.Role != "assistant" {
		return ToolTurn{}, newError(CodeInvalidResponse, "the official tool response has an unexpected role")
	}
	if settled != nil {
		settled(model, result.modelAttribution)
	}
	turn := ToolTurn{Model: model, Text: message.Content, Reasoning: message.Reasoning, Finish: choice.Finish}
	switch choice.Finish {
	case "length", "content_filter", "tool_protocol_error":
		// Pi interprets incomplete finishes and must not dispatch partial calls.
		return turn, nil
	}
	if len(message.ToolCalls) == 0 {
		if choice.Finish == "tool_calls" || strings.TrimSpace(message.Content) == "" {
			return ToolTurn{}, newError(CodeInvalidResponse, "the official tool response has no usable content")
		}
		return turn, nil
	}
	var err error
	turn.ToolCalls, err = json.Marshal(message.ToolCalls)
	if err != nil {
		return ToolTurn{}, newError(CodeInvalidResponse, "the official tool calls could not be encoded")
	}
	return turn, nil
}
