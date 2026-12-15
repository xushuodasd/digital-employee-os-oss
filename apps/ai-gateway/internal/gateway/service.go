package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/deos/ai-gateway/internal/billing"
	"github.com/deos/ai-gateway/internal/config"
	"github.com/deos/ai-gateway/internal/safety"
)

var errContentBlocked = errors.New("content blocked")

type Principal struct {
	OrgID   string
	UserID  string
	Roles   []string
	AppID   string
	AgentID string
	RunID   string
}

// BillingClient is the ledger boundary. The gateway only knows about
// reservations and trace IDs; balances live in the control plane.
type BillingClient interface {
	Reserve(ctx context.Context, req billing.ReserveRequest) (billing.Reservation, error)
	Settle(ctx context.Context, req billing.SettleRequest) error
	Release(ctx context.Context, req billing.ReleaseRequest) error
}

type Service struct {
	cfg             config.Config
	upstreams       map[string]Upstream
	models          map[string]config.Model
	logger          *slog.Logger
	billingMode     string
	billingClient   BillingClient
	safety          *safety.Filter
	official        *officialRouting
	officialHTTP    *http.Client
	officialJournal *officialJournal
}

func NewService(cfg config.Config, upstreams map[string]Upstream, logger *slog.Logger) *Service {
	if logger == nil {
		logger = slog.Default()
	}
	models := make(map[string]config.Model, len(cfg.Models))
	for _, model := range cfg.Models {
		models[model.ID] = model
	}
	svc := &Service{cfg: cfg, upstreams: upstreams, models: models, logger: logger,
		official: newOfficialRouting(), officialHTTP: newOfficialHTTPClient()}
	svc.loadOfficialJournal()
	return svc
}

// SetBilling enables reserve/settle/release for this service. Mode is one of
// config.BillingOff, config.BillingShadow, or config.BillingEnforce.
func (s *Service) SetBilling(mode string, client BillingClient) {
	s.billingMode = mode
	s.billingClient = client
}

// SetSafety enables input/output safety checks.
func (s *Service) SetSafety(filter *safety.Filter) {
	s.safety = filter
}

// Offline reports whether the gateway runs in an isolated deployment that only
// allows local/private upstreams.
func (s *Service) Offline() bool { return s.cfg.Offline }

// WatermarkEnabled reports whether responses carry provenance watermarks.
func (s *Service) WatermarkEnabled() bool { return s.cfg.Watermark.Enabled }

type ModelInfo struct {
	ID                string   `json:"id"`
	DisplayName       string   `json:"display_name"`
	MaxOutputTokens   int      `json:"max_output_tokens,omitempty"`
	Currency          string   `json:"currency"`
	InputMicrosPer1K  int64    `json:"input_micros_per_1k"`
	OutputMicrosPer1K int64    `json:"output_micros_per_1k"`
	Candidates        []string `json:"candidates"`
	Official          bool     `json:"official,omitempty"`
	Default           bool     `json:"default,omitempty"`
}

// Models returns the public catalog with the primary enabled candidate price.
func (s *Service) Models() []ModelInfo {
	models := s.cfg.Models
	if s.cfg.ModelAdapters != nil {
		models = append([]config.Model(nil), models...)
		for _, adapter := range s.cfg.ModelAdapters.List() {
			if _, exists := s.models[adapter.ID]; !exists {
				models = append(models, adapter.Model())
				continue
			}
			for index := range models {
				if models[index].ID == adapter.ID {
					models[index] = adapter.Model()
					break
				}
			}
		}
	}
	infos := make([]ModelInfo, 0, len(models))
	officialIDs := map[string]bool{}
	if s.cfg.OfficialModels != nil {
		now := time.Now()
		for _, model := range s.cfg.OfficialModels.Catalog() {
			officialIDs[model.ID] = true
			if !model.Enabled || !slices.Contains(model.Capabilities, "chat") || !model.HasCompleteChatPricing(now) {
				continue
			}
			info := ModelInfo{ID: model.ID, DisplayName: model.DisplayName, MaxOutputTokens: model.MaxOutputTokens,
				Currency: "CNY", Official: true, Default: model.Default, Candidates: []string{}}
			prices := effectiveOfficialPrices(model.OfficialModel, "chat", now)
			info.InputMicrosPer1K = officialRateMicros(prices, "input_tokens_1k")
			info.OutputMicrosPer1K = officialRateMicros(prices, "output_tokens_1k")
			if model.VerifiedCapabilities["chat"] {
				info.Candidates = append(info.Candidates, "official")
			}
			infos = append(infos, info)
		}
	}
	for _, model := range models {
		if officialIDs[model.ID] {
			continue
		}
		info := ModelInfo{
			ID:              model.ID,
			DisplayName:     model.DisplayName,
			MaxOutputTokens: model.MaxOutputTokens,
			Currency:        s.cfg.Currency,
			Candidates:      []string{},
		}
		for _, candidate := range model.Candidates {
			if _, ok := s.upstreams[candidate.Upstream]; !ok {
				continue
			}
			info.Candidates = append(info.Candidates, candidate.Upstream)
			if len(info.Candidates) == 1 {
				info.InputMicrosPer1K = candidate.InputMicrosPer1K
				info.OutputMicrosPer1K = candidate.OutputMicrosPer1K
			}
		}
		infos = append(infos, info)
	}
	return infos
}

