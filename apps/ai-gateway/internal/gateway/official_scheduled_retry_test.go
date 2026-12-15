package gateway

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/ai-gateway/internal/billing"
	"github.com/deos/ai-gateway/internal/config"
)

const scheduledRetryTrace = "scheduled-summary-retry-trace"

type scheduledRetryBilling struct {
	mu             sync.Mutex
	reserves       int
	settles        int
	releases       int
	reserveRequest billing.ReserveRequest
	settleRequest  billing.SettleRequest
	releaseRequest billing.ReleaseRequest
	replayed       bool
	status         string
}

func (b *scheduledRetryBilling) Reserve(_ context.Context, request billing.ReserveRequest) (billing.Reservation, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.reserves++
	b.reserveRequest = request
	return billing.Reservation{Status: b.status, ReservedMicros: request.AmountMicros, Replayed: b.replayed}, nil
}

func (b *scheduledRetryBilling) Settle(_ context.Context, request billing.SettleRequest) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.settles++
	b.settleRequest = request
	return nil
}

func (b *scheduledRetryBilling) Release(_ context.Context, request billing.ReleaseRequest) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.releases++
	b.releaseRequest = request
	return nil
}

func (b *scheduledRetryBilling) counts() (reserves, settles, releases int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.reserves, b.settles, b.releases
}

type scheduledRetryUpstream struct {
	mu        sync.Mutex
	hosts     []string
	respond   func(call int, request *http.Request) (*http.Response, error)
	firstCall chan struct{}
	once      sync.Once
}

func (u *scheduledRetryUpstream) RoundTrip(request *http.Request) (*http.Response, error) {
	u.mu.Lock()
	call := len(u.hosts)
	u.hosts = append(u.hosts, request.URL.Hostname())
	u.mu.Unlock()
	if call == 0 && u.firstCall != nil {
		u.once.Do(func() { close(u.firstCall) })
	}
	return u.respond(call, request)
}

func (u *scheduledRetryUpstream) calls() []string {
	u.mu.Lock()
	defer u.mu.Unlock()
	return append([]string(nil), u.hosts...)
}

type scheduledRetryRoute struct {
	id            string
	endpointID    string
	credentialID  string
	upstreamModel string
	url           string
	maxInFlight   int
}

type scheduledRetryOption func(*config.Config)

func scheduledRetryBackoff(delay time.Duration) scheduledRetryOption {
	return func(cfg *config.Config) {
		cfg.Retry.BackoffMS = int(delay / time.Millisecond)
	}
}

