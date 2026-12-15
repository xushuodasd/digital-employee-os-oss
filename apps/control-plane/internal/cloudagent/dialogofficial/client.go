// Package dialogofficial is the control plane's focused client for Qiyao
// official chat models.
//
// Client resolves the tenant's official catalog through the trusted internal
// AI gateway, while PublicClient uses a managed desktop account binding to call
// the public Qiyao route directly. Both submit one non-streaming chat
// invocation per run step. The serving official invocation service already
// reserves, meters, and settles points for every invocation, so these clients
// deliberately perform no billing of their own and must not debit the same run
// again.
package dialogofficial

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	modelsPath      = "internal/v1/official/models"
	invocationsPath = "internal/v1/official/model-invocations"

	// retryOnUpstreamUnavailableHeader opts a trusted non-streaming invocation
	// into exactly one gateway retry after an explicit upstream HTTP 503. Only
	// the scheduled summary worker adapter requests it.
	retryOnUpstreamUnavailableHeader = "X-Deos-Retry-On-Upstream-Unavailable"
	retryOnUpstreamUnavailableValue  = "1"

	defaultMaxTokens = 1024
	maxMessages      = 512
	maxMessagesBytes = 4 << 20
	maxResponseBytes = 4 << 20
	maxErrorBytes    = 64 << 10
	requestTimeout   = 150 * time.Second
)

// Stable, machine-readable codes returned by *Error. They never contain
// upstream text, credentials, or gateway addresses.
const (
	CodeInvalidConfig       = "invalid_config"
	CodeInvalidInput        = "invalid_input"
	CodeModelUnavailable    = "model_unavailable"
	CodeUnauthorized        = "gateway_unauthorized"
	CodeForbidden           = "gateway_forbidden"
	CodeInsufficientBalance = "insufficient_balance"
	CodeBudgetExceeded      = "budget_exceeded"
	CodeRateLimited         = "rate_limited"
	CodePending             = "invocation_pending"
	CodeTimeout             = "gateway_timeout"
	CodeRedirectDenied      = "redirect_denied"
	CodeConflict            = "invocation_conflict"
	CodeAlreadyProcessed    = "invocation_already_processed"
	CodeRejected            = "invocation_rejected"
	CodeUnavailable         = "gateway_unavailable"
	CodeOutputTokenLimit    = "output_token_limit"
	CodeInvalidResponse     = "invalid_response"
)

var (
	identityPattern     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`)
	upstreamCodePattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,63}$`)
)

// Error is the sanitized failure type returned by Client. It carries only
// values safe to surface to callers; upstream response bodies and configured
// secrets are never embedded.
type Error struct {
	Code       string
	Message    string
	HTTPStatus int
	Retryable  bool
}

func (e *Error) Error() string {
	if e == nil {
		return ""
	}
	return e.Code + ": " + e.Message
}

func newError(code, message string) *Error {
	return &Error{Code: code, Message: message}
}

// Message is one official chat turn.
type Message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// RunCompletion invokes one turn of a single run. Call it sequentially, with
// distinct step values for new turns and the same step when replaying a turn.
// After selection, every turn validates and uses the same catalog model ID.
type RunCompletion func(ctx context.Context, step int, messages []Message) (string, error)

type runModel string

func (m *runModel) selectFrom(catalog []catalogModel, configured string) (string, int, error) {
	if *m != "" {
		configured = string(*m)
	}
	model, err := selectModel(catalog, configured)
	if err != nil {
		return "", 0, err
	}
	*m = runModel(model.ID)
	return model.ID, tokenCap(model.MaxOutputTokens), nil
}

// Client invokes official chat models through the internal gateway. It is safe
// for concurrent use.
type Client struct {
	base                       *url.URL
	token                      string
	configuredModel            string
	http                       *http.Client
	retryOnUpstreamUnavailable bool
	requireCompleteAction      bool
}

// Option configures a Client built by New.
type Option func(*Client)

// WithCompleteAction requires a completed model turn before its text can be
// parsed and executed. Standalone text consumers may use partial summaries.
func WithCompleteAction() Option {
	return func(c *Client) { c.requireCompleteAction = true }
}

// WithUpstreamUnavailableRetry opts this client into the gateway's single
// same-key retry after an explicit upstream HTTP 503. Only the trusted
// scheduled summary worker adapter uses it; dialog and public clients keep the
// default single-call contract.
func WithUpstreamUnavailableRetry() Option {
	return func(client *Client) {
		client.retryOnUpstreamUnavailable = true
	}
}