func (s *Service) Chat(ctx context.Context, principal Principal, req ChatRequest, traceID string) (*ChatResponse, *Meta, *Error) {
	result, meta, gerr := s.run(ctx, principal, req, traceID, false, nil)
	if gerr != nil {
		return nil, meta, gerr
	}
	created := result.Created
	if created == 0 {
		created = time.Now().Unix()
	}
	id := result.ID
	if id == "" || meta.Capability != "" {
		id = "chatcmpl-" + traceID
	}
	return &ChatResponse{
		ID:      id,
		Object:  "chat.completion",
		Created: created,
		Model:   req.Model,
		Choices: []Choice{{
			Index:        0,
			Message:      Message{Role: "assistant", Content: result.Content, ToolCalls: result.ToolCalls},
			FinishReason: result.FinishReason,
		}},
		Usage:   meta.Usage,
		Deos:    meta.CustomerMeta(),
		Sources: result.Sources,
	}, meta, nil
}

func (s *Service) ChatStream(ctx context.Context, principal Principal, req ChatRequest, traceID string, sink StreamSink) (*Meta, *Error) {
	_, meta, gerr := s.run(ctx, principal, req, traceID, true, sink)
	if gerr != nil {
		return meta, gerr
	}
	return meta, nil
}

type attemptRecord struct {
	Upstream  string `json:"upstream"`
	Model     string `json:"model"`
	Kind      string `json:"kind"`
	Status    int    `json:"status,omitempty"`
	Message   string `json:"message"`
	LatencyMS int64  `json:"latency_ms"`
}

