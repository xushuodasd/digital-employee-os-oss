package config

import (
	"encoding/base64"
	"slices"
	"strings"
	"testing"
	"time"
)

// resetWebAccessEnv clears the web access variables so each case starts from
// the documented defaults, independent of the developer's shell.
func resetWebAccessEnv(t *testing.T) {
	t.Helper()
	t.Setenv("DATABASE_URL", "postgres://example.test/deos")
	t.Setenv("JWT_SECRET", "test-signing-key")
	for _, key := range []string{
		"WEB_ACCESS_DISABLED",
		"WEB_FETCH_ALLOW_HTTP",
		"WEB_FETCH_ALLOWED_PORTS",
		"WEB_FETCH_MAX_BYTES",
		"WEB_FETCH_TIMEOUT",
		"WEB_FETCH_CONCURRENCY",
		"WEB_FETCH_DAILY_BYTES_PER_WORKSPACE",
		"WEB_SAVE_MAX_BYTES",
		"WEB_FETCH_USER_AGENT",
	} {
		t.Setenv(key, "")
	}
}

func TestWebAccessConfig(t *testing.T) {
	t.Run("defaults", func(t *testing.T) {
		resetWebAccessEnv(t)
		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.WebAccessDisabled {
			t.Errorf("WebAccessDisabled = true, want false")
		}
		if cfg.WebFetchAllowHTTP {
			t.Errorf("WebFetchAllowHTTP = true, want false")
		}
		if want := []int{80, 443}; !slices.Equal(cfg.WebFetchAllowedPorts, want) {
			t.Errorf("WebFetchAllowedPorts = %v, want %v", cfg.WebFetchAllowedPorts, want)
		}
		if want := int64(2 << 20); cfg.WebFetchMaxBytes != want {
			t.Errorf("WebFetchMaxBytes = %d, want %d", cfg.WebFetchMaxBytes, want)
		}
		if want := 10 * time.Second; cfg.WebFetchTimeout != want {
			t.Errorf("WebFetchTimeout = %v, want %v", cfg.WebFetchTimeout, want)
		}
		if want := 4; cfg.WebFetchConcurrency != want {
			t.Errorf("WebFetchConcurrency = %d, want %d", cfg.WebFetchConcurrency, want)
		}
		if want := int64(50 << 20); cfg.WebFetchDailyBytesPerWorkspace != want {
			t.Errorf("WebFetchDailyBytesPerWorkspace = %d, want %d", cfg.WebFetchDailyBytesPerWorkspace, want)
		}
		if want := int64(20 << 20); cfg.WebSaveMaxBytes != want {
			t.Errorf("WebSaveMaxBytes = %d, want %d", cfg.WebSaveMaxBytes, want)
		}
		if want := "DeosWebReader/1.0 (+https://deos.local/web-reader)"; cfg.WebFetchUserAgent != want {
			t.Errorf("WebFetchUserAgent = %q, want %q", cfg.WebFetchUserAgent, want)
		}
	})

	t.Run("overrides", func(t *testing.T) {
		resetWebAccessEnv(t)
		t.Setenv("WEB_ACCESS_DISABLED", "true")
		t.Setenv("WEB_FETCH_ALLOW_HTTP", "true")
		t.Setenv("WEB_FETCH_ALLOWED_PORTS", " 443, 80 ,443 ")
		t.Setenv("WEB_FETCH_MAX_BYTES", "1048576")
		t.Setenv("WEB_FETCH_TIMEOUT", "5s")
		t.Setenv("WEB_FETCH_CONCURRENCY", "8")
		t.Setenv("WEB_FETCH_DAILY_BYTES_PER_WORKSPACE", "1048576")
		t.Setenv("WEB_SAVE_MAX_BYTES", "1048576")
		t.Setenv("WEB_FETCH_USER_AGENT", "CustomReader/2.0")

		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if !cfg.WebAccessDisabled || !cfg.WebFetchAllowHTTP {
			t.Errorf("booleans = %v/%v, want true/true", cfg.WebAccessDisabled, cfg.WebFetchAllowHTTP)
		}
		if want := []int{443, 80}; !slices.Equal(cfg.WebFetchAllowedPorts, want) {
			t.Errorf("WebFetchAllowedPorts = %v, want %v", cfg.WebFetchAllowedPorts, want)
		}
		if cfg.WebFetchMaxBytes != 1048576 || cfg.WebFetchTimeout != 5*time.Second ||
			cfg.WebFetchConcurrency != 8 || cfg.WebFetchDailyBytesPerWorkspace != 1048576 ||
			cfg.WebSaveMaxBytes != 1048576 {
			t.Errorf("numeric overrides not applied: %+v", cfg)
		}
		if cfg.WebFetchUserAgent != "CustomReader/2.0" {
			t.Errorf("WebFetchUserAgent = %q", cfg.WebFetchUserAgent)
		}
	})

	for _, tt := range []struct{ name, key, value string }{
		{"disabled not boolean", "WEB_ACCESS_DISABLED", "maybe"},
		{"allow http not boolean", "WEB_FETCH_ALLOW_HTTP", "maybe"},
		{"ports out of range", "WEB_FETCH_ALLOWED_PORTS", "0,70000"},
		{"ports not numeric", "WEB_FETCH_ALLOWED_PORTS", "http"},
		{"max bytes negative", "WEB_FETCH_MAX_BYTES", "-1"},
		{"daily bytes zero", "WEB_FETCH_DAILY_BYTES_PER_WORKSPACE", "0"},
		{"timeout zero", "WEB_FETCH_TIMEOUT", "0s"},
		{"timeout not duration", "WEB_FETCH_TIMEOUT", "soon"},
		{"concurrency zero", "WEB_FETCH_CONCURRENCY", "0"},
		{"concurrency too high", "WEB_FETCH_CONCURRENCY", "17"},
		{"save max bytes zero", "WEB_SAVE_MAX_BYTES", "0"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			resetWebAccessEnv(t)
			t.Setenv(tt.key, tt.value)
			_, err := Load()
			if err == nil {
				t.Fatalf("Load() with %s=%q: expected error", tt.key, tt.value)
			}
			if !strings.Contains(err.Error(), tt.key) {
				t.Fatalf("error %q does not name %s", err, tt.key)
			}
		})
	}
}

