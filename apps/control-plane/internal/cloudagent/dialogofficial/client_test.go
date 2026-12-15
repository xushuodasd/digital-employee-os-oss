package dialogofficial

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const (
	testToken        = "test-internal-token-very-secret"
	defaultDialogID  = "dialog-default"
	configuredDialog = "dialog-configured"
	modelsHTTPPath   = "/" + modelsPath
	invokeHTTPPath   = "/" + invocationsPath
	testOrganization = "org-1"
	testOwner        = "user-1"
	testRun          = "run-1"
	testStep         = 3
	testMessageText  = "hello"
	testReplyText    = "hello back"
)

const catalogJSON = `{"models":[
	{"id":"legacy-chat","displayName":"Legacy Chat","enabled":true,"maxOutputTokens":4096,
	 "capabilities":["chat"],"prices":[]},
	{"id":"dialog-default","displayName":"Dialog Default","enabled":true,"default":true,
	 "maxOutputTokens":512,"contextTokens":32768,"capabilities":["chat"],
	 "prices":[{"capability":"chat","unit":"input_tokens_1k","pointsMicros":1000000}]},
	{"id":"dialog-configured","displayName":"Dialog Configured","enabled":true,
	 "maxOutputTokens":2048,"capabilities":["chat"],"prices":[]},
	{"id":"dialog-disabled","displayName":"Dialog Disabled","enabled":false,
	 "maxOutputTokens":2048,"capabilities":["chat"],"prices":[]},
	{"id":"dialog-image","displayName":"Dialog Image","enabled":true,
	 "maxOutputTokens":2048,"capabilities":["image_understanding"],"prices":[]}
]}`

type capturedRequest struct {
	method string
	path   string
	query  string
	header http.Header
	body   []byte
}

type testGateway struct {
	*httptest.Server
	mu       sync.Mutex
	requests []capturedRequest
}

// newTestGateway starts a fake AI gateway. The handlers receive the already
// captured request; assertions should read the snapshot instead of the body.
func newTestGateway(t *testing.T, models, invoke http.HandlerFunc) *testGateway {
	t.Helper()
	gateway := &testGateway{}
	gateway.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body []byte
		if r.Body != nil {
			body, _ = io.ReadAll(r.Body)
		}
		gateway.mu.Lock()
		gateway.requests = append(gateway.requests, capturedRequest{
			method: r.Method,
			path:   r.URL.Path,
			query:  r.URL.RawQuery,
			header: r.Header.Clone(),
			body:   body,
		})
		gateway.mu.Unlock()
		switch r.URL.Path {
		case modelsHTTPPath:
			if models != nil {
				models(w, r)
				return
			}
			writeJSONResponse(w, http.StatusOK, catalogJSON)
		case invokeHTTPPath:
			if invoke != nil {
				invoke(w, r)
				return
			}
			writeJSONResponse(w, http.StatusOK, chatReply(testReplyText))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(gateway.Server.Close)
	return gateway
}

func (g *testGateway) snapshot() []capturedRequest {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]capturedRequest(nil), g.requests...)
}

func (g *testGateway) count(path string) int {
	total := 0
	for _, request := range g.snapshot() {
		if request.path == path {
			total++
		}
	}
	return total
}

func (g *testGateway) all(path string) []capturedRequest {
	found := make([]capturedRequest, 0)
	for _, request := range g.snapshot() {
		if request.path == path {
			found = append(found, request)
		}
	}
	return found
}

func (g *testGateway) only(t *testing.T, path string) capturedRequest {
	t.Helper()
	found := g.all(path)
	if len(found) != 1 {
		t.Fatalf("%s requests = %d, want 1", path, len(found))
	}
	return found[0]
}

func writeJSONResponse(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, body)
}