func (s *Service) run(
	ctx context.Context,
	principal Principal,
	req ChatRequest,
	traceID string,
	stream bool,
	sink StreamSink,
) (*Result, *Meta, *Error) {
	start := time.Now()
	meta := &Meta{
		TraceID:        traceID,
		OrgID:          principal.OrgID,
		AppID:          principal.AppID,
		AgentID:        principal.AgentID,
		RunID:          principal.RunID,
		RequestedModel: req.Model,
		Currency:       s.cfg.Currency,
		Streamed:       stream,
		Offline:        s.cfg.Offline,
	}

	if gerr := validateRequest(&req); gerr != nil {
		return nil, meta, gerr
	}
	model, ok := s.models[req.Model]
	if s.cfg.ModelAdapters != nil {
		if adapter, found := s.cfg.ModelAdapters.Get(req.Model); found {
			model, ok = adapter.Model(), true
			req.maxTokensField = adapter.MaxTokensField
			switch adapter.TemperatureMode {
			case "default":
				if req.Temperature == nil {
					req.Temperature = adapter.DefaultTemperature
				}
			case "omit":
				req.Temperature = nil
			}
		}
	}
	var managedTargets map[string]config.OfficialTarget
	var orderedTargets []config.OfficialTarget
	var customerPrices []billing.CustomerPrice
	var managedRetryOnUnavailable bool
	if s.cfg.OfficialModels != nil {
		managed, routes, revision, exists := s.cfg.OfficialModels.Model(req.Model)
		if exists {
			if s.billingMode != config.BillingEnforce || s.billingClient == nil || s.cfg.Currency != "CNY" || s.officialJournal.err != nil {
				return nil, meta, newError(503, "billing_unavailable", "official models require enforced CNY billing")
			}
			capability := req.officialCapability
			if capability == "" {
				capability = "chat"
				if len(req.Tools) > 0 || len(req.Functions) > 0 {
					capability = "tools"
				}
			}
			req.officialCapability = capability
			customerPrices = effectiveOfficialPrices(managed, capability, start)
			if !managed.Enabled || !slices.Contains(managed.Capabilities, capability) || len(customerPrices) == 0 ||
				(capability == "chat" && !managed.HasCompleteChatPricing(start)) {
				return nil, meta, newError(503, "model_unavailable", "official model capability is unavailable")
			}
			if !slices.ContainsFunc(routes, func(target config.OfficialTarget) bool { return slices.Contains(target.Verified, capability) }) {
				return nil, meta, newError(503, "model_unavailable", "official model capability has no verified route")
			}
			// Count every configured, verified target for the capability, not
			// just the currently healthy subset. A model with any fallback
			// configuration keeps its existing multi-target behavior and never
			// opts into the single-target unavailable retry.
			managedRetryOnUnavailable = req.retryOnUpstreamUnavailable && capability == "chat" &&
				configuredChatTargetCount(routes, capability) == 1
			meta.Capability, meta.PricingRevision, meta.CustomerPrices = capability, revision, customerPrices
			model, ok = config.Model{ID: managed.ID, MaxOutputTokens: managed.MaxOutputTokens}, true
			managedTargets = make(map[string]config.OfficialTarget, len(routes))
			orderedTargets = s.official.order(routes, capability)
			for _, target := range orderedTargets {
				managedTargets[target.ID] = target
				model.Candidates = append(model.Candidates, config.Candidate{
					Upstream: target.ID, Model: target.UpstreamModel,
					InputMicrosPer1K:  officialRateMicros(customerPrices, "input_tokens_1k"),
					OutputMicrosPer1K: officialRateMicros(customerPrices, "output_tokens_1k"),
				})
			}
		}
	}
	if !ok || (req.officialCapability != "" && managedTargets == nil) {
		return nil, meta, newError(404, "model_not_found", fmt.Sprintf("model %q is not in the catalog", req.Model))
	}
	if model.MaxOutputTokens > 0 {
		if req.MaxTokens > model.MaxOutputTokens {
			return nil, meta, newError(400, "invalid_request",
				fmt.Sprintf("max_tokens exceeds the %d token limit for model %q", model.MaxOutputTokens, req.Model))
		}
		if req.MaxTokens <= 0 {
			req.MaxTokens = model.MaxOutputTokens
		}
	}

	if s.safety != nil && s.safety.Enabled() {
		meta.Safety = &SafetyMeta{}
		filtered := make([]Message, 0, len(req.Messages))
		for _, message := range req.Messages {
			if message.Role == "user" {
				if matched, _ := s.safety.DetectPromptInjection(message.Content); matched {
					meta.Safety.PromptInjection = true
					meta.Safety.PromptInjectionMatches++
					if s.safety.PromptInjectionMode() == "block" {
						return nil, meta, newError(400, "prompt_injection_blocked",
							"input contains prompt injection patterns")
					}
				}
			}
			content, redactions, blocked := s.safety.Inspect(message.Content)
			if blocked {
				return nil, meta, newError(400, "content_blocked", "input contains blocked content")
			}
			if redactions > 0 {
				message.Content = content
				meta.Safety.InputRedactions += redactions
			}
			filtered = append(filtered, message)
		}
		req.Messages = filtered
	}

	candidates := make([]config.Candidate, 0, len(model.Candidates))
	for _, candidate := range model.Candidates {
		_, static := s.upstreams[candidate.Upstream]
		_, managed := managedTargets[candidate.Upstream]
		if static || managed {
			candidates = append(candidates, candidate)
		}
	}
	if len(candidates) == 0 && managedTargets == nil {
		return nil, meta, newError(503, "model_unavailable",
			fmt.Sprintf("no enabled upstream for model %q", req.Model))
	}

	reqCtx, cancel := context.WithTimeout(ctx, s.cfg.RequestTimeout)
	defer cancel()
	var observeFirst func(time.Duration, error)
	var officialAmount int64
	if managedTargets != nil {
		var withinLimit bool
		officialAmount, withinLimit = estimateOfficialChatCost(&req, customerPrices)
		if !withinLimit {
			return nil, meta, newError(400, "invalid_request", "official model input exceeds the billable token limit")
		}
		var first int
		first, observeFirst = s.official.firstAvailable(orderedTargets)
		if observeFirst == nil {
			return nil, meta, officialCapacityError()
		}
		defer func() {
			if observeFirst != nil {
				observeFirst(0, context.Canceled)
			}
		}()
		candidates = candidates[first:]
		if !s.reserveOfficialChatAccounting() {
			return nil, meta, newError(503, "billing_unavailable", "official settlement journal is at capacity")
		}
		defer s.releaseOfficialChatAccounting()
	}

	var reservation *billing.Reservation
	if s.billingClient != nil && s.billingMode != config.BillingOff {
		amount := officialAmount
		if managedTargets == nil {
			amount = estimateReservation(&req, candidates)
		}
		reserved, err := s.billingClient.Reserve(reqCtx, billing.ReserveRequest{
			OrgID:        principal.OrgID,
			UserID:       principal.UserID,
			RequestID:    traceID,
			Model:        req.Model,
			AppID:        principal.AppID,
			AgentID:      principal.AgentID,
			RunID:        principal.RunID,
			Currency:     s.cfg.Currency,
			AmountMicros: amount,
		})
		switch {
		case err == nil:
			if managedTargets != nil && (reserved.Replayed || (reserved.Status != "" && reserved.Status != "held")) {
				return nil, meta, newError(409, "invocation_already_processed", "this request was already processed")
			}
			reservation = &reserved
			meta.ReservedMicros = reserved.ReservedMicros
		case errors.Is(err, billing.ErrPilotRequired):
			return nil, meta, newError(403, "pilot_required", "activate a Qiyao pilot invitation first")
		case errors.Is(err, billing.ErrPilotExpired):
			return nil, meta, newError(403, "pilot_expired", "the Qiyao pilot has expired")
		case errors.Is(err, billing.ErrBudgetExceeded):
			if s.billingMode == config.BillingEnforce {
				return nil, meta, newError(402, "budget_exceeded",
					"monthly budget is exhausted for this request")
			}
			s.logger.Warn("billing reserve skipped: budget exceeded",
				"trace_id", traceID, "org_id", principal.OrgID, "err", err)
		case errors.Is(err, billing.ErrInsufficientBalance):
			if s.billingMode == config.BillingEnforce {
				return nil, meta, newError(402, "insufficient_balance",
					"wallet balance is insufficient for this request")
			}
			s.logger.Warn("billing reserve skipped",
				"trace_id", traceID, "org_id", principal.OrgID, "err", err)
		default:
			s.logger.Warn("billing reserve failed",
				"trace_id", traceID, "org_id", principal.OrgID, "err", err)
			if s.billingMode == config.BillingEnforce {
				return nil, meta, newError(503, "billing_unavailable",
					"billing service is unavailable")
			}
		}
	}
	settled := false
	if reservation != nil {
		defer func() {
			if !settled {
				s.releaseBilling(ctx, meta)
			}
		}()
	}
	// The retry reuses this one reservation: it must be an already-held,
	// non-replayed enforce hold, and the request must still be non-streaming.
	// An empty status remains valid for every other billing path, but it never
	// opts a request into this extra call.
	retryOnUpstreamUnavailable := managedRetryOnUnavailable && !stream &&
		s.billingMode == config.BillingEnforce && s.billingClient != nil &&
		reservation != nil && !reservation.Replayed && reservation.Status == "held"

	attempts := make([]attemptRecord, 0, len(candidates)*s.cfg.Retry.MaxAttemptsPerUpstream)
	var last *UpstreamError

	for _, candidate := range candidates {
		upstream := s.upstreams[candidate.Upstream]
		target, managed := managedTargets[candidate.Upstream]
		maxAttempts := s.cfg.Retry.MaxAttemptsPerUpstream
		if managed {
			native := nativeUpstream{target: target, client: s.officialHTTP}
			if !stream && req.officialCapability == "tools" {
				native.client = officialToolsHTTPClient(native.client)
				native.attemptTimeout = officialToolsAttemptTimeout
			}
			upstream = native
			maxAttempts = 1
			if retryOnUpstreamUnavailable {
				// At most one extra attempt, on the same target and hold.
				maxAttempts = 2
			}
		}
		for attempt := 1; attempt <= maxAttempts; attempt++ {
			var observe func(time.Duration, error)
			if managed {
				observe, observeFirst = observeFirst, nil
				if observe == nil {
					var acquired bool
					observe, acquired = s.official.acquire(target)
					if !acquired {
						break
					}
				}
			}
			meta.Attempts++
			attemptStart := time.Now()
			var firstToken time.Duration
			attemptCtx, attemptCancel := context.WithTimeout(reqCtx, upstream.Timeout())

			var result *Result
			var err error
			started := false
			if stream {
				var streamSeen strings.Builder
				wrapped := func(chunk ChatChunk) error {
					started = true
					if firstToken == 0 {
						firstToken = time.Since(attemptStart)
					}
					// Clients only ever see the logical model; the upstream
					// deployment is recorded in Meta.
					chunk.Model = req.Model
					if managed {
						chunk.ID = "chatcmpl-" + traceID
					}
					if chunk.Object == "" {
						chunk.Object = "chat.completion.chunk"
					}
					if s.safety != nil && s.safety.Enabled() && len(chunk.Choices) > 0 {
						content, redactions, blocked := s.safety.Inspect(chunk.Choices[0].Delta.Content)
						if blocked {
							return errContentBlocked
						}
						if redactions > 0 {
							if meta.Safety == nil {
								meta.Safety = &SafetyMeta{}
							}
							meta.Safety.OutputRedactions += redactions
							chunk.Choices[0].Delta.Content = content
						}
						streamSeen.WriteString(content)
						if s.safety.ContainsKeyword(streamSeen.String()) {
							return errContentBlocked
						}
					}
					// Emit the watermark before the finish chunk: OpenAI-compatible
					// clients may stop consuming content after finish_reason arrives.
					if s.cfg.Watermark.Enabled && s.cfg.Watermark.InjectContent &&
						len(chunk.Choices) > 0 && chunk.Choices[0].FinishReason != nil && sink != nil {
						watermark := ChatChunk{
							ID:      chunk.ID,
							Object:  chunk.Object,
							Created: chunk.Created,
							Model:   chunk.Model,
							Choices: []ChunkChoice{{Index: 0, Delta: Delta{Content: "\n\n" + s.cfg.Watermark.Text}}},
						}
						if watermark.ID == "" {
							watermark.ID = "chatcmpl-" + traceID
						}
						if watermark.Created == 0 {
							watermark.Created = time.Now().Unix()
						}
						if err := sink(watermark); err != nil {
							return err
						}
					}
					if sink == nil {
						return nil
					}
					return sink(chunk)
				}
				result, err = upstream.ChatStream(attemptCtx, candidate.Model, &req, wrapped)
			} else {
				result, err = upstream.Chat(attemptCtx, candidate.Model, &req)
			}
			attemptCancel()
			if observe != nil && firstToken == 0 {
				firstToken = time.Since(attemptStart)
			}

			if err == nil {
				if result.Model == "" {
					result.Model = candidate.Model
				}
				if !stream && s.safety != nil && s.safety.Enabled() {
					content, redactions, blocked := s.safety.Inspect(result.Content)
					if blocked {
						if observe != nil {
							observe(firstToken, nil)
						}
						return nil, meta, newError(422, "content_blocked",
							"model output was blocked by content safety")
					}
					if redactions > 0 {
						if meta.Safety == nil {
							meta.Safety = &SafetyMeta{}
						}
						meta.Safety.OutputRedactions += redactions
						result.Content = content
					}
				}
				if s.cfg.Watermark.Enabled {
					meta.Watermark = s.cfg.Watermark.Text
					if s.cfg.Watermark.InjectContent && !stream {
						result.Content += "\n\n" + s.cfg.Watermark.Text
					}
				}
				meta.Upstream = candidate.Upstream
				meta.UpstreamModel = candidate.Model
				meta.Usage = result.Usage
				if !managed {
					meta.Usage.Normalize()
				}
				meta.CostMicros = costMicros(meta.Usage, candidate)
				meta.UpstreamRequestID = result.ID
				upstreamCost, upstreamKnown := upstreamCostMicros(meta.Usage, candidate)
				meta.UpstreamCostMicros = upstreamCost
				meta.UpstreamCostKnown = upstreamKnown
				if managed {
					usage := chatUsageUnits(result.officialTokens)
					usage["call"] = 1
					if req.officialCapability == "web_search" {
						usage["call"] = float64(result.SearchCalls)
					}
					if len(req.officialFiles) > 0 && req.officialCapability == "image_understanding" {
						usage["image"] = float64(len(req.officialFiles))
					}
					if usageErr := accountOfficialUsage(meta, target, usage, reservation); usageErr != nil {
						observe(firstToken, usageErr)
						return nil, meta, newError(usageErr.Status, usageErr.Kind, usageErr.Message)
					}
					observe(firstToken, nil)
				}
				if meta.UpstreamCostKnown {
					meta.MarginMicros = meta.CostMicros - meta.UpstreamCostMicros
					if meta.CostMicros > 0 {
						meta.MarginPercent = math.Round(
							float64(meta.MarginMicros)/float64(meta.CostMicros)*1000,
						) / 10
					}
				}
				meta.LatencyMS = time.Since(start).Milliseconds()
				s.logger.Info("ai completion",
					"trace_id", meta.TraceID,
					"org_id", meta.OrgID,
					"model", meta.RequestedModel,
					"upstream", meta.Upstream,
					"upstream_model", meta.UpstreamModel,
					"attempts", meta.Attempts,
					"prompt_tokens", meta.Usage.PromptTokens,
					"completion_tokens", meta.Usage.CompletionTokens,
					"cost_micros", meta.CostMicros,
					"upstream_cost_micros", meta.UpstreamCostMicros,
					"margin_micros", meta.MarginMicros,
					"reserved_micros", meta.ReservedMicros,
					"currency", meta.Currency,
					"latency_ms", meta.LatencyMS,
					"streamed", meta.Streamed,
				)
				if reservation != nil {
					if err := s.settleBilling(ctx, meta, managed); err != nil {
						if managed {
							// Keep the accounting record for reconciliation after a terminal chat failure.
							settled = true
							return nil, meta, newError(503, "billing_unavailable", "could not confirm official model settlement")
						}
					} else {
						settled = true
					}
				}
				return result, meta, nil
			}

			if observe != nil {
				observe(firstToken, err)
			}
			var upstreamErr *UpstreamError
			if !errors.As(err, &upstreamErr) {
				upstreamErr = &UpstreamError{Kind: kindNetwork, Message: "unexpected upstream failure", Err: err}
			}
			last = upstreamErr
			attempts = append(attempts, attemptRecord{
				Upstream:  candidate.Upstream,
				Model:     candidate.Model,
				Kind:      upstreamErr.Kind,
				Status:    upstreamErr.Status,
				Message:   truncate(upstreamErr.Error(), 200),
				LatencyMS: time.Since(attemptStart).Milliseconds(),
			})

			if started {
				// Bytes already reached the client; a retry would duplicate output.
				meta.LatencyMS = time.Since(start).Milliseconds()
				if errors.Is(err, errContentBlocked) {
					return nil, meta, newError(422, "content_blocked",
						"model output was blocked by content safety")
				}
				return nil, meta, newError(502, "stream_interrupted", "upstream stream failed after partial output")
			}
			if reqCtx.Err() != nil {
				meta.LatencyMS = time.Since(start).Milliseconds()
				return nil, meta, deadlineError(reqCtx.Err())
			}
			if managed {
				// Only one explicit upstream 503 rejection, and only for the
				// trusted single-target opt-in. Transport failures, timeouts,
				// decoded results, 429/5xx siblings, and partial work never
				// earn another call or an alternate target.
				if !(retryOnUpstreamUnavailable && attempt < maxAttempts && upstreamUnavailableRejection(upstreamErr)) {
					break
				}
			} else if !upstreamErr.Retryable {
				break
			}
			if attempt < maxAttempts {
				backoff := time.Duration(s.cfg.Retry.BackoffMS) * time.Millisecond * time.Duration(attempt)
				if !sleepBackoff(reqCtx, backoff) {
					meta.LatencyMS = time.Since(start).Milliseconds()
					return nil, meta, deadlineError(reqCtx.Err())
				}
			}
		}
	}

	meta.LatencyMS = time.Since(start).Milliseconds()
	failure := exhaustedError(attempts, last)
	if meta.Capability != "" {
		failure.Details = nil
	}
	return nil, meta, failure
}

