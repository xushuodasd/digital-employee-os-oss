package main

import (
	"encoding/base64"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

func testGetenv(values map[string]string) func(string) string {
	return func(key string) string { return values[key] }
}

func validEnv() map[string]string {
	return map[string]string{
		"SCHEDULER_DATABASE_URL":    "postgres://worker@127.0.0.1:5432/deos?sslmode=disable",
		"NODE_AGENT_URL":            "http://127.0.0.1:8083",
		"INTERNAL_API_TOKEN":        "local-internal-token",
		"JWT_SECRET":                "local-test-secret",
		"AI_GATEWAY_URL":            "http://127.0.0.1:8082",
		"DEOS_CLOUD_AGENT_MODEL_ID": "claude-sonnet-5-5",
		"DEOS_CLOUD_AGENT_IMAGE":    "deos/cloud-agent:local",
	}
}

func TestPlanLookupRequiresPlansAPI(t *testing.T) {
	for _, flag := range []string{"", "false", "true", "invalid"} {
		t.Run(flag, func(t *testing.T) {
			env := validEnv()
			env["DEOS_CLOUD_AGENT_ENABLED"] = flag
			env["DEOS_CLOUD_AGENT_MODE"] = ModeDialog
			env["DEOS_CLOUD_AGENT_DIALOG_ENABLED"] = "true"
			cfg, err := parseConfig(testGetenv(env))
			if flag == "invalid" {
				if err == nil || !strings.Contains(err.Error(), "DEOS_CLOUD_AGENT_ENABLED") {
					t.Fatalf("invalid flag: %v", err)
				}
				return
			}
			if err != nil || cfg.PlansAPIEnabled != (flag == "true") {
				t.Fatalf("plans API=%v err=%v", cfg.PlansAPIEnabled, err)
			}
		})
	}
}

func TestParseConfigDefaults(t *testing.T) {
	env := validEnv()
	delete(env, "AI_GATEWAY_URL")
	cfg, err := parseConfig(testGetenv(env))
	if err != nil {
		t.Fatalf("parseConfig: %v", err)
	}
	if cfg.Runtime != "nerdctl" {
		t.Errorf("Runtime = %q, want nerdctl", cfg.Runtime)
	}
	if cfg.AIGatewayURL != "http://127.0.0.1:8082" {
		t.Errorf("AIGatewayURL = %q, want local default", cfg.AIGatewayURL)
	}
	if cfg.Sources != nil {
		t.Errorf("Sources = %#v, want nil when unset", cfg.Sources)
	}
	if cfg.AllowHTTP {
		t.Error("AllowHTTP = true by default")
	}
	if cfg.SMTP.Address != "" || cfg.SMTP.From != "" {
		t.Errorf("SMTP = %#v, want empty when unset", cfg.SMTP)
	}
	if cfg.DialogModelID != "" {
		t.Errorf("DialogModelID = %q, want empty to discover the official default", cfg.DialogModelID)
	}
	if cfg.DialogAccountFile != "" {
		t.Errorf("DialogAccountFile = %q, want empty for the internal gateway route", cfg.DialogAccountFile)
	}
	if cfg.PilotEnforced {
		t.Error("PilotEnforced = true by default")
	}
}

func TestParseConfigLoadsWorkspaceAllowlistForScheduledFeeds(t *testing.T) {
	env := validEnv()
	env["DEOS_CLOUD_AGENT_SOURCES"] = `[{"name":"Private Feed","url":"https://10.71.3.4:8088/feed"}]`
	env["WORKSPACE_NETWORK_MODE"] = "isolated"
	env["WORKSPACE_EGRESS_ALLOWLIST"] = "10.71.3.4/32:tcp:8088"
	cfg, err := parseConfig(testGetenv(env))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.WorkspaceEgress == nil || len(cfg.WorkspaceEgress.Egress) != 1 || cfg.WorkspaceEgress.Egress[0].CIDR != "10.71.3.4/32" {
		t.Fatalf("workspace egress policy = %+v", cfg.WorkspaceEgress)
	}
	env["WORKSPACE_NETWORK_MODE"] = "shared"
	if _, err := parseConfig(testGetenv(env)); err == nil {
		t.Fatal("shared workspace network accepted an isolated egress allowlist")
	}
}

func TestParseConfigScheduledModelRetryDefaultsOff(t *testing.T) {
	cfg, err := parseConfig(testGetenv(validEnv()))
	if err != nil {
		t.Fatalf("parseConfig: %v", err)
	}
	if cfg.RetryScheduledModelOnUnavailable {
		t.Fatal("scheduled model retry enabled by default")
	}

	env := validEnv()
	env["DEOS_CLOUD_AGENT_MODEL_ROUTE"] = "official"
	env["DEOS_CLOUD_AGENT_MODEL_RETRY_503_BEFORE_ACCEPTANCE"] = "true"
	cfg, err = parseConfig(testGetenv(env))
	if err != nil {
		t.Fatalf("official scheduled model retry: %v", err)
	}
	if !cfg.RetryScheduledModelOnUnavailable {
		t.Fatal("explicit official scheduled model retry was not enabled")
	}
}

func TestParseConfigScheduledModelRetryRejectedOutsideOfficialRoute(t *testing.T) {
	tests := []struct {
		name   string
		mutate func(map[string]string)
	}{
		{name: "legacy official opt-in", mutate: func(env map[string]string) {
			env["DEOS_CLOUD_AGENT_MODEL_RETRY_503_BEFORE_ACCEPTANCE"] = "1"
		}},
		{name: "dialog mode opt-in", mutate: func(env map[string]string) {
			delete(env, "JWT_SECRET")
			delete(env, "DEOS_CLOUD_AGENT_MODEL_ID")
			delete(env, "DEOS_CLOUD_AGENT_IMAGE")
			env["DEOS_CLOUD_AGENT_MODE"] = ModeDialog
			env["DEOS_CLOUD_AGENT_MODEL_RETRY_503_BEFORE_ACCEPTANCE"] = "1"
		}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			env := validEnv()
			test.mutate(env)
			_, err := parseConfig(testGetenv(env))
			if err == nil || !strings.Contains(err.Error(), "DEOS_CLOUD_AGENT_MODEL_RETRY_503_BEFORE_ACCEPTANCE") {
				t.Fatalf("error = %v, want explicit opt-in rejection", err)
			}
		})
	}
}

