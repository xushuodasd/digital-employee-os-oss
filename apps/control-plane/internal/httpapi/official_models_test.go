package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

func TestOfficialModelProxyBindsTenantAccountAndIdempotency(t *testing.T) {
	const sourceReply = `{"sources":[{"url":"https://example.com/report","title":"Report"}]}`
	const catalogReply = `{"models":[
		{"id":"official","displayName":"Official","enabled":true,"default":true,"maxOutputTokens":256,
		 "contextTokens":131072,"capabilities":["chat"],
		 "prices":[{"capability":"chat","unit":"input_tokens_1k","pointsMicros":1000000}]},
		{"id":"legacy","displayName":"Legacy","enabled":true,"maxOutputTokens":256,"capabilities":["chat"],"prices":[]}
	]}`
	var calls atomic.Int32
	router, manager, _ := newDesktopTestRouterWithGateway(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("X-Internal-Token") != internalToken || r.Header.Get("X-Tenant-ID") != demoOrgID ||
			r.Header.Get("Authorization") != "" || r.Header.Get("X-Trace-Id") == "" {
			t.Error("unexpected gateway authorization")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		switch r.URL.Path {
		case "/internal/v1/official/models":
			if r.Method != http.MethodGet || r.Header.Get("X-Subject-ID") != desktopUserID {
				t.Error("unexpected model catalog caller")
			}
			_, _ = io.WriteString(w, catalogReply)
		case "/internal/v1/official/model-invocations":
			raw, err := io.ReadAll(r.Body)
			if err != nil || r.Method != http.MethodPost || r.Header.Get("X-Subject-ID") != desktopUserID ||
				!strings.Contains(string(raw), `"capability":"web_search"`) {
				t.Error("invocation did not preserve the authorized request")
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if strings.Contains(string(raw), `"stream":true`) {
				if r.Header.Get("Idempotency-Key") != "desktop-turn-key" {
					t.Error("unexpected stream idempotency key")
				}
				w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
				_, _ = io.WriteString(w, "data: chunk\n\ndata: "+sourceReply+"\n\nevent: deos\ndata: {}\n\ndata: [DONE]\n\n")
			} else {
				if r.Header.Get("Idempotency-Key") != "desktop-json-key" {
					t.Error("unexpected JSON idempotency key")
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, sourceReply)
			}
		case "/internal/v1/official/model-invocations/task-1":
			if r.Header.Get("X-Subject-ID") == desktopUserID {
				_, _ = io.WriteString(w, `{"id":"task-1","status":"completed"}`)
			} else {
				w.WriteHeader(http.StatusNotFound)
				_, _ = io.WriteString(w, `{"code":"model_invocation_not_found","message":"private provider body"}`)
			}
		default:
			t.Errorf("unexpected gateway request %s", r.URL.Path)
			http.NotFound(w, r)
		}
	})
	token := issueDesktopToken(t, manager, desktopUserID, "owner")
	otherToken := issueDesktopToken(t, manager, "00000000-0000-0000-0000-000000000003", "owner")
	unknownToken := issueDesktopToken(t, manager, uuid.NewString(), "owner")
	base := "/v1/orgs/" + demoOrgID + "/qiyao"
	if result := doJSON(t, router, http.MethodGet, "/v1/orgs/"+uuid.NewString()+"/qiyao/models", token, "", nil); result.Code != http.StatusForbidden {
		t.Fatalf("tenant mismatch: %d %s", result.Code, result.Body)
	}
	if result := doJSON(t, router, http.MethodGet, base+"/models", unknownToken, "", nil); result.Code != http.StatusUnauthorized {
		t.Fatalf("unknown tenant member: %d %s", result.Code, result.Body)
	}
	if result := doJSON(t, router, http.MethodPost, base+"/model-invocations", token, "", map[string]any{}); result.Code != http.StatusBadRequest {
		t.Fatalf("missing replay key: %d %s", result.Code, result.Body)
	}
	if calls.Load() != 0 {
		t.Fatal("denied request reached the gateway")
	}
	if result := doJSON(t, router, http.MethodGet, base+"/models", token, "", nil); result.Code != http.StatusOK ||
		result.Body.String() != catalogReply {
		t.Fatalf("official catalog: %d %s", result.Code, result.Body)
	}

	req := httptest.NewRequest(http.MethodPost, base+"/model-invocations",
		strings.NewReader(`{"model":"official","capability":"web_search","input":{"messages":[]},"stream":true}`))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Internal-Token", "caller-provided-value")
	req.Header.Set("X-Tenant-ID", uuid.NewString())
	req.Header.Set("X-Subject-ID", uuid.NewString())
	req.Header.Set("Idempotency-Key", "desktop-turn-key")
	res := httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != http.StatusOK || !res.Flushed || res.Header().Get("Content-Type") != "text/event-stream" ||
		!strings.Contains(res.Body.String(), "data: "+sourceReply+"\n\n") || !strings.Contains(res.Body.String(), "data: [DONE]") {
		t.Fatalf("official stream: %d %s", res.Code, res.Body)
	}
	reply := doJSON(t, router, http.MethodPost, base+"/model-invocations", token, "desktop-json-key",
		map[string]any{"model": "official", "capability": "web_search", "input": map[string]any{"messages": []any{}}})
	if reply.Code != http.StatusOK || reply.Body.String() != sourceReply {
		t.Fatalf("official JSON citations: %d %s", reply.Code, reply.Body)
	}
	if result := doJSON(t, router, http.MethodGet, base+"/model-invocations/task-1", token, "", nil); result.Code != http.StatusOK {
		t.Fatalf("owner result: %d %s", result.Code, result.Body)
	}
	if result := doJSON(t, router, http.MethodGet, base+"/model-invocations/task-1", otherToken, "", nil); result.Code != http.StatusNotFound ||
		strings.Contains(result.Body.String(), "private provider body") ||
		!strings.Contains(result.Body.String(), "MODEL_INVOCATION_NOT_FOUND") {
		t.Fatalf("same-tenant user isolation or sanitized error: %d %s", result.Code, result.Body)
	}
}

func TestOfficialInvocationPreservesOnlyValidPendingRetryAfter(t *testing.T) {
	router, manager, _ := newDesktopTestRouterWithGateway(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/internal/v1/official/model-invocations", "/internal/v1/official/model-invocations/pending":
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(http.StatusAccepted)
		case "/internal/v1/official/model-invocations/invalid":
			w.Header().Set("Retry-After", "86400")
			w.WriteHeader(http.StatusAccepted)
		case "/internal/v1/official/model-invocations/completed":
			w.Header().Set("Retry-After", "1")
		default:
			t.Errorf("unexpected gateway request %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
		_, _ = io.WriteString(w, `{"id":"task-1"}`)
	})
	token := issueDesktopToken(t, manager, desktopUserID, "owner")
	path := "/v1/orgs/" + demoOrgID + "/qiyao/model-invocations"
	post := doJSON(t, router, http.MethodPost, path, token, "one-key",
		map[string]any{"model": "official", "capability": "image_generation", "input": map[string]string{"text": "example"}})
	if post.Code != http.StatusAccepted || post.Header().Get("Retry-After") != "1" {
		t.Fatalf("submission: status %d, retry-after %q", post.Code, post.Header().Get("Retry-After"))
	}
	for _, tc := range []struct {
		id, retryAfter string
		status         int
	}{
		{"pending", "1", http.StatusAccepted},
		{"invalid", "", http.StatusAccepted},
		{"completed", "", http.StatusOK},
	} {
		t.Run(tc.id, func(t *testing.T) {
			result := doJSON(t, router, http.MethodGet, path+"/"+tc.id, token, "", nil)
			if result.Code != tc.status || result.Header().Get("Retry-After") != tc.retryAfter {
				t.Fatalf("status %d, retry-after %q", result.Code, result.Header().Get("Retry-After"))
			}
		})
	}
}

func TestOfficialModelReadsRemainAvailableWithSaturatedInvocationPool(t *testing.T) {
	const invocationConnections = 16
	const catalogReply = `{"models":[]}`
	const statusReply = `{"id":"task-1","status":"completed"}`
	const firstFrame = "data: chunk\n\n"
	const finalFrame = "data: [DONE]\n\n"
	started := make(chan struct{}, invocationConnections)
	release := make(chan struct{})
	router, manager, _ := newDesktopTestRouterWithGateway(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/internal/v1/official/model-invocations":
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, firstFrame)
			if err := http.NewResponseController(w).Flush(); err != nil {
				t.Errorf("flush invocation stream: %v", err)
				return
			}
			started <- struct{}{}
			<-release
			_, _ = io.WriteString(w, finalFrame)
		case "/internal/v1/official/models":
			_, _ = io.WriteString(w, catalogReply)
		case "/internal/v1/official/model-invocations/task-1":
			_, _ = io.WriteString(w, statusReply)
		default:
			http.NotFound(w, r)
		}
	})
	token := issueDesktopToken(t, manager, desktopUserID, "owner")
	base := "/v1/orgs/" + demoOrgID + "/qiyao"
	var streams sync.WaitGroup
	defer func() {
		close(release)
		streams.Wait()
	}()
	for range invocationConnections {
		streams.Go(func() {
			req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, base+"/model-invocations",
				strings.NewReader(`{"model":"official","capability":"chat","input":{"messages":[]},"stream":true}`))
			req.Header.Set("Authorization", "Bearer "+token)
			req.Header.Set("Idempotency-Key", uuid.NewString())
			response := httptest.NewRecorder()
			router.ServeHTTP(response, req)
			if response.Code != http.StatusOK || !response.Flushed || response.Body.String() != firstFrame+finalFrame {
				t.Errorf("invocation stream: %d %s", response.Code, response.Body)
			}
		})
	}

	startup := time.NewTimer(5 * time.Second)
	defer startup.Stop()
	for range invocationConnections {
		select {
		case <-started:
		case <-startup.C:
			t.Fatal("invocation streams did not fill the connection pool")
		}
	}

	for _, read := range []struct {
		name, path, want string
	}{
		{"catalog", "/models", catalogReply},
		{"status", "/model-invocations/task-1", statusReply},
	} {
		t.Run(read.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
			defer cancel()
			req := httptest.NewRequestWithContext(ctx, http.MethodGet, base+read.path, nil)
			req.Header.Set("Authorization", "Bearer "+token)
			response := httptest.NewRecorder()
			router.ServeHTTP(response, req)
			if response.Code != http.StatusOK || response.Body.String() != read.want {
				t.Fatalf("read while invocation streams are open: %d %s", response.Code, response.Body)
			}
		})
	}
}

