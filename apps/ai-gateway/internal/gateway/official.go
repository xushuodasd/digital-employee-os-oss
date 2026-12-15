package gateway

import (
	"context"
	"encoding/base64"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/deos/ai-gateway/internal/billing"
	"github.com/deos/ai-gateway/internal/config"
)

const officialInvocationTimeout = 120 * time.Second

type OfficialCatalogModel struct {
	ID              string                 `json:"id"`
	DisplayName     string                 `json:"displayName"`
	Enabled         bool                   `json:"enabled"`
	Default         bool                   `json:"default,omitempty"`
	MaxOutputTokens int                    `json:"maxOutputTokens"`
	ContextTokens   int                    `json:"contextTokens,omitempty"`
	Capabilities    []string               `json:"capabilities"`
	Prices          []config.OfficialPrice `json:"prices"`
}

type OfficialFile struct {
	Name     string `json:"name"`
	MimeType string `json:"mimeType"`
	Data     []byte `json:"data"`
}

type OfficialInput struct {
	ChatRequest
	Text        string                `json:"text,omitempty"`
	Attachments []OfficialFile        `json:"attachments,omitempty"`
	Voice       string                `json:"voice,omitempty"`
	Video       *OfficialVideoOptions `json:"video,omitempty"`
}

type OfficialUsage map[string]float64

type OfficialResult struct {
	ID           string        `json:"id"`
	Model        string        `json:"model"`
	Capability   string        `json:"capability"`
	Status       string        `json:"status"`
	Result       any           `json:"result"`
	Usage        OfficialUsage `json:"usage"`
	PointsMicros int64         `json:"pointsMicros"`
}

func (f OfficialFile) dataURI() string {
	return "data:" + f.MimeType + ";base64," + base64.StdEncoding.EncodeToString(f.Data)
}

func (s *Service) OfficialModels() []OfficialCatalogModel {
	items := make([]OfficialCatalogModel, 0)
	if s.cfg.OfficialModels == nil {
		return items
	}
	defaultIndex := -1
	now := time.Now()
	for _, model := range s.cfg.OfficialModels.Catalog() {
		if !model.Enabled {
			continue
		}
		card := OfficialCatalogModel{ID: model.ID, DisplayName: model.DisplayName, MaxOutputTokens: model.MaxOutputTokens,
			ContextTokens: model.ContextTokens, Capabilities: []string{}, Prices: []config.OfficialPrice{}}
		for _, capability := range model.Capabilities {
			effective := effectiveOfficialPrices(model.OfficialModel, capability, now)
			if len(effective) == 0 || !model.VerifiedCapabilities[capability] ||
				(capability == "chat" && !model.HasCompleteChatPricing(now)) {
				continue
			}
			card.Capabilities = append(card.Capabilities, capability)
			for _, price := range effective {
				card.Prices = append(card.Prices, config.OfficialPrice{
					Capability: capability, Unit: price.Unit, PointsMicros: price.PointsMicros,
				})
			}
		}
		card.Enabled = len(card.Capabilities) > 0
		if slices.Contains(card.Capabilities, "chat") && (defaultIndex < 0 || model.Default) {
			defaultIndex = len(items)
		}
		items = append(items, card)
	}
	if defaultIndex >= 0 {
		items[defaultIndex].Default = true
	}
	return items
}

func (s *Service) OfficialHealth(snapshot config.OfficialSnapshot) []RouteHealth {
	return s.official.health(s.cfg.OfficialModels, snapshot)
}

