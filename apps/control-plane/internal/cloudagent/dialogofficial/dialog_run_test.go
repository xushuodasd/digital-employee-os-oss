package dialogofficial

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestDialogRunChoosesOnlySelectedModelsProtocol(t *testing.T) {
	for _, test := range []struct {
		name    string
		catalog string
		native  bool
	}{
		{name: "tools", catalog: toolCatalog, native: true},
		{name: "chat-only", catalog: `{"models":[{"id":"dialog-default","enabled":true,"default":true,"capabilities":["chat"]},{"id":"dialog-configured","enabled":true,"capabilities":["chat","tools"]}]}`},
	} {
		t.Run(test.name, func(t *testing.T) {
			var lookups atomic.Int32
			gateway := newTestGateway(t, func(w http.ResponseWriter, _ *http.Request) {
				if lookups.Add(1) == 1 {
					writeJSONResponse(w, http.StatusOK, test.catalog)
					return
				}
				writeJSONResponse(w, http.StatusOK, newToolCatalogDefault)
			}, func(w http.ResponseWriter, _ *http.Request) {
				writeJSONResponse(w, http.StatusOK, `{"model":"dialog-default","choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"hello"}}]}`)
			})
			client, err := New(gateway.URL, testToken, "")
			if err != nil {
				t.Fatal(err)
			}
			run, err := client.ForDialogRun(t.Context(), testOrganization, testOwner, testRun)
			if err != nil || run.ModelID != defaultDialogID || (run.Native != nil) != test.native || (run.Legacy != nil) == test.native {
				t.Fatalf("run = %+v, err = %v", run, err)
			}
			if test.native && (run.ContextTokens != 1_048_576 || run.MaxOutputTokens != 65_536) {
				t.Fatalf("missing pinned context and output limits: %+v", run)
			}
			wantCapability := "chat"
			if test.native {
				wantCapability = "tools"
				_, err = run.Native(t.Context(), 1, toolUserMessage, toolDeclarations)
			} else {
				_, err = run.Legacy(t.Context(), 1, []Message{{Role: "user", Content: "hello"}})
			}
			if err != nil {
				t.Fatal(err)
			}
			requests := gateway.all(invokeHTTPPath)
			if len(requests) != 1 {
				t.Fatalf("invocations = %d", len(requests))
			}
			var body struct {
				Model, Capability string
				Input             struct{ Tools []officialTool }
			}
			if err := json.Unmarshal(requests[0].body, &body); err != nil {
				t.Fatal(err)
			}
			if body.Model != defaultDialogID || body.Capability != wantCapability || (len(body.Input.Tools) > 0) != test.native {
				t.Fatalf("unexpected invocation: %+v", body)
			}
		})
	}
}

func TestDialogNativeTurnRejectsAbnormalFinishAndHistoricalDSML(t *testing.T) {
	const dsml = `<｜｜DSML｜｜ calls>
<｜｜DSML｜｜ invoke name="read_file">
<｜｜DSML｜｜ parameter name="path" string="true">qiyao-document-check-1796309582062/preview.md</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>`
	for _, test := range []struct{ finish, text, code string }{
		{"stop", dsml, CodeInvalidResponse},
		{"length", "partial", CodeOutputTokenLimit},
		{"content_filter", "partial", CodeInvalidResponse},
		{"tool_protocol_error", "partial", CodeInvalidResponse},
		{"unknown", "partial", CodeInvalidResponse},
	} {
		t.Run(test.finish, func(t *testing.T) {
			gateway := newTestGateway(t, func(w http.ResponseWriter, _ *http.Request) {
				writeJSONResponse(w, http.StatusOK, toolCatalog)
			}, func(w http.ResponseWriter, _ *http.Request) {
				content, _ := json.Marshal(test.text)
				writeJSONResponse(w, http.StatusOK, `{"choices":[{"finish_reason":"`+test.finish+`","message":{"role":"assistant","content":`+string(content)+`}}]}`)
			})
			client, err := New(gateway.URL, testToken, "")
			if err != nil {
				t.Fatal(err)
			}
			run, err := client.ForDialogRun(t.Context(), testOrganization, testOwner, testRun)
			if err != nil {
				t.Fatal(err)
			}
			turn, err := run.Native(t.Context(), 1, toolUserMessage, toolDeclarations)
			requireCode(t, err, test.code)
			if turn.Text != "" || len(turn.ToolCalls) > 0 || gateway.count(invokeHTTPPath) != 1 {
				t.Fatalf("failed turn leaked an action or retried: %+v", turn)
			}
		})
	}
}

func TestPublicDialogRunUsesNativeToolsAndChecksLocalBinding(t *testing.T) {
	access := fakeAccessToken(t, publicRemoteUser, publicRemoteOrg)
	var invokes atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+access || r.Header.Get("X-Internal-Token") != "" {
			t.Error("incorrect public authentication")
		}
		switch r.URL.Path {
		case publicModelsPath:
			writeJSONResponse(w, http.StatusOK, toolCatalog)
		case publicInvocations:
			invokes.Add(1)
			var body struct {
				Capability string
				Input      toolInvocationInput
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.Capability != "tools" || len(body.Input.Tools) != 1 || r.Header.Get("Idempotency-Key") == "" {
				t.Error("invalid public tools request")
			}
			writeJSONResponse(w, http.StatusOK, `{"choices":[{"finish_reason":"tool_calls","message":{"role":"assistant","tool_calls":[`+sampleToolCall+`]}}],"deos":{"points_micros":123}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	path := writePublicAccount(t, publicAccountBinding(server.URL, access, publicRefreshOld, publicNow.Add(time.Hour)))
	var logs strings.Builder
	client := newPublicTestClient(t, server, path, slog.New(slog.NewJSONHandler(&logs, nil)))
	_, err := client.ForDialogRun(t.Context(), publicLocalOrg, "wrong-owner", testRun)
	requireCode(t, err, CodeInvalidConfig)
	run, err := client.ForDialogRun(t.Context(), publicLocalOrg, publicLocalOwner, testRun)
	if err != nil || run.Native == nil || run.Legacy != nil {
		t.Fatalf("run = %+v, err = %v", run, err)
	}
	turn, err := run.Native(t.Context(), 1, toolUserMessage, toolDeclarations)
	if err != nil || turn.Finish != "tool_calls" || string(turn.ToolCalls) != "["+sampleToolCall+"]" || invokes.Load() != 1 || !strings.Contains(logs.String(), `"points_micros":123`) {
		t.Fatalf("turn = %+v, invocations = %d, error = %v", turn, invokes.Load(), err)
	}
}
