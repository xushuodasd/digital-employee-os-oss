package dialog

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/nodeagent"
)

// ChatMessage must stay an exact alias of the official gateway's message type;
// the runner and the official client share one representation.
func TestChatMessageAliasesOfficialMessage(t *testing.T) {
	message := ChatMessage{Role: "user", Content: "hello"}
	var official dialogofficial.Message = message
	if official.Role != "user" || official.Content != "hello" {
		t.Fatalf("message = %#v", official)
	}
}

// *dialogofficial.Client is the trusted internal production ChatModel;
// *dialogofficial.PublicClient implements the same contract for the public
// route. The interface carries the trusted run/step identity all the way to
// the gateway Idempotency-Key.
func TestOfficialClientStepIdentity(t *testing.T) {
	type capture struct {
		orgID   string
		ownerID string
		key     string
	}
	var (
		mu      sync.Mutex
		invokes []capture
	)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/internal/v1/official/models":
			_, _ = io.WriteString(w, `{"models":[{"id":"dialog-default","enabled":true,"default":true,`+
				`"maxOutputTokens":128,"capabilities":["chat"]}]}`)
		case "/internal/v1/official/model-invocations":
			mu.Lock()
			invokes = append(invokes, capture{
				orgID:   r.Header.Get("X-Tenant-ID"),
				ownerID: r.Header.Get("X-Subject-ID"),
				key:     r.Header.Get("Idempotency-Key"),
			})
			mu.Unlock()
			_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"ok"}}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	client, err := dialogofficial.New(server.URL, "test-internal-token", "")
	if err != nil {
		t.Fatalf("dialogofficial.New: %v", err)
	}
	complete := client.ForRun("org-1", "user-1", "run-1")
	for _, step := range []int{1, 1, 2} {
		if _, err := complete(context.Background(), step,
			[]ChatMessage{{Role: "user", Content: "hello"}}); err != nil {
			t.Fatalf("Complete(step %d): %v", step, err)
		}
	}

	mu.Lock()
	defer mu.Unlock()
	if len(invokes) != 3 {
		t.Fatalf("invocations = %d, want 3", len(invokes))
	}
	for index, invoke := range invokes {
		if invoke.orgID != "org-1" || invoke.ownerID != "user-1" {
			t.Fatalf("invocation %d identity = %s/%s", index, invoke.orgID, invoke.ownerID)
		}
		if invoke.key == "" {
			t.Fatalf("invocation %d has no Idempotency-Key", index)
		}
	}
	if invokes[0].key != invokes[1].key {
		t.Fatalf("retried step keys differ: %q vs %q", invokes[0].key, invokes[1].key)
	}
	if invokes[2].key == invokes[0].key {
		t.Fatal("a distinct step reused the Idempotency-Key")
	}
}

