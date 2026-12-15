package config

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// envWith returns a getenv that yields value for every key except the split
// internal token flag, which stays unset so individual cases control it.
func envWith(value string) func(string) string {
	return func(key string) string {
		if key == "DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS" {
			return ""
		}
		return value
	}
}

const validConfig = `{
  "upstreams": [
    {"id": "openai", "kind": "openai", "base_url": "https://example.com/v1/", "api_key_env": "OPENAI_KEY", "timeout_ms": 1000},
    {"id": "mock", "kind": "mock", "latency_ms": 5}
  ],
  "models": [
    {
      "id": "fast",
      "max_output_tokens": 128,
      "candidates": [
        {"upstream": "openai", "model": "gpt-x", "input_micros_per_1k": 2000, "output_micros_per_1k": 8000},
        {"upstream": "mock", "model": "mock-fast", "input_micros_per_1k": 0, "output_micros_per_1k": 0}
      ]
    }
  ]
}`

func TestParseDefaultsAndKeyResolution(t *testing.T) {
	cfg, err := Parse([]byte(validConfig), func(key string) string {
		if key == "OPENAI_KEY" {
			return "sk-test"
		}
		return ""
	})
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if cfg.Currency != "CNY" {
		t.Fatalf("currency = %q, want CNY", cfg.Currency)
	}
	if cfg.RequestTimeout != 60*time.Second {
		t.Fatalf("request timeout = %v, want 60s", cfg.RequestTimeout)
	}
	if cfg.Retry.MaxAttemptsPerUpstream != 2 {
		t.Fatalf("max attempts = %d, want 2", cfg.Retry.MaxAttemptsPerUpstream)
	}
	if cfg.Upstreams[0].BaseURL != "https://example.com/v1" {
		t.Fatalf("base url = %q, want trailing slash trimmed", cfg.Upstreams[0].BaseURL)
	}
	if !cfg.Upstreams[0].Enabled || cfg.Upstreams[0].APIKey != "sk-test" {
		t.Fatalf("openai upstream not enabled: %+v", cfg.Upstreams[0])
	}
	if !cfg.Upstreams[1].Enabled {
		t.Fatalf("mock upstream should always be enabled")
	}
	if cfg.Models[0].DisplayName != "fast" {
		t.Fatalf("display name = %q, want id fallback", cfg.Models[0].DisplayName)
	}
}

func TestParseDisablesUpstreamWithoutKey(t *testing.T) {
	cfg, err := Parse([]byte(validConfig), func(string) string { return "" })
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if cfg.Upstreams[0].Enabled {
		t.Fatalf("openai upstream should be disabled without a key")
	}
	if !strings.Contains(cfg.Upstreams[0].DisabledCause, "OPENAI_KEY") {
		t.Fatalf("disabled cause = %q, want key name", cfg.Upstreams[0].DisabledCause)
	}
}

func TestParseRejectsInvalidConfig(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want string
	}{
		{
			name: "no upstreams",
			raw:  `{"models":[{"id":"m","candidates":[{"upstream":"x","model":"x"}]}]}`,
			want: "at least one upstream",
		},
		{
			name: "unknown kind",
			raw:  `{"upstreams":[{"id":"x","kind":"grpc"}],"models":[{"id":"m","candidates":[{"upstream":"x","model":"x"}]}]}`,
			want: "unsupported kind",
		},
		{
			name: "duplicate model",
			raw: `{"upstreams":[{"id":"mock","kind":"mock"}],"models":[
				{"id":"m","candidates":[{"upstream":"mock","model":"a"}]},
				{"id":"m","candidates":[{"upstream":"mock","model":"b"}]}]}`,
			want: "duplicate model",
		},
		{
			name: "unknown candidate upstream",
			raw:  `{"upstreams":[{"id":"mock","kind":"mock"}],"models":[{"id":"m","candidates":[{"upstream":"nope","model":"a"}]}]}`,
			want: "unknown upstream",
		},
		{
			name: "negative price",
			raw:  `{"upstreams":[{"id":"mock","kind":"mock"}],"models":[{"id":"m","candidates":[{"upstream":"mock","model":"a","input_micros_per_1k":-1}]}]}`,
			want: "price must be >= 0",
		},
		{
			name: "negative upstream price",
			raw:  `{"upstreams":[{"id":"mock","kind":"mock"}],"models":[{"id":"m","candidates":[{"upstream":"mock","model":"a","upstream_input_micros_per_1k":-1}]}]}`,
			want: "upstream price must be >= 0",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := Parse([]byte(tc.raw), func(string) string { return "" })
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err = %v, want containing %q", err, tc.want)
			}
		})
	}
}