func newScheduledRetryFixture(t *testing.T, routes []scheduledRetryRoute,
	respond func(call int, request *http.Request) (*http.Response, error),
	options ...scheduledRetryOption,
) (*Service, *config.OfficialStore, *scheduledRetryBilling, *scheduledRetryUpstream) {
	t.Helper()
	store, err := config.OpenOfficialStore(filepath.Join(t.TempDir(), "models.json"),
		base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	endpoints := make([]config.OfficialEndpoint, 0, len(routes))
	credentials := make([]config.OfficialCredential, 0, len(routes))
	routeConfigs := make([]config.OfficialRouteConfig, 0, len(routes))
	for _, route := range routes {
		endpoints = append(endpoints, config.OfficialEndpoint{ID: route.endpointID, URL: route.url})
		credentials = append(credentials, config.OfficialCredential{ID: route.credentialID,
			EndpointID: route.endpointID, Label: route.id})
		routeConfigs = append(routeConfigs, config.OfficialRouteConfig{
			ID: route.id, ChannelID: "relay", EndpointID: route.endpointID, CredentialID: route.credentialID,
			UpstreamModel: route.upstreamModel, Capabilities: []string{"chat"}, MaxInFlight: route.maxInFlight,
		})
	}
	if _, err := store.Save(config.OfficialSnapshot{
		Channels: []config.OfficialChannel{{
			ID: "relay", Name: "Relay", Protocol: "openai_compatible",
			Endpoints: endpoints, Credentials: credentials,
		}},
		Models: []config.OfficialModel{{
			ID: "scheduled-chat", DisplayName: "Scheduled Chat", MaxOutputTokens: 128,
			Capabilities: []string{"chat"},
			Prices: []config.OfficialPrice{
				{Capability: "chat", Unit: "input_tokens_1k", PointsMicros: 1_000_000},
				{Capability: "chat", Unit: "output_tokens_1k", PointsMicros: 2_000_000},
			},
			Routes: routeConfigs,
		}},
	}); err != nil {
		t.Fatal(err)
	}
	for _, route := range routes {
		if err := store.SetCredential(route.credentialID, "fixture-"+route.id, store.Snapshot().Revision); err != nil {
			t.Fatal(err)
		}
	}
	for _, route := range routes {
		_, target, err := store.Route(route.id)
		if err != nil {
			t.Fatal(err)
		}
		if err := store.VerifyRoute(route.id, "chat", target.Version); err != nil {
			t.Fatal(err)
		}
	}
	snapshot := store.Snapshot()
	snapshot.Models[0].Enabled = true
	if _, err := store.Save(snapshot); err != nil {
		t.Fatal(err)
	}

	cfg := config.Config{Currency: "CNY", RequestTimeout: 10 * time.Second,
		OfficialModels: store, Retry: config.Retry{MaxAttemptsPerUpstream: 1}}
	for _, option := range options {
		option(&cfg)
	}
	svc := NewService(cfg, nil, nil)
	upstream := &scheduledRetryUpstream{respond: respond, firstCall: make(chan struct{})}
	svc.officialHTTP = &http.Client{Transport: upstream}
	bills := &scheduledRetryBilling{status: "held"}
	svc.SetBilling(config.BillingEnforce, bills)
	return svc, store, bills, upstream
}

func scheduledRetrySingleRoute() []scheduledRetryRoute {
	return []scheduledRetryRoute{{
		id: "route-a", endpointID: "endpoint-a", credentialID: "credential-a",
		upstreamModel: "vendor/work", url: "https://relay-a.example",
	}}
}

func scheduledRetrySuccess() *http.Response {
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(
		`{"choices":[{"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],` +
			`"usage":{"prompt_tokens":8,"completion_tokens":4,"total_tokens":12}}`))}
}

func scheduledRetryRejection(status int) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader("upstream rejected"))}
}

func scheduledRetryChat(t *testing.T, svc *Service, optIn bool) (*ChatResponse, *Meta, *Error) {
	t.Helper()
	return scheduledRetryChatAt(t.Context(), t, svc, optIn)
}

func scheduledRetryChatAt(ctx context.Context, t *testing.T, svc *Service,
	optIn bool,
) (*ChatResponse, *Meta, *Error) {
	t.Helper()
	request := ChatRequest{Model: "scheduled-chat", MaxTokens: 64,
		Messages: []Message{{Role: "user", Content: "summarize the scheduled brief"}}}
	if optIn {
		request.EnableUpstreamUnavailableRetry()
	}
	return svc.Chat(ctx, Principal{OrgID: "org", UserID: "owner"}, request, scheduledRetryTrace)
}

func assertScheduledRetryAccounting(t *testing.T, bills *scheduledRetryBilling, settles, releases int) {
	t.Helper()
	reserves, gotSettles, gotReleases := bills.counts()
	if reserves != 1 || gotSettles != settles || gotReleases != releases {
		t.Fatalf("billing actions = reserve %d, settle %d, release %d; want 1, %d, %d",
			reserves, gotSettles, gotReleases, settles, releases)
	}
	if bills.reserveRequest.RequestID != scheduledRetryTrace {
		t.Fatalf("reserve request id = %q, want the stable key %q",
			bills.reserveRequest.RequestID, scheduledRetryTrace)
	}
	if releases > 0 && bills.releaseRequest.RequestID != scheduledRetryTrace {
		t.Fatalf("release request id = %q, want the stable key %q",
			bills.releaseRequest.RequestID, scheduledRetryTrace)
	}
}

