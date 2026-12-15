package gateway

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/deos/ai-gateway/internal/billing"
	"github.com/deos/ai-gateway/internal/config"
)

const officialVideoDeadline = 15 * time.Minute

// No prompt, attachment, provider URL, or key is needed to resume a known task.
type officialVideoCheckpoint struct {
	TaskID          string                  `json:"taskId,omitempty"`
	RouteID         string                  `json:"routeId"`
	RouteVersion    string                  `json:"routeVersion"`
	Deadline        time.Time               `json:"deadline"`
	Options         OfficialVideoOptions    `json:"options"`
	PricingRevision int64                   `json:"pricingRevision"`
	CustomerPrices  []billing.CustomerPrice `json:"customerPrices"`
	UpstreamCosts   []config.OfficialCost   `json:"upstreamCosts,omitempty"`
	ReservedMicros  int64                   `json:"reservedMicros"`
}

func (v officialVideoCheckpoint) valid() bool {
	return v.RouteID != "" && v.RouteVersion != "" && !v.Deadline.IsZero() &&
		v.ReservedMicros >= 0 && (v.TaskID == "" || minimaxTaskID.MatchString(v.TaskID))
}

func unknownMinimaxSubmission() *Error {
	return newError(502, "upstream_submission_unknown",
		"MiniMax submission outcome is unknown; check the provider job history before starting another invocation")
}

func (s *Service) saveOfficialVideo(id string, checkpoint officialVideoCheckpoint) *Error {
	j := s.officialJournal
	j.mu.Lock()
	defer j.mu.Unlock()
	name := "media-" + id
	entry := j.entries[name]
	if entry.Job == nil || !j.active[name] || entry.Job.Status != "running" {
		return errOfficialJournal
	}
	entry.Video = &checkpoint
	if err := j.save(name, entry); err != nil {
		s.logger.Error("could not save official video state", "trace_id", id, "err", err)
		return errOfficialJournal
	}
	return nil
}

func (s *Service) startOfficialVideo(ctx context.Context, owner Principal, model string, input OfficialInput, id string) *Error {
	const capability = "video_generation"
	if failed := validateOfficialMediaInput(capability, input); failed != nil {
		return failed
	}
	if s.cfg.OfficialModels == nil {
		return newError(503, "official_models_unavailable", "official models are unavailable")
	}
	if s.safety != nil && s.safety.Enabled() {
		text, _, blocked := s.safety.Inspect(input.Text)
		if blocked {
			return newError(400, "content_blocked", "input contains blocked content")
		}
		input.Text = text
	}
	options, ok := minimaxVideoOptions(input)
	if !ok {
		return newError(400, "invalid_request", "invalid MiniMax video input")
	}
	managed, routes, revision, exists := s.cfg.OfficialModels.Model(model)
	if !exists {
		return newError(404, "model_not_found", "official model is not in the catalog")
	}
	if !managed.Enabled || !slices.Contains(managed.Capabilities, capability) {
		return newError(503, "model_unavailable", "official model capability is unavailable")
	}
	eligible, failed := officialMediaRoutes(routes, capability, input)
	if failed != nil {
		return failed
	}
	now := time.Now().UTC()
	prices := effectiveOfficialPrices(managed, capability, now)
	candidates := s.official.order(eligible, capability)
	needed := minimaxSecondUnit(options.Resolution)
	if len(candidates) == 0 || !slices.ContainsFunc(prices, func(price billing.CustomerPrice) bool {
		return price.Unit == needed
	}) {
		return newError(503, "model_unavailable", "official video has no eligible route or configured resolution price")
	}
	if s.billingMode != config.BillingEnforce || s.billingClient == nil || s.cfg.Currency != "CNY" || !s.OfficialJournalReady() {
		return newError(503, "billing_unavailable", "official models require enforced CNY billing")
	}
	deadline := now.Add(officialVideoDeadline)
	ctx, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()
	request := billing.ReserveRequest{OrgID: owner.OrgID, UserID: owner.UserID, AppID: owner.AppID,
		AgentID: owner.AgentID, RunID: owner.RunID, RequestID: id, Model: model, Currency: "CNY",
		AmountMicros: pointMicrosToCNYMicros(priceUsage(prices, minimaxVideoUsage(options, options.DurationSeconds)))}
	hold, err := s.billingClient.Reserve(ctx, request)
	if err != nil {
		return officialBillingError(err)
	}
	if hold.Replayed || (hold.Status != "" && hold.Status != "held") {
		return newError(409, "invocation_already_processed", "this request was already processed")
	}
	var last *UpstreamError
	for _, route := range candidates {
		observe, acquired := s.official.acquire(route)
		if !acquired {
			continue
		}
		started := time.Now()
		video := officialVideoCheckpoint{
			RouteID: route.ID, RouteVersion: route.Version, Deadline: deadline, Options: options,
			PricingRevision: revision, CustomerPrices: prices, ReservedMicros: hold.ReservedMicros,
			UpstreamCosts: effectiveOfficialCosts(route.Prices, capability, now),
		}
		if failed := s.saveOfficialVideo(id, video); failed != nil {
			observe(time.Since(started), failed)
			s.releaseBilling(ctx, &Meta{TraceID: id, OrgID: owner.OrgID})
			return failed
		}
		native := nativeUpstream{target: route, client: s.officialHTTP}
		taskID, err := native.createMinimaxVideo(ctx, route.UpstreamModel, input, options)
		if err != nil {
			observe(time.Since(started), err)
			if errors.As(err, &last) && (last.Kind == kindAuth || last.Kind == kindRateLimit) {
				continue // These explicit refusals prove that a task was not accepted.
			}
			s.releaseBilling(ctx, &Meta{TraceID: id, OrgID: owner.OrgID})
			if last != nil && (last.Status == 400 || last.Status == 402 || last.Status == 422) {
				return exhaustedError(nil, last)
			}
			return unknownMinimaxSubmission()
		}
		video.TaskID = taskID
		if failed := s.saveOfficialVideo(id, video); failed != nil {
			observe(time.Since(started), failed)
			s.releaseBilling(ctx, &Meta{TraceID: id, OrgID: owner.OrgID})
			return unknownMinimaxSubmission()
		}
		failed, observed := s.completeOfficialVideo(ctx, owner.OrgID, model, id, video, native)
		observe(time.Since(started), observed)
		return failed
	}
	s.releaseBilling(ctx, &Meta{TraceID: id, OrgID: owner.OrgID})
	if last != nil {
		return exhaustedError(nil, last)
	}
	return newError(503, "model_unavailable", "no official video route has available capacity")
}