func chatReply(content string) string {
	raw, err := json.Marshal(map[string]any{
		"id":      "chatcmpl-test",
		"object":  "chat.completion",
		"created": int64(1710000000),
		"model":   defaultDialogID,
		"choices": []any{map[string]any{
			"index":         0,
			"message":       map[string]any{"role": "assistant", "content": content},
			"finish_reason": "stop",
		}},
		"usage": map[string]any{"prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5},
		// The gateway's official service owns metering and settlement. The
		// client ignores this accounting metadata rather than debiting again.
		"deos": map[string]any{
			"trace_id": "trace-1", "org_id": testOrganization,
			"requested_model": defaultDialogID, "cost_micros": 100,
			"points_micros": 10000, "currency": "CNY", "streamed": false,
		},
	})
	if err != nil {
		return "{}"
	}
	return string(raw)
}

func requireCode(t *testing.T, err error, code string) *Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected %s error, got nil", code)
	}
	var failure *Error
	if !errors.As(err, &failure) {
		t.Fatalf("expected *Error, got %T: %v", err, err)
	}
	if failure.Code != code {
		t.Fatalf("error code = %q, want %q (%v)", failure.Code, code, err)
	}
	return failure
}

func requireIdentityHeaders(t *testing.T, request capturedRequest, orgID, ownerID string) string {
	t.Helper()
	if got := request.header.Get("X-Internal-Token"); got != testToken {
		t.Fatalf("X-Internal-Token = %q, want the configured token", got)
	}
	if got := request.header.Get("X-Tenant-ID"); got != orgID {
		t.Fatalf("X-Tenant-ID = %q, want %q", got, orgID)
	}
	if got := request.header.Get("X-Subject-ID"); got != ownerID {
		t.Fatalf("X-Subject-ID = %q, want %q", got, ownerID)
	}
	trace := request.header.Get("X-Trace-Id")
	if trace == "" {
		t.Fatal("X-Trace-Id is empty")
	}
	if got := request.header.Get("X-Request-Id"); got != trace {
		t.Fatalf("X-Request-Id = %q, want the trace %q", got, trace)
	}
	if request.header.Get("Authorization") != "" {
		t.Fatal("unexpected Authorization header")
	}
	if strings.Contains(request.path, testToken) || strings.Contains(request.query, testToken) {
		t.Fatal("internal token leaked into the request URL")
	}
	return trace
}

type sentInvocation struct {
	Model      string `json:"model"`
	Capability string `json:"capability"`
	Stream     bool   `json:"stream"`
	Input      struct {
		Messages  []Message `json:"messages"`
		MaxTokens int       `json:"max_tokens"`
	} `json:"input"`
}

func decodeSent(t *testing.T, request capturedRequest) sentInvocation {
	t.Helper()
	var sent sentInvocation
	if err := json.Unmarshal(request.body, &sent); err != nil {
		t.Fatalf("decode invocation body: %v (%s)", err, request.body)
	}
	return sent
}

func TestCompleteUsesDefaultModelAndTrustedIdentity(t *testing.T) {
	gateway := newTestGateway(t, nil, nil)
	client, err := New(gateway.URL, testToken, "")
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	content, err := client.Complete(context.Background(), testOrganization, testOwner, testRun, testStep,
		[]Message{{Role: "user", Content: testMessageText}})
	if err != nil {
		t.Fatalf("Complete: %v", err)
	}
	if content != testReplyText {
		t.Fatalf("content = %q, want %q", content, testReplyText)
	}

	requests := gateway.snapshot()
	if len(requests) != 2 {
		t.Fatalf("gateway requests = %d, want exactly catalog and invocation", len(requests))
	}
	discovery, invocation := requests[0], requests[1]
	if discovery.method != http.MethodGet || discovery.path != modelsHTTPPath {
		t.Fatalf("catalog request = %s %s", discovery.method, discovery.path)
	}
	if invocation.method != http.MethodPost || invocation.path != invokeHTTPPath {
		t.Fatalf("invocation request = %s %s", invocation.method, invocation.path)
	}
	trace := requireIdentityHeaders(t, discovery, testOrganization, testOwner)
	if got := requireIdentityHeaders(t, invocation, testOrganization, testOwner); got != trace {
		t.Fatalf("invocation trace = %q, want the turn trace %q", got, trace)
	}
	if discovery.header.Get("Idempotency-Key") != "" {
		t.Fatal("catalog discovery unexpectedly sent an Idempotency-Key")
	}
	key := invocation.header.Get("Idempotency-Key")
	if !identityPattern.MatchString(key) {
		t.Fatalf("Idempotency-Key = %q is not a valid stable key", key)
	}
	if invocation.header.Get("Content-Type") != "application/json" {
		t.Fatalf("Content-Type = %q", invocation.header.Get("Content-Type"))
	}
	if strings.Contains(string(invocation.body), testToken) {
		t.Fatal("internal token leaked into the invocation body")
	}
	if !strings.Contains(string(invocation.body), `"stream":false`) {
		t.Fatalf("invocation body did not pin stream=false: %s", invocation.body)
	}

	sent := decodeSent(t, invocation)
	if sent.Model != defaultDialogID {
		t.Fatalf("model = %q, want %q", sent.Model, defaultDialogID)
	}
	if sent.Capability != "chat" {
		t.Fatalf("capability = %q, want chat", sent.Capability)
	}
	if sent.Stream {
		t.Fatal("stream = true, want false")
	}
	if sent.Input.MaxTokens != 512 {
		t.Fatalf("max_tokens = %d, want the catalog output cap 512", sent.Input.MaxTokens)
	}
	if len(sent.Input.Messages) != 1 || sent.Input.Messages[0].Role != "user" ||
		sent.Input.Messages[0].Content != testMessageText {
		t.Fatalf("messages = %#v", sent.Input.Messages)
	}
}

