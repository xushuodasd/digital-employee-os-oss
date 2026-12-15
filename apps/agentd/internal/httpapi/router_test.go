package httpapi

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/deos/agentd/internal/agent"
	"github.com/deos/agentd/internal/config"
)

const testToken = "tenant-secret-token-value"

func testAgent(t *testing.T, expiresAt time.Time) *agent.Agent {
	t.Helper()
	cfg := config.Config{
		TenantID:    "org-a",
		EmployeeSet: "default",
		HTTPAddr:    "127.0.0.1:18081",
		CacheDir:    t.TempDir(),
		TenantToken: config.TokenConfig{Value: testToken, ExpiresAt: expiresAt},
		Employees: []config.Employee{
			{ID: "bid-analyst", Name: "标讯分析师", Description: "分析标讯", Skills: []string{"bid-summary"}},
		},
		Skills: []config.Skill{
			{ID: "bid-summary", Name: "标讯摘要", Description: "生成摘要", Prompt: "SECRET-PROMPT-CONTENT"},
		},
	}
	instance, err := agent.New(cfg)
	if err != nil {
		t.Fatalf("new agent: %v", err)
	}
	return instance
}

func testServer(t *testing.T, instance *agent.Agent) *httptest.Server {
	t.Helper()
	router := NewRouter(slog.New(slog.NewTextHandler(io.Discard, nil)), instance)
	server := httptest.NewServer(router)
	t.Cleanup(server.Close)
	return server
}

func getBody(t *testing.T, url string) (int, []byte) {
	t.Helper()
	response, err := http.Get(url)
	if err != nil {
		t.Fatalf("get %s: %v", url, err)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	return response.StatusCode, body
}

func TestHealthReadyInfoManifest(t *testing.T) {
	instance := testAgent(t, time.Now().Add(time.Hour))
	server := testServer(t, instance)

	status, body := getBody(t, server.URL+"/healthz")
	if status != http.StatusOK || !strings.Contains(string(body), `"ok"`) {
		t.Fatalf("healthz = %d %s", status, body)
	}

	status, body = getBody(t, server.URL+"/readyz")
	if status != http.StatusOK || !strings.Contains(string(body), `"ready"`) {
		t.Fatalf("readyz = %d %s", status, body)
	}

	status, body = getBody(t, server.URL+"/v1/info")
	if status != http.StatusOK {
		t.Fatalf("info = %d", status)
	}
	var info agent.Info
	if err := json.Unmarshal(body, &info); err != nil {
		t.Fatalf("decode info: %v", err)
	}
	if info.TenantID != "org-a" || !info.Ready || info.Skills != 1 || info.Cache.Entries == 0 {
		t.Fatalf("unexpected info: %+v", info)
	}
	if strings.Contains(string(body), testToken) {
		t.Fatal("info leaked tenant token")
	}

	status, body = getBody(t, server.URL+"/v1/manifest")
	if status != http.StatusOK {
		t.Fatalf("manifest = %d", status)
	}
	var manifest agent.Manifest
	if err := json.Unmarshal(body, &manifest); err != nil {
		t.Fatalf("decode manifest: %v", err)
	}
	if len(manifest.Skills) != 1 || manifest.Skills[0].PromptDigest == "" {
		t.Fatalf("unexpected manifest: %+v", manifest)
	}
	if strings.Contains(string(body), "SECRET-PROMPT-CONTENT") || strings.Contains(string(body), testToken) {
		t.Fatal("manifest leaked content")
	}

	status, body = getBody(t, server.URL+"/v1/unknown")
	if status != http.StatusNotFound || !strings.Contains(string(body), "NOT_FOUND") {
		t.Fatalf("unknown path = %d %s", status, body)
	}
}

func TestReadyzReportsExpiredToken(t *testing.T) {
	instance := testAgent(t, time.Now().Add(-time.Minute))
	server := testServer(t, instance)

	status, body := getBody(t, server.URL+"/readyz")
	if status != http.StatusServiceUnavailable {
		t.Fatalf("readyz = %d %s", status, body)
	}
	if !strings.Contains(string(body), "tenant_token_expired") {
		t.Fatalf("expected expiry reason, got %s", body)
	}

	status, _ = getBody(t, server.URL+"/healthz")
	if status != http.StatusOK {
		t.Fatalf("healthz should stay live, got %d", status)
	}
}