func TestOfficialScheduledSummaryRetriesOneActualUpstreamUnavailable(t *testing.T) {
	svc, _, bills, upstream := newScheduledRetryFixture(t, scheduledRetrySingleRoute(),
		func(call int, _ *http.Request) (*http.Response, error) {
			if call == 0 {
				return scheduledRetryRejection(http.StatusServiceUnavailable), nil
			}
			return scheduledRetrySuccess(), nil
		})
	response, meta, failure := scheduledRetryChat(t, svc, true)
	if failure != nil {
		t.Fatalf("retried scheduled summary failed: %v", failure)
	}
	if response == nil || response.Choices[0].Message.Content != "ok" {
		t.Fatalf("response = %#v", response)
	}
	if meta.Attempts != 2 {
		t.Fatalf("gateway attempts = %d, want the rejected call and one retry", meta.Attempts)
	}
	if calls := upstream.calls(); len(calls) != 2 {
		t.Fatalf("upstream calls = %v, want exactly two", calls)
	}
	assertScheduledRetryAccounting(t, bills, 1, 0)
	if bills.settleRequest.RequestID != scheduledRetryTrace ||
		bills.settleRequest.UpstreamModel != "vendor/work" {
		t.Fatalf("settlement = %+v", bills.settleRequest)
	}
}

func TestOfficialScheduledSummaryDoesNotRetryWithoutOptIn(t *testing.T) {
	svc, _, bills, upstream := newScheduledRetryFixture(t, scheduledRetrySingleRoute(),
		func(call int, _ *http.Request) (*http.Response, error) {
			if call == 0 {
				return scheduledRetryRejection(http.StatusServiceUnavailable), nil
			}
			return scheduledRetrySuccess(), nil
		})
	_, meta, failure := scheduledRetryChat(t, svc, false)
	if failure == nil {
		t.Fatal("a 503 without the internal opt-in became a success")
	}
	if meta.Attempts != 1 {
		t.Fatalf("gateway attempts = %d, want one un-retried call", meta.Attempts)
	}
	if calls := upstream.calls(); len(calls) != 1 {
		t.Fatalf("upstream calls = %v, want exactly one", calls)
	}
	assertScheduledRetryAccounting(t, bills, 0, 1)
}

func TestOfficialScheduledSummaryDoesNotRetryWithoutAHeldReservation(t *testing.T) {
	svc, _, bills, upstream := newScheduledRetryFixture(t, scheduledRetrySingleRoute(),
		func(call int, _ *http.Request) (*http.Response, error) {
			if call == 0 {
				return scheduledRetryRejection(http.StatusServiceUnavailable), nil
			}
			return scheduledRetrySuccess(), nil
		})
	// Other billing paths still accept an empty status. It must not become an
	// ambiguous eligibility signal for the extra paid call.
	bills.status = ""
	_, meta, failure := scheduledRetryChat(t, svc, true)
	if failure == nil {
		t.Fatal("a 503 with no held reservation became a success")
	}
	if meta.Attempts != 1 {
		t.Fatalf("gateway attempts = %d, want one without a held reservation", meta.Attempts)
	}
	if calls := upstream.calls(); len(calls) != 1 {
		t.Fatalf("upstream calls = %v, want exactly one", calls)
	}
	assertScheduledRetryAccounting(t, bills, 0, 1)
}

func TestOfficialScheduledSummaryNeverRepeatsAnAccountedReservation(t *testing.T) {
	// An empty status is covered by
	// TestOfficialScheduledSummaryDoesNotRetryWithoutAHeldReservation: it may run
	// the first call but never the extra one. Terminal and replayed reservations
	// must not reach the provider at all.
	tests := []struct {
		name     string
		status   string
		replayed bool
	}{
		{name: "released reservation", status: "released"},
		{name: "settled reservation", status: "settled"},
		{name: "replayed invocation", status: "held", replayed: true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			svc, _, bills, upstream := newScheduledRetryFixture(t, scheduledRetrySingleRoute(),
				func(int, *http.Request) (*http.Response, error) {
					return scheduledRetrySuccess(), nil
				})
			bills.status, bills.replayed = test.status, test.replayed
			_, meta, failure := scheduledRetryChat(t, svc, true)
			if failure == nil || failure.Status != http.StatusConflict ||
				failure.Code != "invocation_already_processed" {
				t.Fatalf("failure = %#v, want an already-processed conflict", failure)
			}
			if meta.Attempts != 0 {
				t.Fatalf("gateway attempts = %d, want none", meta.Attempts)
			}
			if calls := upstream.calls(); len(calls) != 0 {
				t.Fatalf("upstream calls = %v, want none", calls)
			}
			assertScheduledRetryAccounting(t, bills, 0, 0)
		})
	}
}