// configuredChatTargetCount counts enabled, credential-backed routes verified
// for the capability, regardless of current health or capacity. Counting the
// configured set keeps the scheduled-summary retry off any model that has a
// fallback target, even while only one target is currently callable.
func configuredChatTargetCount(routes []config.OfficialTarget, capability string) int {
	count := 0
	for _, target := range routes {
		if slices.Contains(target.Verified, capability) {
			count++
		}
	}
	return count
}

// upstreamUnavailableRejection identifies the typed, explicit HTTP 503 server
// rejection that the scheduled-summary retry may repeat once. Synthesized
// server failures and transport errors leave Status unset and are excluded.
func upstreamUnavailableRejection(err *UpstreamError) bool {
	return err != nil && err.Kind == kindServer && err.Status == http.StatusServiceUnavailable
}

func validateRequest(req *ChatRequest) *Error {
	if strings.TrimSpace(req.Model) == "" {
		return newError(400, "invalid_request", "model is required")
	}
	if len(req.Messages) == 0 {
		return newError(400, "invalid_request", "messages is required")
	}
	for _, message := range req.Messages {
		switch message.Role {
		case "system", "user", "assistant", "tool":
		default:
			return newError(400, "invalid_request", fmt.Sprintf("unsupported message role %q", message.Role))
		}
		// An assistant turn that asks for tools may carry no text; tool result
		// messages may carry an empty JSON object but must reference a call.
		if strings.TrimSpace(message.Content) == "" && len(message.ToolCalls) == 0 && message.Role != "tool" {
			return newError(400, "invalid_request", "message content is required")
		}
		if message.Role == "tool" && strings.TrimSpace(message.ToolCallID) == "" {
			return newError(400, "invalid_request", "tool_call_id is required for tool messages")
		}
	}
	if len(req.Tools) > 0 {
		var tools []json.RawMessage
		if err := json.Unmarshal(req.Tools, &tools); err != nil || len(tools) == 0 {
			return newError(400, "invalid_request", "tools must be a non-empty JSON array")
		}
	}
	if req.MaxTokens < 0 {
		return newError(400, "invalid_request", "max_tokens must be >= 0")
	}
	if req.Temperature != nil && (*req.Temperature < 0 || *req.Temperature > 2) {
		return newError(400, "invalid_request", "temperature must be between 0 and 2")
	}
	return nil
}

