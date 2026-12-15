package containerruntime

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type call struct {
	args []string
}

func fakeRuntime(t *testing.T, handler func(args []string) ([]byte, error)) (*Nerdctl, *[]call) {
	t.Helper()
	calls := &[]call{}
	runtime := newWithCommand("nerdctl", func(ctx context.Context, args ...string) ([]byte, error) {
		*calls = append(*calls, call{args: append([]string(nil), args...)})
		return handler(args)
	})
	return runtime, calls
}

func TestStartBuildsContainerArgs(t *testing.T) {
	inspectJSON := `[{"Id":"cid123","Name":"/deos-test","State":{"Status":"running","Running":true,"Paused":false,"ExitCode":0,"Pid":4242}}]`
	runtime, calls := fakeRuntime(t, func(args []string) ([]byte, error) {
		switch args[0] {
		case "inspect":
			return []byte(inspectJSON), nil
		case "rm":
			return nil, errors.New("no such container")
		case "run":
			return []byte("cid123\n"), nil
		default:
			return nil, nil
		}
	})
	spec := Spec{
		Name:           "deos-test",
		Image:          "deos/agentd:m53",
		Args:           []string{"-config", "/etc/deos/agentd.json"},
		Network:        "host",
		ReadOnlyRootfs: true,
		Tmpfs:          []string{"/tmp:rw,size=8m,mode=1777"},
		Mounts:         []Mount{{Source: "/tmp/a.json", Target: "/etc/deos/agentd.json", ReadOnly: true}},
		User:           "65532:65532",
		MemoryMB:       40,
		CPUMillis:      100,
		PidsMax:        128,
	}
	state, err := runtime.Start(context.Background(), spec)
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	if state.ID != "cid123" || state.PID != 4242 || !state.Running {
		t.Fatalf("unexpected state: %+v", state)
	}
	if len(*calls) != 3 {
		t.Fatalf("calls = %d, want rm/run/inspect", len(*calls))
	}
	runCall := (*calls)[1]
	if runCall.args[0] != "run" {
		t.Fatalf("second call = %v", runCall.args)
	}
	joined := strings.Join(runCall.args, " ")
	for _, fragment := range []string{
		"--name deos-test",
		"--memory 40m",
		"--memory-swap 40m",
		"--cpus 0.1",
		"--pids-limit 128",
		"--network host",
		"--read-only",
		"--tmpfs /tmp:rw,size=8m,mode=1777",
		"-v /tmp/a.json:/etc/deos/agentd.json:ro",
		"--user 65532:65532",
		"deos/agentd:m53 -config /etc/deos/agentd.json",
	} {
		if !strings.Contains(joined, fragment) {
			t.Fatalf("run args missing %q: %s", fragment, joined)
		}
	}
}

func TestStartUsesIsolatedProgramHardening(t *testing.T) {
	runtime, calls := fakeRuntime(t, func(args []string) ([]byte, error) {
		return []byte("cid"), nil
	})
	_, err := runtime.Start(context.Background(), Spec{Name: "program", Image: "python:3.12-alpine", Hardened: true})
	if err != nil {
		t.Fatalf("start hardened program: %v", err)
	}
	args := strings.Join((*calls)[1].args, " ")
	for _, flag := range []string{"--pull=never", "--cap-drop ALL", "--security-opt no-new-privileges"} {
		if !strings.Contains(args, flag) {
			t.Errorf("missing %q from %s", flag, args)
		}
	}
}

func TestListParsesStatuses(t *testing.T) {
	output := strings.Join([]string{
		`{"ID":"a1","Names":"deos-a","Status":"Up"}`,
		`{"ID":"b2","Names":"deos-b","Status":"Paused"}`,
		`{"ID":"c3","Names":"deos-c","Status":"Exited (137) 2 seconds ago"}`,
		`{"ID":"d4","Names":"other","Status":"Created"}`,
	}, "\n")
	runtime, _ := fakeRuntime(t, func(args []string) ([]byte, error) { return []byte(output), nil })
	states, err := runtime.List(context.Background())
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(states) != 4 {
		t.Fatalf("states = %d", len(states))
	}
	if !states[0].Running || states[0].Name != "deos-a" {
		t.Fatalf("unexpected running state: %+v", states[0])
	}
	if !states[1].Paused {
		t.Fatalf("expected paused state: %+v", states[1])
	}
	if states[2].Running || states[2].ExitCode != 137 {
		t.Fatalf("unexpected exited state: %+v", states[2])
	}
	if states[3].Running || states[3].Paused {
		t.Fatalf("unexpected created state: %+v", states[3])
	}
}

func TestListRejectsIncompleteInventory(t *testing.T) {
	for _, line := range []string{`{"ID":"partial"`, `{"ID":"unnamed","Status":"Up"}`} {
		runtime, _ := fakeRuntime(t, func([]string) ([]byte, error) {
			return []byte(`{"ID":"a1","Names":"deos-a","Status":"Up"}` + "\n" + line), nil
		})
		if states, err := runtime.List(t.Context()); err == nil {
			t.Errorf("invalid inventory row %q was accepted: %+v", line, states)
		}
	}
}