func TestConfiguredModelSelection(t *testing.T) {
	tests := []struct {
		name       string
		configured string
		wantModel  string
		wantCode   string
	}{
		{name: "enabled configured model", configured: configuredDialog, wantModel: configuredDialog},
		{name: "missing configured model", configured: "unknown-model", wantCode: CodeModelUnavailable},
		{name: "disabled configured model", configured: "dialog-disabled", wantCode: CodeModelUnavailable},
		{name: "configured model without chat", configured: "dialog-image", wantCode: CodeModelUnavailable},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			gateway := newTestGateway(t, nil, nil)
			client, err := New(gateway.URL, testToken, test.configured)
			if err != nil {
				t.Fatalf("New: %v", err)
			}
			content, err := client.Complete(context.Background(), testOrganization, testOwner, testRun, testStep,
				[]Message{{Role: "user", Content: testMessageText}})
			if test.wantCode != "" {
				requireCode(t, err, test.wantCode)
				if content != "" {
					t.Fatalf("content = %q, want empty on failure", content)
				}
				if calls := gateway.count(invokeHTTPPath); calls != 0 {
					t.Fatalf("invocation calls = %d, want none", calls)
				}
				return
			}
			if err != nil {
				t.Fatalf("Complete: %v", err)
			}
			if content != testReplyText {
				t.Fatalf("content = %q, want %q", content, testReplyText)
			}
			sent := decodeSent(t, gateway.only(t, invokeHTTPPath))
			if sent.Model != test.wantModel {
				t.Fatalf("model = %q, want %q", sent.Model, test.wantModel)
			}
			if sent.Input.MaxTokens != 2048 {
				t.Fatalf("max_tokens = %d, want the configured model's catalog cap of 2048", sent.Input.MaxTokens)
			}
		})
	}
}

func TestTokenCapDefaultsWithoutConfiguredLimit(t *testing.T) {
	if got := tokenCap(0); got != 1024 {
		t.Fatalf("max_tokens = %d, want the fallback of 1024", got)
	}
}

