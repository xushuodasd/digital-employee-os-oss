package gateway

import (
	"context"
	"encoding/base64"
	"encoding/json"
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

type officialHTTPFunc func(*http.Request) (*http.Response, error)

func (f officialHTTPFunc) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

type officialBillingStub struct {
	reservation billing.ReserveRequest
	settlement  billing.SettleRequest
	release     billing.ReleaseRequest
	replayed    bool
}

func (b *officialBillingStub) Reserve(_ context.Context, req billing.ReserveRequest) (billing.Reservation, error) {
	b.reservation = req
	return billing.Reservation{Status: "held", ReservedMicros: req.AmountMicros, Replayed: b.replayed}, nil
}

func (b *officialBillingStub) Settle(_ context.Context, req billing.SettleRequest) error {
	b.settlement = req
	return nil
}

func (b *officialBillingStub) Release(_ context.Context, req billing.ReleaseRequest) error {
	b.release = req
	return nil
}

func TestOfficialChatUsesVerifiedFallbackAndRetailOnly(t *testing.T) {
	file := filepath.Join(t.TempDir(), "official.json")
	masterKey := base64.StdEncoding.EncodeToString(make([]byte, 32))
	store, err := config.OpenOfficialStore(file, masterKey)
	if err != nil {
		t.Fatal(err)
	}
	configuration := config.OfficialSnapshot{
		Channels: []config.OfficialChannel{{
			ID: "provider", Name: "Provider", Protocol: "deepseek",
			Endpoints: []config.OfficialEndpoint{{ID: "primary", URL: "https://first.example"}, {ID: "secondary", URL: "https://second.example"}},
			Credentials: []config.OfficialCredential{{ID: "primary-key", Label: "Primary", EndpointID: "primary"},
				{ID: "secondary-key", Label: "Secondary", EndpointID: "secondary"}},
			UpstreamModels: []config.OfficialUpstreamModel{{
				ID: "secondary-source", EndpointID: "secondary", CredentialID: "secondary-key", UpstreamModel: "deepseek/model",
				Prices: []config.OfficialCost{{Capability: "chat", Unit: "output_tokens_1k", CostMicros: 800, Currency: "CNY"}},
			}},
		}},
		Models: []config.OfficialModel{{
			ID: "test-model", DisplayName: "Test Model", Capabilities: []string{"chat", "web_search"}, MaxOutputTokens: 256,
			Prices: []config.OfficialPrice{{Capability: "chat", Unit: "input_tokens_1k", PointsMicros: 1_000_000},
				{Capability: "chat", Unit: "output_tokens_1k", PointsMicros: 2_000_000},
				{Capability: "web_search", Unit: "call", PointsMicros: 1_000_000}},
			Routes: []config.OfficialRouteConfig{
				{ID: "a-route", ChannelID: "provider", EndpointID: "primary", CredentialID: "primary-key",
					UpstreamModel: "deepseek/model", Capabilities: []string{"chat", "web_search"},
					Prices: []config.OfficialCost{{Capability: "chat", Unit: "output_tokens_1k", CostMicros: 700, Currency: "CNY"}}},
				{ID: "b-route", ChannelID: "provider", EndpointID: "secondary", CredentialID: "secondary-key",
					UpstreamModel: "deepseek/model", UpstreamSourceID: "secondary-source", Capabilities: []string{"chat"}},
			},
		}},
	}
	if _, err := store.Save(configuration); err != nil {
		t.Fatal(err)
	}
	for id, key := range map[string]string{"primary-key": "private-primary", "secondary-key": "private-secondary"} {
		if err := store.SetCredential(id, key, store.Snapshot().Revision); err != nil {
			t.Fatal(err)
		}
	}
	store, err = config.OpenOfficialStore(file, masterKey)
	if err != nil {
		t.Fatal(err)
	}
	svc := NewService(config.Config{Currency: "CNY", RequestTimeout: officialInvocationTimeout, OfficialModels: store}, nil, nil)
	bills := &officialBillingStub{}
	svc.SetBilling(config.BillingEnforce, bills)
	calls := make([]string, 0, 3)
	failedPrimary := false
	rateLimited := false
	nativeSearch := false
	svc.officialHTTP = &http.Client{Transport: officialHTTPFunc(func(request *http.Request) (*http.Response, error) {
		calls = append(calls, request.URL.Hostname())
		if request.URL.Path != "/v1/responses" {
			t.Fatalf("upstream path = %s", request.URL.Path)
		}
		expected := "Bearer private-primary"
		if request.URL.Hostname() == "second.example" {
			expected = "Bearer private-secondary"
		}
		if request.Header.Get("Authorization") != expected {
			t.Fatalf("credential bound to wrong endpoint")
		}
		if rateLimited {
			return &http.Response{StatusCode: http.StatusTooManyRequests, Body: io.NopCloser(strings.NewReader("capacity exhausted"))}, nil
		}
		if failedPrimary && request.URL.Hostname() == "first.example" {
			return &http.Response{StatusCode: 401, Body: io.NopCloser(strings.NewReader("do not expose private-primary"))}, nil
		}
		body, _ := io.ReadAll(request.Body)
		defaultOutput := "{\"id\":\"vendor-trace-id\",\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"Hello\"}]}],\"usage\":{\"input_tokens\":100,\"output_tokens\":20,\"total_tokens\":120}}"
		if nativeSearch && strings.Contains(string(body), "\"type\":\"web_search\"") {
			defaultOutput = strings.Replace(defaultOutput, "\"output\":[", "\"output\":[{\"type\":\"web_search_call\",\"id\":\"search_1\",\"status\":\"completed\"},", 1)
		}
		if strings.Contains(string(body), "\"stream\":true") {
			defaultOutput = "data: {\"type\":\"response.output_text.delta\",\"delta\":\"Hello\"}\n\n" +
				"data: {\"type\":\"response.completed\",\"response\":" + defaultOutput + "}\n\n"
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(defaultOutput))}, nil
	})}
	for _, id := range []string{"a-route", "b-route"} {
		if _, err := svc.TestOfficialRoute(t.Context(), id, "chat"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := svc.TestOfficialRoute(t.Context(), "a-route", "web_search"); err == nil || err.Code != "route_test_search_missing" {
		t.Fatalf("text-only response must not verify native search, got %v", err)
	}
	nativeSearch = true
	if _, err := svc.TestOfficialRoute(t.Context(), "a-route", "web_search"); err != nil {
		t.Fatal(err)
	}
	calls = nil
	configuration = store.Snapshot()
	configuration.Models[0].Enabled, configuration.Models[0].Default = true, true
	if _, err := store.Save(configuration); err != nil {
		t.Fatal(err)
	}
	cards := svc.OfficialModels()
	if len(cards) != 1 || !cards[0].Default || !cards[0].Enabled {
		t.Fatalf("managed catalog = %#v", cards)
	}
	cardJSON, err := json.Marshal(cards[0])
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(cardJSON), `"contextTokens"`) {
		t.Fatalf("unset context limit must be omitted: %s", cardJSON)
	}
	configuration = store.Snapshot()
	configuration.Models[0].ContextTokens = 131_072
	configuration.Channels[0].UpstreamModels[0].Prices[0].CostMicros = 1000
	if _, err := store.Save(configuration); err != nil {
		t.Fatal(err)
	}
	cards = svc.OfficialModels()
	if len(cards) != 1 || cards[0].MaxOutputTokens != 256 || !cards[0].Default || !cards[0].Enabled ||
		len(cards[0].Prices) != 3 ||
		cards[0].Prices[0].PointsMicros != 1_000_000 {
		t.Fatalf("managed catalog with context limit = %#v", cards)
	}
	cardJSON, err = json.Marshal(cards[0])
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(cardJSON), `"contextTokens":131072`) {
		t.Fatalf("configured context limit is missing from catalog: %s", cardJSON)
	}
	nativeSearch = false
	search := ChatRequest{Model: "test-model", Messages: []Message{{Role: "user", Content: "Search the web"}}, officialCapability: "web_search"}
	_, _, searchErr := svc.Chat(t.Context(), Principal{OrgID: "tenant", UserID: "owner"}, search, "request-search")
	if searchErr != nil || bills.settlement.ActualMicros != 0 || bills.settlement.UsageUnits["call"] != 0 {
		t.Fatalf("text-only completion must not incur native search charge, settlement=%+v err=%v", bills.settlement, searchErr)
	}
	calls = nil
	failedPrimary = true
	request := ChatRequest{Model: "test-model", Messages: []Message{{Role: "user", Content: "Hello"}}, MaxTokens: 128}
	result, meta, failure := svc.Chat(t.Context(), Principal{OrgID: "tenant", UserID: "owner"}, request, "request-1")
	if failure != nil {
		t.Fatal(failure)
	}
	if strings.Join(calls, ",") != "first.example,second.example" || result.Choices[0].Message.Content != "Hello" {
		t.Fatalf("dynamic routes %v result %v", calls, result.Choices)
	}
	if meta.RouteID != "b-route" || bills.reservation.AmountMicros <= 0 || bills.settlement.ActualMicros != 1400 ||
		bills.settlement.UpstreamOriginalCostMicros != 20 || bills.settlement.UpstreamCurrency != "CNY" {
		t.Fatalf("incorrect settlement: %#v", bills.settlement)
	}
	assertRetailOnly(t, result)
	calls = nil
	meta, failure = svc.ChatStream(t.Context(), Principal{OrgID: "tenant", UserID: "owner"}, request, "request-2", func(ChatChunk) error {
		return nil
	})
	if failure != nil || strings.Join(calls, ",") != "second.example" {
		t.Fatalf("circuit should isolate failed key, calls = %v, err = %v", calls, failure)
	}
	if after := svc.OfficialModels(); !reflect.DeepEqual(after, cards) {
		t.Errorf("an open circuit changed published capabilities and prices: before=%v after=%v", cards, after)
	}
	assertRetailOnly(t, meta.CustomerMeta())
	calls = nil
	bills.replayed = true
	_, _, replayErr := svc.Chat(t.Context(), Principal{OrgID: "tenant", UserID: "owner"}, request, "request-replayed")
	if replayErr == nil || replayErr.Status != http.StatusConflict || len(calls) != 0 {
		t.Fatalf("a durable replay must not redispatch to upstream, calls=%v error=%v", calls, replayErr)
	}
	bills.replayed = false
	rateLimited = true
	afterCooldown := svc.official.now().Add(2 * time.Minute)
	svc.official.now = func() time.Time { return afterCooldown }
	previousSettlement := bills.settlement.RequestID
	principal := Principal{OrgID: "tenant", UserID: "owner"}
	_, meta, allLimited := svc.Chat(t.Context(), principal, request, "all-provider-limited")
	if allLimited == nil || allLimited.Status != http.StatusTooManyRequests || allLimited.Code != "upstream_rate_limited" ||
		allLimited.RetryBeforeDispatch != 0 || meta.Attempts != 2 || strings.Join(calls, ",") != "second.example,first.example" ||
		bills.release.RequestID != "all-provider-limited" || bills.settlement.RequestID != previousSettlement {
		t.Errorf("provider rate limit: error=%+v attempts=%d calls=%v release=%q last settlement=%q",
			allLimited, meta.Attempts, calls, bills.release.RequestID, bills.settlement.RequestID)
	}
	_, meta, circuitsOpen := svc.Chat(t.Context(), principal, request, "all-circuits-open")
	if circuitsOpen == nil || circuitsOpen.Status != http.StatusTooManyRequests || circuitsOpen.RetryBeforeDispatch != 1 ||
		meta.Attempts != 0 || len(calls) != 2 || bills.reservation.RequestID != "all-provider-limited" {
		t.Errorf("open circuits: error=%+v attempts=%d calls=%v last reservation=%q", circuitsOpen, meta.Attempts, calls, bills.reservation.RequestID)
	}
	if after := svc.OfficialModels(); !reflect.DeepEqual(after, cards) {
		t.Errorf("all open circuits changed published catalog: before=%v after=%v", cards, after)
	}
	raw, err := os.ReadFile(file)
	if err != nil || strings.Contains(string(raw), "private-primary") || strings.Contains(string(raw), "private-secondary") {
		t.Fatalf("raw stored credentials are exposed")
	}
	static := &fakeUpstream{id: "static"}
	staticConfig := config.Config{RequestTimeout: time.Minute, OfficialModels: store,
		Retry:  config.Retry{MaxAttemptsPerUpstream: 1},
		Models: []config.Model{{ID: request.Model, Candidates: []config.Candidate{{Upstream: "static", Model: "different-model"}}}}}
	withStatic := NewService(staticConfig, map[string]Upstream{"static": static}, testLogger())
	official, invalid := withStatic.OfficialChatRequest(request.Model, "chat", OfficialInput{ChatRequest: request})
	if invalid != nil {
		t.Fatal(invalid)
	}
	configuration = store.Snapshot()
	configuration.Models = nil
	if _, err := store.Save(configuration); err != nil {
		t.Fatal(err)
	}
	if _, _, failed := withStatic.Chat(t.Context(), Principal{OrgID: "tenant", UserID: "owner"}, official, "removed-model"); failed == nil ||
		failed.Code != "model_not_found" || static.calls != 0 {
		t.Errorf("removed official model dispatched to static model: error=%v calls=%d", failed, static.calls)
	}
}

