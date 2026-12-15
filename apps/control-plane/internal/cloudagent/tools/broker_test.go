package tools

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/dailybrief"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
)

var _ Mailer = (*dailybrief.Mailer)(nil)

func testScope(skill string) Scope {
	return Scope{
		RunID:       "run-1",
		OrgID:       "org-1",
		OwnerID:     "owner-1",
		WorkspaceID: "ws-1",
		VolumeID:    "vol-1",
		Skill:       skill,
		Topic:       "AI",
	}
}

func discardLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func newBroker(t *testing.T, cfg Config) *Broker {
	t.Helper()
	if cfg.CheckLease == nil {
		cfg.CheckLease = func(context.Context, Scope) error { return nil }
	}
	if cfg.NetworkMode == nil {
		cfg.NetworkMode = func(context.Context, Scope) (workspace.NetworkMode, error) {
			return workspace.NetworkDeployment, nil
		}
	}
	if cfg.Logger == nil {
		cfg.Logger = discardLogger()
	}
	broker, err := New(cfg)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return broker
}

func newVolumes(t *testing.T) *nodeagent.FakeVolumes {
	t.Helper()
	volumes := nodeagent.NewFakeVolumes()
	if _, err := volumes.EnsureVolume(context.Background(), nodeagent.VolumeEnsureRequest{ID: "vol-1", OrgID: "org-1"}); err != nil {
		t.Fatal(err)
	}
	return volumes
}

func putFile(t *testing.T, volumes *nodeagent.FakeVolumes, path, content string) {
	t.Helper()
	if err := volumes.Upload(context.Background(), "vol-1", "org-1", path, strings.NewReader(content), int64(len(content))); err != nil {
		t.Fatalf("seed %s: %v", path, err)
	}
}

func call(t *testing.T, broker *Broker, scope Scope, name, key, args string) (map[string]any, error) {
	t.Helper()
	raw, err := broker.Call(context.Background(), scope, name, key, json.RawMessage(args))
	if err != nil {
		return nil, err
	}
	var payload map[string]any
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatalf("decode result: %v (%s)", err, raw)
	}
	return payload, nil
}

type fakeJournal struct {
	mu      sync.Mutex
	states  map[string]DeliveryState
	details map[string]string
	acquire int
	finish  int
}

func newFakeJournal() *fakeJournal {
	return &fakeJournal{states: map[string]DeliveryState{}, details: map[string]string{}}
}

func journalKey(scope Scope, key string) string { return scope.RunID + "\x00" + key }

func (f *fakeJournal) journal() Journal {
	return Journal{Acquire: f.acquireIntent, Finish: f.finishIntent}
}

func (f *fakeJournal) acquireIntent(_ context.Context, scope Scope, key string) (DeliveryState, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.acquire++
	index := journalKey(scope, key)
	if state, ok := f.states[index]; ok {
		return state, false, nil
	}
	f.states[index] = DeliverySending
	return DeliverySending, true, nil
}

func (f *fakeJournal) finishIntent(_ context.Context, scope Scope, key string, state DeliveryState, detail string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.finish++
	index := journalKey(scope, key)
	f.states[index] = state
	f.details[index] = detail
	return nil
}

func (f *fakeJournal) state(scope Scope, key string) DeliveryState {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.states[journalKey(scope, key)]
}

func (f *fakeJournal) callsCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.acquire
}

func (f *fakeJournal) calls() (int, int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.acquire, f.finish
}

type fakeMailer struct {
	mu        sync.Mutex
	calls     int
	status    string
	detail    string
	recipient string
	subject   string
	markdown  string
	err       error
}

func (m *fakeMailer) Send(_ context.Context, _, recipient, subject, markdown string) (string, string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.calls++
	m.recipient, m.subject, m.markdown = recipient, subject, markdown
	if m.err != nil {
		return "failed", "synthetic failure"
	}
	return m.status, m.detail
}

func (m *fakeMailer) count() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.calls
}