func TestInspectAndMissingContainer(t *testing.T) {
	inspectJSON := `[{"Id":"cid","Name":"/deos-x","State":{"Status":"exited","Running":false,"Paused":false,"ExitCode":137,"Pid":0}}]`
	runtime, _ := fakeRuntime(t, func(args []string) ([]byte, error) {
		if args[0] == "inspect" {
			return []byte(inspectJSON), nil
		}
		return nil, nil
	})
	state, err := runtime.Inspect(context.Background(), "deos-x")
	if err != nil {
		t.Fatalf("inspect: %v", err)
	}
	if state.Name != "deos-x" || state.ExitCode != 137 || state.Running {
		t.Fatalf("unexpected state: %+v", state)
	}

	missing, _ := fakeRuntime(t, func(args []string) ([]byte, error) {
		return nil, errors.New("no such container")
	})
	if err := missing.Remove(context.Background(), "missing"); err != nil {
		t.Fatalf("remove missing should be ignored: %v", err)
	}
	if err := missing.Stop(context.Background(), "missing", time.Second); err != nil {
		t.Fatalf("stop missing should be ignored: %v", err)
	}
	if err := missing.Pause(context.Background(), "missing"); err == nil {
		t.Fatal("pause missing should fail")
	}
}

func TestPauseUnpauseCommands(t *testing.T) {
	runtime, calls := fakeRuntime(t, func(args []string) ([]byte, error) { return nil, nil })
	if err := runtime.Pause(context.Background(), "deos-p"); err != nil {
		t.Fatalf("pause: %v", err)
	}
	if err := runtime.Unpause(context.Background(), "deos-p"); err != nil {
		t.Fatalf("unpause: %v", err)
	}
	if len(*calls) != 2 || (*calls)[0].args[0] != "pause" || (*calls)[1].args[0] != "unpause" {
		t.Fatalf("unexpected calls: %+v", *calls)
	}
}

func TestStartAddsReservedBrowserOwnerLabel(t *testing.T) {
	const owner = "qy-browser-123e4567-e89b-42d3-a456-426614174000"
	inspectJSON := `[{"Id":"cid123","Name":"/deos-browser","State":{"Status":"running","Running":true,"Paused":false,"ExitCode":0,"Pid":4242},"Config":{"Labels":{"` +
		BrowserSnapshotOwnerLabel + `":"` + owner + `"}}}]`
	runtime, calls := fakeRuntime(t, func(args []string) ([]byte, error) {
		switch args[0] {
		case "inspect":
			return []byte(inspectJSON), nil
		case "rm":
			return nil, errors.New("no such container")
		case "run":
			return []byte("cid123\n"), nil
		default:
			return nil, nil
		}
	})
	profile := filepath.Join(t.TempDir(), "browser-seccomp-v1.65.1.json")
	spec := Spec{
		Name:           "deos-browser",
		Image:          "qiyao/browser:test",
		Hardened:       true,
		BrowserSeccomp: profile,
		BrowserOwnerID: owner,
	}
	state, err := runtime.Start(context.Background(), spec)
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	if len(*calls) != 3 {
		t.Fatalf("calls = %d, want rm/run/inspect", len(*calls))
	}
	runArgs := strings.Join((*calls)[1].args, " ")
	if !strings.Contains(runArgs, "--label "+BrowserSnapshotOwnerLabel+"="+owner) {
		t.Fatalf("run args missing reserved ownership label: %s", runArgs)
	}
	if state.Labels[BrowserSnapshotOwnerLabel] != owner {
		t.Fatalf("inspected labels = %+v", state.Labels)
	}
}

func TestStartRejectsBrowserOwnerLabelWithoutProfile(t *testing.T) {
	runtime, calls := fakeRuntime(t, func([]string) ([]byte, error) { return []byte("cid"), nil })
	_, err := runtime.Start(context.Background(), Spec{
		Name:           "deos-browser",
		Image:          "qiyao/browser:test",
		BrowserOwnerID: "qy-browser-123e4567-e89b-42d3-a456-426614174000",
	})
	if err == nil {
		t.Fatal("ownership label without the hardened browser profile was accepted")
	}
	for _, call := range *calls {
		if call.args[0] == "run" {
			t.Fatalf("rejected spec still reached nerdctl run: %v", call.args)
		}
	}
}

func TestInspectReadsDockerConfigLabels(t *testing.T) {
	inspectJSON := `[{"Id":"cid","Name":"/deos-x","State":{"Status":"exited","Running":false,"Paused":false,"ExitCode":0,"Pid":0},` +
		`"Config":{"Labels":{"deos.internal.browser-snapshot.owner":"qy-browser-123e4567-e89b-42d3-a456-426614174000","user":"value"}}}]`
	runtime, _ := fakeRuntime(t, func(args []string) ([]byte, error) {
		return []byte(inspectJSON), nil
	})
	state, err := runtime.Inspect(context.Background(), "deos-x")
	if err != nil {
		t.Fatalf("inspect: %v", err)
	}
	if state.Labels[BrowserSnapshotOwnerLabel] != "qy-browser-123e4567-e89b-42d3-a456-426614174000" ||
		state.Labels["user"] != "value" {
		t.Fatalf("unexpected labels: %+v", state.Labels)
	}
}

func TestParseExitCode(t *testing.T) {
	cases := map[string]int{
		"Exited (137) 2 seconds ago": 137,
		"Exited (1) 1 minute ago":    1,
		"Up":                         0,
	}
	for status, want := range cases {
		if got := parseExitCode(status); got != want {
			t.Fatalf("parseExitCode(%q) = %d, want %d", status, got, want)
		}
	}
}
