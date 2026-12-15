package config

import (
	"strings"
	"testing"
)

func TestRuntimeBackendDefaultsToNerdctl(t *testing.T) {
	t.Setenv("INTERNAL_API_TOKEN", "test-token")
	t.Setenv("NODE_RUNTIME_BACKEND", "")
	t.Setenv("NODE_ALLOW_HOST_EXEC", "")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("load default: %v", err)
	}
	if cfg.Backend != "nerdctl" {
		t.Fatalf("default backend = %q, want nerdctl", cfg.Backend)
	}
	if cfg.AllowHostExec {
		t.Fatal("host exec enabled by default")
	}
}

func TestHostExecRequiresExplicitOptIn(t *testing.T) {
	t.Setenv("INTERNAL_API_TOKEN", "test-token")
	t.Setenv("NODE_RUNTIME_BACKEND", "exec")
	t.Setenv("NODE_ALLOW_HOST_EXEC", "")

	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "NODE_ALLOW_HOST_EXEC=true") {
		t.Fatalf("exec backend without opt-in err = %v", err)
	}

	for _, value := range []string{"1", "true", "yes", "on"} {
		t.Setenv("NODE_ALLOW_HOST_EXEC", value)
		cfg, err := Load()
		if err != nil {
			t.Fatalf("exec backend with NODE_ALLOW_HOST_EXEC=%q: %v", value, err)
		}
		if cfg.Backend != "exec" || !cfg.AllowHostExec {
			t.Fatalf("exec backend with NODE_ALLOW_HOST_EXEC=%q = %+v", value, cfg)
		}
	}
}

func TestWorkspaceStartTraceFlag(t *testing.T) {
	t.Setenv("INTERNAL_API_TOKEN", "test-token")
	t.Setenv("DEOS_NODE_WORKSPACE_START_TRACE", "")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("load default: %v", err)
	}
	if cfg.WorkspaceStartTrace {
		t.Fatal("workspace start trace enabled by default")
	}

	t.Setenv("DEOS_NODE_WORKSPACE_START_TRACE", "1")
	cfg, err = Load()
	if err != nil {
		t.Fatalf("load enabled: %v", err)
	}
	if !cfg.WorkspaceStartTrace {
		t.Fatal("workspace start trace not enabled by DEOS_NODE_WORKSPACE_START_TRACE=1")
	}
}

func TestProgramAIEgressConfig(t *testing.T) {
	t.Setenv("INTERNAL_API_TOKEN", "test-token")
	t.Setenv("PROGRAM_AI_EGRESS", "")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("load default: %v", err)
	}
	if cfg.ProgramAIEgress != "" {
		t.Fatalf("unexpected default program AI egress %q", cfg.ProgramAIEgress)
	}

	t.Setenv("PROGRAM_AI_EGRESS", "10.70.0.10/32:8090")
	cfg, err = Load()
	if err != nil {
		t.Fatalf("load configured: %v", err)
	}
	if cfg.ProgramAIEgress != "10.70.0.10/32:8090" {
		t.Fatalf("program AI egress = %q", cfg.ProgramAIEgress)
	}

	for _, value := range []string{
		"10.70.0.10:8090",
		"10.70.0.10/24:8090",
		"10.70.0.0/24:8090",
		"10.70.0.10/32:0",
		"10.70.0.10/32:70000",
		"10.70.0.10/32",
		"any",
		"10.70.0.10/32:8090:1",
	} {
		t.Setenv("PROGRAM_AI_EGRESS", value)
		if _, err := Load(); err == nil {
			t.Fatalf("malformed PROGRAM_AI_EGRESS %q accepted", value)
		}
	}
}

