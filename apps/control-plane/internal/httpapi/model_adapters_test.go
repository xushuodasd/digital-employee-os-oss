package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/identity"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
)

func TestConfiguredModelWorksThroughCopilotAndQiyao(t *testing.T) {
	calledModels := make(chan string, 3)
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			_, _ = io.WriteString(w, `{"data":[{"id":"custom","deos":{"display_name":"Custom","candidates":["provider"]}},{"id":"disabled","deos":{"candidates":[]}}]}`)
		case "/v1/chat/completions":
			var payload struct {
				Model string `json:"model"`
			}
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Errorf("invalid chat: %v", err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			calledModels <- payload.Model
			_, _ = io.WriteString(w, `{"model":"custom","choices":[{"message":{"role":"assistant","content":"configured response"},"finish_reason":"stop"}],"usage":{"prompt_tokens":4,"completion_tokens":2}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer gateway.Close()
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(slog.Default(), store.NewMemory(), manager, internalToken, 12, gateway.URL)
	token := issueDesktopToken(t, manager, desktopUserID, "owner")
	base := "/v1/orgs/" + demoOrgID

	for _, id := range []string{"unknown", "disabled"} {
		if res := doJSON(t, router, http.MethodPost, base+"/copilot/conversations", token, "", map[string]any{"model": id}); res.Code != http.StatusBadRequest {
			t.Fatalf("expected rejection for %q: %d %s", id, res.Code, res.Body)
		}
	}
	create := doJSON(t, router, http.MethodPost, base+"/copilot/conversations", token, "", map[string]any{"model": "custom"})
	if create.Code != http.StatusCreated {
		t.Fatalf("create conversation: %d %s", create.Code, create.Body)
	}
	var conversation domain.Conversation
	if err := json.Unmarshal(create.Body.Bytes(), &conversation); err != nil || conversation.Model != "custom" {
		t.Fatalf("persisted conversation model: %s", create.Body)
	}
	replied := doJSON(t, router, http.MethodPost, base+"/copilot/chat", token, "",
		map[string]any{"model": "custom", "conversationId": conversation.ID, "message": "hello", "stream": false})
	if replied.Code != http.StatusOK || !strings.Contains(replied.Body.String(), "configured response") {
		t.Fatalf("Copilot custom model: %d %s", replied.Code, replied.Body)
	}
	taskResponse := doJSON(t, router, http.MethodPost, base+"/qiyao/tasks", token, uuid.NewString(),
		map[string]any{"model": "custom", "input": "hello"})
	if taskResponse.Code != http.StatusAccepted {
		t.Fatalf("create task: %d %s", taskResponse.Code, taskResponse.Body)
	}
	var task domain.DesktopTask
	if err := json.Unmarshal(taskResponse.Body.Bytes(), &task); err != nil {
		t.Fatal(err)
	}
	task = waitDesktopTask(t, router, token, base+"/desktop", task.ID, 2*time.Second)
	if task.Status != domain.DesktopTaskSucceeded || task.Model != "custom" || task.Output != "configured response" {
		t.Fatalf("Qiyao custom model: %+v", task)
	}
	for range 2 {
		select {
		case model := <-calledModels:
			if model != "custom" {
				t.Fatal("unexpected upstream model:", model)
			}
		default:
			t.Fatal("a model request did not reach the gateway")
		}
	}
}

func TestPostgresModelAdapterRequiresBrowserOperator(t *testing.T) {
	ctx := context.Background()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}
	createAccount := func() bootstrap.Result {
		t.Helper()
		id := uuid.NewString()
		result, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
			OrgName: "Model adapter test", OrgSlug: "test-model-adapters-" + id, Email: id + "@example.test",
			Password: "local-model-adapter-test", Role: "owner", DisplayName: "Model adapter integration",
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := ownerPool.Exec(ctx, "DELETE FROM orgs WHERE id=$1", result.OrgID); err != nil {
				t.Errorf("cleanup model adapter fixture: %v", err)
			}
		})
		return result
	}
	operator := createAccount()
	owner := createAccount()
	sessions := identity.New(appPool)
	manager := auth.NewManager(testSecret, 15*time.Minute)
	const endpoint = "/v1/model-adapters"
	const settings = `{"providerId":"managed","maxOutputTokens":1024}`
	const credentialSettings = `{"apiKey":"fixture-write-only"}`
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, err := io.ReadAll(r.Body)
		if err != nil ||
			r.Header.Get("X-Internal-Token") != internalToken || r.Header.Get("Authorization") != "" {
			t.Error("control plane request was not correctly scoped")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if r.URL.Path == "/internal/v1/model-operations/credentials/fixture/models" {
			if r.Method != http.MethodPost || len(raw) != 0 {
				t.Error("unexpected discovery request")
			}
			_, _ = io.WriteString(w, `{"items":[{"id":"fixture-model"}]}`)
			return
		}
		if r.Method != http.MethodPut {
			t.Error("unexpected model settings method")
		}
		switch r.URL.Path {
		case "/internal/v1/model-adapters/custom":
			if string(raw) != settings {
				t.Error("unexpected model adapter payload")
			}
			_, _ = io.WriteString(w, `{"id":"custom","providerId":"managed","maxOutputTokens":1024}`)
		case "/internal/v1/model-operations/credentials/fixture":
			if string(raw) != credentialSettings {
				t.Error("credential payload was not safely forwarded")
			}
			// The control plane deliberately ignores a credential mutation's body.
			_, _ = io.WriteString(w, credentialSettings)
		default:
			t.Errorf("unexpected gateway path %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer gateway.Close()
	router := NewRouter(slog.Default(), store.NewPostgres(appPool), manager, internalToken, 12, gateway.URL,
		WithAccountSessions(sessions, 0), WithCurrentAccount(), WithModelAdapterOperators(operator.UserID))

	session := func(account bootstrap.Result) (string, string, string) {
		t.Helper()
		browser, raw, err := sessions.NewBrowser(ctx, account.OrgID, account.UserID)
		if err != nil {
			t.Fatal(err)
		}
		user := domain.LoginUser{OrgID: account.OrgID, ID: account.UserID, Roles: []string{"owner"}}
		browserJWT, _, err := manager.IssueForSession(user, browser.ID)
		if err != nil {
			t.Fatal(err)
		}
		taskJWT, _, err := manager.Issue(user)
		if err != nil {
			t.Fatal(err)
		}
		return browserJWT, taskJWT, raw
	}
	operatorJWT, taskJWT, operatorCookie := session(operator)
	ownerJWT, _, ownerCookie := session(owner)
	call := func(method, token, cookie, origin, path, payload string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "https://console.example.test"+path, strings.NewReader(payload))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Origin", origin)
		if cookie != "" {
			req.AddCookie(&http.Cookie{Name: accountCookieName(req, "browser"), Value: cookie})
		}
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		return res
	}
	const origin = "https://console.example.test"
	const credentialPath = "/v1/model-operations/credentials/fixture"
	for _, scenario := range []struct{ token, cookie, origin string }{
		{ownerJWT, ownerCookie, origin}, {taskJWT, operatorCookie, origin},
		{operatorJWT, ownerCookie, origin}, {operatorJWT, "", origin},
		{operatorJWT, operatorCookie, "https://elsewhere.example.test"},
	} {
		if result := call(http.MethodPost, scenario.token, scenario.cookie, scenario.origin, credentialPath+"/models", ""); result.Code != http.StatusForbidden {
			t.Fatalf("discovery operator authorization: %d", result.Code)
		}
		if result := call(http.MethodPut, scenario.token, scenario.cookie, scenario.origin, endpoint+"/custom", settings); result.Code != http.StatusForbidden {
			t.Fatalf("operator authorization: %d %s", result.Code, result.Body)
		}
		if result := call(http.MethodPut, scenario.token, scenario.cookie, scenario.origin, credentialPath, credentialSettings); result.Code != http.StatusForbidden {
			t.Fatalf("credential operator authorization: %d %s", result.Code, result.Body)
		}
	}
	if result := call(http.MethodPut, operatorJWT, operatorCookie, origin, endpoint+"/custom", settings); result.Code != http.StatusOK ||
		!strings.Contains(result.Body.String(), `"id":"custom"`) {
		t.Fatalf("authorized browser operator: %d %s", result.Code, result.Body)
	}
	if result := call(http.MethodPut, operatorJWT, operatorCookie, origin, credentialPath, credentialSettings); result.Code != http.StatusNoContent ||
		result.Body.Len() != 0 || result.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("write-only official credential: %d %s", result.Code, result.Body)
	}
	if result := call(http.MethodPost, operatorJWT, operatorCookie, origin, credentialPath+"/models", "{}"); result.Code != http.StatusBadRequest {
		t.Fatalf("discovery accepted a client-supplied body: %d", result.Code)
	}
	if result := call(http.MethodPost, operatorJWT, operatorCookie, origin, credentialPath+"/models", ""); result.Code != http.StatusOK || result.Body.String() != `{"items":[{"id":"fixture-model"}]}` || result.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("authorized discovery: %d %s", result.Code, result.Body)
	}
	var audited int
	if err := ownerPool.QueryRow(ctx, `SELECT COUNT(*) FROM audit_log WHERE org_id=$1 AND actor_id=$2 AND action=$3 AND resource_id=$4`,
		operator.OrgID, operator.UserID, "model.credential.save", "fixture").Scan(&audited); err != nil || audited != 1 {
		t.Fatalf("credential audit: count=%d error=%v", audited, err)
	}
}
