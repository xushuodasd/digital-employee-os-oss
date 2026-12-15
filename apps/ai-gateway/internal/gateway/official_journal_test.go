package gateway

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/deos/ai-gateway/internal/billing"
	"github.com/deos/ai-gateway/internal/config"
)

const mediaRecoveryID = "11111111111111111111111111111111"

func TestInterruptedOfficialMediaKeepsOriginalAdmission(t *testing.T) {
	owner := Principal{OrgID: "tenant", UserID: "requester"}
	digest := sha256.Sum256([]byte("original"))
	svc, _ := newRecoveryTestService(t)
	if job, created, err := svc.BeginOfficialMedia(mediaRecoveryID, owner, digest, "model", "speech", true); !created || err != nil || job.Status != "running" {
		t.Fatalf("begin = %v, %t, %v", job, created, err)
	}

	restarted := NewService(svc.cfg, nil, nil)
	job, created, err := restarted.BeginOfficialMedia(mediaRecoveryID, owner, digest, "model", "speech", true)
	if err != nil || created || job.Status != "failed" || job.Failure == nil || job.Failure.Code != "invocation_interrupted" {
		t.Fatalf("restart = %v, %t, %v", job, created, err)
	}
	again := NewService(svc.cfg, nil, nil)
	if job, failed := again.LookupOfficialMedia(mediaRecoveryID, owner); job == nil || failed != nil || job.Failure.Code != "invocation_interrupted" {
		t.Fatalf("interruption was not saved: %v, %v", job, failed)
	}
}

func TestOfficialMediaRecoverySettlesStoredUsageAndReturnsResult(t *testing.T) {
	target := config.OfficialTarget{OfficialRouteConfig: config.OfficialRouteConfig{
		ID: "provider", UpstreamModel: "gpt-4o-transcribe", MaxInFlight: 1,
	}, Protocol: "openai"}
	svc, _ := officialMediaTestService(t, "transcription", "minute", target)
	failedBilling := &settlementFailureBilling{failures: []error{
		context.DeadlineExceeded, context.DeadlineExceeded, context.DeadlineExceeded,
	}}
	svc.SetBilling(config.BillingEnforce, failedBilling)
	providerCalls := 0
	svc.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		providerCalls++
		return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"X-Request-Id": []string{"provider-trace"}},
			Body: io.NopCloser(strings.NewReader(`{"text":"stored transcript"}`))}, nil
	})
	owner := Principal{OrgID: "tenant", UserID: "requester"}
	digest := sha256.Sum256([]byte("input only used for hash"))
	if _, created, err := svc.BeginOfficialMedia(mediaRecoveryID, owner, digest, "media", "transcription", true); !created || err != nil {
		t.Fatalf("begin: created=%t, err=%v", created, err)
	}
	svc.RunOfficialMedia(t.Context(), owner, "media", "transcription", officialProbe("transcription"), mediaRecoveryID)
	if job, _ := svc.LookupOfficialMedia(mediaRecoveryID, owner); job.Status != "running" || len(job.Result) != 0 {
		t.Fatalf("unsettled result became visible: %+v", job)
	}
	if providerCalls != 1 || len(failedBilling.attempts) != 3 || failedBilling.release.RequestID != "" {
		t.Fatalf("provider=%d, settle=%d, release=%+v", providerCalls, len(failedBilling.attempts), failedBilling.release)
	}
	stored, readErr := svc.officialJournal.disk.Read()
	if readErr != nil || len(stored) != 1 || !strings.Contains(string(stored["media-"+mediaRecoveryID]), "stored transcript") {
		t.Fatalf("outcome was unavailable to recovery: %v", readErr)
	}

	restarted := NewService(svc.cfg, nil, nil)
	recoveryBilling := &settlementFailureBilling{}
	restarted.SetBilling(config.BillingEnforce, recoveryBilling)
	restarted.recoverOfficialSettlements(t.Context())
	restarted.recoverOfficialSettlements(t.Context())
	if len(recoveryBilling.attempts) != 1 || !reflect.DeepEqual(failedBilling.attempts[0], recoveryBilling.attempts[0]) {
		t.Fatalf("settlement changed or replayed: %+v", recoveryBilling.attempts)
	}
	if recoveryBilling.reservation.RequestID != "" || recoveryBilling.release.RequestID != "" {
		t.Fatalf("recovery changed the reservation: %+v", recoveryBilling)
	}
	job, created, err := restarted.BeginOfficialMedia(mediaRecoveryID, owner, digest, "media", "transcription", false)
	if err != nil || created || job.Status != "completed" || !strings.Contains(string(job.Result), "stored transcript") {
		t.Fatalf("recovered media: %+v, %t, %v", job, created, err)
	}
	differentInput := sha256.Sum256([]byte("different"))
	if _, _, err := restarted.BeginOfficialMedia(mediaRecoveryID, owner, differentInput, "media", "transcription", false); err == nil || err.Code != "idempotency_conflict" {
		t.Fatalf("validation hid a changed-input conflict: %v", err)
	}
	if job, created, err := restarted.BeginOfficialMedia("22222222222222222222222222222222", owner, digest, "media", "transcription", false); job != nil || created || err != nil {
		t.Fatalf("invalid new request was admitted: %+v, %t, %v", job, created, err)
	}
}

