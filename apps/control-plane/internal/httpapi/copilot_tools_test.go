package httpapi

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

type toolGatewayRequest struct {
	Stream   bool   `json:"stream"`
	Model    string `json:"model"`
	Messages []struct {
		Role       string          `json:"role"`
		Content    string          `json:"content"`
		ToolCalls  json.RawMessage `json:"tool_calls"`
		ToolCallID string          `json:"tool_call_id"`
	} `json:"messages"`
	Tools []json.RawMessage `json:"tools"`
}

// newToolGateway 模拟一个会先请求工具、拿到结果后再回答的模型。
// 发送「关注」触发高危工具，其余触发低危检索工具。
func newToolGateway(t *testing.T) (*httptest.Server, *atomic.Int64) {
	t.Helper()
	var toolRequests atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		var req toolGatewayRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		if len(req.Tools) > 0 {
			toolRequests.Add(1)
		}

		toolName, arguments, userText := "bids.search", `{"keyword":"AI","limit":3}`, ""
		for index := len(req.Messages) - 1; index >= 0; index-- {
			if req.Messages[index].Role == "user" {
				userText = req.Messages[index].Content
				break
			}
		}
		if strings.Contains(userText, "关注") {
			toolName = "bids.follow"
			arguments = `{"bidId":"demo:1","status":"following","note":"重点跟进"}`
		}

		last := req.Messages[len(req.Messages)-1]
		toolResultReady := last.Role == "tool"

		if req.Stream {
			w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			sse := func(event string, payload any) {
				if event != "" {
					_, _ = w.Write([]byte("event: " + event + "\n"))
				}
				raw, _ := json.Marshal(payload)
				_, _ = w.Write([]byte("data: " + string(raw) + "\n\n"))
			}
			sse("", map[string]any{
				"id": "chatcmpl-tool", "object": "chat.completion.chunk", "model": "deos-fast",
				"choices": []map[string]any{{"index": 0, "delta": map[string]any{"role": "assistant"}}},
			})
			if toolResultReady {
				sse("", map[string]any{
					"id": "chatcmpl-tool", "object": "chat.completion.chunk", "model": "deos-fast",
					"choices": []map[string]any{{
						"index": 0, "delta": map[string]any{"content": "已根据工具结果完成整理。"},
					}},
				})
			} else {
				sse("", map[string]any{
					"id": "chatcmpl-tool", "object": "chat.completion.chunk", "model": "deos-fast",
					"choices": []map[string]any{{
						"index": 0,
						"delta": map[string]any{
							"tool_calls": []map[string]any{{
								"index": 0, "id": "call_tool_1", "type": "function",
								"function": map[string]any{"name": toolName, "arguments": arguments},
							}},
						},
					}},
				})
			}
			finish := "stop"
			if !toolResultReady {
				finish = "tool_calls"
			}
			sse("", map[string]any{
				"id": "chatcmpl-tool", "object": "chat.completion.chunk", "model": "deos-fast",
				"choices": []map[string]any{{"index": 0, "delta": map[string]any{}, "finish_reason": finish}},
			})
			sse("", map[string]any{
				"id": "chatcmpl-tool", "choices": []any{},
				"usage": map[string]any{"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14},
			})
			sse("deos", map[string]any{
				"trace_id": "gw-tool", "requested_model": "deos-fast", "upstream": "mock",
				"upstream_model": "mock-fast", "latency_ms": 8, "cost_micros": 200,
				"usage": map[string]any{"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14},
			})
			_, _ = w.Write([]byte("data: [DONE]\n\n"))
			return
		}

		if toolResultReady {
			writeJSON(w, http.StatusOK, map[string]any{
				"id": "chatcmpl-tool", "object": "chat.completion", "created": 1, "model": "deos-fast",
				"choices": []map[string]any{{
					"index": 0,
					"message": map[string]any{
						"role": "assistant", "content": "已根据工具结果完成整理。",
					},
					"finish_reason": "stop",
				}},
				"usage": map[string]any{"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14},
				"deos": map[string]any{
					"trace_id": "gw-tool", "requested_model": "deos-fast", "upstream": "mock",
					"upstream_model": "mock-fast", "latency_ms": 8, "cost_micros": 200,
					"usage": map[string]any{"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14},
				},
			})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"id": "chatcmpl-tool", "object": "chat.completion", "created": 1, "model": "deos-fast",
			"choices": []map[string]any{{
				"index": 0,
				"message": map[string]any{
					"role": "assistant", "content": "",
					"tool_calls": []map[string]any{{
						"id": "call_tool_1", "type": "function",
						"function": map[string]any{"name": toolName, "arguments": arguments},
					}},
				},
				"finish_reason": "tool_calls",
			}},
			"usage": map[string]any{"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14},
			"deos": map[string]any{
				"trace_id": "gw-tool", "requested_model": "deos-fast", "upstream": "mock",
				"upstream_model": "mock-fast", "latency_ms": 8, "cost_micros": 200,
				"usage": map[string]any{"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14},
			},
		})
	}))
	t.Cleanup(server.Close)
	return server, &toolRequests
}

func newToolTestRouter(t *testing.T) (http.Handler, *auth.Manager, *atomic.Int64) {
	t.Helper()
	gateway, requests := newToolGateway(t)
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(slog.Default(), store.NewMemory(), manager, internalToken, 12, gateway.URL)
	return router, manager, requests
}

func issueToken(t *testing.T, manager *auth.Manager, userID string, roles ...string) string {
	t.Helper()
	token, _, err := manager.Issue(domain.LoginUser{ID: userID, OrgID: demoOrgID, Roles: roles})
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}
	return token
}

func TestCopilotLowRiskToolAutoExecutes(t *testing.T) {
	router, manager, toolRequests := newToolTestRouter(t)
	token := issueToken(t, manager, "00000000-0000-0000-0000-000000000002", "owner")
	base := "/v1/orgs/" + demoOrgID

	recorder := doJSON(t, router, http.MethodPost, base+"/copilot/chat", token, "",
		map[string]any{"message": "查一下 AI 标讯", "stream": false})
	if recorder.Code != http.StatusOK {
		t.Fatalf("chat status = %d: %s", recorder.Code, recorder.Body.String())
	}
	var result copilotChatResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &result); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if toolRequests.Load() == 0 {
		t.Fatalf("tools were not forwarded to the gateway")
	}
	if len(result.ToolCalls) != 1 {
		t.Fatalf("tool calls = %+v", result.ToolCalls)
	}
	call := result.ToolCalls[0]
	if call.Tool != "bids.search" || call.Risk != toolRiskLow || call.Status != domain.ToolCallExecuted {
		t.Fatalf("unexpected low risk tool call: %+v", call)
	}
	if !strings.Contains(string(call.Result), "某市政务云") {
		t.Fatalf("tool result = %s", call.Result)
	}
	if !strings.Contains(result.Message.Content, "已根据工具结果") {
		t.Fatalf("assistant content = %q", result.Message.Content)
	}

	detail := doJSON(t, router, http.MethodGet, base+"/copilot/conversations/"+result.ConversationID, token, "", nil)
	var conversation domain.Conversation
	if err := json.Unmarshal(detail.Body.Bytes(), &conversation); err != nil {
		t.Fatalf("decode conversation: %v", err)
	}
	if len(conversation.ToolCalls) != 1 || conversation.ToolCalls[0].Status != domain.ToolCallExecuted {
		t.Fatalf("conversation tool calls = %+v", conversation.ToolCalls)
	}
}