func TestPortalDownloadConfig(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://example.test/deos")
	t.Setenv("JWT_SECRET", "test-signing-key")
	for _, test := range []struct {
		name, input, want string
		valid             bool
	}{
		{"unset", "", "", true},
		{"HTTPS release", " https://example.test/release/qiyao.exe ", "https://example.test/release/qiyao.exe", true},
		{"plaintext", "http://example.test/qiyao.exe", "", false},
		{"relative", "/release/qiyao.exe", "", false},
		{"inline credentials", "https://someone@example.test/qiyao.exe", "", false},
		{"missing host", "https:///qiyao.exe", "", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Setenv("DEOS_PORTAL_DESKTOP_DOWNLOAD_URL", test.input)
			cfg, err := Load()
			if (err == nil) != test.valid || cfg.PortalDownloadURL != test.want {
				t.Fatalf("download URL = %q, err = %v", cfg.PortalDownloadURL, err)
			}
		})
	}
}

func TestAIEngineMode(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://example.test/deos")
	t.Setenv("JWT_SECRET", "test-signing-key")
	for _, tt := range []struct {
		name, mode, enabled, want string
		wantErr                   bool
	}{
		{"explicit workspace", "workspace", "", "workspace", false},
		{"explicit mode is trimmed and lowercased", " Workspace ", "", "workspace", false},
		{"enabled derives worker", "", "true", "worker", false},
		{"unset is off", "", "", "off", false},
		{"explicit off wins over enabled", "off", "true", "off", false},
		{"invalid value", "local", "", "", true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("DEOS_QIYAO_AI_ENGINE_MODE", tt.mode)
			t.Setenv("DEOS_QIYAO_AI_ENGINE_ENABLED", tt.enabled)
			cfg, err := Load()
			if tt.wantErr {
				if err == nil || !strings.Contains(err.Error(), "DEOS_QIYAO_AI_ENGINE_MODE") {
					t.Fatalf("Load() error = %v, want error naming DEOS_QIYAO_AI_ENGINE_MODE", err)
				}
				return
			}
			if err != nil {
				t.Fatalf("Load() error = %v", err)
			}
			if cfg.AIEngineMode != tt.want {
				t.Fatalf("AIEngineMode = %q, want %q", cfg.AIEngineMode, tt.want)
			}
		})
	}
}