func costMicros(usage Usage, candidate config.Candidate) int64 {
	cost := int64(usage.PromptTokens)*candidate.InputMicrosPer1K +
		int64(usage.CompletionTokens)*candidate.OutputMicrosPer1K
	if cost <= 0 {
		return 0
	}
	return (cost + 500) / 1000
}

// upstreamCostMicros returns the provider cost and whether the deployment has
// configured upstream prices. Unknown costs are excluded from margin alerts.
func upstreamCostMicros(usage Usage, candidate config.Candidate) (int64, bool) {
	if candidate.UpstreamInputMicrosPer1K == 0 && candidate.UpstreamOutputMicrosPer1K == 0 {
		return 0, false
	}
	cost := int64(usage.PromptTokens)*candidate.UpstreamInputMicrosPer1K +
		int64(usage.CompletionTokens)*candidate.UpstreamOutputMicrosPer1K
	if cost <= 0 {
		return 0, true
	}
	return (cost + 999) / 1000, true
}

func exhaustedError(attempts []attemptRecord, last *UpstreamError) *Error {
	status, code := 502, "upstream_error"
	if last != nil {
		switch last.Kind {
		case kindRateLimit:
			status, code = 429, "upstream_rate_limited"
		case kindTimeout:
			status, code = 504, "upstream_timeout"
		case kindAuth:
			status, code = 502, "upstream_auth_failed"
		}
	}
	err := newError(status, code, "all upstream attempts failed")
	err.Details = map[string]any{"attempts": attempts}
	return err
}