func TestCopilotHighRiskToolRequiresApproval(t *testing.T) {
	router, manager, _ := newToolTestRouter(t)
	token := issueToken(t, manager, "00000000-0000-0000-0000-000000000002", "owner")
	base := "/v1/orgs/" + demoOrgID

	recorder := doJSON(t, router, http.MethodPost, base+"/copilot/chat", token, "",
		map[string]any{"message": "关注这条标讯", "stream": false})
	if recorder.Code != http.StatusOK {
		t.Fatalf("chat status = %d: %s", recorder.Code, recorder.Body.String())
	}
	var result copilotChatResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &result); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(result.ToolCalls) != 1 || result.ToolCalls[0].Status != domain.ToolCallPending {
		t.Fatalf("tool calls = %+v", result.ToolCalls)
	}
	if !strings.Contains(result.Message.Content, "需要你确认") {
		t.Fatalf("assistant content = %q", result.Message.Content)
	}
	toolCallID := result.ToolCalls[0].ID

	approved := doJSON(t, router, http.MethodPost,
		base+"/copilot/tool-calls/"+toolCallID+"/approve", token, "", nil)
	if approved.Code != http.StatusOK {
		t.Fatalf("approve status = %d: %s", approved.Code, approved.Body.String())
	}
	var event copilotToolEvent
	if err := json.Unmarshal(approved.Body.Bytes(), &event); err != nil {
		t.Fatalf("decode approve: %v", err)
	}
	if event.Status != domain.ToolCallExecuted || !strings.Contains(string(event.Result), "following") {
		t.Fatalf("approved event = %+v", event)
	}

	replay := doJSON(t, router, http.MethodPost,
		base+"/copilot/tool-calls/"+toolCallID+"/approve", token, "", nil)
	if replay.Code != http.StatusConflict {
		t.Fatalf("second approve = %d, want 409: %s", replay.Code, replay.Body.String())
	}
}

