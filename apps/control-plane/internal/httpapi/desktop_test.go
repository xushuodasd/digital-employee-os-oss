package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

const (
	desktopSeedEmployeeID = "00000000-0000-0000-0000-00000000e001"
	desktopUserID         = "00000000-0000-0000-0000-000000000002"
)

func newDesktopTestRouter(t *testing.T, opts ...Option) (http.Handler, *auth.Manager, *store.Memory) {
	t.Helper()
	return newDesktopTestRouterWithGateway(t, fakeGatewayHandler, opts...)
}

func newDesktopTestRouterWithGateway(t *testing.T, handler http.HandlerFunc, opts ...Option) (http.Handler, *auth.Manager, *store.Memory) {
	t.Helper()
	gateway := httptest.NewServer(handler)
	t.Cleanup(gateway.Close)
	manager := auth.NewManager(testSecret, 15*time.Minute)
	memory := store.NewMemory()
	router := NewRouter(slog.Default(), memory, manager, internalToken, 12, gateway.URL, opts...)
	return router, manager, memory
}

func issueDesktopToken(t *testing.T, manager *auth.Manager, userID, role string) string {
	t.Helper()
	token, _, err := manager.Issue(domain.LoginUser{ID: userID, OrgID: demoOrgID, Roles: []string{role}})
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}
	return token
}

func decodeDesktopToken(t *testing.T, recorder *httptest.ResponseRecorder) domain.PersonalAccessToken {
	t.Helper()
	var token domain.PersonalAccessToken
	if err := json.Unmarshal(recorder.Body.Bytes(), &token); err != nil {
		t.Fatalf("decode token: %v", err)
	}
	return token
}

func TestDesktopPersonalTokenLifecycleAndScope(t *testing.T) {
	router, manager, _ := newDesktopTestRouter(t)
	session := issueDesktopToken(t, manager, desktopUserID, "owner")
	base := "/v1/orgs/" + demoOrgID + "/desktop"

	create := doJSON(t, router, http.MethodPost, base+"/tokens", session, "", map[string]any{
		"name":          "我的桌面客户端",
		"scopes":        []string{domain.DesktopScopeTaskRead},
		"expiresInDays": 30,
	})
	if create.Code != http.StatusCreated {
		t.Fatalf("create token = %d: %s", create.Code, create.Body.String())
	}
	created := decodeDesktopToken(t, create)
	if !strings.HasPrefix(created.Token, patPrefix) || created.TokenPrefix == "" {
		t.Fatalf("created token = %+v", created)
	}
	pat := created.Token

	list := doJSON(t, router, http.MethodGet, base+"/tokens", session, "", nil)
	if list.Code != http.StatusOK {
		t.Fatalf("list tokens = %d", list.Code)
	}
	if strings.Contains(list.Body.String(), pat) {
		t.Fatalf("list response leaks raw token")
	}

	if recorder := doJSON(t, router, http.MethodGet, base+"/tasks", pat, "", nil); recorder.Code != http.StatusOK {
		t.Fatalf("pat list tasks = %d: %s", recorder.Code, recorder.Body.String())
	}
	// 个人令牌不能访问桌面协作之外的接口。
	if recorder := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/employees", pat, "", nil); recorder.Code != http.StatusForbidden {
		t.Fatalf("pat employees = %d, want 403", recorder.Code)
	}
	// 只有读作用域时不能提交任务。
	if recorder := doJSON(t, router, http.MethodPost, base+"/tasks", pat, "", map[string]any{
		"input": "帮我总结标讯",
	}); recorder.Code != http.StatusForbidden {
		t.Fatalf("pat create task = %d, want 403", recorder.Code)
	}

	if recorder := doJSON(t, router, http.MethodDelete, base+"/tokens/"+created.ID, session, "", nil); recorder.Code != http.StatusNoContent {
		t.Fatalf("revoke token = %d", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodGet, base+"/tasks", pat, "", nil); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("revoked pat = %d, want 401", recorder.Code)
	}
}