const billingConfig = `{
  "billing": {
    "mode": "enforce",
    "control_plane_url": "http://127.0.0.1:8081/",
    "internal_token_env": "INTERNAL_API_TOKEN",
    "timeout_ms": 800
  },
  "upstreams": [{"id": "mock", "kind": "mock"}],
  "models": [{"id": "fast", "candidates": [{"upstream": "mock", "model": "mock-fast"}]}]
}`

func TestParseSafety(t *testing.T) {
	raw := `{
	  "safety": {"enabled": true, "blocked_keywords": [" 敏感词 ", ""], "pii_redaction": false},
	  "upstreams": [{"id": "mock", "kind": "mock"}],
	  "models": [{"id": "m", "candidates": [{"upstream": "mock", "model": "x"}]}]
	}`
	cfg, err := Parse([]byte(raw), func(string) string { return "" })
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if !cfg.Safety.Enabled || len(cfg.Safety.BlockedKeywords) != 1 || cfg.Safety.BlockedKeywords[0] != "敏感词" {
		t.Fatalf("safety = %+v", cfg.Safety)
	}

	empty := `{
	  "safety": {"enabled": true},
	  "upstreams": [{"id": "mock", "kind": "mock"}],
	  "models": [{"id": "m", "candidates": [{"upstream": "mock", "model": "x"}]}]
	}`
	if _, err := Parse([]byte(empty), func(string) string { return "" }); err == nil {
		t.Fatalf("expected enabled safety without rules to fail")
	}
}

func TestParsePromptInjection(t *testing.T) {
	raw := `{
	  "safety": {
	    "prompt_injection": {
	      "enabled": true,
	      "mode": "monitor",
	      "patterns": [" Ignore previous instructions ", "", "忽略以上指令", "ignore previous instructions"]
	    }
	  },
	  "upstreams": [{"id": "mock", "kind": "mock"}],
	  "models": [{"id": "m", "candidates": [{"upstream": "mock", "model": "x"}]}]
	}`
	cfg, err := Parse([]byte(raw), func(string) string { return "" })
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if !cfg.Safety.Enabled {
		t.Fatal("prompt injection should enable safety")
	}
	if cfg.Safety.PromptInjection == nil || cfg.Safety.PromptInjection.Mode != "monitor" {
		t.Fatalf("prompt injection = %+v", cfg.Safety.PromptInjection)
	}
	if len(cfg.Safety.PromptInjection.Patterns) != 2 {
		t.Fatalf("patterns = %+v", cfg.Safety.PromptInjection.Patterns)
	}

	invalid := `{
	  "safety": {"prompt_injection": {"enabled": true, "mode": "warn", "patterns": ["x"]}},
	  "upstreams": [{"id": "mock", "kind": "mock"}],
	  "models": [{"id": "m", "candidates": [{"upstream": "mock", "model": "x"}]}]
	}`
	if _, err := Parse([]byte(invalid), func(string) string { return "" }); err == nil {
		t.Fatal("expected invalid prompt injection mode error")
	}

	empty := `{
	  "safety": {"prompt_injection": {"enabled": true, "patterns": []}},
	  "upstreams": [{"id": "mock", "kind": "mock"}],
	  "models": [{"id": "m", "candidates": [{"upstream": "mock", "model": "x"}]}]
	}`
	if _, err := Parse([]byte(empty), func(string) string { return "" }); err == nil {
		t.Fatal("expected empty prompt injection patterns error")
	}
}