func TestCopilotHighRiskToolRejectAndIsolation(t *testing.T) {
	router, manager, _ := newToolTestRouter(t)
	ownerToken := issueToken(t, manager, "00000000-0000-0000-0000-000000000002", "owner")
	viewerToken := issueToken(t, manager, viewerID, "viewer")
	base := "/v1/orgs/" + demoOrgID

	recorder := doJSON(t, router, http.MethodPost, base+"/copilot/chat", ownerToken, "",
		map[string]any{"message": "关注这条标讯", "stream": true})
	if recorder.Code != http.StatusOK {
		t.Fatalf("chat status = %d: %s", recorder.Code, recorder.Body.String())
	}
	body := recorder.Body.String()
	for _, fragment := range []string{"event: tool_request", `"status":"pending"`, "data: [DONE]"} {
		if !strings.Contains(body, fragment) {
			t.Fatalf("stream body missing %q: %s", fragment, body)
		}
	}
	toolCallID := extractToolCallID(t, body)

	otherUser := doJSON(t, router, http.MethodPost,
		base+"/copilot/tool-calls/"+toolCallID+"/approve", viewerToken, "", nil)
	if otherUser.Code != http.StatusNotFound {
		t.Fatalf("other user approve = %d, want 404", otherUser.Code)
	}

	rejected := doJSON(t, router, http.MethodPost,
		base+"/copilot/tool-calls/"+toolCallID+"/reject", ownerToken, "", nil)
	if rejected.Code != http.StatusOK {
		t.Fatalf("reject status = %d: %s", rejected.Code, rejected.Body.String())
	}
	var event copilotToolEvent
	if err := json.Unmarshal(rejected.Body.Bytes(), &event); err != nil {
		t.Fatalf("decode reject: %v", err)
	}
	if event.Status != domain.ToolCallRejected {
		t.Fatalf("rejected event = %+v", event)
	}
}

func TestCopilotStreamExecutesLowRiskTool(t *testing.T) {
	router, manager, _ := newToolTestRouter(t)
	token := issueToken(t, manager, "00000000-0000-0000-0000-000000000002", "owner")

	recorder := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/copilot/chat", token, "",
		map[string]any{"message": "查一下 AI 标讯", "stream": true})
	if recorder.Code != http.StatusOK {
		t.Fatalf("stream status = %d: %s", recorder.Code, recorder.Body.String())
	}
	body := recorder.Body.String()
	for _, fragment := range []string{
		"event: tool_request", "event: tool_result", `"status":"executed"`,
		"已根据工具结果完成整理。", "data: [DONE]",
	} {
		if !strings.Contains(body, fragment) {
			t.Fatalf("stream body missing %q: %s", fragment, body)
		}
	}
}

func TestGatewayToolsRoleFiltering(t *testing.T) {
	if tools := gatewayToolsForRoles([]string{"auditor"}); len(tools) != 0 {
		t.Fatalf("auditor tools = %+v", tools)
	}
	tools := gatewayToolsForRoles([]string{"viewer"})
	if len(tools) != len(copilotToolSpecs) {
		t.Fatalf("viewer tools = %d", len(tools))
	}
	for _, tool := range tools {
		if tool.Function.Name == "" || tool.Function.Parameters == nil {
			t.Fatalf("invalid tool definition: %+v", tool)
		}
	}
}

func extractToolCallID(t *testing.T, body string) string {
	t.Helper()
	for _, frame := range strings.Split(body, "\n\n") {
		if !strings.Contains(frame, "event: tool_request") {
			continue
		}
		for _, line := range strings.Split(frame, "\n") {
			if !strings.HasPrefix(line, "data:") {
				continue
			}
			var event copilotToolEvent
			if err := json.Unmarshal([]byte(strings.TrimSpace(strings.TrimPrefix(line, "data:"))), &event); err != nil {
				t.Fatalf("decode tool event: %v", err)
			}
			if event.ID != "" {
				return event.ID
			}
		}
	}
	t.Fatalf("tool_request event not found: %s", body)
	return ""
}
