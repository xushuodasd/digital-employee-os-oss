package gateway

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/deos/ai-gateway/internal/billing"
	"github.com/deos/ai-gateway/internal/config"
)

type upstreamLimitBilling struct {
	mu           sync.Mutex
	reservations map[string]int
	settlements  map[string]int
	releases     map[string]int
}

func (b *upstreamLimitBilling) Reserve(_ context.Context, req billing.ReserveRequest) (billing.Reservation, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.reservations[req.RequestID]++
	return billing.Reservation{Status: "held", ReservedMicros: req.AmountMicros, Replayed: b.reservations[req.RequestID] > 1}, nil
}

func (b *upstreamLimitBilling) Settle(_ context.Context, req billing.SettleRequest) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.settlements[req.RequestID]++
	return nil
}

func (b *upstreamLimitBilling) Release(_ context.Context, req billing.ReleaseRequest) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.releases[req.RequestID]++
	return nil
}

func (b *upstreamLimitBilling) check(t *testing.T, id string, reserve, settle, release int) {
	t.Helper()
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.reservations[id] != reserve || b.settlements[id] != settle || b.releases[id] != release {
		t.Errorf("%s billing calls: reserve=%d settle=%d release=%d, want %d/%d/%d",
			id, b.reservations[id], b.settlements[id], b.releases[id], reserve, settle, release)
	}
}