func TestCallRejectsToolsOutsideSkillAndInvalidScope(t *testing.T) {
	scope := testScope(SkillDailyBrief)
	broker := newBroker(t, Config{})
	if _, err := call(t, broker, scope, ToolFilesRead, "step", `{}`); !errors.Is(err, ErrToolNotAllowed) {
		t.Fatalf("daily-brief files.read: %v", err)
	}
	scope = testScope(SkillCSVSummary)
	if _, err := call(t, broker, scope, ToolSourcesRead, "step", `{}`); !errors.Is(err, ErrToolNotAllowed) {
		t.Fatalf("csv-summary sources.read: %v", err)
	}
	scope.Skill = "free-form"
	if _, err := call(t, broker, scope, ToolModelSummarize, "step", `{}`); !errors.Is(err, ErrInvalidScope) {
		t.Fatalf("unknown skill: %v", err)
	}
	if _, err := call(t, broker, testScope(SkillDailyBrief), ToolSourcesRead, "step", `{"url":"https://evil.example/feed"}`); !errors.Is(err, ErrInvalidArgs) {
		t.Fatalf("runner-supplied args: %v", err)
	}
}

func TestScopeTopicRules(t *testing.T) {
	csv := testScope(SkillCSVSummary)
	csv.Topic = ""
	if err := csv.Validate(); err != nil {
		t.Fatalf("csv-summary without a topic: %v", err)
	}
	csv.Topic = "   "
	if err := csv.Validate(); err != nil {
		t.Fatalf("csv-summary with a blank topic: %v", err)
	}
	csv.Topic = strings.Repeat("x", 121)
	if err := csv.Validate(); !errors.Is(err, ErrInvalidScope) {
		t.Fatalf("csv-summary oversized topic: %v", err)
	}

	brief := testScope(SkillDailyBrief)
	brief.Topic = ""
	if err := brief.Validate(); !errors.Is(err, ErrInvalidScope) {
		t.Fatalf("daily-brief without a topic: %v", err)
	}
	brief.Topic = strings.Repeat("x", 121)
	if err := brief.Validate(); !errors.Is(err, ErrInvalidScope) {
		t.Fatalf("daily-brief oversized topic: %v", err)
	}
}

func TestCallRequiresLiveLease(t *testing.T) {
	leaseErr := errors.New("lease expired")
	calls := 0
	broker := newBroker(t, Config{
		CheckLease: func(context.Context, Scope) error {
			calls++
			return leaseErr
		},
	})
	_, err := broker.Call(context.Background(), testScope(SkillDailyBrief), ToolSourcesRead, "step", json.RawMessage(`{}`))
	if !errors.Is(err, leaseErr) {
		t.Fatalf("lease error not preserved: %v", err)
	}
	if calls != 1 {
		t.Fatalf("lease calls = %d", calls)
	}
	if _, err := New(Config{}); err == nil {
		t.Fatal("New accepted a missing lease guard")
	}
}

func TestFilesReadOnlyApprovedCSV(t *testing.T) {
	volumes := newVolumes(t)
	putFile(t, volumes, "data/input.csv", "name,amount\nalpha,1\n")
	broker := newBroker(t, Config{Volumes: volumes})

	scope := testScope(SkillCSVSummary)
	scope.SourcePath = "data/input.csv"
	payload, err := call(t, broker, scope, ToolFilesRead, "step", `{}`)
	if err != nil {
		t.Fatal(err)
	}
	if payload["content"] != "name,amount\nalpha,1\n" {
		t.Fatalf("content = %q", payload["content"])
	}

	for _, bad := range []string{"../secret.csv", "/etc/passwd.csv", "data/../secret.csv", "data/input.txt", "data\\input.csv", "data//input.csv", "data/"} {
		scope.SourcePath = bad
		if _, err := call(t, broker, scope, ToolFilesRead, "step", `{}`); !errors.Is(err, ErrInvalidScope) {
			t.Errorf("path %q accepted or wrong error: %v", bad, err)
		}
	}
	scope.SourcePath = "missing.csv"
	if _, err := call(t, broker, scope, ToolFilesRead, "step", `{}`); err == nil || !errors.Is(err, nodeagent.ErrNotFound) {
		t.Errorf("missing file error: %v", err)
	}
}

