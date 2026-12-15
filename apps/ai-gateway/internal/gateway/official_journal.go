package gateway

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/deos/ai-gateway/internal/billing"
	"github.com/deos/ai-gateway/internal/config"
)

const (
	officialMediaConcurrency = 16
	officialMediaResultLimit = 48 << 20
	officialMediaRetention   = 15 * time.Minute
	officialSettlementWindow = 24 * time.Hour
	officialReviewRetention  = 30 * 24 * time.Hour
)

type OfficialMediaJob struct {
	ID         string          `json:"id"`
	Model      string          `json:"model"`
	Capability string          `json:"capability"`
	Status     string          `json:"status"`
	Result     json.RawMessage `json:"result,omitempty"`
	Failure    *Error          `json:"-"`
}

type officialJobRecord struct {
	Job        *OfficialMediaJob        `json:"job,omitempty"`
	Failure    *Error                   `json:"failure,omitempty"`
	Org        string                   `json:"org,omitempty"`
	Subject    string                   `json:"subject,omitempty"`
	Digest     [32]byte                 `json:"digest,omitempty"`
	DoneAt     time.Time                `json:"doneAt,omitempty"`
	Settlement *billing.SettleRequest   `json:"settlement,omitempty"`
	PendingAt  time.Time                `json:"pendingAt,omitempty"`
	Review     bool                     `json:"review,omitempty"`
	Video      *officialVideoCheckpoint `json:"video,omitempty"`
	Probe      *officialVideoProbe      `json:"probe,omitempty"`
}

type officialJournal struct {
	mu          sync.Mutex
	disk        *config.OfficialJournal
	entries     map[string]officialJobRecord
	active      map[string]bool
	activeMedia int
	activeChat  int
	resultBytes int
	videoBuffer chan struct{}
	err         error
}

// OfficialJournalReady reports whether official media and settlements can be recorded.
func (s *Service) OfficialJournalReady() bool { return s.officialJournal.err == nil }

func (s *Service) loadOfficialJournal() {
	j := &officialJournal{entries: make(map[string]officialJobRecord), active: make(map[string]bool),
		videoBuffer: make(chan struct{}, 1)}
	s.officialJournal = j
	if s.cfg.OfficialModels == nil {
		return
	}
	j.disk, j.err = s.cfg.OfficialModels.OpenJournal()
	if j.err == nil {
		var entries map[string][]byte
		entries, j.err = j.disk.Read()
		for name, raw := range entries {
			var entry officialJobRecord
			if err := json.Unmarshal(raw, &entry); err != nil || !entry.valid(name) {
				j.err = errOfficialJournal
				break
			}
			j.entries[name] = entry
			if entry.Job != nil {
				j.resultBytes += len(entry.Job.Result)
			}
		}
	}
	if j.err == nil && j.resultBytes > officialMediaResultLimit {
		j.err = errOfficialJournal
	}
	if j.err == nil {
		now := time.Now().UTC()
		s.pruneOfficialJournal(now)
		for name, entry := range j.entries {
			switch {
			case entry.Probe != nil:
				if entry.Probe.TaskID != "" || !entry.DoneAt.IsZero() {
					continue
				}
				entry.Failure = unknownMinimaxSubmission()
				entry.DoneAt = now
			case entry.Job == nil && !entry.Review:
				entry.Review = true
				s.logger.Error("interrupted official chat settlement requires reconciliation",
					"trace_id", entry.Settlement.RequestID, "org_id", entry.Settlement.OrgID)
			case entry.Job != nil && entry.Job.Status == "running" && entry.Settlement == nil:
				if entry.Video != nil && entry.Video.TaskID != "" {
					continue // A known MiniMax task is resumed by polling, without another submission.
				}
				job := *entry.Job
				job.Status = "failed"
				entry.Job = &job
				entry.Failure = newError(502, "invocation_interrupted", "gateway restarted before the upstream outcome was saved")
				if entry.Video != nil {
					entry.Failure = unknownMinimaxSubmission()
				}
				entry.DoneAt = now
			default:
				continue
			}
			if j.err = j.save(name, entry); j.err != nil {
				break
			}
		}
	}
	if j.err != nil {
		s.logger.Error("official invocation journal unavailable", "err", j.err)
	}
}