func TestParseConfigOfficialScheduledModelNeedsNoLegacyJWT(t *testing.T) {
	env := validEnv()
	env["DEOS_CLOUD_AGENT_MODEL_ROUTE"] = "official"
	delete(env, "JWT_SECRET")
	if _, err := parseConfig(testGetenv(env)); err != nil {
		t.Fatalf("official route with no legacy JWT: %v", err)
	}

	env["DEOS_CLOUD_AGENT_MODEL_ID"] = "vendor/model"
	if _, err := parseConfig(testGetenv(env)); err == nil || !strings.Contains(err.Error(), "DEOS_CLOUD_AGENT_MODEL_ID") {
		t.Fatalf("official route accepted a legacy-only model ID: %v", err)
	}

	delete(env, "AI_GATEWAY_URL")
	if _, err := parseConfig(testGetenv(env)); err == nil || !strings.Contains(err.Error(), "AI_GATEWAY_URL") {
		t.Fatalf("official route accepted an implicit gateway: %v", err)
	}
}

func TestParseConfigPrefersSchedulerDatabaseURL(t *testing.T) {
	env := validEnv()
	env["MIGRATION_DATABASE_URL"] = "postgres://owner@127.0.0.1:5432/migration"
	cfg, err := parseConfig(testGetenv(env))
	if err != nil {
		t.Fatalf("parseConfig: %v", err)
	}
	if cfg.SchedulerDatabaseURL != env["SCHEDULER_DATABASE_URL"] {
		t.Errorf("SchedulerDatabaseURL = %q, want SCHEDULER_DATABASE_URL", cfg.SchedulerDatabaseURL)
	}

	delete(env, "SCHEDULER_DATABASE_URL")
	cfg, err = parseConfig(testGetenv(env))
	if err != nil {
		t.Fatalf("parseConfig fallback: %v", err)
	}
	if cfg.SchedulerDatabaseURL != env["MIGRATION_DATABASE_URL"] {
		t.Errorf("SchedulerDatabaseURL = %q, want MIGRATION_DATABASE_URL fallback", cfg.SchedulerDatabaseURL)
	}
}

