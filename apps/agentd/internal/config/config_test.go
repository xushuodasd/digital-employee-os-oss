package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func validConfigMap(t *testing.T) map[string]any {
	t.Helper()
	return map[string]any{
		"tenantId":    "org-a",
		"employeeSet": "default",
		"httpAddr":    "127.0.0.1:18081",
		"cacheDir":    filepath.Join(t.TempDir(), "cache"),
		"tenantToken": map[string]any{
			"value":     "tenant-token-value",
			"expiresAt": time.Now().Add(time.Hour).UTC().Format(time.RFC3339),
		},
		"employees": []map[string]any{
			{
				"id":          "bid-analyst",
				"name":        "标讯分析师",
				"description": "分析标讯",
				"skills":      []string{"bid-summary"},
			},
		},
		"skills": []map[string]any{
			{
				"id":          "bid-summary",
				"name":        "标讯摘要",
				"description": "生成摘要",
				"prompt":      "你是一名招投标分析师",
			},
		},
	}
}

func writeConfig(t *testing.T, value any) string {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatalf("marshal config: %v", err)
	}
	path := filepath.Join(t.TempDir(), "agentd.json")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}
	return path
}

func TestLoadValid(t *testing.T) {
	path := writeConfig(t, validConfigMap(t))
	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if cfg.TenantID != "org-a" || cfg.EmployeeSet != "default" {
		t.Fatalf("unexpected tenant fields: %+v", cfg)
	}
	if len(cfg.Employees) != 1 || len(cfg.Skills) != 1 {
		t.Fatalf("unexpected manifest: %+v", cfg)
	}
	if cfg.TenantToken.Value != "tenant-token-value" {
		t.Fatalf("token not loaded")
	}
}

func TestLoadDefaults(t *testing.T) {
	value := validConfigMap(t)
	delete(value, "employeeSet")
	delete(value, "cacheDir")
	path := writeConfig(t, value)
	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if cfg.EmployeeSet != "default" || cfg.CacheDir != ".agentd-cache" {
		t.Fatalf("defaults not applied: %+v", cfg)
	}
}

func TestLoadEnvOverrides(t *testing.T) {
	value := validConfigMap(t)
	value["tenantToken"].(map[string]any)["value"] = ""
	value["httpAddr"] = "127.0.0.1:18081"
	path := writeConfig(t, value)

	expiresAt := time.Now().Add(2 * time.Hour).UTC().Truncate(time.Second)
	t.Setenv("AGENTD_TENANT_TOKEN", "env-token")
	t.Setenv("AGENTD_HTTP_ADDR", "localhost:19001")
	t.Setenv("AGENTD_TOKEN_EXPIRES_AT", expiresAt.Format(time.RFC3339))

	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if cfg.TenantToken.Value != "env-token" {
		t.Fatalf("token env override failed: %q", cfg.TenantToken.Value)
	}
	if cfg.HTTPAddr != "localhost:19001" {
		t.Fatalf("http addr env override failed: %q", cfg.HTTPAddr)
	}
	if !cfg.TenantToken.ExpiresAt.Equal(expiresAt) {
		t.Fatalf("expiry env override failed: %s", cfg.TenantToken.ExpiresAt)
	}
}

func TestLoadInvalid(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(map[string]any)
	}{
		{"missing tenant", func(value map[string]any) { delete(value, "tenantId") }},
		{"non loopback", func(value map[string]any) { value["httpAddr"] = "0.0.0.0:8080" }},
		{"bad port", func(value map[string]any) { value["httpAddr"] = "127.0.0.1:not-a-port" }},
		{"missing token", func(value map[string]any) {
			value["tenantToken"].(map[string]any)["value"] = ""
		}},
		{"expired token", func(value map[string]any) {
			value["tenantToken"].(map[string]any)["expiresAt"] = time.Now().Add(-time.Minute).UTC().Format(time.RFC3339)
		}},
		{"no skills", func(value map[string]any) { value["skills"] = []map[string]any{} }},
		{"no employees", func(value map[string]any) { value["employees"] = []map[string]any{} }},
		{"duplicate skill", func(value map[string]any) {
			skills := value["skills"].([]map[string]any)
			value["skills"] = append(skills, skills[0])
		}},
		{"unknown employee skill", func(value map[string]any) {
			employees := value["employees"].([]map[string]any)
			employees[0]["skills"] = []string{"missing"}
		}},
		{"invalid skill id", func(value map[string]any) {
			skills := value["skills"].([]map[string]any)
			skills[0]["id"] = "Bad_ID"
		}},
		{"empty prompt", func(value map[string]any) {
			skills := value["skills"].([]map[string]any)
			skills[0]["prompt"] = "  "
		}},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			value := validConfigMap(t)
			testCase.mutate(value)
			if _, err := Load(writeConfig(t, value)); err == nil {
				t.Fatal("expected validation error")
			}
		})
	}
}

func TestLoadUnknownField(t *testing.T) {
	value := validConfigMap(t)
	value["unexpected"] = true
	if _, err := Load(writeConfig(t, value)); err == nil || !strings.Contains(err.Error(), "unknown field") {
		t.Fatalf("expected unknown field error, got %v", err)
	}
}

func TestLoadMissingFile(t *testing.T) {
	if _, err := Load(filepath.Join(t.TempDir(), "missing.json")); err == nil {
		t.Fatal("expected missing file error")
	}
}
