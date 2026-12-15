package httpapi

import (
	"encoding/json"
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

func newCopilotTestRouter(t *testing.T) (http.Handler, *auth.Manager) {
	t.Helper()
	gateway := httptest.NewServer(http.HandlerFunc(fakeGatewayHandler))
	t.Cleanup(gateway.Close)
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(slog.Default(), store.NewMemory(), manager, internalToken, 12, gateway.URL)
	return router, manager
}

// fakeGatewayHandler 模拟 AI 网关的最小 OpenAI 兼容行为，用于验证控制面的
// 会话持久化、流式转发与用量/成本透传，不依赖真实上游。
func fakeGatewayHandler(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/v1/models":
		writeJSON(w, http.StatusOK, map[string]any{
			"object": "list",
			"data": []map[string]any{
				{
					"id":       "deos-fast",
					"object":   "model",
					"owned_by": "deos",
					"deos": map[string]any{
						"display_name":      "快速摘要",
						"max_output_tokens": 2048,
					},
				},
			},
		})
	case "/v1/chat/completions":
		var req struct {
			Stream bool   `json:"stream"`
			Model  string `json:"model"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.Stream {
			w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(
				`data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"role":"assistant","content":"你好"}}]}` + "\n\n" +
					`data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"content":"，世界"}}]}` + "\n\n" +
					`data: {"id":"chatcmpl-1","choices":[],"usage":{"prompt_tokens":12,"completion_tokens":5,"total_tokens":17}}` + "\n\n" +
					"event: deos\n" +
					`data: {"trace_id":"gw-trace-stream","requested_model":"deos-fast","upstream":"mock","upstream_model":"mock-fast","latency_ms":12,"cost_micros":300,"usage":{"prompt_tokens":12,"completion_tokens":5,"total_tokens":17}}` + "\n\n" +
					"data: [DONE]\n\n",
			))
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"id":      "chatcmpl-2",
			"object":  "chat.completion",
			"created": 1,
			"model":   "deos-fast",
			"choices": []map[string]any{
				{
					"index":         0,
					"message":       map[string]any{"role": "assistant", "content": "你好，这是来自网关的回复。"},
					"finish_reason": "stop",
				},
			},
			"usage": map[string]any{"prompt_tokens": 12, "completion_tokens": 6, "total_tokens": 18},
			"deos": map[string]any{
				"trace_id":        "gw-trace-json",
				"requested_model": "deos-fast",
				"upstream":        "mock",
				"upstream_model":  "mock-fast",
				"latency_ms":      11,
				"cost_micros":     320,
				"usage":           map[string]any{"prompt_tokens": 12, "completion_tokens": 6, "total_tokens": 18},
			},
		})
	default:
		http.NotFound(w, r)
	}
}

func TestCopilotChatPersistsConversation(t *testing.T) {
	router, manager := newCopilotTestRouter(t)
	token, _, err := manager.Issue(domain.LoginUser{
		ID:    "00000000-0000-0000-0000-000000000002",
		OrgID: demoOrgID,
		Roles: []string{"owner"},
	})
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}
	base := "/v1/orgs/" + demoOrgID

	recorder := doJSON(t, router, http.MethodPost, base+"/copilot/chat", token, "",
		map[string]any{"message": "帮我总结标讯", "stream": false})
	if recorder.Code != http.StatusOK {
		t.Fatalf("chat status = %d: %s", recorder.Code, recorder.Body.String())
	}
	var result copilotChatResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &result); err != nil {
		t.Fatalf("decode chat response: %v", err)
	}
	if result.ConversationID == "" || result.Message.Content == "" {
		t.Fatalf("unexpected chat response: %+v", result)
	}
	if result.Usage.TotalTokens != 18 || result.Usage.CostMicros != 320 {
		t.Fatalf("unexpected usage: %+v", result.Usage)
	}

	detail := doJSON(t, router, http.MethodGet, base+"/copilot/conversations/"+result.ConversationID, token, "", nil)
	if detail.Code != http.StatusOK {
		t.Fatalf("detail status = %d: %s", detail.Code, detail.Body.String())
	}
	var conversation domain.Conversation
	if err := json.Unmarshal(detail.Body.Bytes(), &conversation); err != nil {
		t.Fatalf("decode conversation: %v", err)
	}
	if len(conversation.Messages) != 2 {
		t.Fatalf("messages = %d, want 2", len(conversation.Messages))
	}
	if conversation.Messages[1].CostMicros != 320 {
		t.Fatalf("assistant cost = %d", conversation.Messages[1].CostMicros)
	}
	if conversation.TotalTokens != 18 {
		t.Fatalf("conversation tokens = %d", conversation.TotalTokens)
	}

	list := doJSON(t, router, http.MethodGet, base+"/copilot/conversations", token, "", nil)
	if list.Code != http.StatusOK {
		t.Fatalf("list status = %d", list.Code)
	}
	if !strings.Contains(list.Body.String(), conversation.ID) {
		t.Fatalf("list does not contain conversation: %s", list.Body.String())
	}
}

func TestCopilotChatStreamsAndPersists(t *testing.T) {
	router, manager := newCopilotTestRouter(t)
	token, _, err := manager.Issue(domain.LoginUser{
		ID:    "00000000-0000-0000-0000-000000000002",
		OrgID: demoOrgID,
		Roles: []string{"owner"},
	})
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}
	base := "/v1/orgs/" + demoOrgID

	recorder := doJSON(t, router, http.MethodPost, base+"/copilot/chat", token, "",
		map[string]any{"message": "流式回答", "stream": true})
	if recorder.Code != http.StatusOK {
		t.Fatalf("stream status = %d: %s", recorder.Code, recorder.Body.String())
	}
	body := recorder.Body.String()
	for _, fragment := range []string{
		"event: meta", "event: delta", `"text":"你好"`, `"text":"，世界"`,
		"event: usage", `"costMicros":300`, "data: [DONE]",
	} {
		if !strings.Contains(body, fragment) {
			t.Fatalf("stream body missing %q: %s", fragment, body)
		}
	}

	list := doJSON(t, router, http.MethodGet, base+"/copilot/conversations", token, "", nil)
	var payload struct {
		Items []domain.Conversation `json:"items"`
	}
	if err := json.Unmarshal(list.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	var found *domain.Conversation
	for index := range payload.Items {
		if payload.Items[index].Title == "流式回答" {
			found = &payload.Items[index]
		}
	}
	if found == nil {
		t.Fatalf("streamed conversation not persisted: %s", list.Body.String())
	}
	if found.CostMicros != 300 || found.MessageCount != 2 {
		t.Fatalf("unexpected conversation aggregate: %+v", found)
	}
}

func TestCopilotConversationUserIsolation(t *testing.T) {
	router, manager := newCopilotTestRouter(t)
	ownerToken, _, err := manager.Issue(domain.LoginUser{
		ID:    "00000000-0000-0000-0000-000000000002",
		OrgID: demoOrgID,
		Roles: []string{"owner"},
	})
	if err != nil {
		t.Fatalf("issue owner token: %v", err)
	}
	viewerToken, _, err := manager.Issue(domain.LoginUser{
		ID:    viewerID,
		OrgID: demoOrgID,
		Roles: []string{"viewer"},
	})
	if err != nil {
		t.Fatalf("issue viewer token: %v", err)
	}
	auditorToken, _, err := manager.Issue(domain.LoginUser{
		ID:    "auditor-copilot",
		OrgID: demoOrgID,
		Roles: []string{"auditor"},
	})
	if err != nil {
		t.Fatalf("issue auditor token: %v", err)
	}
	base := "/v1/orgs/" + demoOrgID

	recorder := doJSON(t, router, http.MethodPost, base+"/copilot/chat", ownerToken, "",
		map[string]any{"message": "私密会话", "stream": false})
	if recorder.Code != http.StatusOK {
		t.Fatalf("chat status = %d", recorder.Code)
	}
	var result copilotChatResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &result); err != nil {
		t.Fatalf("decode: %v", err)
	}

	detail := doJSON(t, router, http.MethodGet,
		base+"/copilot/conversations/"+result.ConversationID, viewerToken, "", nil)
	if detail.Code != http.StatusNotFound {
		t.Fatalf("viewer detail = %d, want 404", detail.Code)
	}
	auditor := doJSON(t, router, http.MethodGet, base+"/copilot/conversations", auditorToken, "", nil)
	if auditor.Code != http.StatusForbidden {
		t.Fatalf("auditor list = %d, want 403", auditor.Code)
	}
}

func TestCopilotGatewayUnavailable(t *testing.T) {
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(slog.Default(), store.NewMemory(), manager, internalToken, 12, "http://127.0.0.1:1")
	token, _, err := manager.Issue(domain.LoginUser{
		ID:    "00000000-0000-0000-0000-000000000002",
		OrgID: demoOrgID,
		Roles: []string{"owner"},
	})
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}

	recorder := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/copilot/chat", token, "",
		map[string]any{"message": "网关不可用", "stream": false})
	if recorder.Code != http.StatusBadGateway || !strings.Contains(recorder.Body.String(), "AI_GATEWAY_UNAVAILABLE") {
		t.Fatalf("status = %d body = %s", recorder.Code, recorder.Body.String())
	}
}

func TestCopilotPreservesPilotAdmissionErrors(t *testing.T) {
	manager := auth.NewManager(testSecret, 15*time.Minute)
	token, _, err := manager.Issue(domain.LoginUser{ID: desktopUserID, OrgID: demoOrgID, Roles: []string{"owner"}})
	if err != nil {
		t.Fatal(err)
	}
	for _, code := range []string{"pilot_required", "pilot_expired"} {
		t.Run(code, func(t *testing.T) {
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				writeJSON(w, http.StatusForbidden, map[string]string{"code": code, "message": "pilot blocked"})
			}))
			defer gateway.Close()
			router := NewRouter(slog.Default(), store.NewMemory(), manager, internalToken, 12, gateway.URL)
			for _, stream := range []bool{false, true} {
				recorder := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/copilot/chat", token, "",
					map[string]any{"message": "pilot check", "stream": stream})
				var response errorBody
				if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil ||
					recorder.Code != http.StatusForbidden || response.Code != strings.ToUpper(code) {
					t.Fatalf("stream=%t, status %d, body %s", stream, recorder.Code, recorder.Body.String())
				}
			}
		})
	}
}

func TestCopilotModelsFallback(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(fakeGatewayHandler))
	defer gateway.Close()
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(slog.Default(), store.NewMemory(), manager, internalToken, 12, gateway.URL)
	token, _, err := manager.Issue(domain.LoginUser{
		ID:    "00000000-0000-0000-0000-000000000002",
		OrgID: demoOrgID,
		Roles: []string{"owner"},
	})
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}

	recorder := doJSON(t, router, http.MethodGet,
		"/v1/orgs/"+demoOrgID+"/copilot/models", token, "", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("models status = %d", recorder.Code)
	}
	if !strings.Contains(recorder.Body.String(), "deos-fast") ||
		!strings.Contains(recorder.Body.String(), `"gatewayAvailable":true`) {
		t.Fatalf("unexpected models payload: %s", recorder.Body.String())
	}
}