func TestParseBilling(t *testing.T) {
	cfg, err := Parse([]byte(billingConfig), func(key string) string {
		if key == "INTERNAL_API_TOKEN" {
			return "internal-secret"
		}
		return ""
	})
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if cfg.Billing.Mode != BillingEnforce {
		t.Fatalf("mode = %q", cfg.Billing.Mode)
	}
	if cfg.Billing.ControlPlaneURL != "http://127.0.0.1:8081" {
		t.Fatalf("url = %q", cfg.Billing.ControlPlaneURL)
	}
	if cfg.Billing.InternalToken != "internal-secret" {
		t.Fatalf("token not resolved")
	}
	if cfg.Billing.Timeout() != 800*time.Millisecond {
		t.Fatalf("timeout = %v", cfg.Billing.Timeout())
	}
}

func TestParseBillingEnforceRequiresToken(t *testing.T) {
	_, err := Parse([]byte(billingConfig), func(string) string { return "" })
	if err == nil || !strings.Contains(err.Error(), "enforce") {
		t.Fatalf("err = %v, want enforce token error", err)
	}
}

func TestParseBillingShadowWithoutTokenDisables(t *testing.T) {
	raw := strings.Replace(billingConfig, `"mode": "enforce"`, `"mode": "shadow"`, 1)
	cfg, err := Parse([]byte(raw), func(string) string { return "" })
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if cfg.Billing.Mode != BillingOff || !strings.Contains(cfg.Billing.DisabledCause, "INTERNAL_API_TOKEN") {
		t.Fatalf("billing = %+v", cfg.Billing)
	}
}

func TestParseOfflineMode(t *testing.T) {
	offlineConfig := func(baseURL string) string {
		return fmt.Sprintf(`{
		  "offline": true,
		  "upstreams": [{"id": "private", "kind": "openai", "base_url": %q, "api_key_env": "PRIVATE_KEY"}],
		  "models": [{"id": "m", "candidates": [{"upstream": "private", "model": "local"}]}]
		}`, baseURL)
	}
	allowed := []string{
		"http://127.0.0.1:8000/v1",
		"http://localhost:8000/v1",
		"http://10.1.2.3/v1",
		"http://172.16.0.8/v1",
		"http://192.168.1.9/v1",
		"http://[::1]:8000/v1",
	}
	for _, baseURL := range allowed {
		cfg, err := Parse([]byte(offlineConfig(baseURL)), envWith("local-key"))
		if err != nil {
			t.Fatalf("%s: %v", baseURL, err)
		}
		if !cfg.Offline {
			t.Fatalf("%s: offline = false", baseURL)
		}
	}

	rejected := []string{
		"https://api.deepseek.com/v1",
		"http://model.internal/v1",
		"http://8.8.8.8/v1",
		"http://0.0.0.0:8000/v1",
	}
	for _, baseURL := range rejected {
		_, err := Parse([]byte(offlineConfig(baseURL)), envWith("local-key"))
		if err == nil || !strings.Contains(err.Error(), "offline mode requires upstream") {
			t.Fatalf("%s: err = %v, want offline upstream error", baseURL, err)
		}
	}

	mockOnly := `{
	  "offline": true,
	  "upstreams": [{"id": "mock", "kind": "mock"}],
	  "models": [{"id": "m", "candidates": [{"upstream": "mock", "model": "mock"}]}]
	}`
	if _, err := Parse([]byte(mockOnly), func(string) string { return "" }); err != nil {
		t.Fatalf("mock-only offline config: %v", err)
	}

	publicBilling := `{
	  "offline": true,
	  "billing": {"mode": "shadow", "control_plane_url": "https://control.example.com"},
	  "upstreams": [{"id": "mock", "kind": "mock"}],
	  "models": [{"id": "m", "candidates": [{"upstream": "mock", "model": "mock"}]}]
	}`
	if _, err := Parse([]byte(publicBilling), envWith("token")); err == nil ||
		!strings.Contains(err.Error(), "billing.control_plane_url") {
		t.Fatalf("err = %v, want offline billing error", err)
	}
}