func TestFilesReadIsBoundedAndUTF8(t *testing.T) {
	volumes := newVolumes(t)
	putFile(t, volumes, "big.csv", strings.Repeat("a", maxContentBytes+1))
	broker := newBroker(t, Config{Volumes: volumes})
	scope := testScope(SkillCSVSummary)
	scope.SourcePath = "big.csv"
	if _, err := call(t, broker, scope, ToolFilesRead, "step", `{}`); !errors.Is(err, ErrInvalidArgs) {
		t.Fatalf("oversized file: %v", err)
	}

	putFile(t, volumes, "binary.csv", string([]byte{0xff, 0xfe, 0x00}))
	scope.SourcePath = "binary.csv"
	if _, err := call(t, broker, scope, ToolFilesRead, "step", `{}`); !errors.Is(err, ErrInvalidArgs) {
		t.Fatalf("non-UTF-8 file: %v", err)
	}
}

func TestFilesWriteIsStableAndNeverOverwrites(t *testing.T) {
	volumes := newVolumes(t)
	broker := newBroker(t, Config{Volumes: volumes})
	scope := testScope(SkillCSVSummary)
	scope.SourcePath = "input.csv"

	payload, err := call(t, broker, scope, ToolFilesWrite, "summarize", `{"markdown":"# Summary\n\nrows"}`)
	if err != nil {
		t.Fatal(err)
	}
	if payload["path"] != "agent-runs/run-1.md" {
		t.Fatalf("path = %v", payload["path"])
	}
	if got := string(volumes.Files["vol-1"]["agent-runs/run-1.md"]); got != "# Summary\n\nrows" {
		t.Fatalf("artifact = %q", got)
	}

	// A replay with identical bytes verifies the digest and succeeds.
	payload, err = call(t, broker, scope, ToolFilesWrite, "summarize", `{"markdown":"# Summary\n\nrows"}`)
	if err != nil {
		t.Fatalf("idempotent write: %v", err)
	}
	if payload["path"] != "agent-runs/run-1.md" {
		t.Fatalf("replay path = %v", payload["path"])
	}

	// Different bytes are a conflict, and the existing artifact is untouched.
	if _, err := call(t, broker, scope, ToolFilesWrite, "summarize", `{"markdown":"# Different"}`); !errors.Is(err, ErrArtifactConflict) {
		t.Fatalf("conflicting write: %v", err)
	}
	if got := string(volumes.Files["vol-1"]["agent-runs/run-1.md"]); got != "# Summary\n\nrows" {
		t.Fatalf("artifact overwritten: %q", got)
	}

	for _, args := range []string{`{}`, `{"markdown":"   "}`, `{"markdown":"x","path":"../escape.md"}`, `{"markdown":`} {
		if _, err := call(t, broker, scope, ToolFilesWrite, "summarize", args); !errors.Is(err, ErrInvalidArgs) {
			t.Errorf("args %q: %v", args, err)
		}
	}
}

func TestMailSendReplaysWithoutDuplicatesOrRetries(t *testing.T) {
	scope := testScope(SkillDailyBrief)
	scope.Recipient = "owner@example.com"
	journal := newFakeJournal()
	mailer := &fakeMailer{status: "sent"}
	broker := newBroker(t, Config{
		Mailer: mailer, Journal: journal.journal(), Recipient: "owner@example.com",
	})

	payload, err := call(t, broker, scope, ToolMailSend, "deliver", `{"markdown":"# Brief"}`)
	if err != nil {
		t.Fatal(err)
	}
	if payload["status"] != "sent" || mailer.count() != 1 {
		t.Fatalf("first send = %v, calls = %d", payload, mailer.count())
	}
	if mailer.recipient != scope.Recipient || mailer.subject != "七曜巡星 · AI" || mailer.markdown != "# Brief" {
		t.Fatalf("mail fields = %q %q %q", mailer.recipient, mailer.subject, mailer.markdown)
	}
	if state := journal.state(scope, "deliver"); state != DeliverySent {
		t.Fatalf("journal state = %q", state)
	}

	payload, err = call(t, broker, scope, ToolMailSend, "deliver", `{"markdown":"# Brief"}`)
	if err != nil {
		t.Fatal(err)
	}
	if payload["status"] != "sent" || mailer.count() != 1 {
		t.Fatalf("replay = %v, calls = %d", payload, mailer.count())
	}

	// Explicit failure also replays deterministically without a resend.
	failedJournal := newFakeJournal()
	failedMailer := &fakeMailer{status: "failed"}
	failedBroker := newBroker(t, Config{
		Mailer: failedMailer, Journal: failedJournal.journal(), Recipient: "owner@example.com",
	})
	for i := 0; i < 2; i++ {
		payload, err := call(t, failedBroker, scope, ToolMailSend, "deliver", `{"markdown":"# Brief"}`)
		if err != nil || payload["status"] != "failed" {
			t.Fatalf("failed replay %d = %v, %v", i, payload, err)
		}
	}
	if failedMailer.count() != 1 {
		t.Fatalf("failed mail resent: %d", failedMailer.count())
	}
	if state := failedJournal.state(scope, "deliver"); state != DeliveryFailed {
		t.Fatalf("failed journal state = %q", state)
	}
}