func TestAIEngineEnabled(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://example.test/deos")
	t.Setenv("JWT_SECRET", "test-signing-key")
	for _, tt := range []struct {
		name, mode, enabled string
		want                bool
	}{
		{"off", "off", "", false},
		{"explicit off wins over enabled", "off", "true", false},
		{"worker", "worker", "", true},
		{"legacy enabled derives worker", "", "true", true},
		{"workspace", "workspace", "", true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("DEOS_QIYAO_AI_ENGINE_MODE", tt.mode)
			t.Setenv("DEOS_QIYAO_AI_ENGINE_ENABLED", tt.enabled)
			cfg, err := Load()
			if err != nil {
				t.Fatalf("Load() error = %v", err)
			}
			if got := AIEngineEnabled(cfg.AIEngineMode); got != tt.want {
				t.Fatalf("AIEngineEnabled(%q) = %v, want %v", cfg.AIEngineMode, got, tt.want)
			}
		})
	}
}

func TestWorkspaceTerminalEnabled(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://example.test/deos")
	t.Setenv("JWT_SECRET", "test-signing-key")
	for _, tt := range []struct {
		value string
		want  bool
		valid bool
	}{{"", true, true}, {"false", false, true}, {"true", true, true}, {"invalid", false, false}} {
		t.Run("value="+tt.value, func(t *testing.T) {
			t.Setenv("WORKSPACE_TERMINAL_ENABLED", tt.value)
			cfg, err := Load()
			if (err == nil) != tt.valid || cfg.WorkspaceTerminalEnabled != tt.want {
				t.Fatalf("enabled=%v, error=%v", cfg.WorkspaceTerminalEnabled, err)
			}
		})
	}
}

// resetAIProxyEnv clears the workspace AI proxy variables so each case starts
// from the documented defaults, independent of the developer's shell.
func resetAIProxyEnv(t *testing.T) {
	t.Helper()
	t.Setenv("DATABASE_URL", "postgres://example.test/deos")
	t.Setenv("JWT_SECRET", "test-signing-key")
	for _, key := range []string{
		"AI_PROXY_ADDR",
		"AI_PROXY_URL",
		"AI_DEFAULT_MODEL",
		"WORKSPACE_AI_KEY_MASTER_KEY",
	} {
		t.Setenv(key, "")
	}
}

// aiProxyMasterKey returns a valid base64-encoded 32-byte AES-256 key.
func aiProxyMasterKey(t *testing.T) string {
	t.Helper()
	return base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef"))
}