func TestChatOutputLimit(t *testing.T) {
	tests := []struct {
		name string
		body string
		want string
		code string
	}{
		{
			name: "blank assistant output",
			body: `{"choices":[{"message":{"role":"assistant","content":"  "},"finish_reason":"length"}]}`,
			code: CodeOutputTokenLimit,
		},
		{
			name: "empty replay output",
			body: `{"result":{"choices":[{"message":{"role":"assistant","content":null},"finish_reason":"length"}]}}`,
			code: CodeOutputTokenLimit,
		},
		{
			name: "partial assistant output",
			body: `{"choices":[{"message":{"role":"assistant","content":"hello"},"finish_reason":"length"}]}`,
			want: "hello",
		},
		{
			name: "empty after stop",
			body: `{"choices":[{"message":{"role":"assistant","content":""},"finish_reason":"stop"}]}`,
			code: CodeInvalidResponse,
		},
		{
			name: "unexpected role",
			body: `{"choices":[{"message":{"role":"user","content":""},"finish_reason":"length"}]}`,
			code: CodeInvalidResponse,
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			writeJSONResponse(recorder, http.StatusOK, test.body)
			resp := recorder.Result()
			defer resp.Body.Close()
			result, err := decodeChatResponse(resp, false)
			if test.code != "" {
				if failure := requireCode(t, err, test.code); failure.Retryable {
					t.Fatal("unexpected retryable response")
				}
				return
			}
			if content, ok := result.content(); err != nil || !ok || content != test.want {
				t.Fatalf("content = %q, usable = %t, err = %v, want %q", content, ok, err, test.want)
			}
		})
	}
}

func TestCompleteActionRejectsIncompleteFinishes(t *testing.T) {
	for _, test := range []struct{ finish, code string }{
		{"length", CodeOutputTokenLimit}, {"content_filter", CodeInvalidResponse},
		{"tool_calls", CodeInvalidResponse}, {"error", CodeInvalidResponse},
	} {
		for _, envelope := range []bool{false, true} {
			body := `{"choices":[{"message":{"role":"assistant","content":"{\"action\":\"list_files\"}"},"finish_reason":"` + test.finish + `"}]}`
			if envelope {
				body = `{"result":` + body + `}`
			}
			recorder := httptest.NewRecorder()
			writeJSONResponse(recorder, http.StatusOK, body)
			resp := recorder.Result()
			_, err := decodeChatResponse(resp, true)
			resp.Body.Close()
			requireCode(t, err, test.code)
		}
	}
}

func TestIdempotencyKeyIsStablePerRunStepAndTenant(t *testing.T) {
	gateway := newTestGateway(t, nil, nil)
	client, err := New(gateway.URL, testToken, "")
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	calls := []struct {
		orgID   string
		ownerID string
		runID   string
		step    int
	}{
		{testOrganization, testOwner, testRun, testStep},
		{testOrganization, testOwner, testRun, testStep},
		{testOrganization, testOwner, testRun, testStep + 1},
		{"org-2", testOwner, testRun, testStep},
	}
	for _, call := range calls {
		if _, err := client.Complete(context.Background(), call.orgID, call.ownerID, call.runID, call.step,
			[]Message{{Role: "user", Content: testMessageText}}); err != nil {
			t.Fatalf("Complete: %v", err)
		}
	}

	invocations := gateway.all(invokeHTTPPath)
	if len(invocations) != len(calls) {
		t.Fatalf("invocation calls = %d, want %d", len(invocations), len(calls))
	}
	keys := make([]string, len(invocations))
	for index, invocation := range invocations {
		keys[index] = invocation.header.Get("Idempotency-Key")
		if !identityPattern.MatchString(keys[index]) {
			t.Fatalf("Idempotency-Key = %q is invalid", keys[index])
		}
	}
	if keys[0] != keys[1] {
		t.Fatalf("repeated run step keys differ: %q vs %q", keys[0], keys[1])
	}
	if keys[2] == keys[0] {
		t.Fatal("a distinct step reused the same Idempotency-Key")
	}
	if keys[3] == keys[0] || keys[3] == keys[2] {
		t.Fatal("a distinct tenant reused the same Idempotency-Key")
	}
}