func (e officialJobRecord) valid(name string) bool {
	if e.Probe != nil {
		return e.Job == nil && e.Video == nil && e.Settlement == nil && e.Probe.valid(name)
	}
	if e.Job == nil {
		return e.Settlement != nil && (name == settlementName(*e.Settlement))
	}
	if name != "media-"+e.Job.ID || e.Org == "" || e.Subject == "" {
		return false
	}
	if e.Video != nil && (e.Job.Capability != "video_generation" || !e.Video.valid()) {
		return false
	}
	return e.Job.Status == "running" || e.Job.Status == "completed" || e.Job.Status == "failed"
}

var errOfficialJournal = newError(503, "official_models_unavailable", "official invocation journal is unavailable")

func (j *officialJournal) save(name string, entry officialJobRecord) error {
	if j.disk != nil {
		raw, err := json.Marshal(entry)
		if err != nil {
			return err
		}
		resultBytes := 0
		if entry.Job != nil {
			resultBytes = len(entry.Job.Result)
		}
		if len(raw)-resultBytes > 15<<10 {
			return errOfficialJournal
		}
		if err := j.disk.Write(name, raw); err != nil {
			return err
		}
	}
	if previous := j.entries[name]; previous.Job != nil {
		j.resultBytes -= len(previous.Job.Result)
	}
	if entry.Job != nil {
		j.resultBytes += len(entry.Job.Result)
	}
	j.entries[name] = entry
	return nil
}

func (j *officialJournal) remove(name string) bool {
	if j.disk != nil && j.disk.Remove(name) != nil {
		return false
	}
	if entry := j.entries[name]; entry.Job != nil {
		j.resultBytes -= len(entry.Job.Result)
	}
	delete(j.entries, name)
	return true
}

// The caller holds the journal lock, or is loading the journal at startup.
func (s *Service) pruneOfficialJournal(now time.Time) {
	j := s.officialJournal
	for name, entry := range j.entries {
		if entry.Probe != nil {
			if !j.active[name] && now.After(entry.Probe.Deadline.Add(officialVideoProbeRetention)) {
				j.remove(name)
			}
			continue
		}
		if entry.Review && !entry.PendingAt.IsZero() && now.Sub(entry.PendingAt) > officialReviewRetention {
			request := entry.Settlement
			s.logger.Error("official settlement reconciliation record expired", "trace_id", request.RequestID,
				"org_id", request.OrgID, "capability", request.Capability, "cost_micros", request.ActualMicros)
			j.remove(name)
			continue
		}
		retention := officialMediaRetention
		if entry.Failure != nil && entry.Failure.Code == "upstream_submission_unknown" {
			retention = 7 * 24 * time.Hour
		}
		if entry.DoneAt.IsZero() || now.Sub(entry.DoneAt) <= retention {
			continue
		}
		if entry.Settlement == nil {
			j.remove(name)
		} else if entry.Review && entry.Job != nil && len(entry.Job.Result) > 0 {
			job := *entry.Job
			job.Result = nil
			entry.Job = &job
			if err := j.save(name, entry); err != nil {
				s.logger.Error("could not expire private official result", "trace_id", job.ID, "err", err)
			}
		}
	}
}

func (s *Service) reserveOfficialChatAccounting() bool {
	j := s.officialJournal
	j.mu.Lock()
	defer j.mu.Unlock()
	s.pruneOfficialJournal(time.Now())
	if len(j.entries)+j.activeChat >= config.OfficialJournalLimit {
		return false
	}
	j.activeChat++
	return true
}

func (s *Service) releaseOfficialChatAccounting() {
	j := s.officialJournal
	j.mu.Lock()
	defer j.mu.Unlock()
	j.activeChat--
}

func (e officialJobRecord) mediaView() *OfficialMediaJob {
	job := *e.Job
	if job.Status != "completed" {
		job.Result = nil
	}
	job.Failure = e.Failure
	return &job
}

func (s *Service) BeginOfficialMedia(id string, owner Principal, digest [32]byte, model, capability string, allowCreate bool) (*OfficialMediaJob, bool, *Error) {
	j := s.officialJournal
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.err != nil {
		return nil, false, errOfficialJournal
	}
	s.pruneOfficialJournal(time.Now())
	name := "media-" + id
	if entry, found := j.entries[name]; found {
		if entry.Org != owner.OrgID || entry.Subject != owner.UserID || entry.Digest != digest {
			return nil, false, newError(409, "idempotency_conflict", "Idempotency-Key was used with different input")
		}
		return entry.mediaView(), false, nil
	}
	if !allowCreate {
		return nil, false, nil
	}
	if j.activeMedia >= officialMediaConcurrency || len(j.entries)+j.activeChat >= config.OfficialJournalLimit {
		return nil, false, newError(429, "invocation_capacity", "official invocation status capacity is exhausted")
	}
	entry := officialJobRecord{Org: owner.OrgID, Subject: owner.UserID, Digest: digest,
		Job: &OfficialMediaJob{ID: id, Model: model, Capability: capability, Status: "running"}}
	if err := j.save(name, entry); err != nil {
		s.logger.Error("could not save official media request", "trace_id", id, "err", err)
		return nil, false, errOfficialJournal
	}
	j.activeMedia++
	j.active[name] = true
	return entry.mediaView(), true, nil
}