func TestMailSendUnknownNeverResends(t *testing.T) {
	scope := testScope(SkillDailyBrief)
	scope.Recipient = "owner@example.com"
	journal := newFakeJournal()
	mailer := &fakeMailer{status: "unknown"}
	broker := newBroker(t, Config{
		Mailer: mailer, Journal: journal.journal(), Recipient: "owner@example.com",
	})

	for i := 0; i < 2; i++ {
		_, err := call(t, broker, scope, ToolMailSend, "deliver", `{"markdown":"# Brief"}`)
		if !errors.Is(err, ErrDeliveryUnknown) {
			t.Fatalf("unknown attempt %d: %v", i, err)
		}
	}
	if mailer.count() != 1 {
		t.Fatalf("unknown outcome resent: %d", mailer.count())
	}
	if state := journal.state(scope, "deliver"); state != DeliveryUnknown {
		t.Fatalf("journal state = %q", state)
	}

	// A pre-existing in-flight intent is treated as unknown and is not retried.
	pending := newFakeJournal()
	pending.states[journalKey(scope, "deliver")] = DeliverySending
	pendingMailer := &fakeMailer{status: "sent"}
	pendingBroker := newBroker(t, Config{
		Mailer: pendingMailer, Journal: pending.journal(), Recipient: "owner@example.com",
	})
	if _, err := call(t, pendingBroker, scope, ToolMailSend, "deliver", `{"markdown":"# Brief"}`); !errors.Is(err, ErrDeliveryUnknown) {
		t.Fatalf("pending intent: %v", err)
	}
	if pendingMailer.count() != 0 {
		t.Fatalf("pending intent resent: %d", pendingMailer.count())
	}
}

func TestMailSendValidatesRecipientKeyAndJournal(t *testing.T) {
	scope := testScope(SkillDailyBrief)
	scope.Recipient = "attacker@example.com"
	journal := newFakeJournal()
	mailer := &fakeMailer{status: "sent"}
	broker := newBroker(t, Config{
		Mailer: mailer, Journal: journal.journal(), Recipient: "owner@example.com",
	})
	if _, err := call(t, broker, scope, ToolMailSend, "deliver", `{"markdown":"# Brief"}`); !errors.Is(err, ErrInvalidScope) {
		t.Fatalf("unconfigured recipient: %v", err)
	}
	if mailer.count() != 0 || journal.callsCount() != 0 {
		t.Fatal("recipient mismatch reached dependencies")
	}

	scope.Recipient = "owner@example.com"
	for _, key := range []string{"", " bad", "../x"} {
		if _, err := call(t, broker, scope, ToolMailSend, key, `{"markdown":"# Brief"}`); !errors.Is(err, ErrInvalidArgs) {
			t.Errorf("key %q: %v", key, err)
		}
	}
	if mailer.count() != 0 || journal.callsCount() != 0 {
		t.Fatal("invalid key reached dependencies")
	}

	if _, err := New(Config{Mailer: mailer, Recipient: "owner@example.com"}); err == nil {
		t.Fatal("New accepted mail without a journal")
	}
}

func TestMailSendFinishFailureReturnsUnknown(t *testing.T) {
	scope := testScope(SkillDailyBrief)
	scope.Recipient = "owner@example.com"
	journal := Journal{
		Acquire: func(context.Context, Scope, string) (DeliveryState, bool, error) {
			return DeliverySending, true, nil
		},
		Finish: func(_ context.Context, _ Scope, _ string, _ DeliveryState, _ string) error {
			return errors.New("database unavailable")
		},
	}
	mailer := &fakeMailer{status: "sent"}
	broker := newBroker(t, Config{Mailer: mailer, Journal: journal, Recipient: "owner@example.com"})
	if _, err := call(t, broker, scope, ToolMailSend, "deliver", `{"markdown":"# Brief"}`); !errors.Is(err, ErrDeliveryUnknown) {
		t.Fatalf("finish failure: %v", err)
	}
	if mailer.count() != 1 {
		t.Fatalf("unexpected mailer calls %d", mailer.count())
	}
}