// New builds a client for the trusted internal AI gateway.
//
// gatewayURL must be the configured AI_GATEWAY_URL. internalToken is the
// shared INTERNAL_API_TOKEN. configuredModel optionally pins a catalog model
// (DEOS_DIALOG_MODEL_ID); when empty, the enabled default chat model is used.
func New(gatewayURL, internalToken, configuredModel string, options ...Option) (*Client, error) {
	base, err := parseGatewayURL(gatewayURL)
	if err != nil {
		return nil, err
	}
	if !validToken(internalToken) {
		return nil, newError(CodeInvalidConfig, "a valid internal gateway token is required")
	}
	configuredModel = strings.TrimSpace(configuredModel)
	if configuredModel != "" && !identityPattern.MatchString(configuredModel) {
		return nil, newError(CodeInvalidConfig, "the configured dialog model identifier is invalid")
	}
	var transport http.RoundTripper = http.DefaultTransport
	if base, ok := http.DefaultTransport.(*http.Transport); ok {
		transport = base.Clone()
	}
	client := &Client{
		base:            base,
		token:           internalToken,
		configuredModel: configuredModel,
		http: &http.Client{
			Transport:     transport,
			Timeout:       requestTimeout,
			CheckRedirect: denyRedirect,
		},
	}
	for _, option := range options {
		if option != nil {
			option(client)
		}
	}
	return client, nil
}

// denyRedirect never follows a redirect. Returning ErrUseLastResponse leaves
// the 3xx visible so the caller can reject it without contacting Location.
func denyRedirect(*http.Request, []*http.Request) error {
	return http.ErrUseLastResponse
}

// ForRun creates the model selector and completion function for one run.
// It resolves the catalog on the first turn after the worker's access check.
func (c *Client) ForRun(orgID, ownerID, runID string) RunCompletion {
	var model runModel
	return func(ctx context.Context, step int, messages []Message) (string, error) {
		return c.complete(ctx, orgID, ownerID, runID, step, messages, &model)
	}
}

// Complete performs a standalone turn. Multi-turn callers use ForRun.
func (c *Client) Complete(ctx context.Context, orgID, ownerID, runID string, step int, messages []Message) (string, error) {
	return c.ForRun(orgID, ownerID, runID)(ctx, step, messages)
}