func (s *Service) OfficialChatRequest(model, capability string, input OfficialInput) (ChatRequest, *Error) {
	req := input.ChatRequest
	if s.cfg.OfficialModels == nil {
		return req, newError(503, "official_models_unavailable", "official models are unavailable")
	}
	if _, _, _, found := s.cfg.OfficialModels.Model(model); !found {
		return req, newError(404, "model_not_found", "official model is not in the catalog")
	}
	if err := validateOfficialInput(capability, input); err != nil {
		return req, err
	}
	req.Model = model
	req.officialCapability = capability
	if capability == "chat" && (len(req.Tools) > 0 || len(req.Functions) > 0) {
		req.officialCapability = "tools"
	}
	req.officialFiles = input.Attachments
	if len(req.Messages) == 0 && input.Text != "" {
		req.Messages = []Message{{Role: "user", Content: input.Text}}
	}
	if capability == "image_understanding" || capability == "video_understanding" {
		if len(req.Messages) == 0 {
			req.Messages = []Message{{Role: "user", Content: "Describe the attachment."}}
		}
		if req.Messages[len(req.Messages)-1].Role != "user" {
			return req, newError(400, "invalid_request", "media attachments require a final user message")
		}
	}
	return req, validateRequest(&req)
}

func IsOfficialChatCapability(capability string) bool {
	return slices.Contains([]string{"chat", "reasoning", "tools", "web_search", "image_understanding", "video_understanding"}, capability)
}

type OfficialRouteTestResult struct {
	RouteID    string `json:"routeId"`
	Capability string `json:"capability"`
	Status     string `json:"status"`
}

func (s *Service) TestOfficialRoute(ctx context.Context, routeID, capability string) (OfficialRouteTestResult, *Error) {
	return s.TestOfficialRouteAtRevision(ctx, routeID, capability, nil)
}

func (s *Service) TestOfficialRouteAtRevision(ctx context.Context, routeID, capability string, expectedRevision *int64) (OfficialRouteTestResult, *Error) {
	model, target, err := s.cfg.OfficialModels.RouteAtRevision(routeID, expectedRevision)
	if errors.Is(err, config.ErrOfficialRevision) {
		return OfficialRouteTestResult{}, newError(409, "configuration_changed", "route configuration changed while testing")
	}
	if err != nil {
		return OfficialRouteTestResult{}, newError(400, "route_not_configured", "route or credential is not configured")
	}
	if capability == "" && len(target.Capabilities) > 0 {
		capability = target.Capabilities[0]
	}
	if !slices.Contains(target.Capabilities, capability) || !nativeCapabilitySupported(target.Protocol, capability) {
		return OfficialRouteTestResult{}, newError(400, "unsupported_capability", "route protocol does not support this capability")
	}
	if capability == "video_generation" {
		if expectedRevision == nil {
			return OfficialRouteTestResult{}, newError(400, "route_test_revision_required", "video route tests require a pinned configuration revision")
		}
		return s.testOfficialVideoRoute(ctx, model, target)
	}
	release, available := s.official.acquireProbe(target)
	if !available {
		return OfficialRouteTestResult{}, newError(429, "upstream_capacity_reached", "upstream source has no available capacity")
	}
	if release != nil {
		defer release()
	}
	probe := officialProbe(capability)
	if target.Protocol == "qwen" && capability == "file_parse" {
		probe.Attachments = []OfficialFile{qwenProbePDF()}
	}
	native := nativeUpstream{target: target, client: s.officialHTTP}
	probeCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	if IsOfficialChatCapability(capability) {
		req := probe.ChatRequest
		req.Model, req.officialCapability, req.officialFiles = model.ID, capability, probe.Attachments
		if target.Protocol == "glm" && capability == "tools" {
			req.ToolChoice = nil
		}
		if !native.requiresChatStream(&req) {
			if failure := native.testChatRoute(probeCtx, model, &req, false); failure != nil {
				return OfficialRouteTestResult{}, failure
			}
		}
		if failure := native.testChatRoute(probeCtx, model, &req, true); failure != nil {
			return OfficialRouteTestResult{}, failure
		}
	} else {
		_, usage, _, err := native.media(probeCtx, target.UpstreamModel, capability, probe)
		if err != nil {
			return OfficialRouteTestResult{}, newError(502, "route_test_"+nativeErrorKind(err), "upstream capability test failed")
		}
		if failure := validateOfficialProbeUsage(model, target.Prices, capability, usage); failure != nil {
			return OfficialRouteTestResult{}, failure
		}
	}
	return s.verifyOfficialRoute(model.ID, routeID, capability, target.Version)
}

