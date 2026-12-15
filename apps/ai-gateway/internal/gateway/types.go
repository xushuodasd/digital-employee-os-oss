package gateway

import (
	"encoding/json"

	"github.com/deos/ai-gateway/internal/billing"
)

// ChatRequest is the subset of the OpenAI chat completions request supported
// by the gateway. Tool definitions are forwarded verbatim; the control plane
// owns the tool registry, risk policy and approval flow.
type ChatRequest struct {
	Model         string          `json:"model"`
	Messages      []Message       `json:"messages"`
	Temperature   *float64        `json:"temperature,omitempty"`
	MaxTokens     int             `json:"max_tokens,omitempty"`
	Stream        bool            `json:"stream,omitempty"`
	StreamOptions *StreamOptions  `json:"stream_options,omitempty"`
	User          string          `json:"user,omitempty"`
	Tools         json.RawMessage `json:"tools,omitempty"`
	ToolChoice    json.RawMessage `json:"tool_choice,omitempty"`
	Functions     json.RawMessage `json:"functions,omitempty"`

	maxTokensField     string
	officialCapability string
	officialFiles      []OfficialFile

	// retryOnUpstreamUnavailable is a trusted internal opt-in, never decoded
	// from request JSON. The scheduled summary worker asks the gateway to
	// retry exactly one explicit upstream HTTP 503 before any result is
	// accepted. Generic dialog and public callers leave it false.
	retryOnUpstreamUnavailable bool
}

// EnableUpstreamUnavailableRetry grants the narrow scheduled-summary retry.
// Only a trusted internal adapter that already holds one idempotent invocation
// should call it; public request bodies and headers cannot reach this flag.
func (r *ChatRequest) EnableUpstreamUnavailableRetry() {
	r.retryOnUpstreamUnavailable = true
}

type StreamOptions struct {
	IncludeUsage bool `json:"include_usage,omitempty"`
}

type Message struct {
	Role       string     `json:"role"`
	Content    string     `json:"content"`
	ToolCalls  []ToolCall `json:"tool_calls,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
}

// ToolCall is an OpenAI-compatible function call requested by the model.
// Index is only present in streaming deltas and identifies the fragment's
// position within the assistant turn.
type ToolCall struct {
	Index    *int         `json:"index,omitempty"`
	ID       string       `json:"id,omitempty"`
	Type     string       `json:"type,omitempty"`
	Function ToolFunction `json:"function"`
}

// ToolFunction carries the tool name and the raw JSON arguments string.
type ToolFunction struct {
	Name      string `json:"name,omitempty"`
	Arguments string `json:"arguments,omitempty"`
}

type Usage struct {
	PromptTokens     int `json:"prompt_tokens"`
	CompletionTokens int `json:"completion_tokens"`
	TotalTokens      int `json:"total_tokens"`
}

func (u *Usage) Normalize() {
	if u.TotalTokens == 0 && (u.PromptTokens > 0 || u.CompletionTokens > 0) {
		u.TotalTokens = u.PromptTokens + u.CompletionTokens
	}
}

type ChatResponse struct {
	ID      string       `json:"id"`
	Object  string       `json:"object"`
	Created int64        `json:"created"`
	Model   string       `json:"model"`
	Choices []Choice     `json:"choices"`
	Usage   Usage        `json:"usage"`
	Deos    *Meta        `json:"deos,omitempty"`
	Sources []ChatSource `json:"sources,omitempty"`
}

type Choice struct {
	Index        int     `json:"index"`
	Message      Message `json:"message"`
	FinishReason string  `json:"finish_reason"`
}

type ChatSource struct {
	URL   string `json:"url"`
	Title string `json:"title"`
}

type ChatChunk struct {
	ID      string        `json:"id"`
	Object  string        `json:"object"`
	Created int64         `json:"created"`
	Model   string        `json:"model"`
	Choices []ChunkChoice `json:"choices"`
	Usage   *Usage        `json:"usage,omitempty"`
	Error   *APIError     `json:"error,omitempty"`
	Sources []ChatSource  `json:"sources,omitempty"`
}

type ChunkChoice struct {
	Index        int     `json:"index"`
	Delta        Delta   `json:"delta"`
	FinishReason *string `json:"finish_reason"`
}

type Delta struct {
	Role      string     `json:"role,omitempty"`
	Content   string     `json:"content,omitempty"`
	ToolCalls []ToolCall `json:"tool_calls,omitempty"`
}

type APIError struct {
	Message string `json:"message"`
	Type    string `json:"type,omitempty"`
	Code    string `json:"code,omitempty"`
}

// Meta is the request-level audit record returned alongside the completion.
// The control plane persists the same attribution and usage into its ledger.
type Meta struct {
	TraceID        string `json:"trace_id"`
	OrgID          string `json:"org_id"`
	AppID          string `json:"app_id,omitempty"`
	AgentID        string `json:"agent_id,omitempty"`
	RunID          string `json:"run_id,omitempty"`
	RequestedModel string `json:"requested_model"`
	Upstream       string `json:"upstream,omitempty"`
	UpstreamModel  string `json:"upstream_model,omitempty"`
	Attempts       int    `json:"attempts"`
	LatencyMS      int64  `json:"latency_ms"`
	Usage          Usage  `json:"usage"`
	CostMicros     int64  `json:"cost_micros"`
	ReservedMicros int64  `json:"reserved_micros,omitempty"`

	UpstreamRequestID  string  `json:"upstream_request_id,omitempty"`
	UpstreamCostMicros int64   `json:"upstream_cost_micros,omitempty"`
	UpstreamCostKnown  bool    `json:"-"`
	MarginMicros       int64   `json:"margin_micros,omitempty"`
	MarginPercent      float64 `json:"margin_percent,omitempty"`

	Capability                 string                  `json:"capability,omitempty"`
	RouteID                    string                  `json:"route_id,omitempty"`
	PricingRevision            int64                   `json:"pricing_revision,omitempty"`
	UsageUnits                 map[string]float64      `json:"usage_units,omitempty"`
	CustomerPrices             []billing.CustomerPrice `json:"customer_prices,omitempty"`
	UpstreamCurrency           string                  `json:"upstream_currency,omitempty"`
	UpstreamOriginalCostMicros int64                   `json:"upstream_original_cost_micros,omitempty"`
	PointsMicros               int64                   `json:"points_micros,omitempty"`

	Currency  string      `json:"currency"`
	Streamed  bool        `json:"streamed"`
	Offline   bool        `json:"offline,omitempty"`
	Watermark string      `json:"watermark,omitempty"`
	Safety    *SafetyMeta `json:"safety,omitempty"`
}

type SafetyMeta struct {
	InputRedactions        int  `json:"input_redactions,omitempty"`
	OutputRedactions       int  `json:"output_redactions,omitempty"`
	PromptInjection        bool `json:"prompt_injection,omitempty"`
	PromptInjectionMatches int  `json:"prompt_injection_matches,omitempty"`
}

// Result is what an upstream adapter returns after a successful call.
type Result struct {
	ID           string
	Model        string
	Created      int64
	Content      string
	FinishReason string
	Usage        Usage
	ToolCalls    []ToolCall
	SearchCalls  int
	PDFPages     int
	Sources      []ChatSource

	officialTokens officialTokenUsage
}

type StreamSink func(ChatChunk) error
