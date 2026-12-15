package cgroup

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func testLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func testRoot(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "cgroup.controllers"), []byte("cpuset cpu io memory pids\n"), 0o644); err != nil {
		t.Fatalf("write controllers: %v", err)
	}
	return root
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return strings.TrimSpace(string(data))
}

func TestCreateWritesLimitsAndRemoves(t *testing.T) {
	root := testRoot(t)
	manager, err := New(Options{Mode: ModeEnforce, Root: root, Logger: testLogger()})
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}
	if !manager.Active() || !manager.Enforce() {
		t.Fatalf("expected active enforce manager")
	}
	subtree := readFile(t, filepath.Join(root, workloadDir, "cgroup.subtree_control"))
	for _, controller := range []string{"+memory", "+pids", "+cpu"} {
		if !strings.Contains(subtree, controller) {
			t.Fatalf("subtree_control %q missing %s", subtree, controller)
		}
	}
	handle, err := manager.Create("wl-test", Limits{MemoryBytes: 32 << 20, CPUQuotaMillis: 100, PidsMax: 128})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if got := readFile(t, filepath.Join(handle.Path(), "memory.max")); got != "33554432" {
		t.Fatalf("memory.max = %s", got)
	}
	if got := readFile(t, filepath.Join(handle.Path(), "memory.swap.max")); got != "0" {
		t.Fatalf("memory.swap.max = %s", got)
	}
	if got := readFile(t, filepath.Join(handle.Path(), "pids.max")); got != "128" {
		t.Fatalf("pids.max = %s", got)
	}
	if got := readFile(t, filepath.Join(handle.Path(), "cpu.max")); got != "10000 100000" {
		t.Fatalf("cpu.max = %s", got)
	}
	if err := handle.AddPID(os.Getpid()); err != nil {
		t.Fatalf("add pid: %v", err)
	}
	if got := readFile(t, filepath.Join(handle.Path(), "cgroup.procs")); got != strconv.Itoa(os.Getpid()) {
		t.Fatalf("cgroup.procs = %q", got)
	}
	if err := handle.Remove(); err != nil {
		t.Fatalf("remove: %v", err)
	}
	if _, err := os.Stat(handle.Path()); !os.IsNotExist(err) {
		t.Fatalf("cgroup still exists: %v", err)
	}
}

func TestMemoryAndOOMCounters(t *testing.T) {
	root := testRoot(t)
	manager, err := New(Options{Mode: ModeEnforce, Root: root, Logger: testLogger()})
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}
	handle, err := manager.Create("wl-oom", Limits{MemoryBytes: 8 << 20})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if err := os.WriteFile(filepath.Join(handle.Path(), "memory.current"), []byte("7340032\n"), 0o644); err != nil {
		t.Fatalf("write memory.current: %v", err)
	}
	memory, err := handle.CurrentMemoryBytes()
	if err != nil || memory != 7<<20 {
		t.Fatalf("memory.current = %d, %v", memory, err)
	}
	if kills, err := handle.OOMKills(); err != nil || kills != 0 {
		t.Fatalf("oom kills = %d, %v", kills, err)
	}
	events := "low 0\nhigh 0\nmax 3\noom 1\noom_kill 2\noom_group_kill 0\n"
	if err := os.WriteFile(filepath.Join(handle.Path(), "memory.events"), []byte(events), 0o644); err != nil {
		t.Fatalf("write memory.events: %v", err)
	}
	if kills, err := handle.OOMKills(); err != nil || kills != 2 {
		t.Fatalf("oom kills = %d, %v", kills, err)
	}
}

func TestAutoWithoutCgroupDisabled(t *testing.T) {
	manager, err := New(Options{Mode: ModeAuto, Root: filepath.Join(t.TempDir(), "missing"), Logger: testLogger()})
	if err != nil {
		t.Fatalf("auto should not fail: %v", err)
	}
	if manager.Active() {
		t.Fatal("expected cgroup disabled")
	}
	if handle, err := manager.Create("wl", Limits{}); err != nil || handle != nil {
		t.Fatalf("create on disabled manager = %v, %v", handle, err)
	}
}

func TestEnforceWithoutCgroupFails(t *testing.T) {
	if _, err := New(Options{Mode: ModeEnforce, Root: filepath.Join(t.TempDir(), "missing"), Logger: testLogger()}); err == nil {
		t.Fatal("expected enforce mode to fail without cgroup")
	}
}

func TestInvalidModeFails(t *testing.T) {
	if _, err := New(Options{Mode: Mode("bogus"), Root: t.TempDir(), Logger: testLogger()}); err == nil {
		t.Fatal("expected invalid mode error")
	}
}

func TestMissingControllersDisablesAuto(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "cgroup.controllers"), []byte("cpu io\n"), 0o644); err != nil {
		t.Fatalf("write controllers: %v", err)
	}
	manager, err := New(Options{Mode: ModeAuto, Root: root, Logger: testLogger()})
	if err != nil {
		t.Fatalf("auto should not fail: %v", err)
	}
	if manager.Active() {
		t.Fatal("expected cgroup disabled without memory/pids")
	}
}

func TestSanitizeID(t *testing.T) {
	if got := sanitizeID("wl_test/../x"); strings.ContainsAny(got, "/ ") || !strings.HasPrefix(got, "deos-") {
		t.Fatalf("unsafe cgroup id: %q", got)
	}
}
