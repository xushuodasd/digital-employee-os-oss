package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/deos/ai-gateway/internal/billing"
	"github.com/deos/ai-gateway/internal/config"
	"github.com/deos/ai-gateway/internal/gateway"
)

type blockingOfficialBilling struct {
	entered chan struct{}
	release chan struct{}
	calls   atomic.Int32
}

func (b *blockingOfficialBilling) Reserve(ctx context.Context, _ billing.ReserveRequest) (billing.Reservation, error) {
	if b.calls.Add(1) == 1 {
		close(b.entered)
		select {
		case <-b.release:
		case <-ctx.Done():
			return billing.Reservation{}, ctx.Err()
		}
	}
	return billing.Reservation{}, billing.ErrInsufficientBalance
}

func (*blockingOfficialBilling) Settle(context.Context, billing.SettleRequest) error {
	panic("the mock billing service declined this request")
}

func (*blockingOfficialBilling) Release(context.Context, billing.ReleaseRequest) error {
	panic("the mock billing service made no reservation")
}

func TestOfficialCapacityRejectionAllowsSameKeyRetry(t *testing.T) {
	store, err := config.OpenOfficialStore(filepath.Join(t.TempDir(), "official.json"), base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	_, err = store.Save(config.OfficialSnapshot{
		Channels: []config.OfficialChannel{{
			ID: "relay", Name: "Relay", Protocol: "openai_compatible",
			Endpoints:   []config.OfficialEndpoint{{ID: "primary", URL: "https://relay.example"}},
			Credentials: []config.OfficialCredential{{ID: "key", EndpointID: "primary", Label: "Mock"}},
		}},
		Models: []config.OfficialModel{{
			ID: "chat", DisplayName: "Chat", MaxOutputTokens: 64, Capabilities: []string{"chat"},
			Prices: []config.OfficialPrice{{Capability: "chat", Unit: "input_tokens_1k", PointsMicros: 1_000_000},
				{Capability: "chat", Unit: "output_tokens_1k", PointsMicros: 0}},
			Routes: []config.OfficialRouteConfig{{
				ID: "route", ChannelID: "relay", EndpointID: "primary", CredentialID: "key", MaxInFlight: 1,
				UpstreamModel: "vendor/chat", Capabilities: []string{"chat"},
			}},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SetCredential("key", "synthetic-test-key", store.Snapshot().Revision); err != nil {
		t.Fatal(err)
	}
	_, route, err := store.Route("route")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.VerifyRoute(route.ID, "chat", route.Version); err != nil {
		t.Fatal(err)
	}
	configured := store.Snapshot()
	configured.Models[0].Enabled = true
	if _, err := store.Save(configured); err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{OfficialModels: store, InternalAPIToken: "synthetic-internal-token", Currency: "CNY", RequestTimeout: 10 * time.Second}
	svc := gateway.NewService(cfg, nil, slog.New(slog.NewTextHandler(io.Discard, nil)))
	bills := &blockingOfficialBilling{entered: make(chan struct{}), release: make(chan struct{})}
	svc.SetBilling(config.BillingEnforce, bills)
	mux := http.NewServeMux()
	mountOfficialModels(mux, cfg, svc)
	post := func(key, content string, stream bool) *httptest.ResponseRecorder {
		payload := fmt.Sprintf(`{"model":"chat","capability":"chat","stream":%t,"input":{"messages":[{"role":"user","content":%q}]}}`, stream, content)
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/internal/v1/official/model-invocations", strings.NewReader(payload))
		req.Header.Set("X-Internal-Token", cfg.InternalAPIToken)
		req.Header.Set("X-Tenant-ID", "org")
		req.Header.Set("X-Subject-ID", "user")
		req.Header.Set("Idempotency-Key", key)
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		return res
	}
	first := make(chan *httptest.ResponseRecorder, 1)
	go func() { first <- post("occupy-route", "original", false) }()
	select {
	case <-bills.entered:
	case res := <-first:
		t.Fatalf("could not occupy the route: %d %s", res.Code, res.Body)
	case <-time.After(5 * time.Second):
		t.Fatal("the first request did not reach billing")
	}
	for _, stream := range []bool{false, true} {
		key := fmt.Sprintf("retry-key-%t", stream)
		busy := post(key, "retry", stream)
		if busy.Code != http.StatusTooManyRequests || busy.Header().Get("Retry-After") != "1" ||
			!strings.Contains(busy.Body.String(), `"code":"upstream_rate_limited"`) || bills.calls.Load() != 1 {
			t.Errorf("stream=%t capacity response: %d %v %s, billing calls=%d", stream, busy.Code, busy.Header(), busy.Body, bills.calls.Load())
		}
	}
	if res := post("retry-key-false", "changed input", false); res.Code != http.StatusConflict {
		t.Errorf("same key with changed input returned %d %s", res.Code, res.Body)
	}
	close(bills.release)
	select {
	case res := <-first:
		if res.Code != http.StatusPaymentRequired {
			t.Fatalf("mock denied first reservation with %d %s", res.Code, res.Body)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the first request did not finish")
	}
	for range 2 {
		if res := post("retry-key-false", "retry", false); res.Code != http.StatusPaymentRequired || bills.calls.Load() != 2 {
			t.Errorf("same request after capacity returns: %d %s, billing calls=%d", res.Code, res.Body, bills.calls.Load())
		}
	}
	if res := post("retry-key-true", "retry", true); res.Code != http.StatusPaymentRequired || bills.calls.Load() != 3 {
		t.Errorf("stream retry after capacity returns: %d %s, billing calls=%d", res.Code, res.Body, bills.calls.Load())
	}
	if res := post("retry-key-true", "retry", true); res.Code != http.StatusConflict || bills.calls.Load() != 3 {
		t.Errorf("stream replay after a terminal response: %d %s, billing calls=%d", res.Code, res.Body, bills.calls.Load())
	}
}

func TestOfficialOperationsRequiresTrustedAccessAndDoesNotReturnKey(t *testing.T) {
	store, err := config.OpenOfficialStore(filepath.Join(t.TempDir(), "official.json"), base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{OfficialModels: store, InternalAPIToken: "internal-test-token"}
	handler := NewRouter(slog.New(slog.NewTextHandler(io.Discard, nil)), cfg)
	request := func(method, path, body, token string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("X-Internal-Token", token)
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		return res
	}
	if res := request("GET", "/internal/v1/model-operations", "", "bad-token"); res.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated operations status = %d", res.Code)
	}
	discovery := "/internal/v1/model-operations/credentials/primary-key/models"
	if res := request("POST", discovery, "", "bad-token"); res.Code != http.StatusUnauthorized {
		t.Fatalf("untrusted discovery: %d", res.Code)
	}
	if res := request("POST", discovery, "{}", cfg.InternalAPIToken); res.Code != http.StatusBadRequest {
		t.Fatalf("unexpected discovery body allowed: %d", res.Code)
	}
	if res := request("POST", discovery, "", cfg.InternalAPIToken); res.Code != http.StatusConflict {
		t.Fatalf("unavailable credential discovery: %d", res.Code)
	}
	snapshot := "{\"revision\":0,\"channels\":[{\"id\":\"provider\",\"name\":\"Provider\",\"protocol\":\"openai\",\"endpoints\":[{\"id\":\"primary\",\"url\":\"https://example.com/v1\"}],\"credentials\":[{\"id\":\"primary-key\",\"label\":\"Primary\",\"endpointId\":\"primary\"}]}],\"models\":[]}"
	res := request("PUT", "/internal/v1/model-operations", snapshot, cfg.InternalAPIToken)
	if res.Code != http.StatusOK {
		t.Fatalf("save configuration: %d %s", res.Code, res.Body.String())
	}
	key := "fake-write-only-test-value"
	res = request("PUT", "/internal/v1/model-operations/credentials/primary-key",
		"{\"revision\":1,\"apiKey\":"+fmt.Sprintf("%q", key)+"}", cfg.InternalAPIToken)
	if res.Code != http.StatusOK || strings.Contains(res.Body.String(), key) {
		t.Fatalf("save key: %d %s", res.Code, res.Body.String())
	}
	res = request("GET", "/internal/v1/model-operations", "", cfg.InternalAPIToken)
	var saved officialOperations
	if res.Code != http.StatusOK || json.Unmarshal(res.Body.Bytes(), &saved) != nil ||
		!saved.Channels[0].Credentials[0].Configured || strings.Contains(res.Body.String(), key) {
		t.Fatalf("configuration leaked key or lost configured status: %d %s", res.Code, res.Body.String())
	}
	res = request("GET", "/internal/v1/official/models", "", cfg.InternalAPIToken)
	if res.Code != http.StatusForbidden {
		t.Fatalf("official models require a trusted principal: %d", res.Code)
	}
}

func TestOfficialMediaRejectsIncompatibleAttachmentOnSubmit(t *testing.T) {
	store, err := config.OpenOfficialStore(filepath.Join(t.TempDir(), "official.json"), base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	route := config.OfficialRouteConfig{ID: "pdf", ChannelID: "qwen", EndpointID: "primary", CredentialID: "qwen-key",
		UpstreamModel: "qwen4-max", Capabilities: []string{"file_parse"}}
	_, err = store.Save(config.OfficialSnapshot{
		Channels: []config.OfficialChannel{{
			ID: "qwen", Name: "Qwen", Protocol: "qwen",
			Endpoints:   []config.OfficialEndpoint{{ID: "primary", URL: "https://example.com"}},
			Credentials: []config.OfficialCredential{{ID: "qwen-key", EndpointID: "primary", Label: "Qwen"}},
		}},
		Models: []config.OfficialModel{{
			ID: "pdf", DisplayName: "PDF", MaxOutputTokens: 256, Capabilities: []string{"file_parse"},
			Prices: []config.OfficialPrice{{Capability: "file_parse", Unit: "page", PointsMicros: 1_000_000}},
			Routes: []config.OfficialRouteConfig{route},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SetCredential("qwen-key", "mock-key", store.Snapshot().Revision); err != nil {
		t.Fatal(err)
	}
	_, target, err := store.Route(route.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.VerifyRoute(route.ID, "file_parse", target.Version); err != nil {
		t.Fatal(err)
	}
	snapshot := store.Snapshot()
	snapshot.Models[0].Enabled = true
	if _, err := store.Save(snapshot); err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{OfficialModels: store, InternalAPIToken: "internal-test-token"}
	handler := NewRouter(slog.New(slog.NewTextHandler(io.Discard, nil)), cfg)
	payload, err := json.Marshal(officialRequest{Model: "pdf", Capability: "file_parse", Input: gateway.OfficialInput{
		Attachments: []gateway.OfficialFile{{
			Name: "notes.docx", MimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", Data: []byte("test"),
		}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/internal/v1/official/model-invocations", strings.NewReader(string(payload)))
	req.Header.Set("X-Internal-Token", cfg.InternalAPIToken)
	req.Header.Set("X-Tenant-ID", "tenant")
	req.Header.Set("X-Subject-ID", "owner")
	req.Header.Set("Idempotency-Key", "incompatible-media")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, req)
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"code":"invalid_request"`) {
		t.Fatalf("media submit status = %d, body = %s", response.Code, response.Body.String())
	}
}

func TestOfficialRetryMarkerIsExactAndNonStreaming(t *testing.T) {
	if retryOnUpstreamUnavailableHeader != "X-Deos-Retry-On-Upstream-Unavailable" {
		t.Fatalf("retry marker header = %q", retryOnUpstreamUnavailableHeader)
	}
	tests := []struct {
		name   string
		marker string
		stream bool
		want   bool
	}{
		{name: "scheduled summary opt-in", marker: "1", want: true},
		{name: "absent marker"},
		{name: "unrecognized value", marker: "true"},
		{name: "descriptive value is not accepted", marker: "scheduled-summary"},
		{name: "stream ignores marker", marker: "1", stream: true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, "/internal/v1/official/model-invocations", nil)
			if test.marker != "" {
				request.Header.Set(retryOnUpstreamUnavailableHeader, test.marker)
			}
			if got := officialRetryOnUpstreamUnavailable(request, test.stream); got != test.want {
				t.Fatalf("marker %q stream=%t = %t, want %t", test.marker, test.stream, got, test.want)
			}
		})
	}
}

func TestOfficialInvocationCapacityEvictsTerminalRecordsOnly(t *testing.T) {
	registry := invocationRegistry{entries: make(map[string]*invocation)}
	owner := gateway.Principal{OrgID: "org-a", UserID: "user-a"}
	req := officialRequest{Model: "model", Capability: "chat"}
	digest := sha256.Sum256([]byte("request"))
	active, created, _ := registry.begin("active", owner, digest, req, true)
	if !created || active == nil {
		t.Fatal("active request not registered")
	}
	for i := range 4095 {
		key := fmt.Sprintf("completed-%d", i)
		registry.entries[key] = &invocation{ID: key, Status: "completed", completed: time.Now()}
	}
	newRequest, created, _ := registry.begin("new", owner, digest, req, true)
	if !created || newRequest == nil || registry.entries["active"] == nil || len(registry.entries) != 4096 {
		t.Fatalf("cache should allow progress without evicting running invocation")
	}
	if registry.lookup("active", gateway.Principal{OrgID: owner.OrgID, UserID: "other-user"}) != nil {
		t.Fatal("invocation is visible to another account")
	}
	_, _, conflict := registry.begin("active", owner, sha256.Sum256([]byte("other input")), req, true)
	if !conflict {
		t.Fatal("different request input must be rejected for existing key")
	}
}