func (s *Service) completeOfficialVideo(ctx context.Context, org, model, id string, video officialVideoCheckpoint, native nativeUpstream) (*Error, error) {
	meta := &Meta{TraceID: id, OrgID: org, RequestedModel: model, Capability: "video_generation",
		Currency: "CNY", PricingRevision: video.PricingRevision, CustomerPrices: video.CustomerPrices, UpstreamRequestID: video.TaskID}
	// Polling is cheap and may be concurrent. Hold the buffer for one provider
	// download through journal encoding so concurrent video completions do not
	// each allocate an MP4 and its base64 copies.
	buffer := s.officialJournal.videoBuffer
	downloaded := false
	defer func() {
		if downloaded {
			<-buffer
		}
	}()
	output, usage, err := native.waitMinimaxVideo(ctx, video.TaskID, func(task minimaxVideoTask) (MediaOutput, OfficialUsage, error) {
		select {
		case buffer <- struct{}{}:
		case <-ctx.Done():
			return MediaOutput{}, nil, ctx.Err()
		}
		media, measured, downloadErr := native.minimaxVideoResult(ctx, task, video.Options)
		if downloadErr != nil {
			<-buffer
		} else {
			downloaded = true
		}
		return media, measured, downloadErr
	})
	if err != nil {
		if ctx.Err() != nil && time.Now().Before(video.Deadline) {
			return nil, nil // Process shutdown can resume the known task later.
		}
		s.releaseBilling(ctx, meta)
		if errors.Is(err, minimaxVideoTooLarge) {
			return newError(502, "video_result_too_large", "MiniMax video exceeds the 22 MiB download limit; choose a shorter clip or lower resolution"), err
		}
		if errors.Is(err, context.DeadlineExceeded) || !time.Now().Before(video.Deadline) {
			return newError(http.StatusGatewayTimeout, "video_generation_timeout", "MiniMax video did not complete within the gateway time limit"), err
		}
		return newError(502, "video_generation_failed", "could not obtain a valid MiniMax video result"), err
	}
	priced := native.target
	priced.Prices = video.UpstreamCosts
	if failure := accountOfficialUsage(meta, priced, usage, &billing.Reservation{ReservedMicros: video.ReservedMicros}); failure != nil {
		s.releaseBilling(ctx, meta)
		return newError(failure.Status, failure.Kind, failure.Message), failure
	}
	result := &OfficialResult{ID: id, Model: model, Capability: meta.Capability, Status: "completed",
		Result: output, Usage: usage, PointsMicros: meta.CostMicros * 100}
	if err := s.settleBillingResult(ctx, meta, true, result); err != nil {
		return newError(503, "billing_unavailable", "could not confirm official model settlement"), err
	}
	return nil, nil
}

func (s *Service) recoverOfficialVideos(ctx context.Context) {
	if ctx.Err() != nil || s.billingMode != config.BillingEnforce || s.billingClient == nil {
		return
	}
	j := s.officialJournal
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.err != nil {
		return
	}
	for name, entry := range j.entries {
		if j.activeMedia >= officialMediaConcurrency {
			return
		}
		if entry.Video == nil || entry.Video.TaskID == "" || entry.Job.Status != "running" ||
			entry.Settlement != nil || j.active[name] {
			continue
		}
		j.active[name] = true
		j.activeMedia++
		go s.resumeOfficialVideo(ctx, entry)
	}
}

func (s *Service) resumeOfficialVideo(ctx context.Context, entry officialJobRecord) {
	id := entry.Job.ID
	video := *entry.Video
	model, route, err := s.cfg.OfficialModels.Route(video.RouteID)
	if err != nil || model.ID != entry.Job.Model || !model.Enabled || route.Disabled ||
		route.Version != video.RouteVersion || route.Protocol != "minimax" ||
		!slices.Contains(route.Verified, "video_generation") {
		s.releaseBilling(ctx, &Meta{TraceID: id, OrgID: entry.Org})
		s.finishOfficialMedia(id, newError(503, "model_unavailable", "the MiniMax route changed before its video result could be retrieved"))
		return
	}
	if !time.Now().Before(video.Deadline) {
		s.releaseBilling(ctx, &Meta{TraceID: id, OrgID: entry.Org})
		s.finishOfficialMedia(id, newError(http.StatusGatewayTimeout, "video_generation_timeout", "MiniMax video did not complete within the gateway time limit"))
		return
	}
	observe, acquired := s.official.acquire(route)
	if !acquired {
		s.finishOfficialMedia(id, nil)
		return
	}
	started := time.Now()
	ctx, cancel := context.WithDeadline(ctx, video.Deadline)
	defer cancel()
	failed, observed := s.completeOfficialVideo(ctx, entry.Org, entry.Job.Model, id, video, nativeUpstream{target: route, client: s.officialHTTP})
	observe(time.Since(started), observed)
	s.finishOfficialMedia(id, failed)
}