func TestParseWatermark(t *testing.T) {
	raw := `{
	  "watermark": {"enabled": true, "text": " AI生成 ", "inject_content": true},
	  "upstreams": [{"id": "mock", "kind": "mock"}],
	  "models": [{"id": "m", "candidates": [{"upstream": "mock", "model": "mock"}]}]
	}`
	cfg, err := Parse([]byte(raw), func(string) string { return "" })
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if !cfg.Watermark.Enabled || cfg.Watermark.Text != "AI生成" || !cfg.Watermark.InjectContent {
		t.Fatalf("watermark = %+v", cfg.Watermark)
	}

	disabled := strings.Replace(raw, `"enabled": true`, `"enabled": false`, 1)
	cfg, err = Parse([]byte(disabled), func(string) string { return "" })
	if err != nil {
		t.Fatalf("Parse disabled: %v", err)
	}
	if cfg.Watermark.Enabled || cfg.Watermark.InjectContent {
		t.Fatalf("disabled watermark = %+v", cfg.Watermark)
	}

	noText := strings.Replace(raw, `"text": " AI生成 ", `, "", 1)
	if _, err := Parse([]byte(noText), func(string) string { return "" }); err == nil ||
		!strings.Contains(err.Error(), "watermark.text is required") {
		t.Fatalf("err = %v, want watermark text error", err)
	}

	long := `{
	  "watermark": {"enabled": true, "text": "` + strings.Repeat("水", 65) + `"},
	  "upstreams": [{"id": "mock", "kind": "mock"}],
	  "models": [{"id": "m", "candidates": [{"upstream": "mock", "model": "mock"}]}]
	}`
	if _, err := Parse([]byte(long), func(string) string { return "" }); err == nil ||
		!strings.Contains(err.Error(), "at most 64 characters") {
		t.Fatalf("err = %v, want watermark length error", err)
	}
}

func TestParseGatewayInternalToken(t *testing.T) {
	envLookup := func(values map[string]string) func(string) string {
		return func(key string) string { return values[key] }
	}

	t.Run("gateway token is preferred", func(t *testing.T) {
		cfg, err := Parse([]byte(validConfig), envLookup(map[string]string{
			"GATEWAY_INTERNAL_TOKEN": "gateway-token",
			"INTERNAL_API_TOKEN":     "legacy-token",
		}))
		if err != nil {
			t.Fatalf("Parse: %v", err)
		}
		if cfg.GatewayInternalToken != "gateway-token" || cfg.InternalAPIToken != "gateway-token" {
			t.Fatalf("tokens = %q/%q, want gateway-token",
				cfg.GatewayInternalToken, cfg.InternalAPIToken)
		}
	})

	t.Run("legacy token is the fallback", func(t *testing.T) {
		cfg, err := Parse([]byte(validConfig), envLookup(map[string]string{
			"INTERNAL_API_TOKEN": "legacy-token",
		}))
		if err != nil {
			t.Fatalf("Parse: %v", err)
		}
		if cfg.GatewayInternalToken != "legacy-token" || cfg.InternalAPIToken != "legacy-token" {
			t.Fatalf("tokens = %q/%q, want legacy-token",
				cfg.GatewayInternalToken, cfg.InternalAPIToken)
		}
	})

	t.Run("empty tokens stay empty", func(t *testing.T) {
		cfg, err := Parse([]byte(validConfig), envLookup(nil))
		if err != nil {
			t.Fatalf("Parse: %v", err)
		}
		if cfg.GatewayInternalToken != "" || cfg.InternalAPIToken != "" {
			t.Fatalf("tokens = %q/%q, want empty",
				cfg.GatewayInternalToken, cfg.InternalAPIToken)
		}
	})

	t.Run("billing prefers the gateway token", func(t *testing.T) {
		cfg, err := Parse([]byte(billingConfig), envLookup(map[string]string{
			"GATEWAY_INTERNAL_TOKEN": "gateway-token",
			"INTERNAL_API_TOKEN":     "legacy-token",
		}))
		if err != nil {
			t.Fatalf("Parse: %v", err)
		}
		if cfg.Billing.InternalToken != "gateway-token" {
			t.Fatalf("billing token = %q, want gateway-token", cfg.Billing.InternalToken)
		}
	})

	t.Run("billing falls back to the legacy token", func(t *testing.T) {
		cfg, err := Parse([]byte(billingConfig), envLookup(map[string]string{
			"INTERNAL_API_TOKEN": "legacy-token",
		}))
		if err != nil {
			t.Fatalf("Parse: %v", err)
		}
		if cfg.Billing.InternalToken != "legacy-token" {
			t.Fatalf("billing token = %q, want legacy-token", cfg.Billing.InternalToken)
		}
	})
}