func TestParseConfigRequiresSettings(t *testing.T) {
	tests := []struct {
		name string
		key  string
		want string
	}{
		{"database", "SCHEDULER_DATABASE_URL", "SCHEDULER_DATABASE_URL or MIGRATION_DATABASE_URL"},
		{"node agent", "NODE_AGENT_URL", "NODE_AGENT_URL is required"},
		{"internal token", "INTERNAL_API_TOKEN", "INTERNAL_API_TOKEN is required"},
		{"jwt secret", "JWT_SECRET", "JWT_SECRET is required"},
		{"model", "DEOS_CLOUD_AGENT_MODEL_ID", "DEOS_CLOUD_AGENT_MODEL_ID"},
		{"image", "DEOS_CLOUD_AGENT_IMAGE", "DEOS_CLOUD_AGENT_IMAGE"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			env := validEnv()
			delete(env, test.key)
			_, err := parseConfig(testGetenv(env))
			if err == nil || !strings.Contains(err.Error(), test.want) {
				t.Fatalf("error = %v, want substring %q", err, test.want)
			}
		})
	}
}

func TestParseConfigValidatesSettings(t *testing.T) {
	tests := []struct {
		name  string
		key   string
		value string
		want  string
	}{
		{"node agent scheme", "NODE_AGENT_URL", "ftp://127.0.0.1:8083", "NODE_AGENT_URL"},
		{"node agent credentials", "NODE_AGENT_URL", "http://user:pass@127.0.0.1:8083", "NODE_AGENT_URL"},
		{"gateway scheme", "AI_GATEWAY_URL", "127.0.0.1:8082", "AI_GATEWAY_URL"},
		{"internal token whitespace", "INTERNAL_API_TOKEN", "local internal token", "INTERNAL_API_TOKEN"},
		{"model characters", "DEOS_CLOUD_AGENT_MODEL_ID", "model with spaces", "DEOS_CLOUD_AGENT_MODEL_ID"},
		{"unknown model route", "DEOS_CLOUD_AGENT_MODEL_ROUTE", "public", "DEOS_CLOUD_AGENT_MODEL_ROUTE"},
		{"scheduled model retry value", "DEOS_CLOUD_AGENT_MODEL_RETRY_503_BEFORE_ACCEPTANCE", "yes please", "DEOS_CLOUD_AGENT_MODEL_RETRY_503_BEFORE_ACCEPTANCE"},
		{"dialog model characters", "DEOS_DIALOG_MODEL_ID", "model with spaces", "DEOS_DIALOG_MODEL_ID"},
		{"dialog account relative", "DEOS_DIALOG_ACCOUNT_FILE", "qiyao-account.json", "DEOS_DIALOG_ACCOUNT_FILE"},
		{"dialog account whitespace", "DEOS_DIALOG_ACCOUNT_FILE", "   ", "DEOS_DIALOG_ACCOUNT_FILE"},
		{"dialog account newline", "DEOS_DIALOG_ACCOUNT_FILE",
			filepath.Join(t.TempDir(), "qiyao\naccount.json"), "DEOS_DIALOG_ACCOUNT_FILE"},
		{"image characters", "DEOS_CLOUD_AGENT_IMAGE", "deos/cloud agent:local", "DEOS_CLOUD_AGENT_IMAGE"},
		{"runtime whitespace", "DEOS_CLOUD_AGENT_RUNTIME", "nerd ctl", "DEOS_CLOUD_AGENT_RUNTIME"},
		{"allow http", "DEOS_CLOUD_AGENT_ALLOW_HTTP", "yes please", "DEOS_CLOUD_AGENT_ALLOW_HTTP"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			env := validEnv()
			env[test.key] = test.value
			_, err := parseConfig(testGetenv(env))
			if err == nil || !strings.Contains(err.Error(), test.want) {
				t.Fatalf("error = %v, want substring %q", err, test.want)
			}
		})
	}
}

