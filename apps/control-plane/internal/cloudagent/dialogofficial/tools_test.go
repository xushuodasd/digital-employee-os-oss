package dialogofficial

import (
	"encoding/json"
	"net/http"
	"sync/atomic"
	"testing"
)

const toolCatalog = `{"models":[
	{"id":"dialog-default","enabled":true,"default":true,"contextTokens":1048576,"maxOutputTokens":65536,"capabilities":["chat","tools"]},
	{"id":"dialog-configured","enabled":true,"capabilities":["chat","tools"]}
]}`

const newToolCatalogDefault = `{"models":[
	{"id":"dialog-default","enabled":true,"maxOutputTokens":4096,"capabilities":["chat","tools"]},
	{"id":"dialog-configured","enabled":true,"default":true,"capabilities":["chat","tools"]}
]}`

const sampleToolCall = `{"id":"call-1","type":"function","function":{"name":"read_project","arguments":"{}"}}`

var (
	toolUserMessage  = json.RawMessage(`[{"role":"user","content":"Inspect the project"}]`)
	toolDeclarations = json.RawMessage(`[{"name":"read_project","description":"Read the project","parameters":{"type":"object"}}]`)
)

func TestToolRunUsesPinnedModelAndReturnsToolHistory(t *testing.T) {
	var lookups, invocations atomic.Int32
	gateway := newTestGateway(t, func(w http.ResponseWriter, _ *http.Request) {
		switch lookups.Add(1) {
		case 1:
			writeJSONResponse(w, http.StatusOK, toolCatalog)
		case 2, 3, 4:
			writeJSONResponse(w, http.StatusOK, newToolCatalogDefault)
		default:
			writeJSONResponse(w, http.StatusOK, `{"models":[
				{"id":"dialog-default","enabled":true,"capabilities":["chat"]},
				{"id":"dialog-configured","enabled":true,"default":true,"capabilities":["chat","tools"]}
			]}`)
		}
	}, func(w http.ResponseWriter, _ *http.Request) {
		if invocations.Add(1) <= 2 {
			writeJSONResponse(w, http.StatusOK, `{"model":"dialog-default","choices":[{"message":{"role":"assistant","content":null,"tool_calls":[`+sampleToolCall+`]},"finish_reason":"tool_calls"}]}`)
			return
		}
		writeJSONResponse(w, http.StatusOK, `{"model":"dialog-default","result":{"choices":[{"message":{"role":"assistant","content":"Project ready"},"finish_reason":"stop"}]}}`)
	})
	client, err := New(gateway.URL, testToken, "")
	if err != nil {
		t.Fatal(err)
	}
	run, err := client.ForToolRun(t.Context(), testOrganization, testOwner, testRun)
	if err != nil {
		t.Fatal(err)
	}
	if run.ModelID != defaultDialogID || run.ContextTokens != 1_048_576 || run.MaxOutputTokens != 65_536 {
		t.Fatalf("wrong pinned model profile: %+v", run)
	}
	complete := run.Complete
	for range 2 {
		turn, err := complete(t.Context(), 1, toolUserMessage, toolDeclarations)
		if err != nil || turn.Model != defaultDialogID || turn.Finish != "tool_calls" || string(turn.ToolCalls) != "["+sampleToolCall+"]" {
			t.Fatalf("tool turn = %+v, error = %v", turn, err)
		}
	}
	history := json.RawMessage(`[
		{"role":"user","content":"Inspect the project"},
		{"role":"assistant","content":"","tool_calls":[` + sampleToolCall + `]},
		{"role":"tool","tool_call_id":"call-1","content":"read successfully"}
	]`)
	turn, err := complete(t.Context(), 2, history, nil)
	if err != nil || turn.Text != "Project ready" || turn.Model != defaultDialogID || turn.Finish != "stop" {
		t.Fatalf("final turn = %+v, error = %v", turn, err)
	}
	_, err = complete(t.Context(), 3, history, nil)
	requireCode(t, err, CodeModelUnavailable)

	requests := gateway.all(invokeHTTPPath)
	if len(requests) != 3 {
		t.Fatalf("got %d requests, want 3", len(requests))
	}
	firstKey := requests[0].header.Get("Idempotency-Key")
	if firstKey == "" || requests[1].header.Get("Idempotency-Key") != firstKey || requests[2].header.Get("Idempotency-Key") == firstKey {
		t.Fatal("tool invocation keys did not follow run and step")
	}
	if string(requests[0].body) != string(requests[1].body) {
		t.Fatal("replayed step changed its request body")
	}
	for index, request := range requests {
		requireIdentityHeaders(t, request, testOrganization, testOwner)
		var invocation struct {
			Model      string `json:"model"`
			Capability string `json:"capability"`
			Input      struct {
				MaxTokens int `json:"max_tokens"`
				Tools     []struct {
					Type     string `json:"type"`
					Function struct {
						Name string `json:"name"`
					} `json:"function"`
				} `json:"tools"`
				Messages []struct {
					Role       string          `json:"role"`
					ToolCalls  json.RawMessage `json:"tool_calls"`
					ToolCallID string          `json:"tool_call_id"`
				} `json:"messages"`
			} `json:"input"`
		}
		if err := json.Unmarshal(request.body, &invocation); err != nil {
			t.Fatal(err)
		}
		if invocation.Model != defaultDialogID || invocation.Capability != "tools" || invocation.Input.MaxTokens != 65_536 {
			t.Fatalf("request %d did not use pinned settings: %+v", index, invocation)
		}
		if index < 2 {
			if len(invocation.Input.Tools) != 1 || invocation.Input.Tools[0].Type != "function" || invocation.Input.Tools[0].Function.Name != "read_project" {
				t.Fatalf("unexpected function declaration: %+v", invocation.Input.Tools)
			}
			continue
		}
		if len(invocation.Input.Tools) != 0 || len(invocation.Input.Messages) != 3 ||
			string(invocation.Input.Messages[1].ToolCalls) != "["+sampleToolCall+"]" ||
			invocation.Input.Messages[2].Role != "tool" || invocation.Input.Messages[2].ToolCallID != "call-1" {
			t.Fatalf("unexpected tool transcript: %+v", invocation.Input.Messages)
		}
	}
}

