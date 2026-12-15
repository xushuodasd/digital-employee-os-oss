package runtime

import (
	"strings"
	"testing"
)

func TestMergeEnvInheritsOnlyBaseVariables(t *testing.T) {
	t.Setenv("INTERNAL_API_TOKEN", "super-secret-token")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "aws-secret")
	t.Setenv("SERVICE_SECRET", "service-secret")
	t.Setenv("PROVIDER_API_KEY", "provider-key")
	t.Setenv("UNRELATED_HOST_VARIABLE", "drop-me")
	t.Setenv("PATH", "base-path")
	t.Setenv("HOME", "/home/deos")
	t.Setenv("LANG", "en_US.UTF-8")
	t.Setenv("TZ", "UTC")
	t.Setenv("TMPDIR", "/tmp/deos")

	cases := []struct {
		name      string
		extra     map[string]string
		wantPath  string
		wantExtra map[string]string
	}{
		{
			name:     "no spec environment",
			wantPath: "base-path",
		},
		{
			name: "spec environment overrides and adds",
			extra: map[string]string{
				"PATH":   "spec-path",
				"MY_VAR": "spec-value",
			},
			wantPath:  "spec-path",
			wantExtra: map[string]string{"MY_VAR": "spec-value"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env := mergeEnv(tc.extra)

			for _, key := range []string{
				"INTERNAL_API_TOKEN",
				"AWS_SECRET_ACCESS_KEY",
				"SERVICE_SECRET",
				"PROVIDER_API_KEY",
				"UNRELATED_HOST_VARIABLE",
			} {
				if value, ok := lookupEnv(env, key); ok {
					t.Fatalf("host variable %s leaked into workload env: %q", key, value)
				}
			}
			for _, secret := range []string{
				"super-secret-token",
				"aws-secret",
				"service-secret",
				"provider-key",
			} {
				for _, item := range env {
					if strings.Contains(item, secret) {
						t.Fatalf("secret %q leaked into workload env", secret)
					}
				}
			}

			if value, ok := lookupEnv(env, "PATH"); !ok || value != tc.wantPath {
				t.Fatalf("PATH = %q (present=%t), want %q", value, ok, tc.wantPath)
			}
			for key, want := range map[string]string{
				"HOME":   "/home/deos",
				"LANG":   "en_US.UTF-8",
				"TZ":     "UTC",
				"TMPDIR": "/tmp/deos",
			} {
				if value, ok := lookupEnv(env, key); !ok || value != want {
					t.Fatalf("%s = %q (present=%t), want %q", key, value, ok, want)
				}
			}
			pathEntries := 0
			for _, item := range env {
				if key := envKey(item); strings.EqualFold(key, "PATH") {
					pathEntries++
				}
			}
			if pathEntries != 1 {
				t.Fatalf("workload env has %d PATH entries: %v", pathEntries, env)
			}
			for key, want := range tc.wantExtra {
				if value, ok := lookupEnv(env, key); !ok || value != want {
					t.Fatalf("%s = %q (present=%t), want %q", key, value, ok, want)
				}
			}
		})
	}
}

func lookupEnv(env []string, key string) (string, bool) {
	for _, item := range env {
		if strings.EqualFold(envKey(item), key) {
			if idx := strings.IndexByte(item, '='); idx >= 0 {
				return item[idx+1:], true
			}
			return "", true
		}
	}
	return "", false
}

func envKey(item string) string {
	if idx := strings.IndexByte(item, '='); idx >= 0 {
		return item[:idx]
	}
	return item
}