func TestDesktopTaskRunsWithEmployee(t *testing.T) {
	router, manager, _ := newDesktopTestRouter(t)
	session := issueDesktopToken(t, manager, desktopUserID, "owner")
	base := "/v1/orgs/" + demoOrgID + "/desktop"

	create := doJSON(t, router, http.MethodPost, base+"/tasks", session, "", map[string]any{
		"employeeId": desktopSeedEmployeeID,
		"input":      "总结今日标讯",
	})
	if create.Code != http.StatusAccepted {
		t.Fatalf("create task = %d: %s", create.Code, create.Body.String())
	}
	var task domain.DesktopTask
	if err := json.Unmarshal(create.Body.Bytes(), &task); err != nil {
		t.Fatalf("decode task: %v", err)
	}
	if task.Status != domain.DesktopTaskQueued || task.EmployeeName != "标讯监控员" {
		t.Fatalf("created task = %+v", task)
	}

	final := waitDesktopTask(t, router, session, base, task.ID, 3*time.Second)
	if final.Status != domain.DesktopTaskSucceeded || final.Output == "" {
		t.Fatalf("task did not succeed: %+v", final)
	}
	if final.PromptTokens == 0 || final.CostMicros == 0 {
		t.Fatalf("task usage not recorded: %+v", final)
	}

	// 终态任务的 SSE 会立即发送快照并结束。
	stream := doJSON(t, router, http.MethodGet, base+"/tasks/"+task.ID+"/events", session, "", nil)
	body := stream.Body.String()
	if !strings.Contains(body, "event: task") || !strings.Contains(body, "event: end") {
		t.Fatalf("sse body = %q", body)
	}
	if !strings.Contains(body, task.ID) {
		t.Fatalf("sse body missing task id: %q", body)
	}
}

func TestDesktopTaskCancelKeepsTerminalState(t *testing.T) {
	gatewayStarted := make(chan struct{})
	router, manager, memory := newDesktopTestRouterWithGateway(t, func(_ http.ResponseWriter, r *http.Request) {
		close(gatewayStarted)
		select {
		case <-r.Context().Done():
		case <-t.Context().Done():
		}
	})
	session := issueDesktopToken(t, manager, desktopUserID, "owner")
	base := "/v1/orgs/" + demoOrgID + "/desktop"

	create := doJSON(t, router, http.MethodPost, base+"/tasks", session, "", map[string]any{
		"input": "生成一份周报草稿",
	})
	if create.Code != http.StatusAccepted {
		t.Fatalf("create task = %d", create.Code)
	}
	var task domain.DesktopTask
	_ = json.Unmarshal(create.Body.Bytes(), &task)

	select {
	case <-gatewayStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("desktop task did not reach the gateway")
	}

	cancel := doJSON(t, router, http.MethodPost, base+"/tasks/"+task.ID+"/cancel", session, "", nil)
	if cancel.Code != http.StatusOK {
		t.Fatalf("cancel task = %d: %s", cancel.Code, cancel.Body.String())
	}
	var cancelled domain.DesktopTask
	_ = json.Unmarshal(cancel.Body.Bytes(), &cancelled)
	if cancelled.Status != domain.DesktopTaskCancelled {
		t.Fatalf("cancelled task = %+v", cancelled)
	}

	// 即使执行器随后回写，存储层也不会覆盖取消终态。
	_, err := memory.FinishDesktopTask(t.Context(), demoOrgID, task.ID, domain.DesktopTaskResult{
		Status: domain.DesktopTaskSucceeded, Output: "late",
	})
	if err == nil {
		t.Fatalf("expected conflict when finishing cancelled task")
	}
	final := waitDesktopTask(t, router, session, base, task.ID, 2*time.Second)
	if final.Status != domain.DesktopTaskCancelled {
		t.Fatalf("final status = %s, want cancelled", final.Status)
	}
}