func TestAIProxyConfig(t *testing.T) {
	t.Run("defaults disable the proxy", func(t *testing.T) {
		resetAIProxyEnv(t)
		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.AIProxyAddr != "" || cfg.AIProxyURL != "" ||
			cfg.AIDefaultModel != "" || cfg.WorkspaceAIKeyMasterKey != "" {
			t.Fatalf("AI proxy config = %+v, want all empty", cfg)
		}
	})

	t.Run("addr without url fails", func(t *testing.T) {
		resetAIProxyEnv(t)
		t.Setenv("AI_PROXY_ADDR", "127.0.0.1:8090")
		_, err := Load()
		if err == nil || !strings.Contains(err.Error(), "AI_PROXY_URL") {
			t.Fatalf("Load() error = %v, want error naming AI_PROXY_URL", err)
		}
	})

	t.Run("master key must decode to 32 bytes", func(t *testing.T) {
		resetAIProxyEnv(t)
		t.Setenv("AI_PROXY_ADDR", "127.0.0.1:8090")
		t.Setenv("AI_PROXY_URL", "http://127.0.0.1:8090/ai/v1")
		t.Setenv("WORKSPACE_AI_KEY_MASTER_KEY", base64.StdEncoding.EncodeToString(make([]byte, 16)))
		_, err := Load()
		if err == nil || !strings.Contains(err.Error(), "WORKSPACE_AI_KEY_MASTER_KEY") {
			t.Fatalf("Load() error = %v, want error naming WORKSPACE_AI_KEY_MASTER_KEY", err)
		}
	})

	for _, tt := range []struct{ name, value string }{
		{"hostname", "http://localhost:8090/ai/v1"},
		{"https", "https://127.0.0.1:8090/ai/v1"},
		{"wrong path", "http://127.0.0.1:8090/v1"},
		{"trailing slash", "http://127.0.0.1:8090/ai/v1/"},
		{"missing port", "http://127.0.0.1/ai/v1"},
		{"ipv6", "http://[::1]:8090/ai/v1"},
		{"port out of range", "http://127.0.0.1:70000/ai/v1"},
		{"unspecified address", "http://0.0.0.0:8090/ai/v1"},
		{"multicast address", "http://224.0.0.1:8090/ai/v1"},
	} {
		t.Run("rejects url "+tt.name, func(t *testing.T) {
			resetAIProxyEnv(t)
			t.Setenv("AI_PROXY_ADDR", "127.0.0.1:8090")
			t.Setenv("AI_PROXY_URL", tt.value)
			t.Setenv("WORKSPACE_AI_KEY_MASTER_KEY", aiProxyMasterKey(t))
			_, err := Load()
			if err == nil || !strings.Contains(err.Error(), "AI_PROXY_URL") {
				t.Fatalf("Load() with AI_PROXY_URL=%q error = %v, want error naming AI_PROXY_URL", tt.value, err)
			}
		})
	}

	for _, tt := range []struct{ name, value string }{
		{"empty host", ":8090"},
		{"unspecified address", "0.0.0.0:8090"},
		{"multicast address", "224.0.0.1:8090"},
		{"hostname", "localhost:8090"},
		{"ipv6", "[::1]:8090"},
		{"missing port", "127.0.0.1"},
		{"port out of range", "127.0.0.1:70000"},
	} {
		t.Run("rejects addr "+tt.name, func(t *testing.T) {
			resetAIProxyEnv(t)
			t.Setenv("AI_PROXY_ADDR", tt.value)
			t.Setenv("AI_PROXY_URL", "http://127.0.0.1:8090/ai/v1")
			t.Setenv("WORKSPACE_AI_KEY_MASTER_KEY", aiProxyMasterKey(t))
			_, err := Load()
			if err == nil || !strings.Contains(err.Error(), "AI_PROXY_ADDR") {
				t.Fatalf("Load() with AI_PROXY_ADDR=%q error = %v, want error naming AI_PROXY_ADDR", tt.value, err)
			}
		})
	}

	t.Run("full config", func(t *testing.T) {
		resetAIProxyEnv(t)
		key := aiProxyMasterKey(t)
		t.Setenv("AI_PROXY_ADDR", "127.0.0.1:8090")
		t.Setenv("AI_PROXY_URL", "http://127.0.0.1:8090/ai/v1")
		t.Setenv("AI_DEFAULT_MODEL", "deos-chat")
		t.Setenv("WORKSPACE_AI_KEY_MASTER_KEY", key)
		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.AIProxyAddr != "127.0.0.1:8090" || cfg.AIProxyURL != "http://127.0.0.1:8090/ai/v1" ||
			cfg.AIDefaultModel != "deos-chat" || cfg.WorkspaceAIKeyMasterKey != key {
			t.Fatalf("AI proxy config = %+v", cfg)
		}
	})

	t.Run("default model is optional", func(t *testing.T) {
		resetAIProxyEnv(t)
		t.Setenv("AI_PROXY_ADDR", "127.0.0.1:8090")
		t.Setenv("AI_PROXY_URL", "http://127.0.0.1:8090/ai/v1")
		t.Setenv("WORKSPACE_AI_KEY_MASTER_KEY", aiProxyMasterKey(t))
		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.AIDefaultModel != "" {
			t.Fatalf("AIDefaultModel = %q, want empty", cfg.AIDefaultModel)
		}
	})
}

