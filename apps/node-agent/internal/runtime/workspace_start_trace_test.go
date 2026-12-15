package runtime

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"
)

const workspaceStartTraceMessage = "workspace container start trace"

type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (b *lockedBuffer) Write(data []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.b.Write(data)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.b.String()
}

func decodeJSONLogLines(t *testing.T, text string) []map[string]any {
	t.Helper()
	entries := make([]map[string]any, 0)
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var entry map[string]any
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("decode log line %q: %v", line, err)
		}
		entries = append(entries, entry)
	}
	return entries
}

func findWorkspaceStartTrace(t *testing.T, text string) map[string]any {
	t.Helper()
	for _, entry := range decodeJSONLogLines(t, text) {
		if entry["msg"] == workspaceStartTraceMessage {
			return entry
		}
	}
	t.Fatalf("workspace start trace not found in logs: %s", text)
	return nil
}

func numericField(t *testing.T, entry map[string]any, key string) float64 {
	t.Helper()
	value, ok := entry[key].(float64)
	if !ok {
		t.Fatalf("field %q is not numeric: %#v", key, entry[key])
	}
	return value
}

func isolatedContainerSpec(org string) Spec {
	spec := containerSpec(org, RestartNever)
	spec.Container.Network = ""
	spec.Container.NetworkPolicy = &NetworkPolicy{Mode: "isolated"}
	return spec
}

func TestTraceableWorkspaceStartExcludesNonWorkspaceStarts(t *testing.T) {
	if traceableWorkspaceStart(Spec{}) {
		t.Fatal("exec workload must not be traced")
	}
	browser := containerSpec("org-browser", RestartNever)
	browser.Container.BrowserSnapshot = true
	if traceableWorkspaceStart(browser) {
		t.Fatal("browser snapshot must not be traced")
	}
	if !traceableWorkspaceStart(containerSpec("org-workspace", RestartNever)) {
		t.Fatal("ordinary workspace container must be traced")
	}
}

func TestWorkspaceStartTraceEnabledRecordsStages(t *testing.T) {
	fake := newFakeContainerRuntime()
	fake.startDelay = 15 * time.Millisecond
	networks := &fakeNetworkManager{created: true, ensureDelay: 10 * time.Millisecond}
	logs := &lockedBuffer{}
	manager := newContainerTestManager(t, fake, func(opts *Options) {
		opts.Networks = networks
		opts.WorkspaceStartTrace = true
		opts.Logger = slog.New(slog.NewJSONHandler(logs, nil))
	})

	view, err := manager.Create(isolatedContainerSpec("org-trace"))
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if view.Status != StatusRunning {
		t.Fatalf("unexpected view: %+v", view)
	}

	trace := findWorkspaceStartTrace(t, logs.String())
	if trace["outcome"] != workspaceStartOutcomeStarted {
		t.Fatalf("outcome = %#v", trace["outcome"])
	}
	lockWait := numericField(t, trace, "lock_wait_ms")
	cniEnsure := numericField(t, trace, "cni_ensure_ms")
	containerStart := numericField(t, trace, "container_start_ms")
	total := numericField(t, trace, "total_ms")
	if lockWait < 0 || cniEnsure < 0 || containerStart < 0 || total < 0 {
		t.Fatalf("negative duration: %#v", trace)
	}
	if cniEnsure < 5 {
		t.Fatalf("cni_ensure_ms = %v, want measured delay", cniEnsure)
	}
	if containerStart < 5 {
		t.Fatalf("container_start_ms = %v, want measured delay", containerStart)
	}
	if total < cniEnsure || total < containerStart {
		t.Fatalf("total_ms = %v does not cover stage measurements: %#v", total, trace)
	}

	for _, key := range []string{"id", "org_id", "orgId", "app_id", "name", "image", "command", "path", "tenant"} {
		if _, exists := trace[key]; exists {
			t.Fatalf("trace leaked field %q: %#v", key, trace)
		}
	}
}

func TestWorkspaceStartTraceDisabledByDefault(t *testing.T) {
	fake := newFakeContainerRuntime()
	logs := &lockedBuffer{}
	manager := newContainerTestManager(t, fake, func(opts *Options) {
		opts.Networks = &fakeNetworkManager{created: true}
		opts.Logger = slog.New(slog.NewJSONHandler(logs, nil))
	})

	if _, err := manager.Create(isolatedContainerSpec("org-no-trace")); err != nil {
		t.Fatalf("create: %v", err)
	}
	for _, entry := range decodeJSONLogLines(t, logs.String()) {
		if entry["msg"] == workspaceStartTraceMessage {
			t.Fatalf("workspace start trace emitted while disabled: %#v", entry)
		}
	}
}