func TestOfficialScheduledSummaryStopsWhenInterruptedDuringRetryBackoff(t *testing.T) {
	tests := []struct {
		name     string
		context  func(*scheduledRetryUpstream) (context.Context, context.CancelFunc)
		wantCode string
	}{
		{
			name: "client canceled",
			context: func(upstream *scheduledRetryUpstream) (context.Context, context.CancelFunc) {
				ctx, cancel := context.WithCancel(context.Background())
				go func() {
					select {
					case <-upstream.firstCall:
						time.Sleep(20 * time.Millisecond)
						cancel()
					case <-ctx.Done():
					}
				}()
				return ctx, cancel
			},
			wantCode: "request_canceled",
		},
		{
			name: "deadline exceeded",
			context: func(*scheduledRetryUpstream) (context.Context, context.CancelFunc) {
				return context.WithTimeout(context.Background(), 200*time.Millisecond)
			},
			wantCode: "request_timeout",
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			svc, _, bills, upstream := newScheduledRetryFixture(t, scheduledRetrySingleRoute(),
				func(call int, _ *http.Request) (*http.Response, error) {
					if call == 0 {
						return scheduledRetryRejection(http.StatusServiceUnavailable), nil
					}
					return scheduledRetrySuccess(), nil
				}, scheduledRetryBackoff(2*time.Second))
			ctx, cancel := test.context(upstream)
			defer cancel()
			_, meta, failure := scheduledRetryChatAt(ctx, t, svc, true)
			if failure == nil || failure.Code != test.wantCode {
				t.Fatalf("failure = %#v, want %s", failure, test.wantCode)
			}
			if meta.Attempts != 1 {
				t.Fatalf("gateway attempts = %d, want only the rejected call", meta.Attempts)
			}
			if calls := upstream.calls(); len(calls) != 1 {
				t.Fatalf("upstream calls = %v, want only the rejected call", calls)
			}
			assertScheduledRetryAccounting(t, bills, 0, 1)
		})
	}
}

func TestOfficialScheduledSummaryStopsAfterTwoConsecutiveUnavailable(t *testing.T) {
	svc, _, bills, upstream := newScheduledRetryFixture(t, scheduledRetrySingleRoute(),
		func(int, *http.Request) (*http.Response, error) {
			return scheduledRetryRejection(http.StatusServiceUnavailable), nil
		})
	_, meta, failure := scheduledRetryChat(t, svc, true)
	if failure == nil {
		t.Fatal("two consecutive upstream 503 responses became a success")
	}
	if meta.Attempts != 2 {
		t.Fatalf("gateway attempts = %d, want exactly one extra attempt", meta.Attempts)
	}
	if calls := upstream.calls(); len(calls) != 2 {
		t.Fatalf("upstream calls = %v, want exactly two", calls)
	}
	assertScheduledRetryAccounting(t, bills, 0, 1)
}

