package engine

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func TestContainerNameAndRunArgs(t *testing.T) {
	c := &container{runtime: "nerdctl", image: "registry.example/cloud-agent-runner:1"}
	name, err := containerName("run-abc_123")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(name, "deos-cloud-agent-run-abc_123-") {
		t.Fatalf("name = %q", name)
	}
	if len(name) != len("deos-cloud-agent-run-abc_123-")+2*containerNameSuffixBytes {
		t.Fatalf("name has an unexpected suffix: %q", name)
	}
	other, err := containerName("run-abc_123")
	if err != nil {
		t.Fatal(err)
	}
	if other == name {
		t.Fatalf("two attempts reused the container name %q", name)
	}
	if _, err := containerName("bad name"); err == nil {
		t.Fatal("invalid run id produced a container name")
	}
	if _, err := containerName(strings.Repeat("a", 200)); err == nil {
		t.Fatal("oversized run id produced a container name")
	}

	args := c.runArgs(name)
	joined := strings.Join(args, "\x00")
	for _, want := range []string{
		"run\x00--rm\x00-i",
		"--pull=never",
		"--platform\x00linux/amd64",
		"--name\x00" + name,
		"--network\x00none",
		"--memory\x00128m",
		"--memory-swap\x00128m",
		"--cpus\x000.5",
		"--pids-limit\x0064",
		"--user\x0065532:65532",
		"--read-only",
		"--cap-drop\x00ALL",
		"--security-opt\x00no-new-privileges",
		"--tmpfs\x00/tmp:rw,nosuid,nodev,noexec,size=16m",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("run args missing %q: %v", want, args)
		}
	}
	if strings.Contains(joined, "--volume") || strings.Contains(joined, "\x00-v\x00") {
		t.Errorf("run args must not mount host paths: %v", args)
	}
	if args[len(args)-1] != c.image {
		t.Errorf("image is not the final argument: %v", args)
	}
}

func TestNewContainerValidation(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	runtime, err := NewContainer(executable, "registry.example/cloud-agent-runner:1")
	if err != nil {
		t.Fatalf("valid container rejected: %v", err)
	}
	if runtime == nil {
		t.Fatal("valid container is nil")
	}
	if _, err := NewContainer("", "runner:1"); err == nil {
		t.Fatal("empty runtime was accepted")
	}
	if _, err := NewContainer("deos-no-such-runtime-xyz", "runner:1"); err == nil {
		t.Fatal("missing runtime was accepted")
	}
	if _, err := NewContainer(executable, "bad image"); err == nil {
		t.Fatal("invalid image was accepted")
	}
	if _, err := NewContainer(executable, ""); err == nil {
		t.Fatal("empty image was accepted")
	}
}

func TestContainerCancellationRemovesOnlyLaunchedAttempt(t *testing.T) {
	c := &container{runtime: "unused", image: "example/runner:1"}
	var removed []string
	launched := ""
	started := false
	c.command = func(ctx context.Context, args []string) *exec.Cmd {
		started = true
		for i := range args {
			if args[i] == "--name" && i+1 < len(args) {
				launched = args[i+1]
			}
		}
		cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestCloudAgentCancelHelper$")
		cmd.Env = append(os.Environ(), "DEOS_CLOUD_AGENT_CANCEL_HELPER=1")
		return cmd
	}
	c.removeFn = func(name string) {
		if !started {
			t.Errorf("container %q was removed before this attempt launched", name)
		}
		removed = append(removed, name)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		time.Sleep(100 * time.Millisecond)
		cancel()
	}()
	start := Start{RunID: "cancel-run-1", Skill: SkillDailyBrief, Spec: Spec{Topic: "AI"}}
	_, err := c.Run(
		ctx,
		start,
		func(context.Context, string, string, json.RawMessage) (json.RawMessage, error) {
			return json.RawMessage(`{}`), nil
		},
		func(context.Context, json.RawMessage) error { return nil },
	)
	if got := ErrorCode(err); got != CodeCanceled {
		t.Fatalf("code = %q, want %q (%v)", got, CodeCanceled, err)
	}
	if launched == "" || !strings.HasPrefix(launched, "deos-cloud-agent-cancel-run-1-") {
		t.Fatalf("launched container name = %q", launched)
	}
	if len(removed) != 1 || removed[0] != launched {
		t.Fatalf("removed = %v, want exactly [%s]", removed, launched)
	}
}

func TestCloudAgentCancelHelper(t *testing.T) {
	if os.Getenv("DEOS_CLOUD_AGENT_CANCEL_HELPER") != "1" {
		return
	}
	_, _ = io.Copy(io.Discard, os.Stdin)
	os.Exit(0)
}