func TestOfficialInvocationGatewayFailures(t *testing.T) {
	for _, scenario := range []struct {
		name, code, message       string
		gatewayStatus, wantStatus int
	}{
		{"invalid JSON", "INVALID_GATEWAY_RESPONSE", "invalid model gateway response", http.StatusOK, http.StatusBadGateway},
		{"gateway rejected internal authorization", "OFFICIAL_MODELS_UNAVAILABLE", "model gateway is unavailable", http.StatusUnauthorized, http.StatusBadGateway},
		{"gateway unavailable", "OFFICIAL_MODELS_UNAVAILABLE", "the model gateway could not complete the request", http.StatusBadGateway, http.StatusBadGateway},
		{"gateway timeout", "AI_GATEWAY_TIMEOUT", "the model gateway could not complete the request", http.StatusGatewayTimeout, http.StatusGatewayTimeout},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			const privateBody = "private gateway detail"
			router, manager, _ := newDesktopTestRouterWithGateway(t, func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(scenario.gatewayStatus)
				_, _ = io.WriteString(w, privateBody)
			})
			token := issueDesktopToken(t, manager, desktopUserID, "owner")
			path := "/v1/orgs/" + demoOrgID + "/qiyao/model-invocations"
			payload := map[string]any{"model": "official", "capability": "image_generation", "input": map[string]string{"text": "example"}}
			for _, request := range []struct {
				method, path, idempotencyKey string
				body                         any
			}{
				{http.MethodPost, path, "gateway-error", payload},
				{http.MethodGet, path + "/invocation-1", "", nil},
			} {
				t.Run(request.method, func(t *testing.T) {
					response := doJSON(t, router, request.method, request.path, token, request.idempotencyKey, request.body)
					var body errorBody
					if response.Code != scenario.wantStatus || json.Unmarshal(response.Body.Bytes(), &body) != nil ||
						body.Code != scenario.code || body.Message != scenario.message || body.TraceID == "" || !strings.HasPrefix(response.Header().Get("Content-Type"), "application/json") ||
						strings.Contains(response.Body.String(), privateBody) {
						t.Fatalf("unexpected gateway response: %d %s", response.Code, response.Body)
					}
				})
			}
		})
	}
}

