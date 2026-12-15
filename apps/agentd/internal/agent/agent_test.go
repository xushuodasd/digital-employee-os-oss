package agent

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/deos/agentd/internal/config"
)

const testToken = "tenant-secret-token-value"

func testConfig(t *testing.T) config.Config {
	t.Helper()
	return config.Config{
		TenantID:    "org-a",
		EmployeeSet: "default",
		HTTPAddr:    "127.0.0.1:18081",
		CacheDir:    filepath.Join(t.TempDir(), "cache"),
		TenantToken: config.TokenConfig{
			Value:     testToken,
			ExpiresAt: time.Now().Add(time.Hour).UTC(),
		},
		Employees: []config.Employee{
			{
				ID:          "bid-analyst",
				Name:        "标讯分析师",
				Description: "分析标讯",
				Skills:      []string{"bid-summary"},
			},
		},
		Skills: []config.Skill{
			{
				ID:          "bid-summary",
				Name:        "标讯摘要",
				Description: "生成摘要",
				Prompt:      "SECRET-PROMPT-CONTENT",
			},
		},
	}
}

func TestNewWarmsCacheAndPersistsSnapshot(t *testing.T) {
	cfg := testConfig(t)
	instance, err := New(cfg)
	if err != nil {
		t.Fatalf("new agent: %v", err)
	}
	info := instance.Info(time.Now())
	if !info.Ready || info.ReadinessReason != "" {
		t.Fatalf("expected ready info: %+v", info)
	}
	if info.Cache.Entries != 3 || info.Cache.Bytes == 0 {
		t.Fatalf("unexpected cache stats: %+v", info.Cache)
	}

	manifest := instance.Manifest()
	if len(manifest.Skills) != 1 || manifest.Skills[0].PromptDigest == "" {
		t.Fatalf("unexpected manifest: %+v", manifest)
	}
	manifestJSON, err := json.Marshal(manifest)
	if err != nil {
		t.Fatalf("marshal manifest: %v", err)
	}
	if strings.Contains(string(manifestJSON), "SECRET-PROMPT-CONTENT") {
		t.Fatal("manifest leaked prompt content")
	}

	snapshotData, err := os.ReadFile(filepath.Join(cfg.CacheDir, snapshotFile))
	if err != nil {
		t.Fatalf("read snapshot: %v", err)
	}
	if strings.Contains(string(snapshotData), testToken) {
		t.Fatal("snapshot leaked tenant token")
	}
	if strings.Contains(string(snapshotData), "SECRET-PROMPT-CONTENT") {
		t.Fatal("snapshot leaked prompt content")
	}

	infoJSON, err := json.Marshal(info)
	if err != nil {
		t.Fatalf("marshal info: %v", err)
	}
	if strings.Contains(string(infoJSON), testToken) {
		t.Fatal("info leaked tenant token")
	}
}

func TestReadyHonoursTokenExpiry(t *testing.T) {
	cfg := testConfig(t)
	instance, err := New(cfg)
	if err != nil {
		t.Fatalf("new agent: %v", err)
	}
	now := time.Now()
	if ready, reason := instance.Ready(now); !ready || reason != "" {
		t.Fatalf("expected ready, got ready=%v reason=%q", ready, reason)
	}
	if ready, reason := instance.Ready(cfg.TenantToken.ExpiresAt.Add(time.Second)); ready || reason != "tenant_token_expired" {
		t.Fatalf("expected expired, got ready=%v reason=%q", ready, reason)
	}
}

func TestRSSIsReported(t *testing.T) {
	cfg := testConfig(t)
	instance, err := New(cfg)
	if err != nil {
		t.Fatalf("new agent: %v", err)
	}
	info := instance.Info(time.Now())
	t.Logf("agentd self max rss: %d bytes", info.RSSBytes)
	if info.RSSBytes < 0 {
		t.Fatalf("unexpected rss: %d", info.RSSBytes)
	}
}