func (c *Client) complete(
	ctx context.Context, orgID, ownerID, runID string, step int, messages []Message, selected *runModel,
) (string, error) {
	if c == nil {
		return "", newError(CodeInvalidConfig, "the official dialog client is not configured")
	}
	if ctx == nil {
		return "", newError(CodeInvalidInput, "a context is required")
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := validateInput(orgID, ownerID, runID, step, messages); err != nil {
		return "", err
	}
	trace := newTraceID()
	catalog, err := c.discover(ctx, orgID, ownerID, trace)
	if err != nil {
		return "", err
	}
	model, maxTokens, err := selected.selectFrom(catalog, c.configuredModel)
	if err != nil {
		return "", err
	}
	return c.invoke(ctx, orgID, ownerID, model, maxTokens,
		idempotencyKey(orgID, ownerID, runID, step), trace, messages)
}

func parseGatewayURL(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, newError(CodeInvalidConfig, "the AI gateway URL is required")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" || u.Host == "" || u.Hostname() == "" ||
		(u.Scheme != "http" && u.Scheme != "https") ||
		u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Opaque != "" {
		return nil, newError(CodeInvalidConfig, "the AI gateway URL must be a plain http(s) origin")
	}
	return u, nil
}

func validToken(token string) bool {
	if token == "" || strings.TrimSpace(token) == "" || len(token) > 4096 {
		return false
	}
	return !strings.ContainsAny(token, "\x00\r\n")
}

func validateInput(orgID, ownerID, runID string, step int, messages []Message) *Error {
	if err := validateRunInput(orgID, ownerID, runID, step); err != nil {
		return err
	}
	if len(messages) == 0 {
		return newError(CodeInvalidInput, "at least one dialog message is required")
	}
	if len(messages) > maxMessages {
		return newError(CodeInvalidInput, "too many dialog messages")
	}
	total := 0
	for _, message := range messages {
		switch message.Role {
		case "system", "user", "assistant":
		default:
			return newError(CodeInvalidInput, "unsupported dialog message role")
		}
		if strings.TrimSpace(message.Content) == "" {
			return newError(CodeInvalidInput, "dialog message content is required")
		}
		total += len(message.Content)
		if total > maxMessagesBytes {
			return newError(CodeInvalidInput, "dialog input is too large")
		}
	}
	return nil
}

func validateRunInput(orgID, ownerID, runID string, step int) *Error {
	if !identityPattern.MatchString(orgID) {
		return newError(CodeInvalidInput, "a valid tenant identifier is required")
	}
	if !identityPattern.MatchString(ownerID) {
		return newError(CodeInvalidInput, "a valid owner identifier is required")
	}
	if runID == "" || len(runID) > 256 || strings.ContainsAny(runID, "\x00\r\n") {
		return newError(CodeInvalidInput, "a valid run identifier is required")
	}
	if step < 0 {
		return newError(CodeInvalidInput, "the dialog step must not be negative")
	}
	return nil
}

type catalogModel struct {
	ID              string   `json:"id"`
	Enabled         bool     `json:"enabled"`
	Default         bool     `json:"default"`
	ContextTokens   int      `json:"contextTokens"`
	MaxOutputTokens int      `json:"maxOutputTokens"`
	Capabilities    []string `json:"capabilities"`
}

type catalogResponse struct {
	Models []catalogModel `json:"models"`
}

func (c *Client) discover(ctx context.Context, orgID, ownerID, trace string) ([]catalogModel, error) {
	req, err := c.newRequest(ctx, http.MethodGet, modelsPath, nil, orgID, ownerID, trace, "")
	if err != nil {
		return nil, err
	}
	resp, err := c.do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	return decodeCatalogResponse(resp)
}

// decodeCatalogResponse parses the catalog response shared by the trusted
// internal gateway and the public official route.
func decodeCatalogResponse(resp *http.Response) ([]catalogModel, error) {
	if resp.StatusCode != http.StatusOK {
		return nil, statusError(resp)
	}
	if err := requireJSONResponse(resp); err != nil {
		return nil, err
	}
	var catalog catalogResponse
	if err := decodeJSON(resp.Body, maxResponseBytes, &catalog); err != nil {
		if failure := readFailure(err); failure != nil {
			return nil, failure
		}
		return nil, newError(CodeInvalidResponse, "the official model catalog is invalid")
	}
	if catalog.Models == nil {
		return nil, newError(CodeInvalidResponse, "the official model catalog is invalid")
	}
	return catalog.Models, nil
}

func selectModel(models []catalogModel, configured string) (catalogModel, error) {
	for _, model := range models {
		selected := model.ID == configured || (configured == "" && model.Default)
		if selected && model.Enabled && slices.Contains(model.Capabilities, "chat") &&
			identityPattern.MatchString(model.ID) {
			return model, nil
		}
	}
	if configured != "" {
		return catalogModel{}, newError(CodeModelUnavailable, "the selected dialog model is not enabled for chat")
	}
	return catalogModel{}, newError(CodeModelUnavailable, "no enabled default official model supports chat")
}

func tokenCap(modelMax int) int {
	if modelMax > 0 {
		return modelMax
	}
	return defaultMaxTokens
}

type invocationRequest struct {
	Model      string          `json:"model"`
	Capability string          `json:"capability"`
	Stream     bool            `json:"stream"`
	Input      invocationInput `json:"input"`
}

type invocationInput struct {
	Messages  []Message `json:"messages"`
	MaxTokens int       `json:"max_tokens,omitempty"`
}

type chatResponse struct {
	modelAttribution
	Choices []struct {
		Message struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"message"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
}

type modelAttribution struct {
	Model string `json:"model"`
	Usage struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
		TotalTokens      int `json:"total_tokens"`
	} `json:"usage"`
	// Deos carries the gateway's settled attribution and retail points. It is
	// read only for operator observability; this client never bills a run.
	Deos *struct {
		PointsMicros int64 `json:"points_micros"`
	} `json:"deos"`
}

func (r chatResponse) content() (string, bool) {
	if len(r.Choices) == 0 {
		return "", false
	}
	message := r.Choices[0].Message
	if message.Role != "" && message.Role != "assistant" {
		return "", false
	}
	if strings.TrimSpace(message.Content) == "" {
		return "", false
	}
	return message.Content, true
}

func (r chatResponse) outputLimitReached() bool {
	if len(r.Choices) == 0 || r.Choices[0].FinishReason != "length" {
		return false
	}
	message := r.Choices[0].Message
	return (message.Role == "" || message.Role == "assistant") && strings.TrimSpace(message.Content) == ""
}

func (c *Client) invoke(ctx context.Context, orgID, ownerID, model string, maxTokens int,
	key, trace string, messages []Message) (string, error) {
	body, err := json.Marshal(invocationRequest{
		Model:      model,
		Capability: "chat",
		Stream:     false,
		Input: invocationInput{
			Messages:  messages,
			MaxTokens: maxTokens,
		},
	})
	if err != nil {
		return "", newError(CodeInvalidInput, "could not encode the dialog request")
	}
	req, err := c.newRequest(ctx, http.MethodPost, invocationsPath, body, orgID, ownerID, trace, key)
	if err != nil {
		return "", err
	}
	if c.retryOnUpstreamUnavailable {
		// Mark only this non-streaming invocation; catalog discovery and the
		// default dialog client never carry the internal retry marker.
		req.Header.Set(retryOnUpstreamUnavailableHeader, retryOnUpstreamUnavailableValue)
	}
	resp, err := c.do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	result, err := decodeChatResponse(resp, c.requireCompleteAction)
	if err != nil {
		return "", err
	}
	content, _ := result.content()
	return content, nil
}

// decodeChatResponse parses a non-streaming chat result shared by the trusted
// internal gateway and the public official route. The public route normally
// returns raw chat choices, but an idempotent replay may return the invocation
// envelope with the completed result nested under "result".
func decodeChatResponse(resp *http.Response, requireCompleteAction bool) (chatResponse, error) {
	if resp.StatusCode != http.StatusOK {
		return chatResponse{}, statusError(resp)
	}
	if err := requireJSONResponse(resp); err != nil {
		return chatResponse{}, err
	}
	raw, err := readResponseBytes(resp.Body, maxResponseBytes)
	if err != nil {
		if failure := readFailure(err); failure != nil {
			return chatResponse{}, failure
		}
		return chatResponse{}, newError(CodeInvalidResponse, "the official model response is invalid")
	}
	var wire struct {
		chatResponse
		Result *chatResponse `json:"result"`
	}
	if json.Unmarshal(raw, &wire) != nil {
		return chatResponse{}, newError(CodeInvalidResponse, "the official model response is invalid")
	}
	result := wire.chatResponse
	if len(result.Choices) == 0 && wire.Result != nil {
		result = *wire.Result
		if result.Model == "" {
			result.Model = wire.Model
		}
	}
	if requireCompleteAction && len(result.Choices) > 0 {
		choice := result.Choices[0]
		if choice.Message.Role != "" && choice.Message.Role != "assistant" {
			return chatResponse{}, newError(CodeInvalidResponse, "the official action has an unexpected role")
		}
		switch choice.FinishReason {
		case "", "stop": // Some compatible providers omit the finish reason.
		case "length":
			return chatResponse{}, newError(CodeOutputTokenLimit, "the official action reached its output token limit")
		default:
			return chatResponse{}, newError(CodeInvalidResponse, "the official action did not finish normally")
		}
	}
	if _, ok := result.content(); ok {
		return result, nil
	}
	if result.outputLimitReached() {
		return chatResponse{}, newError(CodeOutputTokenLimit, "the official model reached its output token limit without usable content")
	}
	return chatResponse{}, newError(CodeInvalidResponse, "the official model returned no usable content")
}

func (c *Client) newRequest(ctx context.Context, method, path string, body []byte,
	orgID, ownerID, trace, idempotency string) (*http.Request, error) {
	u := c.base.JoinPath(path)
	req, err := http.NewRequestWithContext(ctx, method, u.String(), bytes.NewReader(body))
	if err != nil {
		return nil, newError(CodeUnavailable, "could not create the model gateway request")
	}
	req.Header.Set("X-Internal-Token", c.token)
	req.Header.Set("X-Tenant-ID", orgID)
	req.Header.Set("X-Subject-ID", ownerID)
	req.Header.Set("X-Trace-Id", trace)
	req.Header.Set("X-Request-Id", trace)
	req.Header.Set("Accept", "application/json")
	if len(body) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	if idempotency != "" {
		req.Header.Set("Idempotency-Key", idempotency)
	}
	return req, nil
}

func (c *Client) do(req *http.Request) (*http.Response, error) {
	return doRequest(c.http, req)
}

// doRequest applies the shared timeout, redirect, and sanitized-failure
// contract to both the trusted internal gateway and the public official route.
func doRequest(client *http.Client, req *http.Request) (*http.Response, error) {
	resp, err := client.Do(req)
	if err != nil {
		if failure := readFailure(err); failure != nil {
			return nil, failure
		}
		if errors.Is(err, context.Canceled) {
			return nil, context.Canceled
		}
		return nil, newError(CodeUnavailable, "the model gateway is unavailable")
	}
	if resp.StatusCode >= 300 && resp.StatusCode < 400 {
		_ = resp.Body.Close()
		failure := newError(CodeRedirectDenied, "the model gateway redirected the request")
		failure.HTTPStatus = resp.StatusCode
		return nil, failure
	}
	return resp, nil
}

func readFailure(err error) *Error {
	if errors.Is(err, context.DeadlineExceeded) || isTimeout(err) {
		failure := newError(CodeTimeout, "the model gateway timed out")
		failure.Retryable = true
		return failure
	}
	return nil
}

func isTimeout(err error) bool {
	var timeout interface{ Timeout() bool }
	return errors.As(err, &timeout) && timeout.Timeout()
}

func statusError(resp *http.Response) *Error {
	remote := readRemoteCode(resp.Body)
	var failure *Error
	switch resp.StatusCode {
	case http.StatusAccepted:
		failure = newError(CodePending, "the official model invocation is still pending")
		failure.Retryable = true
	case http.StatusUnauthorized:
		failure = newError(CodeUnauthorized, "the model gateway rejected the credential")
	case http.StatusForbidden:
		failure = newError(CodeForbidden, "the model gateway rejected the identity")
	case http.StatusPaymentRequired:
		if remote == "budget_exceeded" {
			failure = newError(CodeBudgetExceeded, "the tenant budget is exhausted")
		} else {
			failure = newError(CodeInsufficientBalance, "the tenant wallet cannot cover this invocation")
		}
	case http.StatusNotFound:
		failure = newError(CodeModelUnavailable, "the official model is unavailable")
	case http.StatusConflict:
		if remote == "invocation_already_processed" {
			failure = newError(CodeAlreadyProcessed, "the official invocation was already processed")
		} else {
			failure = newError(CodeConflict, "the official invocation conflicts with an earlier request")
		}
	case http.StatusTooManyRequests:
		failure = newError(CodeRateLimited, "the official model is rate limited")
		failure.Retryable = true
	case http.StatusRequestEntityTooLarge, http.StatusBadRequest, http.StatusUnprocessableEntity:
		failure = newError(CodeRejected, "the official model invocation was rejected")
	case http.StatusGatewayTimeout:
		failure = newError(CodeTimeout, "the model gateway timed out")
		failure.Retryable = true
	default:
		switch {
		case resp.StatusCode == http.StatusServiceUnavailable && strings.EqualFold(remote, CodeModelUnavailable):
			failure = newError(CodeModelUnavailable, "the official model is unavailable")
		case resp.StatusCode >= 500:
			failure = newError(CodeUnavailable, "the model gateway is unavailable")
			failure.Retryable = true
		default:
			failure = newError(CodeRejected, "the official model invocation was rejected")
		}
	}
	failure.HTTPStatus = resp.StatusCode
	return failure
}

func readRemoteCode(r io.Reader) string {
	var body struct {
		Code  string `json:"code"`
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.NewDecoder(io.LimitReader(r, maxErrorBytes)).Decode(&body); err != nil {
		return ""
	}
	code := body.Code
	if code == "" {
		code = body.Error.Code
	}
	if upstreamCodePattern.MatchString(code) {
		return code
	}
	return ""
}

func requireJSONResponse(resp *http.Response) *Error {
	contentType := resp.Header.Get("Content-Type")
	if contentType == "" {
		return nil
	}
	mediaType, _, err := mime.ParseMediaType(contentType)
	if err != nil || mediaType != "application/json" {
		return newError(CodeInvalidResponse, "the official model gateway returned an unexpected content type")
	}
	return nil
}

func decodeJSON(r io.Reader, limit int64, out any) error {
	raw, err := readResponseBytes(r, limit)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, out)
}

// readResponseBytes applies the shared response bound and JSON validity check.
func readResponseBytes(r io.Reader, limit int64) ([]byte, error) {
	raw, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(raw)) > limit || !json.Valid(raw) {
		return nil, errors.New("invalid JSON response")
	}
	return raw, nil
}

func idempotencyKey(orgID, ownerID, runID string, step int) string {
	sum := sha256.Sum256([]byte(orgID + "\x00" + ownerID + "\x00" + runID + "\x00" + strconv.Itoa(step)))
	return "dialog-" + hex.EncodeToString(sum[:])
}

func newTraceID() string {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err == nil {
		return "dialog-" + hex.EncodeToString(buf[:])
	}
	return "dialog-" + strconv.FormatInt(time.Now().UnixNano(), 36)
}