func TestBillingTopUpConfig(t *testing.T) {
	const (
		operatorA = "00000000-0000-0000-0000-000000000002"
		operatorB = "00000000-0000-0000-0000-000000000003"
	)

	t.Run("defaults to operators with an empty allowlist", func(t *testing.T) {
		resetWebAccessEnv(t)
		t.Setenv("DEOS_BILLING_TOPUP_MODE", "")
		t.Setenv("DEOS_BILLING_OPERATOR_IDS", "")
		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.BillingTopUpMode != "operators" {
			t.Fatalf("BillingTopUpMode = %q, want operators", cfg.BillingTopUpMode)
		}
		if len(cfg.BillingOperatorIDs) != 0 {
			t.Fatalf("BillingOperatorIDs = %v, want empty", cfg.BillingOperatorIDs)
		}
	})

	t.Run("parses a trimmed, de-duplicated allowlist", func(t *testing.T) {
		resetWebAccessEnv(t)
		t.Setenv("DEOS_BILLING_TOPUP_MODE", " Operators ")
		t.Setenv("DEOS_BILLING_OPERATOR_IDS", " "+operatorA+" , ,"+operatorB+", "+operatorA+" ")
		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.BillingTopUpMode != "operators" {
			t.Fatalf("BillingTopUpMode = %q, want operators", cfg.BillingTopUpMode)
		}
		if len(cfg.BillingOperatorIDs) != 2 {
			t.Fatalf("BillingOperatorIDs = %v, want two entries", cfg.BillingOperatorIDs)
		}
		for _, id := range []string{operatorA, operatorB} {
			if _, ok := cfg.BillingOperatorIDs[id]; !ok {
				t.Fatalf("BillingOperatorIDs missing %s: %v", id, cfg.BillingOperatorIDs)
			}
		}
	})

	for _, mode := range []string{"tenant_admins", "disabled"} {
		t.Run("accepts "+mode, func(t *testing.T) {
			resetWebAccessEnv(t)
			t.Setenv("DEOS_BILLING_TOPUP_MODE", mode)
			t.Setenv("DEOS_BILLING_OPERATOR_IDS", "")
			cfg, err := Load()
			if err != nil {
				t.Fatalf("Load() error = %v", err)
			}
			if cfg.BillingTopUpMode != mode {
				t.Fatalf("BillingTopUpMode = %q, want %q", cfg.BillingTopUpMode, mode)
			}
		})
	}

	t.Run("rejects an unknown mode", func(t *testing.T) {
		resetWebAccessEnv(t)
		t.Setenv("DEOS_BILLING_TOPUP_MODE", "everyone")
		t.Setenv("DEOS_BILLING_OPERATOR_IDS", "")
		if _, err := Load(); err == nil {
			t.Fatal("Load() error = nil, want unknown mode rejection")
		}
	})

	t.Run("rejects an invalid operator id", func(t *testing.T) {
		resetWebAccessEnv(t)
		t.Setenv("DEOS_BILLING_TOPUP_MODE", "operators")
		t.Setenv("DEOS_BILLING_OPERATOR_IDS", operatorA+", not-a-uuid")
		if _, err := Load(); err == nil {
			t.Fatal("Load() error = nil, want invalid operator id rejection")
		}
	})
}

// clearInternalTokenEnv starts each token case from an explicit environment so
// the developer's shell cannot leak a boundary token into the assertions.
func clearInternalTokenEnv(t *testing.T) {
	t.Helper()
	resetWebAccessEnv(t)
	t.Setenv("INTERNAL_API_TOKEN", "")
	t.Setenv("GATEWAY_INTERNAL_TOKEN", "")
	t.Setenv("NODE_AGENT_TOKEN", "")
	t.Setenv("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS", "")
}

