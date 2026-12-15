package gateway

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/deos/ai-gateway/internal/config"
)

const (
	officialVideoProbeRetention = 7 * 24 * time.Hour
	officialVideoProbeStepLimit = 30 * time.Second
	officialVideoCapability     = "video_generation"
)

// An admin probe uses the operator-configured provider credential, independent
// of customer invocation holds. Only provider task identity survives a restart.
type officialVideoProbe struct {
	Model        string    `json:"model"`
	RouteID      string    `json:"routeId"`
	RouteVersion string    `json:"routeVersion"`
	Resolution   string    `json:"resolution"`
	TaskID       string    `json:"taskId,omitempty"`
	Deadline     time.Time `json:"deadline"`
}

func (p officialVideoProbe) name() string {
	sum := sha256.Sum256([]byte(p.Model + "\x00" + p.RouteID + "\x00" + p.RouteVersion))
	return "probe-" + hex.EncodeToString(sum[:16])
}

func (p officialVideoProbe) valid(name string) bool {
	return name == p.name() && p.Model != "" && p.RouteID != "" && p.RouteVersion != "" &&
		(p.Resolution == "768P" || p.Resolution == "2K") &&
		(p.TaskID == "" || minimaxTaskID.MatchString(p.TaskID)) && !p.Deadline.IsZero()
}

func (s *Service) testOfficialVideoRoute(ctx context.Context, model config.OfficialModel, target config.OfficialTarget) (OfficialRouteTestResult, *Error) {
	result := OfficialRouteTestResult{RouteID: target.ID, Capability: officialVideoCapability, Status: "running"}
	if target.Protocol != "minimax" || target.UpstreamModel != minimaxH3 {
		return OfficialRouteTestResult{}, newError(400, "unsupported_capability", "route is not a native MiniMax-H3 video route")
	}
	if slices.Contains(target.Verified, officialVideoCapability) {
		result.Status = "verified"
		return result, nil
	}
	if ctx.Err() != nil {
		return OfficialRouteTestResult{}, newError(503, "route_test_canceled", "route test request was canceled")
	}
	probe := officialVideoProbe{Model: model.ID, RouteID: target.ID, RouteVersion: target.Version}
	name := probe.name()
	release, available := s.official.acquireProbe(target)
	if !available {
		return OfficialRouteTestResult{}, newError(429, "upstream_capacity_reached", "upstream source has no available capacity")
	}
	if release != nil {
		defer release()
	}
	entry, claimed, failed := s.claimOfficialVideoProbe(name, probe, model)
	if failed != nil {
		return OfficialRouteTestResult{}, failed
	}
	if !claimed {
		return result, nil // A concurrent admin check owns this transport step.
	}
	defer s.releaseOfficialVideoProbe(name)
	native := nativeUpstream{target: target, client: s.officialHTTP}
	if !time.Now().Before(entry.Probe.Deadline) {
		failed := newError(504, "route_test_timeout", "MiniMax video probe did not complete within the gateway time limit")
		return OfficialRouteTestResult{}, s.finishOfficialVideoProbe(name, entry, failed)
	}
	silent := false
	options := OfficialVideoOptions{DurationSeconds: 4, Resolution: entry.Probe.Resolution, AspectRatio: "16:9", GenerateAudio: &silent}
	if entry.Probe.TaskID == "" {
		// Finish receiving and writing an accepted task ID even if the original
		// HTTP reply is lost. This deadline is below the control-plane proxy's.
		submitCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), officialVideoProbeStepLimit)
		defer cancel()
		id, err := native.createMinimaxVideo(submitCtx, target.UpstreamModel,
			OfficialInput{Text: "A static blue circle on a white background."}, options)
		if err != nil {
			var upstream *UpstreamError
			failed := unknownMinimaxSubmission()
			if errors.As(err, &upstream) && upstream.Status >= 400 && upstream.Status < 500 &&
				upstream.Status != http.StatusRequestTimeout {
				failed = newError(502, "route_test_"+nativeErrorKind(err), "MiniMax rejected the video probe")
			}
			return OfficialRouteTestResult{}, s.finishOfficialVideoProbe(name, entry, failed)
		}
		checkpoint := *entry.Probe
		checkpoint.TaskID = id
		entry.Probe = &checkpoint
		if failed := s.saveOfficialVideoProbe(name, entry); failed != nil {
			return OfficialRouteTestResult{}, unknownMinimaxSubmission()
		}
		return result, nil
	}

	pollCtx, cancel := context.WithTimeout(ctx, min(time.Until(entry.Probe.Deadline), officialVideoProbeStepLimit))
	defer cancel()
	task, err := native.queryMinimaxVideo(pollCtx, entry.Probe.TaskID)
	if err != nil {
		if pollCtx.Err() != nil || minimaxVideoRetryable(err) {
			return result, nil // A later recheck repeats only the known task lookup.
		}
		failed := newError(502, "route_test_"+nativeErrorKind(err), "could not query the MiniMax video probe")
		return OfficialRouteTestResult{}, s.finishOfficialVideoProbe(name, entry, failed)
	}
	switch task.Status {
	case "queued", "running":
		return result, nil
	case "succeeded":
	default:
		failed := newError(502, "route_test_video_failed", "MiniMax video probe did not complete successfully")
		return OfficialRouteTestResult{}, s.finishOfficialVideoProbe(name, entry, failed)
	}
	buffer := s.officialJournal.videoBuffer
	select {
	case buffer <- struct{}{}:
		defer func() { <-buffer }()
	case <-pollCtx.Done():
		return result, nil
	}
	_, usage, err := native.minimaxVideoResult(pollCtx, task, options)
	if err != nil {
		if pollCtx.Err() != nil || minimaxVideoRetryable(err) {
			return result, nil
		}
		failed := newError(502, "route_test_video_result_invalid", "MiniMax returned an invalid or oversized probe result")
		return OfficialRouteTestResult{}, s.finishOfficialVideoProbe(name, entry, failed)
	}
	if failure := validateOfficialProbeUsage(model, target.Prices, officialVideoCapability, usage); failure != nil {
		return OfficialRouteTestResult{}, s.finishOfficialVideoProbe(name, entry, failure)
	}
	verified, failed := s.verifyOfficialRoute(model.ID, target.ID, officialVideoCapability, target.Version)
	if failed != nil {
		return OfficialRouteTestResult{}, failed
	}
	return verified, s.finishOfficialVideoProbe(name, entry, nil)
}