func TestFailureStatusesAreTypedAndSanitized(t *testing.T) {
	tests := []struct {
		name      string
		status    int
		body      string
		code      string
		retryable bool
	}{
		{
			name:   "insufficient balance",
			status: http.StatusPaymentRequired,
			body:   `{"code":"insufficient_balance","message":"wallet org-1 secret-token ` + testToken + `"}`,
			code:   CodeInsufficientBalance,
		},
		{
			name:   "budget exhausted",
			status: http.StatusPaymentRequired,
			body:   `{"code":"budget_exceeded","message":"private budget detail"}`,
			code:   CodeBudgetExceeded,
		},
		{
			name:      "pending",
			status:    http.StatusAccepted,
			body:      `{"id":"inv-1","model":"dialog-default","capability":"chat","status":"running"}`,
			code:      CodePending,
			retryable: true,
		},
		{
			name:      "gateway timeout",
			status:    http.StatusGatewayTimeout,
			body:      `{"code":"upstream_timeout","message":"private provider body"}`,
			code:      CodeTimeout,
			retryable: true,
		},
		{
			name:      "rate limited",
			status:    http.StatusTooManyRequests,
			body:      `{"code":"upstream_rate_limited","message":"private provider body"}`,
			code:      CodeRateLimited,
			retryable: true,
		},
		{
			name:      "provider failure",
			status:    http.StatusBadGateway,
			body:      `{"code":"upstream_error","message":"private provider body"}`,
			code:      CodeUnavailable,
			retryable: true,
		},
		{
			name:   "rejected input",
			status: http.StatusBadRequest,
			body:   `{"code":"invalid_request","message":"private provider body"}`,
			code:   CodeRejected,
		},
		{
			name:   "invalid credential",
			status: http.StatusUnauthorized,
			body:   `{"code":"unauthorized","message":"` + testToken + `"}`,
			code:   CodeUnauthorized,
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			gateway := newTestGateway(t, nil, func(w http.ResponseWriter, r *http.Request) {
				writeJSONResponse(w, test.status, test.body)
			})
			client, err := New(gateway.URL, testToken, "")
			if err != nil {
				t.Fatalf("New: %v", err)
			}
			content, err := client.Complete(context.Background(), testOrganization, testOwner, testRun, testStep,
				[]Message{{Role: "user", Content: testMessageText}})
			if content != "" {
				t.Fatalf("content = %q, want no synthetic success", content)
			}
			failure := requireCode(t, err, test.code)
			if failure.Retryable != test.retryable {
				t.Fatalf("retryable = %v, want %v", failure.Retryable, test.retryable)
			}
			if failure.HTTPStatus != test.status {
				t.Fatalf("HTTP status = %d, want %d", failure.HTTPStatus, test.status)
			}
			message := err.Error()
			for _, secret := range []string{testToken, "secret-token", "private provider body", "wallet org-1"} {
				if strings.Contains(message, secret) {
					t.Fatalf("error leaked upstream detail %q: %s", secret, message)
				}
			}
		})
	}
}

func TestDeniedRedirectNeverReachesExternalTarget(t *testing.T) {
	t.Run("catalog redirect", func(t *testing.T) {
		var externalHits atomic.Int32
		external := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			externalHits.Add(1)
			writeJSONResponse(w, http.StatusOK, catalogJSON)
		}))
		defer external.Close()

		gateway := newTestGateway(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Location", external.URL+modelsHTTPPath)
			w.WriteHeader(http.StatusTemporaryRedirect)
		}, nil)
		client, err := New(gateway.URL, testToken, "")
		if err != nil {
			t.Fatalf("New: %v", err)
		}
		content, err := client.Complete(context.Background(), testOrganization, testOwner, testRun, testStep,
			[]Message{{Role: "user", Content: testMessageText}})
		if content != "" {
			t.Fatalf("content = %q, want empty", content)
		}
		requireCode(t, err, CodeRedirectDenied)
		if externalHits.Load() != 0 {
			t.Fatal("redirect target was contacted")
		}
		if calls := gateway.count(invokeHTTPPath); calls != 0 {
			t.Fatalf("invocation calls = %d, want none", calls)
		}
	})

	t.Run("invocation redirect", func(t *testing.T) {
		var externalHits atomic.Int32
		external := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			externalHits.Add(1)
			writeJSONResponse(w, http.StatusOK, chatReply(testReplyText))
		}))
		defer external.Close()

		gateway := newTestGateway(t, nil, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Location", external.URL+invokeHTTPPath)
			w.WriteHeader(http.StatusFound)
		})
		client, err := New(gateway.URL, testToken, "")
		if err != nil {
			t.Fatalf("New: %v", err)
		}
		content, err := client.Complete(context.Background(), testOrganization, testOwner, testRun, testStep,
			[]Message{{Role: "user", Content: testMessageText}})
		if content != "" {
			t.Fatalf("content = %q, want empty", content)
		}
		requireCode(t, err, CodeRedirectDenied)
		if externalHits.Load() != 0 {
			t.Fatal("redirect target was contacted")
		}
	})
}