func TestOfficialInvocationExpiredDeadline(t *testing.T) {
	router, manager, _ := newDesktopTestRouterWithGateway(t, func(w http.ResponseWriter, _ *http.Request) {
		t.Error("an expired deadline must not reach the gateway")
		w.WriteHeader(http.StatusBadRequest)
	})
	token := issueDesktopToken(t, manager, desktopUserID, "owner")
	ctx, cancel := context.WithDeadline(t.Context(), time.Now().Add(-time.Second))
	defer cancel()
	path := "/v1/orgs/" + demoOrgID + "/qiyao/model-invocations"
	for _, request := range []struct{ method, path, body string }{
		{http.MethodPost, path, `{"model":"official","capability":"image_generation","input":{"text":"example"}}`},
		{http.MethodGet, path + "/invocation-1", ""},
	} {
		t.Run(request.method, func(t *testing.T) {
			req := httptest.NewRequestWithContext(ctx, request.method, request.path, strings.NewReader(request.body))
			req.Header.Set("Authorization", "Bearer "+token)
			req.Header.Set("Idempotency-Key", "gateway-deadline")
			response := httptest.NewRecorder()
			router.ServeHTTP(response, req)
			var body errorBody
			if response.Code != http.StatusGatewayTimeout || json.Unmarshal(response.Body.Bytes(), &body) != nil ||
				body.Code != "AI_GATEWAY_TIMEOUT" || body.Message != "the model gateway timed out" || body.TraceID == "" {
				t.Fatalf("unexpected gateway response: %d %s", response.Code, response.Body)
			}
		})
	}
}