func TestParseAgentSources(t *testing.T) {
	valid := `[{"name":" Wire ","url":"https://example.test/feed.xml"}]`
	sources, err := parseAgentSources(valid, false)
	if err != nil {
		t.Fatalf("parseAgentSources: %v", err)
	}
	if len(sources) != 1 || sources[0].Name != "Wire" || sources[0].URL != "https://example.test/feed.xml" {
		t.Fatalf("sources = %#v, want trimmed source", sources)
	}

	httpSource := `[{"name":"Local","url":"http://127.0.0.1:18080/feed.xml"}]`
	if _, err := parseAgentSources(httpSource, false); err == nil ||
		!strings.Contains(err.Error(), "DEOS_CLOUD_AGENT_ALLOW_HTTP") {
		t.Fatalf("error = %v, want HTTP fixture guidance", err)
	}
	if _, err := parseAgentSources(httpSource, true); err != nil {
		t.Fatalf("allowHTTP source: %v", err)
	}

	var many strings.Builder
	many.WriteString("[")
	for i := 0; i < maxAgentSources+1; i++ {
		if i > 0 {
			many.WriteString(",")
		}
		fmt.Fprintf(&many, `{"name":"Feed %d","url":"https://example.test/%d.xml"}`, i, i)
	}
	many.WriteString("]")

	invalid := []struct {
		name string
		raw  string
	}{
		{"unknown field", `[{"name":"Wire","url":"https://example.test/feed.xml","topic":"x"}]`},
		{"duplicate URL", `[{"name":"A","url":"https://example.test/feed.xml"},{"name":"B","url":"https://example.test/feed.xml"}]`},
		{"empty list", `[]`},
		{"not JSON", `not-json`},
		{"too many", many.String()},
		{"credentials", `[{"name":"Wire","url":"https://user:pass@example.test/feed.xml"}]`},
	}
	for _, test := range invalid {
		t.Run(test.name, func(t *testing.T) {
			if _, err := parseAgentSources(test.raw, false); err == nil {
				t.Fatal("expected an error")
			}
		})
	}
}

func TestParseConfigSMTP(t *testing.T) {
	env := validEnv()
	env["DEOS_BRIEF_SMTP_ADDR"] = "smtp.example.test:2525"
	env["DEOS_BRIEF_SMTP_FROM"] = "brief@example.test"
	env["DEOS_BRIEF_SMTP_USERNAME"] = "local-user"
	env["DEOS_BRIEF_SMTP_PASSWORD"] = "local-password"
	env["DEOS_BRIEF_SMTP_ALLOW_INSECURE"] = "1"
	cfg, err := parseConfig(testGetenv(env))
	if err != nil {
		t.Fatalf("parseConfig: %v", err)
	}
	if !cfg.SMTP.AllowInsecure || cfg.SMTP.Address != "smtp.example.test:2525" || cfg.SMTP.From != "brief@example.test" {
		t.Fatalf("SMTP = %#v", cfg.SMTP)
	}

	invalid := []struct {
		name   string
		mutate func(map[string]string)
	}{
		{"missing sender", func(env map[string]string) { delete(env, "DEOS_BRIEF_SMTP_FROM") }},
		{"unpaired credentials", func(env map[string]string) {
			env["DEOS_BRIEF_SMTP_USERNAME"] = "local-user"
		}},
		{"invalid address", func(env map[string]string) { env["DEOS_BRIEF_SMTP_ADDR"] = "smtp.example.test" }},
		{"invalid sender", func(env map[string]string) {
			env["DEOS_BRIEF_SMTP_FROM"] = "brief@example.test, other@example.test"
		}},
	}
	for _, test := range invalid {
		t.Run(test.name, func(t *testing.T) {
			env := validEnv()
			env["DEOS_BRIEF_SMTP_ADDR"] = "smtp.example.test:2525"
			env["DEOS_BRIEF_SMTP_FROM"] = "brief@example.test"
			test.mutate(env)
			if _, err := parseConfig(testGetenv(env)); err == nil {
				t.Fatal("expected an error")
			}
		})
	}
}

func TestParseConfigDialogModelID(t *testing.T) {
	cfg, err := parseConfig(testGetenv(validEnv()))
	if err != nil {
		t.Fatalf("parseConfig: %v", err)
	}
	if cfg.DialogModelID != "" {
		t.Fatalf("DialogModelID = %q, want empty to discover the official default", cfg.DialogModelID)
	}

	env := validEnv()
	env["DEOS_DIALOG_MODEL_ID"] = "qiyao-official-chat"
	cfg, err = parseConfig(testGetenv(env))
	if err != nil {
		t.Fatalf("parseConfig dialog model: %v", err)
	}
	if cfg.DialogModelID != env["DEOS_DIALOG_MODEL_ID"] {
		t.Fatalf("DialogModelID = %q, want %q", cfg.DialogModelID, env["DEOS_DIALOG_MODEL_ID"])
	}

	// The removed gateway/API-key overrides are not part of the official
	// dialog path and must be ignored rather than validated.
	obsolete := validEnv()
	obsolete["DEOS_DIALOG_GATEWAY_URL"] = "https://chat.example.test/v1"
	obsolete["DEOS_DIALOG_API_KEY"] = "local-api-key"
	cfg, err = parseConfig(testGetenv(obsolete))
	if err != nil {
		t.Fatalf("parseConfig obsolete overrides: %v", err)
	}
	if cfg.DialogModelID != "" {
		t.Fatalf("obsolete overrides changed DialogModelID: %q", cfg.DialogModelID)
	}
}