func TestToolRunRejectsMissingCapabilityWithoutInvoking(t *testing.T) {
	gateway := newTestGateway(t, func(w http.ResponseWriter, _ *http.Request) {
		writeJSONResponse(w, http.StatusOK, `{"models":[
			{"id":"dialog-default","enabled":true,"default":true,"capabilities":["chat"]},
			{"id":"dialog-configured","enabled":true,"capabilities":["chat","tools"]}
		]}`)
	}, nil)
	client, err := New(gateway.URL, testToken, "")
	if err != nil {
		t.Fatal(err)
	}
	_, err = client.ForToolRun(t.Context(), testOrganization, testOwner, testRun)
	requireCode(t, err, CodeModelUnavailable)
	if gateway.count(invokeHTTPPath) != 0 {
		t.Fatal("sent invocation without verified tool capability on the selected model")
	}
}

func TestToolRunRejectsMismatchedModelAndHandlesIncompleteFinish(t *testing.T) {
	var invocation atomic.Int32
	gateway := newTestGateway(t, func(w http.ResponseWriter, _ *http.Request) {
		writeJSONResponse(w, http.StatusOK, toolCatalog)
	}, func(w http.ResponseWriter, _ *http.Request) {
		if invocation.Add(1) == 1 {
			writeJSONResponse(w, http.StatusOK, `{"model":"another-model","choices":[{"message":{"role":"assistant","content":"Unexpected"},"finish_reason":"stop"}]}`)
			return
		}
		writeJSONResponse(w, http.StatusOK, `{"model":"dialog-default","choices":[{"message":{"role":"assistant","content":null},"finish_reason":"length"}]}`)
	})
	client, err := New(gateway.URL, testToken, "")
	if err != nil {
		t.Fatal(err)
	}
	run, err := client.ForToolRun(t.Context(), testOrganization, testOwner, testRun)
	if err != nil {
		t.Fatal(err)
	}
	complete := run.Complete
	_, err = complete(t.Context(), 1, toolUserMessage, toolDeclarations)
	requireCode(t, err, CodeInvalidResponse)
	turn, err := complete(t.Context(), 2, toolUserMessage, toolDeclarations)
	if err != nil || turn.Finish != "length" || turn.Text != "" {
		t.Fatalf("incomplete turn = %+v, error = %v", turn, err)
	}
}