func TestQiyaoContainerTaskUsesConfiguredDefaultAndReplaysOriginalModel(t *testing.T) {
	var catalogVersion atomic.Int32
	router, manager, _ := newDesktopTestRouterWithGateway(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/internal/v1/official/models":
			model := "official-chat"
			if catalogVersion.Load() > 0 {
				model = "official-new"
			}
			_, _ = io.WriteString(w, `{"models":[{"id":"media-only","enabled":true,"default":true,"capabilities":["image_generation"]},{"id":"`+model+`","enabled":true,"default":true,"capabilities":["chat"]}]}`)
		case "/v1/chat/completions":
			_, _ = io.WriteString(w, `{"model":"official-chat","choices":[{"message":{"role":"assistant","content":"ready"},"finish_reason":"stop"}],"usage":{"prompt_tokens":4,"completion_tokens":2}}`)
		default:
			http.NotFound(w, r)
		}
	})
	token := issueDesktopToken(t, manager, desktopUserID, "owner")
	base := "/v1/orgs/" + demoOrgID + "/qiyao/tasks"
	key := uuid.NewString()
	request := map[string]any{"input": "test"}
	result := doJSON(t, router, http.MethodPost, base, token, key, request)
	var task domain.DesktopTask
	if result.Code != http.StatusAccepted || json.Unmarshal(result.Body.Bytes(), &task) != nil || task.Model != "official-chat" {
		t.Fatalf("configured chat default: %d %s", result.Code, result.Body)
	}
	catalogVersion.Store(1)
	replayed := doJSON(t, router, http.MethodPost, base, token, key, request)
	var restored domain.DesktopTask
	if replayed.Code != http.StatusOK || replayed.Header().Get("Idempotent-Replay") != "true" ||
		json.Unmarshal(replayed.Body.Bytes(), &restored) != nil || restored.ID != task.ID || restored.Model != task.Model {
		t.Fatalf("replay after default change: %d %s", replayed.Code, replayed.Body)
	}
	if changed := doJSON(t, router, http.MethodPost, base, token, key, map[string]any{
		"input": "test", "model": "official-chat",
	}); changed.Code != http.StatusConflict {
		t.Fatalf("changed request with same key: %d %s", changed.Code, changed.Body)
	}
}

