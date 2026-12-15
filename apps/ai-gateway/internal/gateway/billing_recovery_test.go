package gateway

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"reflect"
	"strings"
	"testing"

	"github.com/deos/ai-gateway/internal/billing"
	"github.com/deos/ai-gateway/internal/config"
)

type settlementFailureBilling struct {
	officialBillingStub
	failures []error
	attempts []billing.SettleRequest
	onSettle func()
}

func (b *settlementFailureBilling) Settle(ctx context.Context, req billing.SettleRequest) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if b.onSettle != nil {
		b.onSettle()
	}
	b.attempts = append(b.attempts, req)
	if n := len(b.attempts); n <= len(b.failures) {
		return b.failures[n-1]
	}
	return b.officialBillingStub.Settle(ctx, req)
}

func TestOfficialSettlementRetriesWithoutReleasing(t *testing.T) {
	transportError := &url.Error{Op: "Post", URL: "http://billing.test", Err: context.DeadlineExceeded}
	unavailable := &billing.APIError{Status: http.StatusServiceUnavailable}
	rejected := &billing.APIError{Status: http.StatusConflict}
	for _, tc := range []struct {
		name, capability, unit string
		failures               []error
		attempts               int
		wantFailure            bool
	}{
		{"chat retries ambiguous transport", "chat", "call", []error{transportError}, 2, false},
		{"media retries an error from billing", "transcription", "minute", []error{unavailable}, 2, false},
		{"chat stops after three attempts", "chat", "call", []error{unavailable, transportError, unavailable}, 3, true},
		{"media does not retry a rejected settlement", "transcription", "minute", []error{rejected}, 1, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			target := config.OfficialTarget{OfficialRouteConfig: config.OfficialRouteConfig{ID: "provider", UpstreamModel: "provider-model"}, Protocol: "openai_compatible"}
			if tc.capability == "transcription" {
				target.Protocol = "openai"
			}
			svc, _ := officialMediaTestService(t, tc.capability, tc.unit, target)
			store := svc.cfg.OfficialModels
			health := func() RouteHealth { return svc.OfficialHealth(store.Snapshot())[0] }
			capacity := health().RemainingCapacity
			bills := &settlementFailureBilling{failures: tc.failures, onSettle: func() {
				if got := health(); !got.RuntimeObserved || got.SuccessRate != 1 || !got.FirstTokenObserved ||
					got.LastError != "" || got.RemainingCapacity != capacity {
					t.Fatalf("route health during settlement: %+v", got)
				}
			}}
			svc.SetBilling(config.BillingEnforce, bills)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			providerCalls := 0
			svc.officialHTTP.Transport = officialHTTPFunc(func(_ *http.Request) (*http.Response, error) {
				providerCalls++
				cancel() // A browser disconnect must not cancel settlement.
				body := `{"choices":[{"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}], "usage":{"prompt_tokens":12,"completion_tokens":3,"total_tokens":15}}`
				if tc.capability == "transcription" {
					body = `{"text":"complete transcript"}`
				}
				return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			tenant := Principal{OrgID: "tenant", UserID: "owner"}
			var failure *Error
			if tc.capability == "chat" {
				_, _, failure = svc.Chat(ctx, tenant, ChatRequest{Model: "media", Messages: []Message{{Role: "user", Content: "hello"}}}, "hold-recovery")
			} else {
				_, failure = svc.InvokeOfficialMedia(ctx, tenant, "media", tc.capability, officialProbe(tc.capability), "hold-recovery")
			}
			if (!tc.wantFailure && failure != nil) || (tc.wantFailure && (failure == nil || failure.Code != "billing_unavailable")) {
				t.Fatalf("failure = %v, want billing failure %t", failure, tc.wantFailure)
			}
			if providerCalls != 1 || len(bills.attempts) != tc.attempts || bills.release.RequestID != "" {
				t.Fatalf("provider calls = %d, settlements = %d, release = %+v", providerCalls, len(bills.attempts), bills.release)
			}
			first := bills.attempts[0]
			if first.RequestID != bills.reservation.RequestID || first.OrgID != tenant.OrgID || first.ActualMicros <= 0 {
				t.Fatalf("settlement lost reservation or usage: %+v", first)
			}
			for _, attempt := range bills.attempts[1:] {
				if !reflect.DeepEqual(first, attempt) {
					t.Fatalf("settlement retry changed request: first %+v, retry %+v", first, attempt)
				}
			}
		})
	}
}