func TestTimeoutsAreExplicit(t *testing.T) {
	t.Run("catalog timeout", func(t *testing.T) {
		gateway := newTestGateway(t, func(w http.ResponseWriter, r *http.Request) {
			select {
			case <-r.Context().Done():
			case <-time.After(2 * time.Second):
			}
		}, nil)
		client, err := New(gateway.URL, testToken, "")
		if err != nil {
			t.Fatalf("New: %v", err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
		defer cancel()
		content, err := client.Complete(ctx, testOrganization, testOwner, testRun, testStep,
			[]Message{{Role: "user", Content: testMessageText}})
		if content != "" {
			t.Fatalf("content = %q, want empty", content)
		}
		failure := requireCode(t, err, CodeTimeout)
		if !failure.Retryable {
			t.Fatal("timeout should be retryable")
		}
	})

	t.Run("invocation timeout", func(t *testing.T) {
		gateway := newTestGateway(t, nil, func(w http.ResponseWriter, r *http.Request) {
			select {
			case <-r.Context().Done():
			case <-time.After(2 * time.Second):
			}
		})
		client, err := New(gateway.URL, testToken, "")
		if err != nil {
			t.Fatalf("New: %v", err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
		defer cancel()
		content, err := client.Complete(ctx, testOrganization, testOwner, testRun, testStep,
			[]Message{{Role: "user", Content: testMessageText}})
		if content != "" {
			t.Fatalf("content = %q, want empty", content)
		}
		failure := requireCode(t, err, CodeTimeout)
		if !failure.Retryable {
			t.Fatal("timeout should be retryable")
		}
	})
}

func TestMalformedInvocationResponsesAreRejected(t *testing.T) {
	oversized := `{"choices":[{"message":{"role":"assistant","content":"` +
		strings.Repeat("a", maxResponseBytes) + `"}}]}`
	tests := []struct {
		name        string
		contentType string
		body        string
	}{
		{name: "no choices", contentType: "application/json", body: `{"choices":[]}`},
		{name: "blank content", contentType: "application/json",
			body: `{"choices":[{"message":{"role":"assistant","content":"   "}}]}`},
		{name: "wrong role", contentType: "application/json",
			body: `{"choices":[{"message":{"role":"user","content":"hi"}}]}`},
		{name: "invalid JSON", contentType: "application/json", body: `not-json`},
		{name: "trailing JSON", contentType: "application/json",
			body: `{"choices":[{"message":{"role":"assistant","content":"hi"}}]} trailing`},
		{name: "event stream", contentType: "text/event-stream",
			body: `{"choices":[{"message":{"role":"assistant","content":"hi"}}]}`},
		{name: "oversized", contentType: "application/json", body: oversized},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			gateway := newTestGateway(t, nil, func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", test.contentType)
				w.WriteHeader(http.StatusOK)
				_, _ = io.WriteString(w, test.body)
			})
			client, err := New(gateway.URL, testToken, "")
			if err != nil {
				t.Fatalf("New: %v", err)
			}
			content, err := client.Complete(context.Background(), testOrganization, testOwner, testRun, testStep,
				[]Message{{Role: "user", Content: testMessageText}})
			if content != "" {
				t.Fatalf("content = %q, want empty", content)
			}
			requireCode(t, err, CodeInvalidResponse)
		})
	}
}

func TestMalformedCatalogIsRejected(t *testing.T) {
	tests := []struct {
		name string
		body string
	}{
		{name: "not JSON", body: `not-json`},
		{name: "missing models", body: `{}`},
		{name: "null models", body: `{"models":null}`},
		{name: "wrong models type", body: `{"models":"chat"}`},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			gateway := newTestGateway(t, func(w http.ResponseWriter, r *http.Request) {
				writeJSONResponse(w, http.StatusOK, test.body)
			}, nil)
			client, err := New(gateway.URL, testToken, "")
			if err != nil {
				t.Fatalf("New: %v", err)
			}
			content, err := client.Complete(context.Background(), testOrganization, testOwner, testRun, testStep,
				[]Message{{Role: "user", Content: testMessageText}})
			if content != "" {
				t.Fatalf("content = %q, want empty", content)
			}
			requireCode(t, err, CodeInvalidResponse)
			if calls := gateway.count(invokeHTTPPath); calls != 0 {
				t.Fatalf("invocation calls = %d, want none", calls)
			}
		})
	}
}