func TestOfficialMediaDoesNotChargeWithoutRetainedResult(t *testing.T) {
	svc, _ := newRecoveryTestService(t)
	bills := &settlementFailureBilling{}
	svc.SetBilling(config.BillingEnforce, bills)
	owner := Principal{OrgID: "tenant", UserID: "requester"}
	if _, created, err := svc.BeginOfficialMedia(mediaRecoveryID, owner, [32]byte{}, "media", "speech", true); !created || err != nil {
		t.Fatalf("begin: created=%t, err=%v", created, err)
	}
	// All bytes are occupied by pending results which cannot be evicted.
	svc.officialJournal.resultBytes = officialMediaResultLimit
	meta := &Meta{OrgID: owner.OrgID, TraceID: mediaRecoveryID, CostMicros: 100}
	result := &OfficialResult{ID: mediaRecoveryID, Result: MediaOutput{Text: "could not fit"}}
	if err := svc.settleBillingResult(t.Context(), meta, true, result); err == nil || len(bills.attempts) != 0 {
		t.Fatalf("settlement without result: %v, %d", err, len(bills.attempts))
	}
	restarted := NewService(svc.cfg, nil, nil)
	restarted.SetBilling(config.BillingEnforce, bills)
	restarted.recoverOfficialSettlements(t.Context())
	entry := restarted.officialJournal.entries["media-"+mediaRecoveryID]
	if !entry.Review || entry.Settlement == nil || entry.Settlement.ActualMicros != 100 || len(bills.attempts) != 0 {
		t.Fatalf("lost review evidence or replayed charge: %+v, %d", entry, len(bills.attempts))
	}
}

func TestOfficialMediaAdmissionFailsIfJournalCannotWrite(t *testing.T) {
	svc, path := newRecoveryTestService(t)
	journal := path + ".invocations"
	if err := os.Rename(journal, journal+".moved"); err != nil {
		t.Fatal(err)
	}
	owner := Principal{OrgID: "tenant", UserID: "requester"}
	if job, created, err := svc.BeginOfficialMedia(mediaRecoveryID, owner, [32]byte{}, "model", "speech", true); created || job != nil || err == nil || err.Status != http.StatusServiceUnavailable {
		t.Fatalf("admitted a request without durable state: %v, %t, %v", job, created, err)
	}
}

func TestOfficialSettlementReviewDoesNotChargeReleasedHoldOrFailedChat(t *testing.T) {
	svc, _ := newRecoveryTestService(t)
	bills := &settlementFailureBilling{failures: []error{context.DeadlineExceeded, context.DeadlineExceeded, context.DeadlineExceeded}}
	svc.SetBilling(config.BillingEnforce, bills)
	owner := Principal{OrgID: "tenant", UserID: "requester"}
	if _, created, err := svc.BeginOfficialMedia(mediaRecoveryID, owner, [32]byte{}, "media", "speech", true); !created || err != nil {
		t.Fatalf("begin: created=%t, err=%v", created, err)
	}
	meta := &Meta{OrgID: owner.OrgID, TraceID: mediaRecoveryID, CostMicros: 100}
	if _, err := svc.officialJournal.stage(billing.SettleRequest{OrgID: owner.OrgID, RequestID: mediaRecoveryID, ActualMicros: 100},
		&OfficialResult{ID: mediaRecoveryID, Result: MediaOutput{Text: "result"}}); err != nil {
		t.Fatal(err)
	}
	chatMeta := &Meta{OrgID: owner.OrgID, TraceID: "chat", CostMicros: 50}
	if err := svc.settleBilling(t.Context(), chatMeta, true); err == nil {
		t.Fatal("the chat settlement error must reach the caller")
	}
	restarted := NewService(svc.cfg, nil, nil)
	bills = &settlementFailureBilling{failures: []error{&billing.APIError{Status: http.StatusConflict}}}
	restarted.SetBilling(config.BillingEnforce, bills)
	restarted.recoverOfficialSettlements(t.Context())
	restarted.recoverOfficialSettlements(t.Context())
	if len(bills.attempts) != 1 || bills.attempts[0].RequestID != meta.TraceID || bills.reservation.RequestID != "" ||
		bills.release.RequestID != "" || bills.settlement.RequestID != "" {
		t.Fatalf("recovery charged twice, retried failed chat, or recreated a hold: %+v", bills)
	}
	job, _ := restarted.LookupOfficialMedia(mediaRecoveryID, owner)
	if job.Status != "failed" || job.Failure == nil || job.Failure.Code != "billing_unavailable" || len(job.Result) != 0 {
		t.Fatalf("released hold exposed a result: %+v", job)
	}
	for _, name := range []string{"media-" + mediaRecoveryID, settlementName(billing.SettleRequest{OrgID: owner.OrgID, RequestID: "chat"})} {
		entry := restarted.officialJournal.entries[name]
		if !entry.Review || entry.Settlement == nil {
			t.Errorf("lost settlement evidence for %s", name)
		}
	}
}