func TestInternalTokenConfig(t *testing.T) {
	t.Run("boundary tokens are preferred and distinct", func(t *testing.T) {
		clearInternalTokenEnv(t)
		t.Setenv("INTERNAL_API_TOKEN", "legacy-token")
		t.Setenv("GATEWAY_INTERNAL_TOKEN", "gateway-token")
		t.Setenv("NODE_AGENT_TOKEN", "node-token")

		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.GatewayInternalToken != "gateway-token" || cfg.NodeAgentToken != "node-token" {
			t.Fatalf("tokens = %q/%q, want gateway-token/node-token",
				cfg.GatewayInternalToken, cfg.NodeAgentToken)
		}
		if cfg.GatewayInternalToken == "" || cfg.NodeAgentToken == "" {
			t.Fatalf("boundary tokens must be non-empty: %q/%q",
				cfg.GatewayInternalToken, cfg.NodeAgentToken)
		}
		if cfg.GatewayInternalToken == cfg.NodeAgentToken {
			t.Fatalf("gateway and node-agent tokens must differ when both are set")
		}
	})

	t.Run("legacy token is the fallback", func(t *testing.T) {
		clearInternalTokenEnv(t)
		t.Setenv("INTERNAL_API_TOKEN", "legacy-token")

		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.InternalAPIToken != "legacy-token" ||
			cfg.GatewayInternalToken != "legacy-token" ||
			cfg.NodeAgentToken != "legacy-token" {
			t.Fatalf("tokens = %q/%q/%q, want legacy fallback",
				cfg.InternalAPIToken, cfg.GatewayInternalToken, cfg.NodeAgentToken)
		}
	})

	t.Run("empty tokens stay empty", func(t *testing.T) {
		clearInternalTokenEnv(t)

		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.InternalAPIToken != "" || cfg.GatewayInternalToken != "" || cfg.NodeAgentToken != "" {
			t.Fatalf("tokens = %q/%q/%q, want all empty",
				cfg.InternalAPIToken, cfg.GatewayInternalToken, cfg.NodeAgentToken)
		}
	})
}

func TestRequireSplitInternalTokens(t *testing.T) {
	t.Run("unset flag keeps the legacy fallback", func(t *testing.T) {
		clearInternalTokenEnv(t)
		t.Setenv("INTERNAL_API_TOKEN", "legacy-token")

		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.RequireSplitInternalTokens {
			t.Fatal("RequireSplitInternalTokens = true, want false when unset")
		}
		if cfg.GatewayInternalToken != "legacy-token" || cfg.NodeAgentToken != "legacy-token" {
			t.Fatalf("tokens = %q/%q, want legacy fallback",
				cfg.GatewayInternalToken, cfg.NodeAgentToken)
		}
	})

	t.Run("shared token only fails", func(t *testing.T) {
		clearInternalTokenEnv(t)
		t.Setenv("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS", "true")
		t.Setenv("INTERNAL_API_TOKEN", "legacy-token")

		_, err := Load()
		if err == nil || !strings.Contains(err.Error(), "GATEWAY_INTERNAL_TOKEN") {
			t.Fatalf("Load() error = %v, want a split-token failure naming GATEWAY_INTERNAL_TOKEN", err)
		}
	})

	t.Run("identical split tokens fail", func(t *testing.T) {
		clearInternalTokenEnv(t)
		t.Setenv("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS", "1")
		t.Setenv("INTERNAL_API_TOKEN", "legacy-token")
		t.Setenv("GATEWAY_INTERNAL_TOKEN", "shared-split")
		t.Setenv("NODE_AGENT_TOKEN", "shared-split")

		_, err := Load()
		if err == nil || !strings.Contains(err.Error(), "to differ") {
			t.Fatalf("Load() error = %v, want an identical-token failure", err)
		}
	})

	t.Run("split token equal to the legacy token fails", func(t *testing.T) {
		clearInternalTokenEnv(t)
		t.Setenv("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS", "true")
		t.Setenv("INTERNAL_API_TOKEN", "legacy-token")
		t.Setenv("GATEWAY_INTERNAL_TOKEN", "gateway-token")
		t.Setenv("NODE_AGENT_TOKEN", "legacy-token")

		_, err := Load()
		if err == nil || !strings.Contains(err.Error(), "INTERNAL_API_TOKEN") {
			t.Fatalf("Load() error = %v, want a legacy-collision failure", err)
		}
	})

	t.Run("distinct tokens pass", func(t *testing.T) {
		clearInternalTokenEnv(t)
		t.Setenv("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS", "true")
		t.Setenv("INTERNAL_API_TOKEN", "legacy-token")
		t.Setenv("GATEWAY_INTERNAL_TOKEN", "gateway-token")
		t.Setenv("NODE_AGENT_TOKEN", "node-token")

		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if !cfg.RequireSplitInternalTokens {
			t.Fatal("RequireSplitInternalTokens = false, want true")
		}
		if cfg.GatewayInternalToken != "gateway-token" || cfg.NodeAgentToken != "node-token" {
			t.Fatalf("tokens = %q/%q, want gateway-token/node-token",
				cfg.GatewayInternalToken, cfg.NodeAgentToken)
		}
	})
}