func TestMailSendFinishIsBounded(t *testing.T) {
	previous := finishDeliveryTimeout
	finishDeliveryTimeout = 50 * time.Millisecond
	defer func() { finishDeliveryTimeout = previous }()

	scope := testScope(SkillDailyBrief)
	scope.Recipient = "owner@example.com"
	release := make(chan struct{})
	defer close(release)
	journal := Journal{
		Acquire: func(context.Context, Scope, string) (DeliveryState, bool, error) {
			return DeliverySending, true, nil
		},
		Finish: func(ctx context.Context, _ Scope, _ string, _ DeliveryState, _ string) error {
			if _, ok := ctx.Deadline(); !ok {
				t.Error("journal finish context has no deadline")
			}
			<-release // A database call that ignores cancellation.
			return nil
		},
	}
	mailer := &fakeMailer{status: "sent"}
	broker := newBroker(t, Config{Mailer: mailer, Journal: journal, Recipient: "owner@example.com"})

	started := time.Now()
	if _, err := call(t, broker, scope, ToolMailSend, "deliver", `{"markdown":"# Brief"}`); !errors.Is(err, ErrDeliveryUnknown) {
		t.Fatalf("hung journal write: %v", err)
	}
	if elapsed := time.Since(started); elapsed > 2*time.Second {
		t.Fatalf("hung journal write pinned the call for %s", elapsed)
	}
	if mailer.count() != 1 {
		t.Fatalf("mailer calls = %d", mailer.count())
	}
}

func TestMailLogsNeverContainContentOrRecipient(t *testing.T) {
	scope := testScope(SkillDailyBrief)
	scope.Recipient = "owner@example.com"
	journal := newFakeJournal()
	mailer := &fakeMailer{status: "sent"}
	var logs bytes.Buffer
	broker := newBroker(t, Config{
		Mailer: mailer, Journal: journal.journal(), Recipient: "owner@example.com",
		Logger: slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})),
	})
	if _, err := call(t, broker, scope, ToolMailSend, "deliver", `{"markdown":"SECRET-BODY"}`); err != nil {
		t.Fatal(err)
	}
	for _, forbidden := range []string{"SECRET-BODY", "owner@example.com"} {
		if strings.Contains(logs.String(), forbidden) {
			t.Fatalf("logs leak %q: %s", forbidden, logs.String())
		}
	}
	if !strings.Contains(logs.String(), "state=sent") {
		t.Fatalf("logs missing state: %s", logs.String())
	}
}

type gatewayCall struct {
	mu            sync.Mutex
	authorization string
	payload       gatewayRequest
}

func (g *gatewayCall) set(authorization string, payload gatewayRequest) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.authorization, g.payload = authorization, payload
}

func (g *gatewayCall) snapshot() (string, gatewayRequest) {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.authorization, g.payload
}

func newGateway(t *testing.T, status int, content string, seen *gatewayCall) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" || r.Method != http.MethodPost {
			t.Errorf("unexpected gateway request %s %s", r.Method, r.URL.Path)
		}
		if seen != nil {
			var payload gatewayRequest
			if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&payload); err != nil {
				t.Errorf("decode gateway payload: %v", err)
			}
			seen.set(r.Header.Get("Authorization"), payload)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		if status >= 300 {
			fmt.Fprint(w, `{"code":"budget_exceeded","message":"budget exhausted"}`)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []any{map[string]any{"message": map[string]any{"role": "assistant", "content": content}}},
			"usage":   map[string]any{"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
		})
	}))
}