func deadlineError(err error) *Error {
	if errors.Is(err, context.DeadlineExceeded) {
		return newError(504, "request_timeout", "request deadline exceeded")
	}
	return newError(499, "request_canceled", "client canceled the request")
}

func sleepBackoff(ctx context.Context, delay time.Duration) bool {
	if delay <= 0 {
		return true
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

const fallbackReservationCompletionTokens = 4096

// estimateReservation holds the most expensive enabled candidate for the
// request. Prompt bytes are a conservative upper bound on tokens; settlement
// refunds the difference.
func estimateReservation(req *ChatRequest, candidates []config.Candidate) int64 {
	var maxInput, maxOutput int64
	for _, candidate := range candidates {
		if candidate.InputMicrosPer1K > maxInput {
			maxInput = candidate.InputMicrosPer1K
		}
		if candidate.OutputMicrosPer1K > maxOutput {
			maxOutput = candidate.OutputMicrosPer1K
		}
	}
	if maxInput == 0 && maxOutput == 0 {
		return 0
	}
	promptTokens := 0
	for _, message := range req.Messages {
		promptTokens += len(message.Content) + 32
	}
	completionTokens := req.MaxTokens
	if completionTokens <= 0 {
		completionTokens = fallbackReservationCompletionTokens
	}
	cost := int64(promptTokens)*maxInput + int64(completionTokens)*maxOutput
	if cost <= 0 {
		return 0
	}
	return (cost + 999) / 1000
}

func (s *Service) settleBilling(ctx context.Context, meta *Meta, official bool) error {
	return s.settleBillingResult(ctx, meta, official, nil)
}

func (s *Service) settleBillingResult(ctx context.Context, meta *Meta, official bool, result *OfficialResult) error {
	request := billing.SettleRequest{
		OrgID:                      meta.OrgID,
		RequestID:                  meta.TraceID,
		ActualMicros:               meta.CostMicros,
		PromptTokens:               meta.Usage.PromptTokens,
		CompletionTokens:           meta.Usage.CompletionTokens,
		Upstream:                   meta.Upstream,
		UpstreamModel:              meta.UpstreamModel,
		UpstreamRequestID:          meta.UpstreamRequestID,
		UpstreamCostMicros:         meta.UpstreamCostMicros,
		UpstreamCostKnown:          meta.UpstreamCostKnown,
		Capability:                 meta.Capability,
		RouteID:                    meta.RouteID,
		PricingRevision:            meta.PricingRevision,
		UsageUnits:                 meta.UsageUnits,
		CustomerPrices:             meta.CustomerPrices,
		UpstreamCurrency:           meta.UpstreamCurrency,
		UpstreamOriginalCostMicros: meta.UpstreamOriginalCostMicros,
	}
	attempts := 1
	var journalName string
	if official {
		var err error
		journalName, err = s.officialJournal.stage(request, result)
		if err != nil {
			s.logger.Error("could not save official settlement", "trace_id", meta.TraceID,
				"org_id", meta.OrgID, "cost_micros", meta.CostMicros, "err", err)
			return err
		}
		attempts = 3
	}
	var err error
	for attempt := 0; attempt < attempts; attempt++ {
		if attempt > 0 {
			time.Sleep(time.Duration(attempt) * 100 * time.Millisecond)
		}
		billingCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
		err = s.billingClient.Settle(billingCtx, request)
		cancel()
		if err == nil || !retryableSettlement(err) {
			break
		}
	}
	if official {
		s.recordOfficialSettlement(journalName, err)
	}
	if err != nil {
		s.logger.Warn("billing settle failed",
			"trace_id", meta.TraceID, "org_id", meta.OrgID,
			"cost_micros", meta.CostMicros, "err", err)
	}
	return err
}

func retryableSettlement(err error) bool {
	var response *billing.APIError
	if errors.As(err, &response) {
		return response.Status >= http.StatusInternalServerError && response.Status < 600
	}
	var transport *url.Error
	return errors.As(err, &transport) || errors.Is(err, context.DeadlineExceeded)
}

func (s *Service) releaseBilling(ctx context.Context, meta *Meta) {
	billingCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
	defer cancel()
	err := s.billingClient.Release(billingCtx, billing.ReleaseRequest{
		OrgID:     meta.OrgID,
		RequestID: meta.TraceID,
	})
	if err != nil {
		s.logger.Warn("billing release failed",
			"trace_id", meta.TraceID, "org_id", meta.OrgID, "err", err)
	}
}