func TestOfficialUpstreamConcurrencySharesAliasesAndReleasesCanceledStreams(t *testing.T) {
	store, err := config.OpenOfficialStore(filepath.Join(t.TempDir(), "models.json"), base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	snapshot := config.OfficialSnapshot{Channels: []config.OfficialChannel{{
		ID: "relay", Name: "Relay", Protocol: "openai_compatible",
		Endpoints: []config.OfficialEndpoint{
			{ID: "base", URL: "https://relay.example"}, {ID: "backup", URL: "https://backup.example"},
		},
		Credentials: []config.OfficialCredential{
			{ID: "fixture", Label: "Fixture", EndpointID: "base"}, {ID: "backup-key", Label: "Backup", EndpointID: "backup"},
		},
		UpstreamModels: []config.OfficialUpstreamModel{
			{ID: "shared", EndpointID: "base", CredentialID: "fixture", UpstreamModel: "vendor/shared", MaxInFlight: 1},
			{ID: "other", EndpointID: "backup", CredentialID: "backup-key", UpstreamModel: "vendor/shared", MaxInFlight: 1},
		},
	}}}
	addAlias := func(id, source, upstream string) {
		snapshot.Models = append(snapshot.Models, config.OfficialModel{
			ID: id, DisplayName: id, Capabilities: []string{"chat"}, MaxOutputTokens: 64,
			Prices: []config.OfficialPrice{{Capability: "chat", Unit: "input_tokens_1k", PointsMicros: 1000},
				{Capability: "chat", Unit: "output_tokens_1k", PointsMicros: 0}},
			Routes: []config.OfficialRouteConfig{{
				ID: id, ChannelID: "relay", EndpointID: "base", CredentialID: "fixture",
				UpstreamSourceID: source, UpstreamModel: upstream, Capabilities: []string{"chat"}, MaxInFlight: 8,
			}},
		})
	}
	const linkedAliases = 33
	for i := range linkedAliases {
		addAlias(fmt.Sprintf("alias-%d", i), "shared", "vendor/shared")
	}
	addAlias("legacy-matching", "", "vendor/shared")
	addAlias("independent-source", "other", "vendor/shared")
	independent := &snapshot.Models[len(snapshot.Models)-1].Routes[0]
	independent.EndpointID, independent.CredentialID = "backup", "backup-key"
	backup := *independent
	backup.ID = "with-backup-secondary"
	addAlias("legacy-independent", "", "vendor/legacy")
	addAlias("with-backup", "shared", "vendor/shared")
	snapshot.Models[len(snapshot.Models)-1].Routes = append(snapshot.Models[len(snapshot.Models)-1].Routes, backup)
	if _, err := store.Save(snapshot); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"fixture", "backup-key"} {
		if err := store.SetCredential(id, "synthetic-test-key", store.Snapshot().Revision); err != nil {
			t.Fatal(err)
		}
	}
	configured := store.Snapshot()
	for i := range configured.Models {
		for _, route := range configured.Models[i].Routes {
			_, target, err := store.Route(route.ID)
			if err != nil {
				t.Fatal(err)
			}
			if err := store.VerifyRoute(route.ID, "chat", target.Version); err != nil {
				t.Fatal(err)
			}
		}
		configured.Models[i].Enabled = true
	}
	configured.Models[0].Default = true
	if _, err := store.Save(configured); err != nil {
		t.Fatal(err)
	}

	service := NewService(config.Config{Currency: "CNY", OfficialModels: store, RequestTimeout: time.Minute}, nil, nil)
	bills := &upstreamLimitBilling{reservations: make(map[string]int), settlements: make(map[string]int), releases: make(map[string]int)}
	service.SetBilling(config.BillingEnforce, bills)
	catalog := service.OfficialModels()
	if len(catalog) != len(configured.Models) || !catalog[0].Default || !catalog[0].Enabled {
		t.Fatalf("unexpected configured catalog: %v", catalog)
	}
	var upstreamCalls atomic.Int32
	service.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		var payload struct {
			Model  string `json:"model"`
			Stream bool   `json:"stream"`
		}
		if err := json.NewDecoder(req.Body).Decode(&payload); err != nil {
			return nil, err
		}
		upstreamCalls.Add(1)
		body := `{"choices":[{"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":3,"total_tokens":15}}`
		if payload.Stream {
			body = "data: " + `{"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}` + "\n\n" +
				"data: " + `{"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3,"total_tokens":15}}` + "\n\ndata: [DONE]\n\n"
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})

	principal := Principal{OrgID: "tenant", UserID: "operator"}
	request := func(model string) ChatRequest {
		return ChatRequest{Model: model, Messages: []Message{{Role: "user", Content: "hello"}}, MaxTokens: 32}
	}
	if _, meta, failure := service.Chat(t.Context(), principal, request("with-backup"), "primary-success"); failure != nil || meta.RouteID != "with-backup" || upstreamCalls.Load() != 1 {
		t.Fatalf("preferred route: meta=%+v error=%v calls=%d", meta, failure, upstreamCalls.Load())
	}
	bills.check(t, "primary-success", 1, 1, 0)
	upstreamCalls.Store(0)
	occupy := func(model string) (context.CancelFunc, <-chan *Error) {
		t.Helper()
		ctx, cancel := context.WithCancel(t.Context())
		t.Cleanup(cancel)
		entered := make(chan struct{})
		finished := make(chan *Error, 1)
		go func() {
			_, failure := service.ChatStream(ctx, principal, request(model), model+"-stream", func(chunk ChatChunk) error {
				if len(chunk.Choices) > 0 && chunk.Choices[0].Delta.Content != "" {
					close(entered)
					<-ctx.Done()
					return ctx.Err()
				}
				return nil
			})
			finished <- failure
		}()
		select {
		case <-entered:
		case failure := <-finished:
			t.Fatalf("stream stopped before occupying its pool: %v", failure)
		case <-time.After(5 * time.Second):
			t.Fatal("stream did not emit the first chunk")
		}
		return cancel, finished
	}
	cancel, finished := occupy("alias-0")

	assertBusy := func(id, trace string) {
		t.Helper()
		if _, meta, failure := service.Chat(t.Context(), principal, request(id), trace); failure == nil ||
			failure.Status != http.StatusTooManyRequests || failure.Code != "upstream_rate_limited" || meta.Attempts != 0 {
			t.Errorf("busy model %s returned %v after %d upstream attempts", id, failure, meta.Attempts)
		}
		bills.check(t, trace, 0, 0, 0)
	}
	for i := 1; i < linkedAliases; i++ {
		id := fmt.Sprintf("alias-%d", i)
		assertBusy(id, "request-"+id)
	}
	assertBusy("legacy-matching", "request-legacy-matching")
	if got := service.OfficialModels(); !reflect.DeepEqual(got, catalog) {
		t.Errorf("local capacity changed the configured catalog default from %v to %v", catalog[0].Default, got[0].Default)
	}
	if _, failure := service.TestOfficialRoute(t.Context(), "legacy-matching", "chat"); failure == nil || failure.Status != http.StatusTooManyRequests {
		t.Fatalf("route verification bypassed shared source limit: %v", failure)
	}
	if calls := upstreamCalls.Load(); calls != 1 {
		t.Fatalf("rejected requests sent %d upstream calls, want the active stream only", calls)
	}

	assertCapacity := func(shared int) {
		t.Helper()
		health := service.OfficialHealth(store.Snapshot())
		if len(health) != linkedAliases+5 {
			t.Fatalf("expected a health record for each route, got %d", len(health))
		}
		for _, item := range health {
			want := shared
			switch item.RouteID {
			case "independent-source", "with-backup-secondary":
				want = 1
			case "legacy-independent":
				want = 8
			}
			if item.RemainingCapacity != want {
				t.Fatalf("%s remaining capacity = %d, want %d", item.RouteID, item.RemainingCapacity, want)
			}
		}
	}
	assertCapacity(0)
	for _, id := range []string{"independent-source", "legacy-independent"} {
		if _, _, failure := service.Chat(t.Context(), principal, request(id), "request-"+id); failure != nil {
			t.Fatalf("independent route %s was affected by another source: %v", id, failure)
		}
	}
	backupResponse, backupMeta, failed := service.Chat(t.Context(), principal, request("with-backup"), "backup-success")
	if failed != nil || backupResponse.Model != "with-backup" || backupMeta.RouteID != "with-backup-secondary" || backupMeta.Attempts != 1 || upstreamCalls.Load() != 4 {
		t.Fatalf("same model fallback response=%+v meta=%+v failure=%v calls=%d", backupResponse, backupMeta, failed, upstreamCalls.Load())
	}
	bills.check(t, "backup-success", 1, 1, 0)
	stopBackup, backupFinished := occupy("independent-source")
	assertBusy("with-backup", "try-when-full")
	oversized := request("with-backup")
	oversized.Messages[0].Content = strings.Repeat("x", 4_000_000)
	if _, meta, failure := service.Chat(t.Context(), principal, oversized, "oversized-while-full"); failure == nil ||
		failure.Status != http.StatusBadRequest || failure.Code != "invalid_request" || meta.Attempts != 0 {
		t.Errorf("invalid input while full: error=%v attempts=%d", failure, meta.Attempts)
	}
	bills.check(t, "oversized-while-full", 0, 0, 0)
	if got := upstreamCalls.Load(); got != 5 {
		t.Fatalf("all routes busy dispatched upstream calls: %d, want 5", got)
	}
	stopBackup()
	select {
	case <-backupFinished:
	case <-time.After(5 * time.Second):
		t.Fatal("backup stream did not return after cancellation")
	}
	if _, meta, failure := service.Chat(t.Context(), principal, request("with-backup"), "try-when-full"); failure != nil || meta.Attempts != 1 || upstreamCalls.Load() != 6 {
		t.Fatalf("same request after capacity returns: failure=%v attempts=%d calls=%d", failure, meta.Attempts, upstreamCalls.Load())
	}
	if _, _, failure := service.Chat(t.Context(), principal, request("with-backup"), "try-when-full"); failure == nil || failure.Code != "invocation_already_processed" || upstreamCalls.Load() != 6 {
		t.Fatalf("settled request reused: failure=%v calls=%d", failure, upstreamCalls.Load())
	}
	bills.check(t, "try-when-full", 2, 1, 0)

	cancel()
	select {
	case failure := <-finished:
		if failure == nil {
			t.Fatal("canceled stream unexpectedly succeeded")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("canceled stream did not return")
	}
	assertCapacity(1)
	if _, _, failure := service.Chat(t.Context(), principal, request("legacy-matching"), "after-cancel"); failure != nil {
		t.Fatalf("the shared slot was not released: %v", failure)
	}
}