func (s *Service) claimOfficialVideoProbe(name string, probe officialVideoProbe, model config.OfficialModel) (officialJobRecord, bool, *Error) {
	j := s.officialJournal
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.err != nil {
		return officialJobRecord{}, false, errOfficialJournal
	}
	now := time.Now().UTC()
	s.pruneOfficialJournal(now)
	entry, found := j.entries[name]
	if entry.Failure != nil {
		return entry, false, entry.Failure
	}
	if j.active[name] {
		return entry, false, nil
	}
	if j.activeMedia >= officialMediaConcurrency || (!found && len(j.entries)+j.activeChat >= config.OfficialJournalLimit) {
		return entry, false, newError(429, "invocation_capacity", "official invocation status capacity is exhausted")
	}
	if !found {
		for _, price := range effectiveOfficialPrices(model, officialVideoCapability, now) {
			switch price.Unit {
			case video768pUnit:
				probe.Resolution = "768P"
			case video2kUnit:
				if probe.Resolution == "" {
					probe.Resolution = "2K"
				}
			}
		}
		if probe.Resolution == "" {
			return entry, false, newError(400, "route_test_price_missing", "configure a supported MiniMax resolution price before testing")
		}
		probe.Deadline = now.Add(officialVideoDeadline)
		entry.Probe = &probe
		if err := j.save(name, entry); err != nil {
			s.logger.Error("could not record official video probe admission", "route_id", probe.RouteID, "err", err)
			return entry, false, errOfficialJournal
		}
	}
	j.active[name] = true
	j.activeMedia++
	return entry, true, nil
}

func (s *Service) releaseOfficialVideoProbe(name string) {
	j := s.officialJournal
	j.mu.Lock()
	defer j.mu.Unlock()
	delete(j.active, name)
	j.activeMedia--
}

func (s *Service) finishOfficialVideoProbe(name string, entry officialJobRecord, failed *Error) *Error {
	entry.DoneAt, entry.Failure = time.Now().UTC(), failed
	if journalFailure := s.saveOfficialVideoProbe(name, entry); journalFailure != nil {
		return journalFailure
	}
	return failed
}

func (s *Service) saveOfficialVideoProbe(name string, entry officialJobRecord) *Error {
	j := s.officialJournal
	j.mu.Lock()
	defer j.mu.Unlock()
	if err := j.save(name, entry); err != nil {
		s.logger.Error("could not update official video probe", "route_id", entry.Probe.RouteID, "err", err)
		// A failed post-submission write must not let this process submit a
		// second task. The admission marker also fails closed on reload.
		previous := j.entries[name]
		if previous.Probe.TaskID == "" {
			previous.Failure, previous.DoneAt = unknownMinimaxSubmission(), time.Now().UTC()
			j.entries[name] = previous
		}
		return errOfficialJournal
	}
	return nil
}