func TestWorkerKeepsOfficialModelForTheRun(t *testing.T) {
	for _, route := range []string{"same-stack", "legacy-account"} {
		t.Run(route, func(t *testing.T) {
			for _, tc := range []struct {
				name       string
				catalog    string
				status     int
				remoteCode string
				wantCode   string
				retryable  bool
				wantModels []string
			}{
				{
					name: "default changes", wantModels: []string{"original", "original", "replacement"},
					catalog: `{"id":"original","enabled":true,"capabilities":["chat"]},`,
				},
				{
					name: "pinned model is disabled", wantModels: []string{"original"},
					catalog:  `{"id":"original","enabled":false,"capabilities":["chat"]},`,
					wantCode: dialogofficial.CodeModelUnavailable,
				},
				{
					name: "pinned model is no longer visible", wantModels: []string{"original"},
					wantCode: dialogofficial.CodeModelUnavailable,
				},
				{
					name: "catalog permission is revoked", status: http.StatusForbidden,
					wantCode: dialogofficial.CodeForbidden, wantModels: []string{"original"},
				},
				{
					name: "pinned model disabled after discovery", status: http.StatusServiceUnavailable,
					catalog:    `{"id":"original","enabled":true,"capabilities":["chat"]},`,
					remoteCode: "model_unavailable", wantCode: dialogofficial.CodeModelUnavailable,
					wantModels: []string{"original", "original"},
				},
				{
					name: "all equivalent routes are busy", status: http.StatusTooManyRequests,
					catalog:    `{"id":"original","enabled":true,"capabilities":["chat"]},`,
					remoteCode: "upstream_rate_limited", wantCode: dialogofficial.CodeRateLimited,
					retryable: true, wantModels: []string{"original", "original"},
				},
			} {
				t.Run(tc.name, func(t *testing.T) {
					job := testJob()
					var mu sync.Mutex
					var models []string
					handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						mu.Lock()
						defer mu.Unlock()
						w.Header().Set("Content-Type", "application/json")
						switch {
						case strings.HasSuffix(r.URL.Path, "/models") && r.Method == http.MethodGet:
							if len(models) == 0 {
								_, _ = io.WriteString(w, `{"models":[{"id":"original","enabled":true,"default":true,"capabilities":["chat"]}]}`)
								return
							}
							if tc.status == http.StatusForbidden {
								w.WriteHeader(tc.status)
								_, _ = io.WriteString(w, `{"code":"FORBIDDEN"}`)
								return
							}
							_, _ = io.WriteString(w, `{"models":[`+tc.catalog+
								`{"id":"replacement","enabled":true,"default":true,"capabilities":["chat"]}]}`)
						case strings.HasSuffix(r.URL.Path, "/model-invocations") && r.Method == http.MethodPost:
							var body struct{ Model string }
							if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
								t.Errorf("decode invocation: %v", err)
								w.WriteHeader(http.StatusBadRequest)
								return
							}
							models = append(models, body.Model)
							switch {
							case len(models) == 1:
								writeTestAction(w, `{"action":"list_files","path":"."}`)
							case tc.remoteCode != "":
								w.WriteHeader(tc.status)
								code := tc.remoteCode
								if route == "legacy-account" {
									code = strings.ToUpper(code)
								}
								_ = json.NewEncoder(w).Encode(map[string]string{"code": code})
							default:
								writeTestAction(w, `{"action":"final","content":"done"}`)
							}
						default:
							http.NotFound(w, r)
						}
					})
					model := testOfficialWorkerModel(t, route, *job, handler)
					worker, err := NewWorker(WorkerConfig{
						Store:     &fakeStore{history: []Message{{Role: "user", Content: "hello"}}},
						Directory: activeDirectory(), Volumes: nodeagent.NewFakeVolumes(), Model: model, NodeID: "node-1",
					})
					if err != nil {
						t.Fatal(err)
					}
					result, err := worker.execute(context.Background(), *job)
					if tc.wantCode == "" {
						if err != nil || result.Content != "done" {
							t.Fatalf("run result = %+v, %v", result, err)
						}
						// The next run resolves the new default from the same client.
						job.RunID = "next-run"
						if result, err := worker.execute(context.Background(), *job); err != nil || result.Content != "done" {
							t.Fatalf("next run result = %+v, %v", result, err)
						}
					} else {
						var failure *dialogofficial.Error
						if !errors.As(err, &failure) || failure.Code != tc.wantCode ||
							failure.Retryable != tc.retryable {
							t.Errorf("run error = %+v, want code %q and retryable = %v", err, tc.wantCode, tc.retryable)
						}
						if tc.status != 0 && failure != nil && failure.HTTPStatus != tc.status {
							t.Errorf("HTTP status = %d, want %d", failure.HTTPStatus, tc.status)
						}
					}
					mu.Lock()
					defer mu.Unlock()
					if !slices.Equal(models, tc.wantModels) {
						t.Errorf("invoked models = %v, want %v", models, tc.wantModels)
					}
				})
			}
		})
	}
}