func TestModelSummarizeUsesConfiguredGatewayCapability(t *testing.T) {
	seen := &gatewayCall{}
	server := newGateway(t, http.StatusOK, "  condensed  ", seen)
	defer server.Close()
	var tokenScope Scope
	broker := newBroker(t, Config{
		GatewayURL:   server.URL + "/",
		GatewayModel: "deos-fast",
		GatewayToken: func(_ context.Context, scope Scope) (string, error) {
			tokenScope = scope
			return "run-token", nil
		},
	})
	scope := testScope(SkillDailyBrief)
	payload, err := call(t, broker, scope, ToolModelSummarize, "summarize", `{"content":"row one","topic":"AI"}`)
	if err != nil {
		t.Fatal(err)
	}
	if payload["content"] != "condensed" {
		t.Fatalf("summary = %v", payload["content"])
	}
	authorization, request := seen.snapshot()
	if authorization != "Bearer run-token" || request.Model != "deos-fast" ||
		request.MaxTokens != defaultMaxOutputTokens || request.Temperature != 0 ||
		request.Stream {
		t.Fatalf("gateway request = %+v", request)
	}
	if len(request.Messages) != 2 || !strings.Contains(request.Messages[1].Content, "row one") ||
		!strings.Contains(request.Messages[1].Content, "AI") {
		t.Fatalf("messages = %+v", request.Messages)
	}
	if tokenScope.RunID != scope.RunID || tokenScope.OrgID != scope.OrgID {
		t.Fatalf("token scope = %+v", tokenScope)
	}
}