func TestParseConfigDialogAccountFile(t *testing.T) {
	accountFile := filepath.Join(t.TempDir(), "qiyao-account.json")
	env := validEnv()
	env["DEOS_DIALOG_ACCOUNT_FILE"] = accountFile
	cfg, err := parseConfig(testGetenv(env))
	if err != nil {
		t.Fatalf("parseConfig dialog account: %v", err)
	}
	if cfg.DialogAccountFile != accountFile {
		t.Fatalf("DialogAccountFile = %q, want %q", cfg.DialogAccountFile, accountFile)
	}
	if cfg.DialogModelID != "" {
		t.Fatalf("DialogModelID = %q, want the official default discovery", cfg.DialogModelID)
	}
}

func TestParseConfigDialogModeRejectsAccountFile(t *testing.T) {
	env := validEnv()
	delete(env, "JWT_SECRET")
	delete(env, "DEOS_CLOUD_AGENT_MODEL_ID")
	delete(env, "DEOS_CLOUD_AGENT_IMAGE")
	env["DEOS_CLOUD_AGENT_MODE"] = ModeDialog
	env["DEOS_DIALOG_ACCOUNT_FILE"] = filepath.Join(t.TempDir(), "qiyao-account.json")

	_, err := parseConfig(testGetenv(env))
	if err == nil || !strings.Contains(err.Error(), "DEOS_DIALOG_ACCOUNT_FILE") {
		t.Fatalf("error = %v, want dialog mode to reject the public account binding", err)
	}
}

func TestParseConfigDialogMode(t *testing.T) {
	env := validEnv()
	delete(env, "JWT_SECRET")
	delete(env, "DEOS_CLOUD_AGENT_MODEL_ID")
	delete(env, "DEOS_CLOUD_AGENT_IMAGE")
	env["DEOS_CLOUD_AGENT_MODE"] = ModeDialog
	env["DEOS_DIALOG_MODEL_ID"] = "qiyao-official-chat"

	cfg, err := parseConfig(testGetenv(env))
	if err != nil {
		t.Fatalf("parseConfig dialog mode: %v", err)
	}
	if cfg.Mode != ModeDialog {
		t.Fatalf("Mode = %q, want %q", cfg.Mode, ModeDialog)
	}
	if cfg.JWTSecret != "" || cfg.ModelID != "" || cfg.Image != "" {
		t.Fatalf("dialog mode kept legacy requirements: %#v", cfg)
	}
	if cfg.DialogModelID != env["DEOS_DIALOG_MODEL_ID"] {
		t.Fatalf("DialogModelID = %q, want %q", cfg.DialogModelID, env["DEOS_DIALOG_MODEL_ID"])
	}
}

func TestParseConfigDialogModeRequiresGateway(t *testing.T) {
	env := validEnv()
	delete(env, "AI_GATEWAY_URL")
	env["DEOS_CLOUD_AGENT_MODE"] = ModeDialog
	// A public account file must never provide a fallback route in dialog mode;
	// the same-stack worker always requires the internal official gateway.
	env["DEOS_DIALOG_ACCOUNT_FILE"] = filepath.Join(t.TempDir(), "qiyao-account.json")

	_, err := parseConfig(testGetenv(env))
	if err == nil || !strings.Contains(err.Error(), "AI_GATEWAY_URL is required in dialog mode") {
		t.Fatalf("error = %v, want a fail-closed missing gateway error", err)
	}
}