func TestMissingDefaultChatModelFailsClearly(t *testing.T) {
	catalogs := []struct {
		name string
		body string
	}{
		{name: "empty catalog", body: `{"models":[]}`},
		{name: "default without chat", body: `{"models":[
			{"id":"image","enabled":true,"default":true,"maxOutputTokens":128,
			 "capabilities":["image_understanding"]}]}`},
		{name: "disabled chat", body: `{"models":[
			{"id":"chat","enabled":false,"default":true,"maxOutputTokens":128,
			 "capabilities":["chat"]}]}`},
		{name: "non-default chat only", body: `{"models":[
			{"id":"chat","enabled":true,"maxOutputTokens":128,"capabilities":["chat"]}]}`},
	}
	for _, test := range catalogs {
		t.Run(test.name, func(t *testing.T) {
			gateway := newTestGateway(t, func(w http.ResponseWriter, r *http.Request) {
				writeJSONResponse(w, http.StatusOK, test.body)
			}, nil)
			client, err := New(gateway.URL, testToken, "")
			if err != nil {
				t.Fatalf("New: %v", err)
			}
			content, err := client.Complete(context.Background(), testOrganization, testOwner, testRun, testStep,
				[]Message{{Role: "user", Content: testMessageText}})
			if content != "" {
				t.Fatalf("content = %q, want empty", content)
			}
			requireCode(t, err, CodeModelUnavailable)
			if calls := gateway.count(invokeHTTPPath); calls != 0 {
				t.Fatalf("invocation calls = %d, want none", calls)
			}
		})
	}
}

func TestOnlyScheduledSummaryOptionAddsTheRetryMarker(t *testing.T) {
	if retryOnUpstreamUnavailableHeader != "X-Deos-Retry-On-Upstream-Unavailable" ||
		retryOnUpstreamUnavailableValue != "1" {
		t.Fatalf("retry marker = %q %q", retryOnUpstreamUnavailableHeader, retryOnUpstreamUnavailableValue)
	}
	tests := []struct {
		name    string
		options []Option
		want    string
	}{
		{name: "default dialog client"},
		{name: "scheduled summary adapter", options: []Option{WithUpstreamUnavailableRetry()}, want: "1"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			gateway := newTestGateway(t, nil, nil)
			client, err := New(gateway.URL, testToken, "", test.options...)
			if err != nil {
				t.Fatalf("New: %v", err)
			}
			if _, err := client.Complete(context.Background(), testOrganization, testOwner, testRun, testStep,
				[]Message{{Role: "user", Content: testMessageText}}); err != nil {
				t.Fatalf("Complete: %v", err)
			}

			discovery := gateway.only(t, modelsHTTPPath)
			invocation := gateway.only(t, invokeHTTPPath)
			if got := discovery.header.Get(retryOnUpstreamUnavailableHeader); got != "" {
				t.Fatalf("catalog discovery retry marker = %q, want none", got)
			}
			if got := invocation.header.Get(retryOnUpstreamUnavailableHeader); got != test.want {
				t.Fatalf("invocation retry marker = %q, want %q", got, test.want)
			}
			// The retry option must not alter the trusted caller shape.
			requireIdentityHeaders(t, discovery, testOrganization, testOwner)
			requireIdentityHeaders(t, invocation, testOrganization, testOwner)
			if invocation.method != http.MethodPost || invocation.path != invokeHTTPPath ||
				invocation.query != "" {
				t.Fatalf("invocation shape = %s %s?%s", invocation.method, invocation.path, invocation.query)
			}
			key := invocation.header.Get("Idempotency-Key")
			if !identityPattern.MatchString(key) {
				t.Fatalf("Idempotency-Key = %q is invalid", key)
			}
			if invocation.header.Get("Accept") != "application/json" ||
				invocation.header.Get("Content-Type") != "application/json" {
				t.Fatalf("invocation headers = %v", invocation.header)
			}
			sent := decodeSent(t, invocation)
			if sent.Capability != "chat" || sent.Stream || sent.Model != defaultDialogID {
				t.Fatalf("invocation body = %+v", sent)
			}
		})
	}
}