func TestOfficialSettlementProjectionKeepsPriceAndHidesWholesale(t *testing.T) {
	router, manager := newTestRouter()
	token := issueDesktopToken(t, manager, desktopUserID, "owner")
	base := "/v1/orgs/" + demoOrgID + "/billing"
	requestID := uuid.NewString()
	reserved := doInternal(t, router, "/internal/v1/billing/reserve", map[string]any{
		"orgId": demoOrgID, "requestId": requestID, "model": "official",
		"amountMicros": 20003,
	}, internalToken)
	if reserved.Code != http.StatusOK {
		t.Fatalf("reserve: %d %s", reserved.Code, reserved.Body)
	}
	settled := doInternal(t, router, "/internal/v1/billing/settle", map[string]any{
		"orgId": demoOrgID, "requestId": requestID, "actualMicros": 10001,
		"capability": "transcription", "usageUnits": map[string]any{"minute": 1.25},
		"pricingRevision": 42, "customerPrices": []map[string]any{{"unit": "minute", "pointsMicros": 800100}},
		"routeId": "provider-credential-route", "upstream": "private-channel", "upstreamCurrency": "USD",
		"upstreamOriginalCostMicros": 149, "upstreamCostMicros": 999, "upstreamCostKnown": true,
	}, internalToken)
	if settled.Code != http.StatusOK {
		t.Fatalf("settle: %d %s", settled.Code, settled.Body)
	}
	ledger := doJSON(t, router, http.MethodGet, base+"/ledger", token, "", nil)
	for _, field := range []string{`"amountPoints":-1.0001`, `"pricingRevision":42`, `"usageUnits":{"minute":1.25}`, `"pointsMicros":800100`} {
		if ledger.Code != http.StatusOK || !strings.Contains(ledger.Body.String(), field) {
			t.Fatalf("ledger missing %q: %d %s", field, ledger.Code, ledger.Body)
		}
	}
	for _, private := range []string{"private-channel", "provider-credential-route", "upstreamOriginalCostMicros", "upstreamCostMicros"} {
		if strings.Contains(ledger.Body.String(), private) {
			t.Fatalf("wholesale field leaked through ledger: %q", private)
		}
	}
	summary := doJSON(t, router, http.MethodGet, base+"/summary", token, "", nil)
	if summary.Code != http.StatusOK || !strings.Contains(summary.Body.String(), `"spendPoints":1.0001`) ||
		strings.Contains(summary.Body.String(), "upstreamCostMicros") {
		t.Fatalf("billing summary projection: %d %s", summary.Code, summary.Body)
	}
	reconciliation := doJSON(t, router, http.MethodGet, base+"/reconciliation", token, "", nil)
	if reconciliation.Code != http.StatusOK || !strings.Contains(reconciliation.Body.String(), `"items":[]`) {
		t.Fatalf("official cost leaked through reconciliation: %d %s", reconciliation.Code, reconciliation.Body)
	}
}