func newRecoveryTestService(t *testing.T) (*Service, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "official.json")
	store, err := config.OpenOfficialStore(path, base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	return NewService(config.Config{OfficialModels: store}, nil, nil), path
}

func TestOfficialMediaSettlementExpiresWithoutLateCharge(t *testing.T) {
	svc, _ := newRecoveryTestService(t)
	owner := Principal{OrgID: "tenant", UserID: "requester"}
	if _, created, err := svc.BeginOfficialMedia(mediaRecoveryID, owner, [32]byte{}, "media", "speech", true); !created || err != nil {
		t.Fatalf("begin: created=%t, err=%v", created, err)
	}
	name, err := svc.officialJournal.stage(billing.SettleRequest{OrgID: owner.OrgID, RequestID: mediaRecoveryID},
		&OfficialResult{ID: mediaRecoveryID, Result: MediaOutput{Text: "known outcome"}})
	if err != nil {
		t.Fatal(err)
	}
	entry := svc.officialJournal.entries[name]
	entry.PendingAt = time.Now().Add(-25 * time.Hour)
	if err := svc.officialJournal.save(name, entry); err != nil {
		t.Fatal(err)
	}
	restarted := NewService(svc.cfg, nil, nil)
	bills := &settlementFailureBilling{}
	restarted.SetBilling(config.BillingEnforce, bills)
	restarted.recoverOfficialSettlements(t.Context())
	job, _ := restarted.LookupOfficialMedia(mediaRecoveryID, owner)
	entry = restarted.officialJournal.entries[name]
	if len(bills.attempts) != 0 || !entry.Review || entry.Settlement == nil || len(entry.Job.Result) == 0 ||
		job.Status != "failed" || len(job.Result) != 0 {
		t.Fatalf("expired unresolved settlement: charges=%d, stored=%+v, visible=%+v", len(bills.attempts), entry, job)
	}
}

func TestOfficialChatJournalCapacityRejectsBeforeReserve(t *testing.T) {
	target := config.OfficialTarget{OfficialRouteConfig: config.OfficialRouteConfig{
		ID: "provider", UpstreamModel: "provider-model", MaxInFlight: 1,
	}, Protocol: "openai_compatible"}
	svc, bills := officialMediaTestService(t, "chat", "call", target)
	svc.officialJournal.activeChat = config.OfficialJournalLimit
	svc.officialHTTP.Transport = officialHTTPFunc(func(*http.Request) (*http.Response, error) {
		t.Fatal("chat reached provider after journal admission failed")
		return nil, nil
	})
	owner := Principal{OrgID: "tenant", UserID: "requester"}
	req := ChatRequest{Model: "media", Messages: []Message{{Role: "user", Content: "hello"}}}
	if _, _, err := svc.Chat(t.Context(), owner, req, "full-journal"); err == nil ||
		err.Code != "billing_unavailable" || bills.reservation.RequestID != "" {
		t.Fatalf("chargeable chat was admitted: %v, reserve=%+v", err, bills.reservation)
	}
}

func TestOfficialMediaKeepsOutcomeWhenBillingAuthorizationIsLost(t *testing.T) {
	svc, path := newRecoveryTestService(t)
	owner := Principal{OrgID: "tenant", UserID: "requester"}
	if _, created, err := svc.BeginOfficialMedia(mediaRecoveryID, owner, [32]byte{}, "media", "speech", true); !created || err != nil {
		t.Fatalf("begin: created=%t, err=%v", created, err)
	}
	request := billing.SettleRequest{OrgID: owner.OrgID, RequestID: mediaRecoveryID, ActualMicros: 100}
	result := &OfficialResult{ID: mediaRecoveryID, Result: MediaOutput{Text: "private media output"}}
	name, err := svc.officialJournal.stage(request, result)
	if err != nil {
		t.Fatal(err)
	}
	svc.recordOfficialSettlement(name, &billing.APIError{Status: http.StatusForbidden})
	onDisk, err := os.ReadFile(filepath.Join(path+".invocations", name))
	if err != nil || len(onDisk) == 0 || strings.Contains(string(onDisk), "private media output") {
		t.Fatalf("private media outcome is missing or stored in plaintext: %v", err)
	}

	restarted := NewService(svc.cfg, nil, nil)
	bills := &settlementFailureBilling{}
	restarted.SetBilling(config.BillingEnforce, bills)
	job, _ := restarted.LookupOfficialMedia(mediaRecoveryID, owner)
	if job.Status != "running" || len(job.Result) != 0 {
		t.Fatalf("authorization failure should preserve a private pending outcome: %+v", job)
	}
	restarted.recoverOfficialSettlements(t.Context())
	job, _ = restarted.LookupOfficialMedia(mediaRecoveryID, owner)
	if len(bills.attempts) != 1 || !reflect.DeepEqual(bills.attempts[0], request) ||
		job.Status != "completed" || !strings.Contains(string(job.Result), "private media output") {
		t.Fatalf("recovered request = %+v, job = %+v", bills.attempts, job)
	}
}