func assertRetailOnly(t *testing.T, value any) {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	for _, forbidden := range []string{"vendor-trace-id", "private-primary", "b-route", "provider", "upstream_cost_micros", "margin_micros"} {
		if strings.Contains(string(raw), forbidden) {
			t.Fatalf("client response leaked %q: %s", forbidden, raw)
		}
	}
	if !strings.Contains(string(raw), "\"points_micros\":140000") {
		t.Fatalf("response should retain retail points: %s", raw)
	}
}

func TestLegacyModelCatalogHidesOfficialChatWithIncompletePricing(t *testing.T) {
	const modelID = "legacy-official-chat"
	file := filepath.Join(t.TempDir(), "official.json")
	masterKey := base64.StdEncoding.EncodeToString(make([]byte, 32))
	// Model lists can encounter incomplete published rates saved by older gateways.
	configuration := config.OfficialSnapshot{Models: []config.OfficialModel{{
		ID: modelID, DisplayName: "Legacy official", Enabled: true, Default: true,
		Capabilities: []string{"chat"},
		Prices:       []config.OfficialPrice{{Capability: "chat", Unit: "input_tokens_1k", PointsMicros: 1_000_000}},
	}}}
	raw, err := json.Marshal(map[string]config.OfficialSnapshot{"snapshot": configuration})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, raw, 0600); err != nil {
		t.Fatal(err)
	}
	store, err := config.OpenOfficialStore(file, masterKey)
	if err != nil {
		t.Fatal(err)
	}
	svc := NewService(config.Config{
		Currency:       "CNY",
		OfficialModels: store,
		Models: []config.Model{
			{ID: modelID, Candidates: []config.Candidate{{Upstream: "static", Model: "different"}}},
			{ID: "unrelated", Candidates: []config.Candidate{{Upstream: "static", Model: "unrelated"}}},
		},
	}, map[string]Upstream{"static": &fakeUpstream{id: "static"}}, testLogger())
	models := svc.Models()
	if len(models) != 1 || models[0].ID != "unrelated" {
		t.Fatalf("legacy official chat should be hidden and still shadow its static mapping: %+v", models)
	}
}