func (s *Service) LookupOfficialMedia(id string, owner Principal) (*OfficialMediaJob, *Error) {
	j := s.officialJournal
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.err != nil {
		return nil, errOfficialJournal
	}
	s.pruneOfficialJournal(time.Now())
	entry := j.entries["media-"+id]
	if entry.Job == nil || entry.Org != owner.OrgID || entry.Subject != owner.UserID {
		return nil, nil
	}
	return entry.mediaView(), nil
}

func (s *Service) RunOfficialMedia(ctx context.Context, owner Principal, model, capability string, input OfficialInput, id string) {
	var failed *Error
	if capability == "video_generation" {
		failed = s.startOfficialVideo(ctx, owner, model, input, id)
	} else {
		_, failed = s.InvokeOfficialMedia(ctx, owner, model, capability, input, id)
	}
	s.finishOfficialMedia(id, failed)
}

func (s *Service) finishOfficialMedia(id string, failed *Error) {
	j := s.officialJournal
	j.mu.Lock()
	defer j.mu.Unlock()
	name := "media-" + id
	j.activeMedia--
	delete(j.active, name)
	entry := j.entries[name]
	if entry.Job.Status != "running" || entry.Settlement != nil {
		return
	}
	if entry.Video != nil && entry.Video.TaskID != "" && failed == nil {
		return // A canceled poll leaves the accepted provider task available for recovery.
	}
	job := *entry.Job
	job.Status = "failed"
	entry.Job, entry.DoneAt = &job, time.Now().UTC()
	if failed == nil {
		failed = newError(503, "billing_unavailable", "official result could not be saved")
	}
	entry.Failure = newError(failed.Status, failed.Code, failed.Message)
	if err := j.save(name, entry); err != nil {
		s.logger.Error("could not save official media status", "trace_id", id, "err", err)
		// The durable admission still protects against redispatch after restart.
		j.entries[name] = entry
	}
}

func settlementName(request billing.SettleRequest) string {
	sum := sha256.Sum256([]byte(request.OrgID + "\x00" + request.RequestID))
	return "settlement-" + hex.EncodeToString(sum[:16])
}

func (j *officialJournal) stage(request billing.SettleRequest, result *OfficialResult) (string, error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.err != nil {
		return "", j.err
	}
	name := settlementName(request)
	entry := officialJobRecord{}
	if result != nil {
		mediaName := "media-" + request.RequestID
		if media := j.entries[mediaName]; media.Job != nil && media.Org == request.OrgID {
			name, entry = mediaName, media
			job := *entry.Job
			raw, err := json.Marshal(result)
			if err != nil {
				return "", err
			}
			stored, err := j.makeResultRoom(len(raw))
			if err != nil {
				return "", err
			}
			if !stored {
				job.Status = "failed"
				entry.Job, entry.Settlement, entry.Review = &job, &request, true
				entry.DoneAt, entry.PendingAt = time.Now().UTC(), time.Now().UTC()
				entry.Failure = newError(503, "billing_unavailable", "official result could not be retained")
				if err := j.save(name, entry); err != nil {
					return "", err
				}
				return "", entry.Failure
			}
			job.Result = raw
			entry.Job = &job
		}
	}
	if entry.Job == nil && len(j.entries) >= config.OfficialJournalLimit {
		return "", errOfficialJournal
	}
	entry.Settlement, entry.PendingAt = &request, time.Now().UTC()
	if err := j.save(name, entry); err != nil {
		return "", err
	}
	j.active[name] = true
	return name, nil
}