func TestParseConfigMode(t *testing.T) {
	for _, test := range []struct {
		raw  string
		want string
	}{
		{"", ModeBoth},
		{ModeBoth, ModeBoth},
		{ModeDialog, ModeDialog},
		{"  dialog  ", ModeDialog},
	} {
		env := validEnv()
		if test.raw != "" {
			env["DEOS_CLOUD_AGENT_MODE"] = test.raw
		}
		cfg, err := parseConfig(testGetenv(env))
		if err != nil {
			t.Fatalf("parseConfig(%q): %v", test.raw, err)
		}
		if cfg.Mode != test.want {
			t.Fatalf("Mode = %q for %q, want %q", cfg.Mode, test.raw, test.want)
		}
	}

	env := validEnv()
	env["DEOS_CLOUD_AGENT_MODE"] = "full"
	if _, err := parseConfig(testGetenv(env)); err == nil ||
		!strings.Contains(err.Error(), "DEOS_CLOUD_AGENT_MODE") {
		t.Fatalf("error = %v, want DEOS_CLOUD_AGENT_MODE validation", err)
	}
}

func TestParseConfigAIInjection(t *testing.T) {
	cfg, err := parseConfig(testGetenv(validEnv()))
	if err != nil {
		t.Fatalf("parseConfig: %v", err)
	}
	if cfg.AIProxyURL != "" || cfg.AIDefaultModel != "" || cfg.WorkspaceAIKeyMasterKey != "" {
		t.Fatalf("AI injection enabled by default: %#v", cfg)
	}

	env := validEnv()
	env["AI_PROXY_URL"] = "http://10.70.0.10:8090/ai/v1"
	env["AI_DEFAULT_MODEL"] = "deos-chat"
	env["WORKSPACE_AI_KEY_MASTER_KEY"] = base64.StdEncoding.EncodeToString(make([]byte, 32))
	cfg, err = parseConfig(testGetenv(env))
	if err != nil {
		t.Fatalf("parseConfig AI injection: %v", err)
	}
	if cfg.AIProxyURL != env["AI_PROXY_URL"] || cfg.AIDefaultModel != env["AI_DEFAULT_MODEL"] ||
		cfg.WorkspaceAIKeyMasterKey != env["WORKSPACE_AI_KEY_MASTER_KEY"] {
		t.Fatalf("AI config = %#v", cfg)
	}
}

func TestParseConfigAIProxyFailsClosed(t *testing.T) {
	env := validEnv()
	env["AI_PROXY_URL"] = "http://10.70.0.10:8090/ai/v1"
	if _, err := parseConfig(testGetenv(env)); err == nil || !strings.Contains(err.Error(), "WORKSPACE_AI_KEY_MASTER_KEY") {
		t.Fatalf("missing master key error = %v", err)
	}
	env["WORKSPACE_AI_KEY_MASTER_KEY"] = "short"
	if _, err := parseConfig(testGetenv(env)); err == nil || !strings.Contains(err.Error(), "WORKSPACE_AI_KEY_MASTER_KEY") {
		t.Fatalf("short master key error = %v", err)
	}
	env["WORKSPACE_AI_KEY_MASTER_KEY"] = base64.StdEncoding.EncodeToString(make([]byte, 32))
	for _, proxy := range []string{
		"http://ai.example.test:8090/ai/v1",
		"http://10.70.0.10:8090/other",
		"https://10.70.0.10:8090/ai/v1",
		"10.70.0.10:8090",
	} {
		env["AI_PROXY_URL"] = proxy
		if _, err := parseConfig(testGetenv(env)); err == nil || !strings.Contains(err.Error(), "AI_PROXY_URL") {
			t.Fatalf("AI_PROXY_URL %q error = %v", proxy, err)
		}
	}
}

func TestParseConfigPilotEnforcement(t *testing.T) {
	for _, test := range []struct {
		raw  string
		want bool
	}{
		{"", false},
		{"false", false},
		{"true", true},
		{"1", true},
	} {
		env := validEnv()
		if test.raw != "" {
			env["QIYAO_PILOT_ENFORCE"] = test.raw
		}
		cfg, err := parseConfig(testGetenv(env))
		if err != nil {
			t.Fatalf("parseConfig(%q): %v", test.raw, err)
		}
		if cfg.PilotEnforced != test.want {
			t.Fatalf("PilotEnforced = %v for %q, want %v", cfg.PilotEnforced, test.raw, test.want)
		}
	}

	env := validEnv()
	env["QIYAO_PILOT_ENFORCE"] = "yes please"
	if _, err := parseConfig(testGetenv(env)); err == nil ||
		!strings.Contains(err.Error(), "QIYAO_PILOT_ENFORCE") {
		t.Fatalf("error = %v, want QIYAO_PILOT_ENFORCE validation", err)
	}
}

