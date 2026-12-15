//go:build linux

package runtime

import (
	"strings"
	"testing"
)

func TestBuildShellCommandUsesMinimalEnv(t *testing.T) {
	t.Setenv("INTERNAL_API_TOKEN", "shell-secret-token")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "shell-aws-secret")
	t.Setenv("SERVICE_KEY", "shell-service-key")
	t.Setenv("TERM", "xterm-256color")
	t.Setenv("PATH", "shell-path")

	cases := []struct {
		name      string
		backend   string
		container string
	}{
		{name: "exec backend", backend: "exec"},
		{name: "nerdctl backend", backend: "nerdctl", container: "deos-ws-test"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cmd, err := buildShellCommand(tc.backend, "nerdctl", tc.container, t.TempDir())
			if err != nil {
				t.Fatalf("build shell command: %v", err)
			}
			if len(cmd.Env) == 0 {
				t.Fatal("shell command has no environment")
			}
			for _, key := range []string{"INTERNAL_API_TOKEN", "AWS_SECRET_ACCESS_KEY", "SERVICE_KEY"} {
				if value, ok := lookupEnv(cmd.Env, key); ok {
					t.Fatalf("host variable %s leaked into terminal env: %q", key, value)
				}
			}
			if value, ok := lookupEnv(cmd.Env, "TERM"); !ok || value != "xterm-256color" {
				t.Fatalf("TERM = %q (present=%t), want xterm-256color", value, ok)
			}
			if value, ok := lookupEnv(cmd.Env, "PATH"); !ok || value != "shell-path" {
				t.Fatalf("PATH = %q (present=%t), want shell-path", value, ok)
			}
			if tc.backend == "nerdctl" {
				for _, arg := range cmd.Args {
					if arg == "-e" || strings.HasPrefix(arg, "--env") {
						t.Fatalf("nerdctl exec must not pass environment flags: %v", cmd.Args)
					}
				}
			}
		})
	}
}