func TestOfficialQwenUsesNativeMultimodalMessageFormat(t *testing.T) {
	req := &ChatRequest{Messages: []Message{{Role: "system", Content: "System"}, {Role: "user", Content: "Hello"}}}
	upstream := nativeUpstream{target: config.OfficialTarget{Protocol: "qwen"}}
	route, payload, err := upstream.chatPayload("qwen4-max", req, true)
	if err != nil || route != "/api/v1/services/aigc/multimodal-generation/generation" {
		t.Fatalf("native Qwen multimodal path %s error %v", route, err)
	}
	raw, err := json.Marshal(payload)
	if err != nil || !strings.Contains(string(raw), "\"content\":[{\"text\":\"System\"}]") ||
		!strings.Contains(string(raw), "\"content\":[{\"text\":\"Hello\"}]") {
		t.Fatalf("native Qwen messages must contain text parts: %s", raw)
	}
	route, payload, err = upstream.chatPayload("qwen-plus", req, false)
	if err != nil || route != "/api/v1/services/aigc/text-generation/generation" {
		t.Fatalf("native Qwen text path %s error %v", route, err)
	}
	raw, err = json.Marshal(payload)
	if err != nil || !strings.Contains(string(raw), "\"content\":\"Hello\"") {
		t.Fatalf("native Qwen text must retain string message content: %s", raw)
	}
}