func (s *Service) verifyOfficialRoute(modelID, routeID, capability, version string) (OfficialRouteTestResult, *Error) {
	if err := s.cfg.OfficialModels.VerifyModelRoute(modelID, routeID, capability, version); err != nil {
		if errors.Is(err, config.ErrOfficialRevision) {
			return OfficialRouteTestResult{}, newError(409, "configuration_changed", "route changed while it was being tested")
		}
		return OfficialRouteTestResult{}, newError(503, "official_models_unavailable", "could not store capability verification")
	}
	return OfficialRouteTestResult{RouteID: routeID, Capability: capability, Status: "verified"}, nil
}

func (n nativeUpstream) testChatRoute(ctx context.Context, model config.OfficialModel, req *ChatRequest, stream bool) *Error {
	var result *Result
	var err error
	var deliveredText, deliveredToolCall bool
	if stream {
		result, err = n.ChatStream(ctx, n.target.UpstreamModel, req, func(chunk ChatChunk) error {
			for _, choice := range chunk.Choices {
				deliveredText = deliveredText || strings.TrimSpace(choice.Delta.Content) != ""
				deliveredToolCall = deliveredToolCall || len(choice.Delta.ToolCalls) > 0
			}
			return nil
		})
	} else {
		result, err = n.Chat(ctx, n.target.UpstreamModel, req)
	}
	if err != nil {
		message := "upstream capability test failed"
		if stream {
			message = "upstream streaming capability test failed"
		}
		return newError(502, "route_test_"+nativeErrorKind(err), message)
	}
	usage := chatUsageUnits(result.officialTokens)
	usage["call"] = 1
	switch req.officialCapability {
	case "web_search":
		if result.SearchCalls <= 0 {
			return newError(502, "route_test_search_missing", "upstream test did not execute a native search")
		}
		usage["call"] = float64(result.SearchCalls)
	case "image_understanding":
		usage["image"] = float64(len(req.officialFiles))
	case "tools":
		if len(result.ToolCalls) == 0 || (stream && !deliveredToolCall) {
			return newError(502, "route_test_tool_call_missing", "upstream did not return a function call")
		}
	}
	if stream && req.officialCapability != "tools" && !deliveredText {
		return newError(502, "route_test_output_missing", "upstream test did not stream any text")
	}
	return validateOfficialProbeUsage(model, n.target.Prices, req.officialCapability, usage)
}

func validateOfficialProbeUsage(model config.OfficialModel, costs []config.OfficialCost, capability string, usage OfficialUsage) *Error {
	now := time.Now()
	if !usageMeasurable(effectiveOfficialPrices(model, capability, now), effectiveOfficialCosts(costs, capability, now), usage) {
		return newError(502, "route_test_usage_missing", "upstream test omitted a configured billing unit")
	}
	return nil
}