func TestParseConfigInternalTokenBoundaries(t *testing.T) {
	t.Run("boundary tokens are preferred", func(t *testing.T) {
		env := validEnv()
		env["GATEWAY_INTERNAL_TOKEN"] = "gateway-token"
		env["NODE_AGENT_TOKEN"] = "node-token"
		cfg, err := parseConfig(testGetenv(env))
		if err != nil {
			t.Fatalf("parseConfig: %v", err)
		}
		if cfg.GatewayInternalToken != "gateway-token" || cfg.NodeAgentToken != "node-token" {
			t.Fatalf("tokens = %q/%q, want gateway-token/node-token",
				cfg.GatewayInternalToken, cfg.NodeAgentToken)
		}
		if cfg.GatewayInternalToken == cfg.NodeAgentToken {
			t.Fatal("gateway and node-agent tokens must differ when both are set")
		}
	})

	t.Run("legacy token is the fallback", func(t *testing.T) {
		env := validEnv()
		cfg, err := parseConfig(testGetenv(env))
		if err != nil {
			t.Fatalf("parseConfig: %v", err)
		}
		if cfg.InternalAPIToken != "local-internal-token" ||
			cfg.GatewayInternalToken != "local-internal-token" ||
			cfg.NodeAgentToken != "local-internal-token" {
			t.Fatalf("tokens = %q/%q/%q, want legacy fallback",
				cfg.InternalAPIToken, cfg.GatewayInternalToken, cfg.NodeAgentToken)
		}
	})

	t.Run("missing all internal tokens fails", func(t *testing.T) {
		env := validEnv()
		delete(env, "INTERNAL_API_TOKEN")
		_, err := parseConfig(testGetenv(env))
		if err == nil || !strings.Contains(err.Error(), "INTERNAL_API_TOKEN is required") {
			t.Fatalf("error = %v, want a missing internal token failure", err)
		}
	})

	t.Run("boundary token must not contain whitespace", func(t *testing.T) {
		env := validEnv()
		env["GATEWAY_INTERNAL_TOKEN"] = "gateway token"
		_, err := parseConfig(testGetenv(env))
		if err == nil || !strings.Contains(err.Error(), "GATEWAY_INTERNAL_TOKEN") {
			t.Fatalf("error = %v, want GATEWAY_INTERNAL_TOKEN validation", err)
		}
	})
}

func TestParseConfigRequireSplitInternalTokens(t *testing.T) {
	t.Run("unset flag keeps the legacy fallback", func(t *testing.T) {
		cfg, err := parseConfig(testGetenv(validEnv()))
		if err != nil {
			t.Fatalf("parseConfig: %v", err)
		}
		if cfg.RequireSplitInternalTokens {
			t.Fatal("RequireSplitInternalTokens = true, want false when unset")
		}
		legacy := "local-internal-token"
		if cfg.GatewayInternalToken != legacy || cfg.NodeAgentToken != legacy {
			t.Fatalf("tokens = %q/%q, want legacy fallback",
				cfg.GatewayInternalToken, cfg.NodeAgentToken)
		}
	})

	t.Run("shared token only fails", func(t *testing.T) {
		env := validEnv()
		env["DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS"] = "true"
		_, err := parseConfig(testGetenv(env))
		if err == nil || !strings.Contains(err.Error(), "GATEWAY_INTERNAL_TOKEN") {
			t.Fatalf("error = %v, want a split-token failure naming GATEWAY_INTERNAL_TOKEN", err)
		}
	})

	t.Run("identical split tokens fail", func(t *testing.T) {
		env := validEnv()
		env["DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS"] = "1"
		env["GATEWAY_INTERNAL_TOKEN"] = "shared-split"
		env["NODE_AGENT_TOKEN"] = "shared-split"
		_, err := parseConfig(testGetenv(env))
		if err == nil || !strings.Contains(err.Error(), "to differ") {
			t.Fatalf("error = %v, want an identical-token failure", err)
		}
	})

	t.Run("distinct tokens pass", func(t *testing.T) {
		env := validEnv()
		env["DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS"] = "true"
		env["GATEWAY_INTERNAL_TOKEN"] = "gateway-token"
		env["NODE_AGENT_TOKEN"] = "node-token"
		cfg, err := parseConfig(testGetenv(env))
		if err != nil {
			t.Fatalf("parseConfig: %v", err)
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