func TestInternalTokenConfig(t *testing.T) {
	t.Run("node agent token is preferred", func(t *testing.T) {
		t.Setenv("NODE_RUNTIME_BACKEND", "nerdctl")
		t.Setenv("NODE_AGENT_TOKEN", "node-token")
		t.Setenv("INTERNAL_API_TOKEN", "legacy-token")

		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.InternalAPIToken != "node-token" {
			t.Fatalf("InternalAPIToken = %q, want node-token", cfg.InternalAPIToken)
		}
	})

	t.Run("legacy token is the fallback", func(t *testing.T) {
		t.Setenv("NODE_RUNTIME_BACKEND", "nerdctl")
		t.Setenv("NODE_AGENT_TOKEN", "")
		t.Setenv("INTERNAL_API_TOKEN", "legacy-token")

		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.InternalAPIToken != "legacy-token" {
			t.Fatalf("InternalAPIToken = %q, want legacy-token", cfg.InternalAPIToken)
		}
	})

	t.Run("missing both tokens fails", func(t *testing.T) {
		t.Setenv("NODE_RUNTIME_BACKEND", "nerdctl")
		t.Setenv("NODE_AGENT_TOKEN", "")
		t.Setenv("INTERNAL_API_TOKEN", "")

		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "INTERNAL_API_TOKEN") {
			t.Fatalf("Load() error = %v, want an internal token failure", err)
		}
	})
}

func TestRequireSplitNodeAgentToken(t *testing.T) {
	t.Run("unset flag keeps the legacy fallback", func(t *testing.T) {
		t.Setenv("NODE_RUNTIME_BACKEND", "nerdctl")
		t.Setenv("NODE_AGENT_TOKEN", "")
		t.Setenv("INTERNAL_API_TOKEN", "legacy-token")
		t.Setenv("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS", "")

		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.RequireSplitInternalTokens {
			t.Fatal("RequireSplitInternalTokens = true, want false when unset")
		}
		if cfg.InternalAPIToken != "legacy-token" {
			t.Fatalf("InternalAPIToken = %q, want legacy-token", cfg.InternalAPIToken)
		}
	})

	t.Run("shared token only fails", func(t *testing.T) {
		t.Setenv("NODE_RUNTIME_BACKEND", "nerdctl")
		t.Setenv("NODE_AGENT_TOKEN", "")
		t.Setenv("INTERNAL_API_TOKEN", "legacy-token")
		t.Setenv("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS", "true")

		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "NODE_AGENT_TOKEN") {
			t.Fatalf("Load() error = %v, want a split-token failure naming NODE_AGENT_TOKEN", err)
		}
	})

	t.Run("identical split token fails", func(t *testing.T) {
		t.Setenv("NODE_RUNTIME_BACKEND", "nerdctl")
		t.Setenv("NODE_AGENT_TOKEN", "legacy-token")
		t.Setenv("INTERNAL_API_TOKEN", "legacy-token")
		t.Setenv("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS", "1")

		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "to differ") {
			t.Fatalf("Load() error = %v, want an identical-token failure", err)
		}
	})

	t.Run("distinct token passes", func(t *testing.T) {
		t.Setenv("NODE_RUNTIME_BACKEND", "nerdctl")
		t.Setenv("NODE_AGENT_TOKEN", "node-token")
		t.Setenv("INTERNAL_API_TOKEN", "legacy-token")
		t.Setenv("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS", "true")

		cfg, err := Load()
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if !cfg.RequireSplitInternalTokens {
			t.Fatal("RequireSplitInternalTokens = false, want true")
		}
		if cfg.InternalAPIToken != "node-token" {
			t.Fatalf("InternalAPIToken = %q, want node-token", cfg.InternalAPIToken)
		}
	})
}

func TestTLSSettings(t *testing.T) {
	t.Setenv("INTERNAL_API_TOKEN", "test-token")
	t.Setenv("NODE_RUNTIME_BACKEND", "nerdctl")
	t.Setenv("NODE_AGENT_TLS_CERT_FILE", "")
	t.Setenv("NODE_AGENT_TLS_KEY_FILE", "")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.TLSCertFile != "" || cfg.TLSKeyFile != "" {
		t.Fatalf("TLS settings = %q/%q, want disabled", cfg.TLSCertFile, cfg.TLSKeyFile)
	}

	t.Setenv("NODE_AGENT_TLS_CERT_FILE", "/etc/deos/node.crt")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "must be set together") {
		t.Fatalf("Load() with cert only error = %v, want both-must-be-set", err)
	}

	t.Setenv("NODE_AGENT_TLS_KEY_FILE", "/etc/deos/node.key")
	cfg, err = Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.TLSCertFile != "/etc/deos/node.crt" || cfg.TLSKeyFile != "/etc/deos/node.key" {
		t.Fatalf("TLS settings = %q/%q", cfg.TLSCertFile, cfg.TLSKeyFile)
	}
}