func (s *Service) InvokeOfficialMedia(ctx context.Context, principal Principal, model, capability string, input OfficialInput, id string) (*OfficialResult, *Error) {
	if s.cfg.OfficialModels == nil {
		return nil, newError(503, "official_models_unavailable", "official models are unavailable")
	}
	if err := validateOfficialMediaInput(capability, input); err != nil {
		return nil, err
	}
	if s.safety != nil && s.safety.Enabled() {
		text, _, blocked := s.safety.Inspect(input.Text)
		if blocked {
			return nil, newError(400, "content_blocked", "input contains blocked content")
		}
		input.Text = text
	}
	managed, routes, revision, exists := s.cfg.OfficialModels.Model(model)
	if !exists {
		return nil, newError(404, "model_not_found", "official model is not in the catalog")
	}
	if !managed.Enabled || !slices.Contains(managed.Capabilities, capability) {
		return nil, newError(503, "model_unavailable", "official model capability is unavailable")
	}
	eligible, inputError := officialMediaRoutes(routes, capability, input)
	if inputError != nil {
		return nil, inputError
	}
	prices := effectiveOfficialPrices(managed, capability, time.Now())
	candidates := s.official.order(eligible, capability)
	if len(prices) == 0 || len(candidates) == 0 {
		return nil, newError(503, "model_unavailable", "official model capability has no eligible route or price")
	}
	if s.billingMode != config.BillingEnforce || s.billingClient == nil || s.cfg.Currency != "CNY" || s.officialJournal.err != nil {
		return nil, newError(503, "billing_unavailable", "official models require enforced CNY billing")
	}
	meta := &Meta{TraceID: id, OrgID: principal.OrgID, AppID: principal.AppID, RequestedModel: model,
		Capability: capability, PricingRevision: revision, CustomerPrices: prices, Currency: "CNY"}
	ctx, cancel := context.WithTimeout(ctx, officialInvocationTimeout)
	defer cancel()
	estimate := estimateOfficialMediaUsage(capability, input)
	if slices.ContainsFunc(candidates, func(route config.OfficialTarget) bool { return route.Protocol == "qwen" }) {
		switch capability {
		case "transcription":
			// DashScope reports whole seconds.
			estimate["minute"] = qwenAudioSeconds(input.Attachments[0]) / 60
		case "file_parse":
			estimate["page"] = qwenPDFMaxPages
		}
	}
	hold, err := s.billingClient.Reserve(ctx, billing.ReserveRequest{
		OrgID: principal.OrgID, UserID: principal.UserID, RequestID: id, Model: model,
		AppID: principal.AppID, AgentID: principal.AgentID, RunID: principal.RunID, Currency: "CNY",
		AmountMicros: pointMicrosToCNYMicros(priceUsage(prices, estimate)),
	})
	if err != nil {
		return nil, officialBillingError(err)
	}
	if hold.Replayed || (hold.Status != "" && hold.Status != "held") {
		return nil, newError(409, "invocation_already_processed", "this request was already processed")
	}
	resolved := false
	defer func() {
		if !resolved {
			s.releaseBilling(ctx, meta)
		}
	}()

	var last *UpstreamError
	for _, route := range candidates {
		observe, ok := s.official.acquire(route)
		if !ok {
			continue
		}
		attemptStart := time.Now()
		upstream := nativeUpstream{target: route, client: s.officialHTTP}
		result, usage, providerID, err := upstream.media(ctx, route.UpstreamModel, capability, input)
		latency := time.Since(attemptStart)
		if err != nil {
			observe(latency, err)
			if !errors.As(err, &last) || (last.Kind != kindRateLimit && last.Kind != kindAuth) {
				break
			}
			continue // Only explicit rejections prove that work was not accepted.
		}
		meta.UpstreamRequestID = providerID
		if usageErr := accountOfficialUsage(meta, route, usage, &hold); usageErr != nil {
			observe(latency, usageErr)
			return nil, newError(usageErr.Status, usageErr.Kind, usageErr.Message)
		}
		observe(latency, nil)
		outcome := &OfficialResult{ID: id, Model: model, Capability: capability, Status: "completed",
			Result: result, Usage: usage, PointsMicros: meta.CostMicros * 100}
		resolved = true
		if err := s.settleBillingResult(ctx, meta, true, outcome); err != nil {
			return nil, newError(503, "billing_unavailable", "could not confirm official model settlement")
		}
		return outcome, nil
	}
	if last != nil {
		failure := exhaustedError(nil, last)
		failure.Details = nil
		return nil, failure
	}
	return nil, newError(503, "model_unavailable", "no official model route has available capacity")
}