func TestNewRejectsUnsafeConfiguration(t *testing.T) {
	tests := []struct {
		name  string
		url   string
		token string
		model string
	}{
		{name: "missing URL", token: testToken},
		{name: "unsupported scheme", url: "ftp://gateway.local", token: testToken},
		{name: "userinfo", url: "http://user:password@gateway.local", token: testToken},
		{name: "query", url: "http://gateway.local/?token=secret", token: testToken},
		{name: "fragment", url: "http://gateway.local/#fragment", token: testToken},
		{name: "missing host", url: "http://", token: testToken},
		{name: "opaque URL", url: "http:gateway.local", token: testToken},
		{name: "missing token", url: "http://gateway.local:8080"},
		{name: "newline token", url: "http://gateway.local:8080", token: "token\nInjected: yes"},
		{name: "invalid configured model", url: "http://gateway.local:8080", token: testToken,
			model: "model with spaces"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			client, err := New(test.url, test.token, test.model)
			if err == nil || client != nil {
				t.Fatalf("New = (%v, %v), want a configuration error", client, err)
			}
			message := err.Error()
			for _, secret := range []string{"password", "secret", "gateway.local", testToken} {
				if secret != "" && strings.Contains(message, secret) {
					t.Fatalf("configuration error leaked %q: %s", secret, message)
				}
			}
		})
	}

	client, err := New("http://gateway.local:8080", testToken, "")
	if err != nil || client == nil {
		t.Fatalf("New valid configuration = (%v, %v)", client, err)
	}
}

func TestInputValidationDoesNotCallGateway(t *testing.T) {
	gateway := newTestGateway(t, nil, nil)
	client, err := New(gateway.URL, testToken, "")
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	tests := []struct {
		name     string
		orgID    string
		ownerID  string
		runID    string
		step     int
		messages []Message
	}{
		{name: "no messages", orgID: testOrganization, ownerID: testOwner, runID: testRun, step: 0},
		{name: "unsupported role", orgID: testOrganization, ownerID: testOwner, runID: testRun, step: 0,
			messages: []Message{{Role: "tool", Content: "result"}}},
		{name: "blank content", orgID: testOrganization, ownerID: testOwner, runID: testRun, step: 0,
			messages: []Message{{Role: "user", Content: "  "}}},
		{name: "negative step", orgID: testOrganization, ownerID: testOwner, runID: testRun, step: -1,
			messages: []Message{{Role: "user", Content: "hi"}}},
		{name: "missing run", orgID: testOrganization, ownerID: testOwner, runID: "", step: 0,
			messages: []Message{{Role: "user", Content: "hi"}}},
		{name: "unsafe owner", orgID: testOrganization, ownerID: "user with spaces", runID: testRun, step: 0,
			messages: []Message{{Role: "user", Content: "hi"}}},
		{name: "unsafe tenant", orgID: "../org", ownerID: testOwner, runID: testRun, step: 0,
			messages: []Message{{Role: "user", Content: "hi"}}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			content, err := client.Complete(context.Background(), test.orgID, test.ownerID, test.runID,
				test.step, test.messages)
			if content != "" {
				t.Fatalf("content = %q, want empty", content)
			}
			requireCode(t, err, CodeInvalidInput)
		})
	}
	if requests := gateway.snapshot(); len(requests) != 0 {
		t.Fatalf("invalid input reached the gateway %d times", len(requests))
	}
}