func TestModelSummarizeOfficialGatewayScopesBillingKey(t *testing.T) {
	var mu sync.Mutex
	var keys []string
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Internal-Token") != "fixture-token" || r.Header.Get("X-Tenant-ID") != "org-1" ||
			r.Header.Get("X-Subject-ID") != "owner-1" || r.Header.Get("Authorization") != "" {
			t.Error("official gateway did not receive the frozen owner and tenant scope")
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.Method + " " + r.URL.Path {
		case "GET /internal/v1/official/models":
			_, _ = io.WriteString(w, `{"models":[{"id":"fixture-summary","enabled":true,"maxOutputTokens":256,"capabilities":["chat"]}]}`)
		case "POST /internal/v1/official/model-invocations":
			mu.Lock()
			keys = append(keys, r.Header.Get("Idempotency-Key"))
			mu.Unlock()
			body, _ := io.ReadAll(r.Body)
			if !bytes.Contains(body, []byte("feed item to summarize")) {
				t.Error("official turn dropped the source content")
			}
			_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"Fixture digest"},"finish_reason":"stop"}]}`)
		default:
			t.Errorf("unexpected gateway route %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer gateway.Close()
	client, err := dialogofficial.New(gateway.URL, "fixture-token", "fixture-summary")
	if err != nil {
		t.Fatal(err)
	}
	broker := newBroker(t, Config{OfficialModel: client})
	for _, runID := range []string{"run-1", "run-1", "run-2"} {
		scope := testScope(SkillDailyBrief)
		scope.RunID = runID
		result, err := call(t, broker, scope, ToolModelSummarize, "model.summarize", `{"topic":"AI","content":"feed item to summarize"}`)
		if err != nil || result["content"] != "Fixture digest" {
			t.Fatalf("run %s: result = %v, err = %v", runID, result, err)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if len(keys) != 3 || keys[0] == "" || keys[0] != keys[1] || keys[0] == keys[2] {
		t.Fatalf("official billing keys = %v; want a stable retry key and a distinct key for another run", keys)
	}
}

func TestOfficialSummarizeRejectsRedirectAndLegacyFallback(t *testing.T) {
	outside := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("redirect target received a request")
	}))
	defer outside.Close()
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/v1/official/models" {
			t.Errorf("unexpected gateway route %s", r.URL.Path)
		}
		http.Redirect(w, r, outside.URL, http.StatusTemporaryRedirect)
	}))
	defer gateway.Close()
	client, err := dialogofficial.New(gateway.URL, "fixture-token", "fixture-summary")
	if err != nil {
		t.Fatal(err)
	}
	broker := newBroker(t, Config{OfficialModel: client})
	_, err = call(t, broker, testScope(SkillDailyBrief), ToolModelSummarize, "model.summarize", `{"topic":"AI","content":"fixture"}`)
	var official *dialogofficial.Error
	if !errors.As(err, &official) || official.Code != dialogofficial.CodeRedirectDenied {
		t.Fatalf("summarize error = %v, want official redirect rejection", err)
	}
}

func TestModelSummarizeRejectsBadInputAndGatewayErrors(t *testing.T) {
	server := newGateway(t, http.StatusTooManyRequests, "", nil)
	defer server.Close()
	broker := newBroker(t, Config{
		GatewayURL: server.URL, GatewayModel: "deos-fast",
		GatewayToken: func(context.Context, Scope) (string, error) { return "run-token", nil },
	})
	scope := testScope(SkillDailyBrief)

	for _, args := range []string{`{}`, `{"content":"","topic":"AI"}`, `{"content":"x","topic":""}`, `{"content":"x","topic":"AI","url":"https://evil"}`, `{"content":"` + strings.Repeat("x", maxContentBytes+1) + `","topic":"AI"}`} {
		if _, err := call(t, broker, scope, ToolModelSummarize, "summarize", args); !errors.Is(err, ErrInvalidArgs) {
			t.Errorf("args rejected with %v", err)
		}
	}
	// model.summarize keeps its own topic requirement even when a no-topic
	// csv-summary scope passes validation.
	csvScope := testScope(SkillCSVSummary)
	csvScope.Topic = ""
	if _, err := call(t, broker, csvScope, ToolModelSummarize, "summarize", `{"content":"x","topic":""}`); !errors.Is(err, ErrInvalidArgs) {
		t.Errorf("csv-summary summarize without topic: %v", err)
	}
	_, gatewayErr := call(t, broker, scope, ToolModelSummarize, "summarize", `{"content":"x","topic":"AI"}`)
	if gatewayErr == nil || !strings.Contains(gatewayErr.Error(), "budget_exceeded") {
		t.Fatalf("gateway error: %v", gatewayErr)
	}
	if strings.Contains(gatewayErr.Error(), "budget exhausted") {
		t.Fatalf("gateway error leaks the upstream message: %v", gatewayErr)
	}

	tokenErr := errors.New("capability unavailable")
	noToken := newBroker(t, Config{
		GatewayURL: server.URL, GatewayModel: "deos-fast",
		GatewayToken: func(context.Context, Scope) (string, error) { return "", tokenErr },
	})
	if _, err := call(t, noToken, scope, ToolModelSummarize, "summarize", `{"content":"x","topic":"AI"}`); !errors.Is(err, tokenErr) {
		t.Fatalf("token error: %v", err)
	}

	if _, err := New(Config{GatewayURL: server.URL}); err == nil {
		t.Fatal("New accepted a partial gateway configuration")
	}
	if _, err := New(Config{GatewayURL: "ftp://gateway", GatewayModel: "m", GatewayToken: func(context.Context, Scope) (string, error) { return "t", nil }}); err == nil {
		t.Fatal("New accepted a non-http gateway")
	}
}

func TestModelSummarizeNeverLeaksUpstreamOrTransportErrors(t *testing.T) {
	const secret = "sk-live-provider-secret"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadGateway)
		fmt.Fprintf(w, `{"code":"provider_private_code","message":"upstream rejected %s via https://internal.example/key"}`, secret)
	}))
	defer server.Close()
	broker := newBroker(t, Config{
		GatewayURL: server.URL, GatewayModel: "deos-fast",
		GatewayToken: func(context.Context, Scope) (string, error) { return "run-token", nil },
	})
	_, err := broker.Call(context.Background(), testScope(SkillDailyBrief), ToolModelSummarize, "summarize", json.RawMessage(`{"content":"x","topic":"AI"}`))
	if err == nil {
		t.Fatal("non-allowlisted upstream error was accepted")
	}
	for _, forbidden := range []string{secret, "provider_private_code", "upstream rejected", "internal.example"} {
		if strings.Contains(err.Error(), forbidden) {
			t.Fatalf("error leaks %q: %v", forbidden, err)
		}
	}
	if !strings.Contains(err.Error(), "HTTP 502") {
		t.Fatalf("error missing the status: %v", err)
	}

	// A transport failure wraps the request URL in *url.Error.
	closed := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	closedURL := closed.URL
	closed.Close()
	unreachable := newBroker(t, Config{
		GatewayURL: closedURL, GatewayModel: "deos-fast",
		GatewayToken: func(context.Context, Scope) (string, error) { return "run-token", nil },
	})
	_, err = unreachable.Call(context.Background(), testScope(SkillDailyBrief), ToolModelSummarize, "summarize", json.RawMessage(`{"content":"x","topic":"AI"}`))
	if err == nil {
		t.Fatal("transport failure was accepted")
	}
	if strings.Contains(err.Error(), closedURL) || strings.Contains(err.Error(), "127.0.0.1") {
		t.Fatalf("transport error leaks the request URL: %v", err)
	}
}

func TestSourcesReadUsesOnlyConfiguredFeeds(t *testing.T) {
	var mu sync.Mutex
	var requests []string
	feed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		requests = append(requests, r.URL.Path)
		mu.Unlock()
		switch r.URL.Path {
		case "/feed":
			fmt.Fprint(w, `<rss version="2.0"><channel>
				<item><title>AI update</title><link>https://news.example/ai</link><description>Useful AI news.</description></item>
			</channel></rss>`)
		case "/redirect":
			http.Redirect(w, r, "/target", http.StatusFound)
		default:
			http.Error(w, "unexpected", http.StatusNotFound)
		}
	}))
	defer feed.Close()

	broker := newBroker(t, Config{
		SourcesJSON: fmt.Sprintf(`[{"name":"Operator wire","url":"%s/feed"}]`, feed.URL),
		AllowHTTP:   true,
	})
	payload, err := call(t, broker, testScope(SkillDailyBrief), ToolSourcesRead, "step", `{}`)
	if err != nil {
		t.Fatal(err)
	}
	content, _ := payload["content"].(string)
	for _, want := range []string{"AI update", "Useful AI news.", "Operator wire", "每日简报 · AI"} {
		if !strings.Contains(content, want) {
			t.Errorf("digest missing %q: %s", want, content)
		}
	}
	if _, err := call(t, broker, testScope(SkillDailyBrief), ToolSourcesRead, "step", `{"url":"`+feed.URL+`/feed"}`); !errors.Is(err, ErrInvalidArgs) {
		t.Fatalf("runner URL accepted: %v", err)
	}
	mu.Lock()
	seenPaths := append([]string(nil), requests...)
	mu.Unlock()
	for _, path := range seenPaths {
		if path != "/feed" {
			t.Fatalf("broker requested an unconfigured path %q", path)
		}
	}

	redirect := newBroker(t, Config{
		SourcesJSON: fmt.Sprintf(`[{"name":"Redirect wire","url":"%s/redirect"}]`, feed.URL),
		AllowHTTP:   true,
	})
	if _, err := call(t, redirect, testScope(SkillDailyBrief), ToolSourcesRead, "step", `{}`); err == nil {
		t.Fatal("redirected feed was accepted")
	}

	if _, err := call(t, newBroker(t, Config{}), testScope(SkillDailyBrief), ToolSourcesRead, "step", `{}`); !errors.Is(err, ErrToolUnavailable) {
		t.Fatalf("unconfigured sources: %v", err)
	}
}

func TestLeaseIsRecheckedBeforeSideEffects(t *testing.T) {
	leaseErr := errors.New("lease revoked")
	checks := 0
	volumes := newVolumes(t)
	broker := newBroker(t, Config{
		Volumes: volumes,
		CheckLease: func(context.Context, Scope) error {
			checks++
			if checks >= 2 {
				return leaseErr
			}
			return nil
		},
	})
	scope := testScope(SkillCSVSummary)
	if _, err := call(t, broker, scope, ToolFilesWrite, "summary", `{"markdown":"# Summary"}`); !errors.Is(err, leaseErr) {
		t.Fatalf("write lease recheck: %v", err)
	}
	if _, ok := volumes.Files["vol-1"]["agent-runs/run-1.md"]; ok {
		t.Fatal("artifact written after lease revocation")
	}
}

func TestToolsForSkillIsACopy(t *testing.T) {
	tools := ToolsForSkill(SkillDailyBrief)
	if len(tools) != 4 || tools[0] != ToolSourcesRead {
		t.Fatalf("tools = %v", tools)
	}
	tools[0] = "mutated"
	if !Allowed(SkillDailyBrief, ToolSourcesRead) {
		t.Fatal("allowlist was mutated")
	}
	if ToolsForSkill("unknown") != nil {
		t.Fatal("unknown skill has tools")
	}
}