func validateOfficialInput(capability string, input OfficialInput) *Error {
	if len(input.Attachments) > 4 || len(input.Text) > 32<<10 {
		return newError(400, "invalid_request", "official model input is too large")
	}
	if input.Voice != "" && (len(input.Voice) > 32 || strings.ContainsAny(input.Voice, "\r\n\t")) {
		return newError(400, "invalid_request", "invalid voice identifier")
	}
	for _, file := range input.Attachments {
		if len(file.Data) == 0 || len(file.Data) > 12<<20 || file.Name == "" ||
			len(file.Name) > 100 || strings.ContainsAny(file.Name, "/\\\"\r\n") {
			return newError(400, "invalid_request", "invalid attachment")
		}
		if !slices.Contains([]string{"image/jpeg", "image/png", "image/webp", "audio/wav", "video/mp4", "application/pdf",
			"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			"application/vnd.openxmlformats-officedocument.presentationml.presentation"}, file.MimeType) {
			return newError(400, "invalid_request", "unsupported attachment type")
		}
	}
	valid := false
	switch capability {
	case "chat", "reasoning", "tools", "web_search":
		valid = len(input.Attachments) == 0
	case "image_understanding":
		valid = officialImages(input.Attachments)
	case "video_understanding":
		valid = (len(input.Attachments) == 1 && input.Attachments[0].MimeType == "video/mp4") ||
			(len(input.Attachments) == 4 && officialImages(input.Attachments))
	case "transcription":
		valid = len(input.Attachments) == 1 && input.Attachments[0].MimeType == "audio/wav" && wavSeconds(input.Attachments[0].Data) > 0
	case "file_parse":
		valid = len(input.Attachments) == 1 && !strings.HasPrefix(input.Attachments[0].MimeType, "audio/") &&
			!strings.HasPrefix(input.Attachments[0].MimeType, "video/")
	case "speech", "image_generation":
		valid = len(input.Attachments) == 0 && strings.TrimSpace(input.Text) != ""
	case "video_generation":
		_, valid = minimaxVideoOptions(input)
	default:
		return newError(400, "unsupported_capability", "unknown official model capability")
	}
	if input.Video != nil && capability != "video_generation" {
		return newError(400, "invalid_request", "video options require video generation")
	}
	if !valid {
		return newError(400, "invalid_request", "attachment or text is invalid for this capability")
	}
	return nil
}

func (s *Service) ValidateOfficialMediaInput(model, capability string, input OfficialInput) *Error {
	if err := validateOfficialMediaInput(capability, input); err != nil {
		return err
	}
	if s.cfg.OfficialModels == nil {
		return nil // The invocation handles catalog availability.
	}
	managed, routes, _, exists := s.cfg.OfficialModels.Model(model)
	if !exists || !managed.Enabled || !slices.Contains(managed.Capabilities, capability) {
		return nil // The invocation handles model availability.
	}
	_, err := officialMediaRoutes(routes, capability, input)
	return err
}

func validateOfficialMediaInput(capability string, input OfficialInput) *Error {
	if IsOfficialChatCapability(capability) {
		return newError(400, "invalid_request", "this capability uses chat input")
	}
	return validateOfficialInput(capability, input)
}

func officialImages(files []OfficialFile) bool {
	return len(files) > 0 && !slices.ContainsFunc(files, func(file OfficialFile) bool {
		return !strings.HasPrefix(file.MimeType, "image/")
	})
}

func officialBillingError(err error) *Error {
	switch {
	case errors.Is(err, billing.ErrPilotRequired):
		return newError(403, "pilot_required", "activate a Qiyao pilot invitation first")
	case errors.Is(err, billing.ErrPilotExpired):
		return newError(403, "pilot_expired", "the Qiyao pilot has expired")
	case errors.Is(err, billing.ErrInsufficientBalance):
		return newError(402, "insufficient_balance", "wallet balance is insufficient for this request")
	case errors.Is(err, billing.ErrBudgetExceeded):
		return newError(402, "budget_exceeded", "monthly budget is exhausted")
	default:
		return newError(503, "billing_unavailable", "billing service is unavailable")
	}
}

func nativeErrorKind(err error) string {
	var upstream *UpstreamError
	if errors.As(err, &upstream) {
		return upstream.Kind
	}
	return "unknown"
}