func TestOfficialScheduledSummaryDoesNotRetryOtherFailures(t *testing.T) {
	tests := []struct {
		name   string
		reject func() (*http.Response, error)
	}{
		{name: "server error", reject: func() (*http.Response, error) {
			return scheduledRetryRejection(http.StatusInternalServerError), nil
		}},
		{name: "rate limited", reject: func() (*http.Response, error) {
			return scheduledRetryRejection(http.StatusTooManyRequests), nil
		}},
		{name: "transport failure", reject: func() (*http.Response, error) {
			return nil, errors.New("connection reset")
		}},
		{name: "empty usage", reject: func() (*http.Response, error) {
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(
				`{"choices":[{"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}`))}, nil
		}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			svc, _, bills, upstream := newScheduledRetryFixture(t, scheduledRetrySingleRoute(),
				func(call int, _ *http.Request) (*http.Response, error) {
					if call == 0 {
						return test.reject()
					}
					return scheduledRetrySuccess(), nil
				})
			_, meta, failure := scheduledRetryChat(t, svc, true)
			if failure == nil {
				t.Fatal("ambiguous failure was retried into a success")
			}
			if meta.Attempts != 1 {
				t.Fatalf("gateway attempts = %d, want one", meta.Attempts)
			}
			if calls := upstream.calls(); len(calls) != 1 {
				t.Fatalf("upstream calls = %v, want exactly one", calls)
			}
			assertScheduledRetryAccounting(t, bills, 0, 1)
		})
	}
}

func TestOfficialScheduledSummaryDoesNotRetryStreams(t *testing.T) {
	svc, _, bills, upstream := newScheduledRetryFixture(t, scheduledRetrySingleRoute(),
		func(int, *http.Request) (*http.Response, error) {
			return scheduledRetryRejection(http.StatusServiceUnavailable), nil
		})
	request := ChatRequest{Model: "scheduled-chat", MaxTokens: 64,
		Messages: []Message{{Role: "user", Content: "summarize the scheduled brief"}}}
	request.EnableUpstreamUnavailableRetry()
	meta, failure := svc.ChatStream(t.Context(), Principal{OrgID: "org", UserID: "owner"}, request,
		scheduledRetryTrace, func(ChatChunk) error { return nil })
	if failure == nil {
		t.Fatal("a streamed 503 became a success")
	}
	if meta.Attempts != 1 {
		t.Fatalf("gateway attempts = %d, want one for a stream", meta.Attempts)
	}
	if calls := upstream.calls(); len(calls) != 1 {
		t.Fatalf("upstream calls = %v, want exactly one", calls)
	}
	assertScheduledRetryAccounting(t, bills, 0, 1)
}

func TestOfficialScheduledSummaryRetryCountsConfiguredTargetsNotHealthyOnes(t *testing.T) {
	routes := []scheduledRetryRoute{
		{id: "route-a", endpointID: "endpoint-a", credentialID: "credential-a",
			upstreamModel: "vendor/a", url: "https://relay-a.example", maxInFlight: 1},
		{id: "route-b", endpointID: "endpoint-b", credentialID: "credential-b",
			upstreamModel: "vendor/b", url: "https://relay-b.example", maxInFlight: 1},
	}
	svc, store, bills, upstream := newScheduledRetryFixture(t, routes,
		func(call int, _ *http.Request) (*http.Response, error) {
			if call == 0 {
				return scheduledRetryRejection(http.StatusServiceUnavailable), nil
			}
			return scheduledRetrySuccess(), nil
		})
	// Keep the second configured target at capacity. It is still configured and
	// verified for chat, so counting only currently healthy routes here would
	// incorrectly opt this model into the single-target retry.
	_, other, err := store.Route("route-b")
	if err != nil {
		t.Fatal(err)
	}
	release, acquired := svc.official.acquire(other)
	if !acquired {
		t.Fatal("could not hold the second target")
	}
	defer release(0, context.Canceled)

	_, meta, failure := scheduledRetryChat(t, svc, true)
	if failure == nil {
		t.Fatal("a two-target model was treated as a single-target retry")
	}
	if meta.Attempts != 1 {
		t.Fatalf("gateway attempts = %d, want one with fallback configuration intact", meta.Attempts)
	}
	if calls := upstream.calls(); len(calls) != 1 || calls[0] != "relay-a.example" {
		t.Fatalf("upstream calls = %v, want only the healthy target once", calls)
	}
	assertScheduledRetryAccounting(t, bills, 0, 1)
}