func TestDesktopTaskValidation(t *testing.T) {
	router, manager, _ := newDesktopTestRouter(t)
	session := issueDesktopToken(t, manager, desktopUserID, "owner")
	base := "/v1/orgs/" + demoOrgID + "/desktop"

	if recorder := doJSON(t, router, http.MethodPost, base+"/tasks", session, "", map[string]any{}); recorder.Code != http.StatusBadRequest {
		t.Fatalf("empty input = %d, want 400", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodPost, base+"/tasks", session, "", map[string]any{
		"input": "x", "model": "not-a-model",
	}); recorder.Code != http.StatusBadRequest {
		t.Fatalf("bad model = %d, want 400", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodPost, base+"/tasks", session, "", map[string]any{
		"input": "x", "employeeId": "00000000-0000-0000-0000-00000000ffff",
	}); recorder.Code != http.StatusNotFound {
		t.Fatalf("unknown employee = %d, want 404", recorder.Code)
	}
}

func TestDesktopWebhookSignedDelivery(t *testing.T) {
	router, manager, _ := newDesktopTestRouter(t, WithWebhookAllowPrivate(true))
	session := issueDesktopToken(t, manager, desktopUserID, "owner")
	base := "/v1/orgs/" + demoOrgID + "/desktop"

	type delivery struct {
		body      []byte
		signature string
		timestamp string
	}
	deliveries := make(chan delivery, 1)
	receiver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		deliveries <- delivery{
			body:      body,
			signature: r.Header.Get("X-DEOS-Signature"),
			timestamp: r.Header.Get("X-DEOS-Timestamp"),
		}
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(receiver.Close)

	createHook := doJSON(t, router, http.MethodPost, base+"/webhooks", session, "", map[string]any{
		"url": receiver.URL,
	})
	if createHook.Code != http.StatusCreated {
		t.Fatalf("create webhook = %d: %s", createHook.Code, createHook.Body.String())
	}
	var webhook domain.DesktopWebhook
	if err := json.Unmarshal(createHook.Body.Bytes(), &webhook); err != nil {
		t.Fatalf("decode webhook: %v", err)
	}
	if webhook.Secret == "" {
		t.Fatalf("webhook secret missing on create")
	}

	list := doJSON(t, router, http.MethodGet, base+"/webhooks", session, "", nil)
	if strings.Contains(list.Body.String(), webhook.Secret) {
		t.Fatalf("webhook list leaks secret")
	}

	create := doJSON(t, router, http.MethodPost, base+"/tasks", session, "", map[string]any{
		"input": "列出今日标讯",
	})
	if create.Code != http.StatusAccepted {
		t.Fatalf("create task = %d", create.Code)
	}

	select {
	case got := <-deliveries:
		mac := hmac.New(sha256.New, []byte(webhook.Secret))
		mac.Write([]byte(got.timestamp))
		mac.Write([]byte("."))
		mac.Write(got.body)
		want := "t=" + got.timestamp + ",v1=" + hex.EncodeToString(mac.Sum(nil))
		if got.signature != want {
			t.Fatalf("signature = %q, want %q", got.signature, want)
		}
		var payload desktopWebhookPayload
		if err := json.Unmarshal(got.body, &payload); err != nil {
			t.Fatalf("decode payload: %v", err)
		}
		if payload.Event != domain.DesktopEventTaskFinished || payload.Task.ID == "" {
			t.Fatalf("payload = %+v", payload)
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("webhook not delivered")
	}
}

func TestValidateWebhookURLPolicy(t *testing.T) {
	cases := []struct {
		url       string
		allow     bool
		wantError bool
	}{
		{url: "http://127.0.0.1:8080/hook", allow: false, wantError: true},
		{url: "http://127.0.0.1:8080/hook", allow: true, wantError: false},
		{url: "ftp://example.com/hook", allow: true, wantError: true},
		{url: "http://user:pass@example.com/hook", allow: true, wantError: true},
		{url: "http://169.254.169.254/latest/meta-data", allow: false, wantError: true},
		{url: "", allow: false, wantError: true},
	}
	for _, testCase := range cases {
		err := validateWebhookURL(testCase.url, testCase.allow)
		if testCase.wantError && err == nil {
			t.Fatalf("validate %q allow=%v: expected error", testCase.url, testCase.allow)
		}
		if !testCase.wantError && err != nil {
			t.Fatalf("validate %q allow=%v: %v", testCase.url, testCase.allow, err)
		}
	}
}

// waitDesktopTask 轮询任务直到终态，避免依赖固定 sleep。
func waitDesktopTask(
	t *testing.T,
	router http.Handler,
	token, base, taskID string,
	timeout time.Duration,
) domain.DesktopTask {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		recorder := doJSON(t, router, http.MethodGet, base+"/tasks/"+taskID, token, "", nil)
		if recorder.Code == http.StatusOK {
			var task domain.DesktopTask
			if err := json.Unmarshal(recorder.Body.Bytes(), &task); err != nil {
				t.Fatalf("decode task: %v", err)
			}
			if domain.IsTerminalDesktopTask(task.Status) {
				return task
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("task %s did not reach terminal state", taskID)
	return domain.DesktopTask{}
}