func TestParseRequireSplitGatewayToken(t *testing.T) {
	envLookup := func(values map[string]string) func(string) string {
		return func(key string) string { return values[key] }
	}

	t.Run("unset flag keeps the legacy fallback", func(t *testing.T) {
		cfg, err := Parse([]byte(validConfig), envLookup(map[string]string{
			"INTERNAL_API_TOKEN": "legacy-token",
		}))
		if err != nil {
			t.Fatalf("Parse: %v", err)
		}
		if cfg.RequireSplitInternalTokens {
			t.Fatal("RequireSplitInternalTokens = true, want false when unset")
		}
		if cfg.GatewayInternalToken != "legacy-token" {
			t.Fatalf("gateway token = %q, want legacy fallback", cfg.GatewayInternalToken)
		}
	})

	t.Run("shared token only fails", func(t *testing.T) {
		_, err := Parse([]byte(validConfig), envLookup(map[string]string{
			"DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS": "true",
			"INTERNAL_API_TOKEN":                 "legacy-token",
		}))
		if err == nil || !strings.Contains(err.Error(), "GATEWAY_INTERNAL_TOKEN") {
			t.Fatalf("err = %v, want a split-token failure naming GATEWAY_INTERNAL_TOKEN", err)
		}
	})

	t.Run("identical split token fails", func(t *testing.T) {
		_, err := Parse([]byte(validConfig), envLookup(map[string]string{
			"DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS": "1",
			"GATEWAY_INTERNAL_TOKEN":             "legacy-token",
			"INTERNAL_API_TOKEN":                 "legacy-token",
		}))
		if err == nil || !strings.Contains(err.Error(), "to differ") {
			t.Fatalf("err = %v, want an identical-token failure", err)
		}
	})

	t.Run("distinct token passes", func(t *testing.T) {
		cfg, err := Parse([]byte(validConfig), envLookup(map[string]string{
			"DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS": "true",
			"GATEWAY_INTERNAL_TOKEN":             "gateway-token",
			"INTERNAL_API_TOKEN":                 "legacy-token",
		}))
		if err != nil {
			t.Fatalf("Parse: %v", err)
		}
		if !cfg.RequireSplitInternalTokens {
			t.Fatal("RequireSplitInternalTokens = false, want true")
		}
		if cfg.GatewayInternalToken != "gateway-token" {
			t.Fatalf("gateway token = %q, want gateway-token", cfg.GatewayInternalToken)
		}
	})
}