func testOfficialWorkerModel(t *testing.T, route string, job Job, handler http.Handler) ChatModel {
	t.Helper()
	if route == "same-stack" {
		server := httptest.NewServer(handler)
		t.Cleanup(server.Close)
		client, err := dialogofficial.New(server.URL, "test-internal-token", "")
		if err != nil {
			t.Fatal(err)
		}
		return client
	}

	server := httptest.NewTLSServer(handler)
	t.Cleanup(server.Close)
	const remoteOrg, remoteOwner = "remote-org", "remote-owner"
	token := "test." + base64.RawURLEncoding.EncodeToString([]byte(`{"sub":"remote-owner","org":"remote-org"}`)) + ".signature"
	binding, err := json.Marshal(map[string]any{
		"origin": server.URL, "localOrgId": job.OrgID, "localOwnerId": job.OwnerID,
		"remoteOrgId": remoteOrg, "remoteUserId": remoteOwner, "accessToken": token,
		"refreshToken": "test-refresh-token", "expiresAt": time.Now().Add(time.Hour),
	})
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "account.json")
	if err := os.WriteFile(path, binding, 0o600); err != nil {
		t.Fatal(err)
	}
	// The legacy constructor clones the default transport. Trust only this
	// TLS fixture during construction, then restore the package's transport.
	previous := http.DefaultTransport
	http.DefaultTransport = server.Client().Transport
	client, err := dialogofficial.NewPublic(path, "", nil)
	http.DefaultTransport = previous
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func writeTestAction(w http.ResponseWriter, action string) {
	_ = json.NewEncoder(w).Encode(map[string]any{
		"choices": []any{map[string]any{"message": map[string]string{"role": "assistant", "content": action}}},
	})
}

func TestOfficialFailureContentWhitelist(t *testing.T) {
	tests := []struct {
		code string
		want string
	}{
		{dialogofficial.CodeInsufficientBalance, "账户余额不足，无法调用官方模型，任务已失败。"},
		{dialogofficial.CodeBudgetExceeded, "租户模型预算已用尽，任务已失败。"},
		{dialogofficial.CodeUnauthorized, "模型服务授权失败，任务已失败。"},
		{dialogofficial.CodeForbidden, "模型服务授权失败，任务已失败。"},
		{dialogofficial.CodeModelUnavailable, "当前没有可用的官方对话模型，任务已失败。"},
		{dialogofficial.CodeRateLimited, "模型服务请求过于频繁，任务已失败。"},
		{dialogofficial.CodeUnavailable, "模型服务暂时不可用，任务已失败。"},
		{dialogofficial.CodeTimeout, "模型服务调用超时，任务已失败。"},
		{dialogofficial.CodeRejected, "官方模型拒绝了本次对话请求，任务已失败。"},
		{dialogofficial.CodeOutputTokenLimit, "模型达到输出上限，未生成可显示的答复。请缩小任务范围后重试。"},
		{dialogofficial.CodeInvalidResponse, "官方模型返回了无效响应，任务已失败。"},
		{dialogofficial.CodeRedirectDenied, "模型网关重定向被拒绝，任务已失败。"},
		{dialogofficial.CodePending, "模型调用仍在处理中，请稍后重试。"},
		{dialogofficial.CodeConflict, "官方模型调用状态冲突，任务已失败。"},
		{dialogofficial.CodeAlreadyProcessed, "官方模型调用状态冲突，任务已失败。"},
		{dialogofficial.CodeInvalidConfig, "官方模型调用配置无效，任务已失败。"},
		{dialogofficial.CodeInvalidInput, "官方模型调用配置无效，任务已失败。"},
		{"upstream_custom_code", "官方模型调用失败，任务已失败。"},
	}
	for _, test := range tests {
		t.Run(test.code, func(t *testing.T) {
			err := &dialogofficial.Error{Code: test.code}
			if got := failureContent(err); got != test.want {
				t.Fatalf("failureContent(%s) = %q, want %q", test.code, got, test.want)
			}
			if strings.Contains(failureContent(err), test.code) {
				t.Fatalf("failure content leaked the stable code %q", test.code)
			}
		})
	}
}

func TestOfficialFailureContentRecognizesWrappedErrors(t *testing.T) {
	err := errors.Join(errors.New("context"), &dialogofficial.Error{Code: dialogofficial.CodeInsufficientBalance})
	if got := failureContent(err); got != "账户余额不足，无法调用官方模型，任务已失败。" {
		t.Fatalf("failureContent = %q", got)
	}
}