// Free short-lived result copies before allowing a new charge. Pending results
// stay available until the ledger decision, since they have no upstream replay.
func (j *officialJournal) makeResultRoom(size int) (bool, error) {
	if size > officialMediaResultLimit {
		return false, nil
	}
	for j.resultBytes+size > officialMediaResultLimit {
		var oldestName string
		var oldest officialJobRecord
		for name, entry := range j.entries {
			if entry.Job == nil || entry.Job.Status != "completed" || len(entry.Job.Result) == 0 {
				continue
			}
			if oldestName == "" || entry.DoneAt.Before(oldest.DoneAt) {
				oldestName, oldest = name, entry
			}
		}
		if oldestName == "" {
			return false, nil
		}
		job := *oldest.Job
		job.Result = nil
		oldest.Job = &job
		if err := j.save(oldestName, oldest); err != nil {
			return false, err
		}
	}
	return true, nil
}

func (s *Service) recordOfficialSettlement(name string, err error) {
	j := s.officialJournal
	j.mu.Lock()
	defer j.mu.Unlock()
	entry := j.entries[name]
	// Media stays claimed until RunOfficialMedia has exited completely.
	if entry.Job == nil {
		delete(j.active, name)
	}
	if err == nil && entry.Job == nil {
		if !j.remove(name) {
			s.logger.Error("could not remove confirmed official settlement", "trace_id", entry.Settlement.RequestID)
		}
		return
	}
	if err != nil && entry.Job != nil && !settlementNeedsReview(err, entry.PendingAt) {
		return
	}
	request := entry.Settlement
	if err != nil {
		entry.Review = true
	} else {
		entry.Settlement = nil
	}
	if entry.Job != nil {
		job := *entry.Job
		entry.Job, entry.DoneAt = &job, time.Now().UTC()
		job.Status = "completed"
		if entry.Review {
			job.Status = "failed"
			var reply *billing.APIError
			// The ledger reports conflict only for a released hold. Other
			// errors may follow an earlier charge whose response was lost.
			if errors.As(err, &reply) && reply.Status == http.StatusConflict {
				job.Result = nil
			}
			entry.Failure = newError(503, "billing_unavailable", "official usage could not be settled; reconciliation is required")
		}
	}
	if err := j.save(name, entry); err != nil {
		s.logger.Error("could not update official settlement", "trace_id", request.RequestID, "err", err)
		return
	}
	if entry.Review {
		s.logger.Error("official settlement requires reconciliation", "trace_id", request.RequestID,
			"org_id", request.OrgID, "cost_micros", request.ActualMicros, "err", err)
	}
}

func settlementNeedsReview(err error, since time.Time) bool {
	if time.Since(since) >= officialSettlementWindow {
		return true
	}
	var reply *billing.APIError
	if errors.As(err, &reply) && (reply.Status == http.StatusUnauthorized || reply.Status == http.StatusForbidden ||
		reply.Status == http.StatusTooManyRequests) {
		return false
	}
	return !retryableSettlement(err)
}

// RecoverOfficialInvocations replays accounting and polls known provider tasks.
// Recovery never submits a new provider task.
func (s *Service) RecoverOfficialInvocations(ctx context.Context) {
	if s.billingMode != config.BillingEnforce || s.billingClient == nil {
		return
	}
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		s.recoverOfficialSettlements(ctx)
		s.recoverOfficialVideos(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Service) recoverOfficialSettlements(ctx context.Context) {
	j := s.officialJournal
	j.mu.Lock()
	if j.err != nil {
		j.mu.Unlock()
		return
	}
	s.pruneOfficialJournal(time.Now())
	type pendingSettlement struct {
		name    string
		request billing.SettleRequest
		since   time.Time
	}
	pending := make([]pendingSettlement, 0)
	for name, entry := range j.entries {
		if entry.Job == nil || len(entry.Job.Result) == 0 || entry.Settlement == nil || entry.Review || j.active[name] {
			continue
		}
		j.active[name] = true
		pending = append(pending, pendingSettlement{name: name, request: *entry.Settlement, since: entry.PendingAt})
	}
	j.mu.Unlock()
	var workers sync.WaitGroup
	slots := make(chan struct{}, 8)
	for _, attempt := range pending {
		slots <- struct{}{}
		workers.Go(func() {
			defer func() { <-slots }()
			switch {
			case ctx.Err() != nil:
			case time.Since(attempt.since) >= officialSettlementWindow:
				s.recordOfficialSettlement(attempt.name, errors.New("official settlement retry window expired"))
			default:
				callCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
				err := s.billingClient.Settle(callCtx, attempt.request)
				cancel()
				if ctx.Err() == nil {
					s.recordOfficialSettlement(attempt.name, err)
				}
			}
			j.mu.Lock()
			delete(j.active, attempt.name)
			j.mu.Unlock()
		})
	}
	workers.Wait()
}
