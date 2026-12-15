package tools

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/workspace"
)

func TestSourcesCheckNetworkBeforeEachRequestAndAfterRevocation(t *testing.T) {
	const rss = `<rss version="2.0"><channel><item><title>Fixture story</title><link>https://example.test/story</link></item></channel></rss>`
	var requests, checks atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		io.WriteString(w, rss)
	}))
	defer server.Close()
	scope := testScope(SkillDailyBrief)
	mode := workspace.NetworkDeployment
	broker := newBroker(t, Config{
		SourcesJSON: fmt.Sprintf(`[{"name":"First","url":%q},{"name":"Second","url":%q}]`, server.URL+"/one", server.URL+"/two"),
		AllowHTTP:   true,
		NetworkMode: func(_ context.Context, got Scope) (workspace.NetworkMode, error) {
			checks.Add(1)
			if got != scope {
				t.Errorf("policy scope = %+v, want %+v", got, scope)
			}
			return mode, nil
		},
	})
	if _, err := call(t, broker, scope, ToolSourcesRead, "poll", `{}`); err != nil {
		t.Fatal(err)
	}
	if requests.Load() != 2 || checks.Load() != 2 {
		t.Fatalf("requests = %d, network policy checks = %d", requests.Load(), checks.Load())
	}
	for _, revoked := range []workspace.NetworkMode{workspace.NetworkDisabled, workspace.NetworkPrivate, "invalid"} {
		mode = revoked
		if _, err := call(t, broker, scope, ToolSourcesRead, "poll", `{}`); !errors.Is(err, ErrNetworkDenied) {
			t.Fatalf("sources.read mode %q = %v, want network denial", mode, err)
		}
	}
	if got := requests.Load(); got != 2 {
		t.Fatalf("revoked policy allowed HTTP requests, total = %d", got)
	}
}

func TestMailChecksNetworkBeforeJournalAndAgainBeforeSending(t *testing.T) {
	scope := testScope(SkillDailyBrief)
	scope.Recipient = "fixture@example.test"
	for _, mode := range []workspace.NetworkMode{workspace.NetworkDisabled, workspace.NetworkPrivate, workspace.NetworkDeployment} {
		t.Run(string(mode), func(t *testing.T) {
			mail := &fakeMailer{status: "sent"}
			journal := newFakeJournal()
			checks := 0
			broker := newBroker(t, Config{
				Mailer: mail, Journal: journal.journal(), Recipient: scope.Recipient,
				NetworkMode: func(_ context.Context, got Scope) (workspace.NetworkMode, error) {
					checks++
					if got != scope {
						t.Errorf("policy scope = %+v, want %+v", got, scope)
					}
					if checks == 1 {
						return mode, nil
					}
					return workspace.NetworkDisabled, nil
				},
			})
			if _, err := call(t, broker, scope, ToolMailSend, "deliver", `{"markdown":"fixture"}`); !errors.Is(err, ErrNetworkDenied) {
				t.Fatalf("mail.send = %v, want network denial", err)
			}
			if mail.count() != 0 {
				t.Fatal("denied mail reached the transport")
			}
			if mode == workspace.NetworkDeployment {
				if journal.states[journalKey(scope, "deliver")] != DeliveryFailed || journal.acquire != 1 || journal.finish != 1 {
					t.Fatalf("revoked claimed delivery did not finish safely: %+v", journal)
				}
			} else if journal.acquire != 0 {
				t.Fatal("initial network denial created a journal intent")
			}
		})
	}
}

func TestDisabledNetworkKeepsPlainGatewaySummaryAndWorkspaceFileWrites(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.Method + " " + r.URL.Path {
		case "GET /internal/v1/official/models":
			io.WriteString(w, `{"models":[{"id":"fixture","enabled":true,"maxOutputTokens":256,"capabilities":["chat","web_search"]}]}`)
		case "POST /internal/v1/official/model-invocations":
			var body struct {
				Capability string                     `json:"capability"`
				Input      map[string]json.RawMessage `json:"input"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Capability != "chat" || body.Input["tools"] != nil {
				t.Errorf("gateway summary must use plain chat without hosted tools: %v, %+v", err, body)
			}
			io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"Fixture report"},"finish_reason":"stop"}]}`)
		default:
			t.Errorf("unexpected gateway route %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer gateway.Close()
	model, err := dialogofficial.New(gateway.URL, "fixture-token", "fixture")
	if err != nil {
		t.Fatal(err)
	}
	broker := newBroker(t, Config{
		OfficialModel: model,
		Volumes:       newVolumes(t),
		NetworkMode: func(context.Context, Scope) (workspace.NetworkMode, error) {
			return workspace.NetworkDisabled, nil
		},
	})
	scope := testScope(SkillDailyBrief)
	result, err := call(t, broker, scope, ToolModelSummarize, ToolModelSummarize, `{"topic":"AI","content":"Fixture input"}`)
	if err != nil || result["content"] != "Fixture report" {
		t.Fatalf("summary = %v, %v", result, err)
	}
	result, err = call(t, broker, scope, ToolFilesWrite, ToolFilesWrite, `{"markdown":"Fixture report"}`)
	if err != nil || result["path"] != ArtifactPath(scope.RunID) {
		t.Fatalf("write = %v, %v", result, err)
	}
}