func TestOfficialUpstreamConcurrencySurvivesRouteVersionChange(t *testing.T) {
	routing := newOfficialRouting()
	oldTarget := config.OfficialTarget{
		OfficialRouteConfig: config.OfficialRouteConfig{ID: "one", ChannelID: "supplier"},
		Version:             "old", CredentialVersion: "old-credential", UpstreamCapacitySourceID: "shared", UpstreamMaxInFlight: 1,
	}
	observe, acquired := routing.acquire(oldTarget)
	if !acquired {
		t.Fatal("could not reserve the first slot")
	}
	newTarget := oldTarget
	newTarget.ID = "another"
	newTarget.Version = "new"
	newTarget.CredentialVersion = "new-credential"
	if _, acquired := routing.acquire(newTarget); acquired {
		t.Fatal("credential rotation reset occupied shared slots")
	}
	otherTarget := newTarget
	otherTarget.ChannelID = "another-supplier"
	otherObserve, acquired := routing.acquire(otherTarget)
	if !acquired {
		t.Fatal("matching source IDs in separate suppliers must have independent pools")
	}
	otherObserve(0, nil)
	observe(0, nil)
	observe, acquired = routing.acquire(newTarget)
	if !acquired {
		t.Fatal("could not acquire after the original request released its slot")
	}
	observe(0, nil)
}

func TestOfficialUpstreamConcurrencyAcquiresSlotsAtomically(t *testing.T) {
	routing := newOfficialRouting()
	const aliases, limit = 36, 3
	start := make(chan struct{})
	results := make(chan func(time.Duration, error), aliases)
	for i := range aliases {
		go func() {
			<-start
			release, _ := routing.acquire(config.OfficialTarget{
				OfficialRouteConfig:      config.OfficialRouteConfig{ID: fmt.Sprintf("alias-%d", i), ChannelID: "supplier"},
				UpstreamCapacitySourceID: "shared", UpstreamMaxInFlight: limit,
			})
			results <- release
		}()
	}
	close(start)
	var acquired []func(time.Duration, error)
	for range aliases {
		if release := <-results; release != nil {
			acquired = append(acquired, release)
		}
	}
	for _, release := range acquired {
		release(0, nil)
	}
	if len(acquired) != limit || len(routing.upstreams) != 0 {
		t.Fatalf("acquired %d of %d available slots and left %d active pools", len(acquired), limit, len(routing.upstreams))
	}
}
