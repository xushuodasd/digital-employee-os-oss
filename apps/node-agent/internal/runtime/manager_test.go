package runtime

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

var workloadBin string

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "deos-workload-*")
	if err != nil {
		fmt.Fprintf(os.Stderr, "create workload dir: %v\n", err)
		os.Exit(1)
	}
	workloadBin = filepath.Join(dir, "alloc")
	build := exec.Command("go", "build", "-o", workloadBin, "./testdata/alloc")
	build.Env = append(os.Environ(), "GOWORK=off", "GOPROXY=off", "GOTOOLCHAIN=auto")
	if output, err := build.CombinedOutput(); err != nil {
		fmt.Fprintf(os.Stderr, "build workload: %v\n%s", err, output)
		os.RemoveAll(dir)
		os.Exit(1)
	}
	code := m.Run()
	os.RemoveAll(dir)
	os.Exit(code)
}

func newTestManager(t *testing.T, mutate func(*Options)) *Manager {
	t.Helper()
	opts := Options{
		NodeID:               "test-node",
		StateDir:             t.TempDir(),
		CPUMillis:            4000,
		MemoryMB:             8192,
		MaxWorkloads:         40,
		DefaultMemoryLimitMB: 64,
		HealthInterval:       100 * time.Millisecond,
		MemorySampleInterval: 50 * time.Millisecond,
		StartupTimeout:       2 * time.Second,
		StopTimeout:          2 * time.Second,
		RestartBackoff:       20 * time.Millisecond,
		Logger:               slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	if mutate != nil {
		mutate(&opts)
	}
	manager, err := NewManager(opts)
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}
	t.Cleanup(func() { shutdownManager(t, manager) })
	return manager
}

func shutdownManager(t *testing.T, manager *Manager) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := manager.Shutdown(ctx); err != nil {
		t.Fatalf("shutdown: %v", err)
	}
}

func waitFor(t *testing.T, timeout time.Duration, description string, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if condition() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", description)
}

func TestLifecycleSleepWakeStopStartDelete(t *testing.T) {
	manager := newTestManager(t, nil)
	view, err := manager.Create(Spec{
		OrgID:         "org-a",
		AppID:         "bid-radar",
		Command:       []string{workloadBin, "-sleep", "30s"},
		MemoryLimitMB: 32,
		RestartPolicy: RestartNever,
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if view.Status != StatusRunning || view.PID <= 0 || !view.Ready {
		t.Fatalf("unexpected create view: %+v", view)
	}
	id := view.Spec.ID

	slept, err := manager.Sleep(id, "org-a")
	if err != nil {
		t.Fatalf("sleep: %v", err)
	}
	if slept.Status != StatusSleeping || slept.Desired != DesiredSleeping {
		t.Fatalf("unexpected sleep view: %+v", slept)
	}

	awake, err := manager.Wake(id, "org-a")
	if err != nil {
		t.Fatalf("wake: %v", err)
	}
	if awake.Status != StatusRunning || awake.Desired != DesiredRunning {
		t.Fatalf("unexpected wake view: %+v", awake)
	}

	stopped, err := manager.Stop(id, "org-a")
	if err != nil {
		t.Fatalf("stop: %v", err)
	}
	if stopped.Status != StatusStopped || stopped.PID != 0 {
		t.Fatalf("unexpected stop view: %+v", stopped)
	}

	restarted, err := manager.Start(id, "org-a")
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	if restarted.Status != StatusRunning || restarted.PID <= 0 {
		t.Fatalf("unexpected start view: %+v", restarted)
	}

	if err := manager.Delete(id, "org-a"); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if _, err := manager.Get(id, "org-a"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected not found after delete, got %v", err)
	}
}

func TestCrashIsolation(t *testing.T) {
	manager := newTestManager(t, nil)
	victim, err := manager.Create(Spec{
		OrgID:         "org-a",
		Command:       []string{workloadBin, "-exit-after", "100ms", "-exit-code", "7"},
		MemoryLimitMB: 32,
		RestartPolicy: RestartNever,
	})
	if err != nil {
		t.Fatalf("create victim: %v", err)
	}
	healthy, err := manager.Create(Spec{
		OrgID:         "org-b",
		Command:       []string{workloadBin, "-sleep", "30s"},
		MemoryLimitMB: 32,
		RestartPolicy: RestartNever,
	})
	if err != nil {
		t.Fatalf("create healthy: %v", err)
	}

	waitFor(t, 5*time.Second, "victim crashed", func() bool {
		current, err := manager.Get(victim.Spec.ID, "org-a")
		return err == nil && current.Status == StatusCrashed
	})
	crashed, err := manager.Get(victim.Spec.ID, "org-a")
	if err != nil {
		t.Fatalf("get victim: %v", err)
	}
	if crashed.LastExitCode == nil || *crashed.LastExitCode != 7 {
		t.Fatalf("expected exit code 7, got %+v", crashed.LastExitCode)
	}
	other, err := manager.Get(healthy.Spec.ID, "org-b")
	if err != nil {
		t.Fatalf("get healthy: %v", err)
	}
	if other.Status != StatusRunning {
		t.Fatalf("healthy workload affected by crash: %+v", other)
	}
}

func TestOnFailureRestartThenCrashed(t *testing.T) {
	manager := newTestManager(t, nil)
	view, err := manager.Create(Spec{
		OrgID:         "org-a",
		Command:       []string{workloadBin, "-exit-after", "40ms", "-exit-code", "1"},
		MemoryLimitMB: 32,
		RestartPolicy: RestartOnFailure,
		MaxRestarts:   2,
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	waitFor(t, 5*time.Second, "restart budget exhausted", func() bool {
		current, err := manager.Get(view.Spec.ID, "org-a")
		return err == nil && current.Status == StatusCrashed && current.Desired == DesiredStopped && current.Restarts >= 2
	})
	current, err := manager.Get(view.Spec.ID, "org-a")
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if current.Desired != DesiredStopped {
		t.Fatalf("expected terminal desired=stopped, got %q", current.Desired)
	}
}

func TestOOMKillIsolation(t *testing.T) {
	var victimPID atomic.Int64
	manager := newTestManager(t, func(opts *Options) {
		opts.RSSReader = func(pid int) (int64, error) {
			if int64(pid) == victimPID.Load() {
				return 64 << 20, nil
			}
			return 2 << 20, nil
		}
	})
	victim, err := manager.Create(Spec{
		OrgID:         "org-a",
		Command:       []string{workloadBin, "-mb", "64", "-sleep", "30s"},
		MemoryLimitMB: 16,
		RestartPolicy: RestartNever,
	})
	if err != nil {
		t.Fatalf("create victim: %v", err)
	}
	victimPID.Store(int64(victim.PID))
	healthy, err := manager.Create(Spec{
		OrgID:         "org-b",
		Command:       []string{workloadBin, "-sleep", "30s"},
		MemoryLimitMB: 64,
		RestartPolicy: RestartNever,
	})
	if err != nil {
		t.Fatalf("create healthy: %v", err)
	}
	waitFor(t, 5*time.Second, "victim oom", func() bool {
		current, err := manager.Get(victim.Spec.ID, "org-a")
		return err == nil && current.Status == StatusOOM
	})
	other, err := manager.Get(healthy.Spec.ID, "org-b")
	if err != nil {
		t.Fatalf("get healthy: %v", err)
	}
	if other.Status != StatusRunning {
		t.Fatalf("healthy workload affected by oom: %+v", other)
	}
}

func TestTenantScopedAccessAndCapacity(t *testing.T) {
	manager := newTestManager(t, func(opts *Options) { opts.MaxWorkloads = 2 })
	first, err := manager.Create(Spec{
		OrgID: "org-a", Command: []string{workloadBin, "-sleep", "30s"},
		MemoryLimitMB: 32, RestartPolicy: RestartNever,
	})
	if err != nil {
		t.Fatalf("create first: %v", err)
	}
	if _, err := manager.Create(Spec{
		OrgID: "org-b", Command: []string{workloadBin, "-sleep", "30s"},
		MemoryLimitMB: 32, RestartPolicy: RestartNever,
	}); err != nil {
		t.Fatalf("create second: %v", err)
	}
	if _, err := manager.Create(Spec{
		OrgID: "org-c", Command: []string{workloadBin, "-sleep", "30s"},
		MemoryLimitMB: 32, RestartPolicy: RestartNever,
	}); !errors.Is(err, ErrCapacity) {
		t.Fatalf("expected capacity error, got %v", err)
	}
	if _, err := manager.Get(first.Spec.ID, "org-b"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected tenant isolated get, got %v", err)
	}
	if _, err := manager.Stop(first.Spec.ID, "org-b"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected tenant isolated stop, got %v", err)
	}
	if _, err := manager.Stop(first.Spec.ID, "org-a"); err != nil {
		t.Fatalf("stop first: %v", err)
	}
	if _, err := manager.Create(Spec{
		OrgID: "org-c", Command: []string{workloadBin, "-sleep", "30s"},
		MemoryLimitMB: 32, RestartPolicy: RestartNever,
	}); err != nil {
		t.Fatalf("create after freeing capacity: %v", err)
	}
}

func TestRestoreAfterShutdown(t *testing.T) {
	dir := t.TempDir()
	options := func() Options {
		return Options{
			NodeID:               "restore-node",
			StateDir:             dir,
			CPUMillis:            4000,
			MemoryMB:             8192,
			MaxWorkloads:         40,
			DefaultMemoryLimitMB: 64,
			HealthInterval:       100 * time.Millisecond,
			MemorySampleInterval: 100 * time.Millisecond,
			StartupTimeout:       2 * time.Second,
			StopTimeout:          2 * time.Second,
			RestartBackoff:       20 * time.Millisecond,
			Logger:               slog.New(slog.NewTextHandler(io.Discard, nil)),
		}
	}
	first, err := NewManager(options())
	if err != nil {
		t.Fatalf("new first manager: %v", err)
	}
	running, err := first.Create(Spec{
		OrgID: "org-a", AppID: "copilot", Command: []string{workloadBin, "-sleep", "30s"},
		MemoryLimitMB: 32, RestartPolicy: RestartNever,
	})
	if err != nil {
		t.Fatalf("create running: %v", err)
	}
	sleeping, err := first.Create(Spec{
		OrgID: "org-b", AppID: "bids", Command: []string{workloadBin, "-sleep", "30s"},
		MemoryLimitMB: 32, RestartPolicy: RestartNever,
	})
	if err != nil {
		t.Fatalf("create sleeping: %v", err)
	}
	if _, err := first.Sleep(sleeping.Spec.ID, "org-b"); err != nil {
		t.Fatalf("sleep: %v", err)
	}
	stopped, err := first.Create(Spec{
		OrgID: "org-c", AppID: "decks", Command: []string{workloadBin, "-sleep", "30s"},
		MemoryLimitMB: 32, RestartPolicy: RestartNever,
	})
	if err != nil {
		t.Fatalf("create stopped: %v", err)
	}
	if _, err := first.Stop(stopped.Spec.ID, "org-c"); err != nil {
		t.Fatalf("stop: %v", err)
	}
	oldPID := running.PID
	shutdownManager(t, first)

	stateData, err := os.ReadFile(filepath.Join(dir, "node-state.json"))
	if err != nil {
		t.Fatalf("read state: %v", err)
	}
	for _, id := range []string{running.Spec.ID, sleeping.Spec.ID, stopped.Spec.ID} {
		if !strings.Contains(string(stateData), id) {
			t.Fatalf("state file missing workload %s", id)
		}
	}

	second, err := NewManager(options())
	if err != nil {
		t.Fatalf("new second manager: %v", err)
	}
	t.Cleanup(func() { shutdownManager(t, second) })
	started, err := second.Restore()
	if err != nil {
		t.Fatalf("restore: %v", err)
	}
	if started != 2 {
		t.Fatalf("expected 2 restored processes, got %d", started)
	}

	restoredRunning, err := second.Get(running.Spec.ID, "org-a")
	if err != nil {
		t.Fatalf("get restored running: %v", err)
	}
	if restoredRunning.Status != StatusRunning || !restoredRunning.Recovered ||
		restoredRunning.PID == 0 || restoredRunning.PID == oldPID {
		t.Fatalf("unexpected restored running view: %+v", restoredRunning)
	}
	if restoredRunning.Spec.OrgID != "org-a" || restoredRunning.Spec.AppID != "copilot" {
		t.Fatalf("spec not preserved: %+v", restoredRunning.Spec)
	}

	restoredSleeping, err := second.Get(sleeping.Spec.ID, "org-b")
	if err != nil {
		t.Fatalf("get restored sleeping: %v", err)
	}
	if restoredSleeping.Status != StatusSleeping || restoredSleeping.PID == 0 {
		t.Fatalf("unexpected restored sleeping view: %+v", restoredSleeping)
	}

	restoredStopped, err := second.Get(stopped.Spec.ID, "org-c")
	if err != nil {
		t.Fatalf("get restored stopped: %v", err)
	}
	if restoredStopped.Status != StatusStopped || restoredStopped.PID != 0 {
		t.Fatalf("unexpected restored stopped view: %+v", restoredStopped)
	}

	woken, err := second.Wake(sleeping.Spec.ID, "org-b")
	if err != nil {
		t.Fatalf("wake restored: %v", err)
	}
	if woken.Status != StatusRunning {
		t.Fatalf("unexpected wake view: %+v", woken)
	}
}

func TestCgroupLimitsApplied(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "cgroup.controllers"), []byte("cpu memory pids\n"), 0o644); err != nil {
		t.Fatalf("write controllers: %v", err)
	}
	manager := newTestManager(t, func(opts *Options) {
		opts.CgroupMode = "enforce"
		opts.CgroupRoot = root
	})
	view, err := manager.Create(Spec{
		OrgID: "org-a", Command: []string{workloadBin, "-sleep", "30s"},
		MemoryLimitMB: 32, CPUQuotaMillis: 100, RestartPolicy: RestartNever,
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	manager.mu.Lock()
	handle := manager.workloads[view.Spec.ID].cg
	manager.mu.Unlock()
	if handle == nil {
		t.Fatal("expected cgroup handle")
	}
	assertFile := func(name, want string) {
		t.Helper()
		data, err := os.ReadFile(filepath.Join(handle.Path(), name))
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		if got := strings.TrimSpace(string(data)); got != want {
			t.Fatalf("%s = %q, want %q", name, got, want)
		}
	}
	assertFile("memory.max", "33554432")
	assertFile("memory.swap.max", "0")
	assertFile("cpu.max", "10000 100000")
	assertFile("pids.max", "256")
	assertFile("cgroup.procs", fmt.Sprint(view.PID))

	info := manager.NodeInfo()
	if !info.CgroupActive || info.CgroupMode != "enforce" {
		t.Fatalf("unexpected cgroup info: %+v", info)
	}
	if info.Usage.ReservedCPUMillis != 100 {
		t.Fatalf("reserved cpu = %d", info.Usage.ReservedCPUMillis)
	}
	if _, err := manager.Stop(view.Spec.ID, "org-a"); err != nil {
		t.Fatalf("stop: %v", err)
	}
	if _, err := os.Stat(handle.Path()); !os.IsNotExist(err) {
		t.Fatalf("cgroup not removed: %v", err)
	}
}

func TestCgroupOOMDetection(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "cgroup.controllers"), []byte("cpu memory pids\n"), 0o644); err != nil {
		t.Fatalf("write controllers: %v", err)
	}
	manager := newTestManager(t, func(opts *Options) {
		opts.CgroupMode = "enforce"
		opts.CgroupRoot = root
		opts.MemorySampleInterval = 50 * time.Millisecond
	})
	victim, err := manager.Create(Spec{
		OrgID: "org-a", Command: []string{workloadBin, "-mb", "32", "-sleep", "30s"},
		MemoryLimitMB: 16, RestartPolicy: RestartNever,
	})
	if err != nil {
		t.Fatalf("create victim: %v", err)
	}
	healthy, err := manager.Create(Spec{
		OrgID: "org-b", Command: []string{workloadBin, "-sleep", "30s"},
		MemoryLimitMB: 32, RestartPolicy: RestartNever,
	})
	if err != nil {
		t.Fatalf("create healthy: %v", err)
	}
	manager.mu.Lock()
	handle := manager.workloads[victim.Spec.ID].cg
	manager.mu.Unlock()
	if handle == nil {
		t.Fatal("expected cgroup handle")
	}
	if err := os.WriteFile(filepath.Join(handle.Path(), "memory.events"), []byte("oom 1\noom_kill 1\n"), 0o644); err != nil {
		t.Fatalf("write memory.events: %v", err)
	}
	waitFor(t, 5*time.Second, "cgroup oom", func() bool {
		current, err := manager.Get(victim.Spec.ID, "org-a")
		return err == nil && current.Status == StatusOOM
	})
	other, err := manager.Get(healthy.Spec.ID, "org-b")
	if err != nil {
		t.Fatalf("get healthy: %v", err)
	}
	if other.Status != StatusRunning {
		t.Fatalf("healthy workload affected by cgroup oom: %+v", other)
	}
}

func TestCPUReservationCapacity(t *testing.T) {
	manager := newTestManager(t, func(opts *Options) {
		opts.CPUMillis = 200
		opts.MaxWorkloads = 10
	})
	for i := 0; i < 2; i++ {
		if _, err := manager.Create(Spec{
			OrgID: fmt.Sprintf("org-%d", i), Command: []string{workloadBin, "-sleep", "30s"},
			MemoryLimitMB: 32, CPUQuotaMillis: 100, RestartPolicy: RestartNever,
		}); err != nil {
			t.Fatalf("create %d: %v", i, err)
		}
	}
	if _, err := manager.Create(Spec{
		OrgID: "org-x", Command: []string{workloadBin, "-sleep", "30s"},
		MemoryLimitMB: 32, CPUQuotaMillis: 100, RestartPolicy: RestartNever,
	}); !errors.Is(err, ErrCapacity) {
		t.Fatalf("expected cpu capacity error, got %v", err)
	}
}

func TestRestoreRejectsInvalidState(t *testing.T) {
	dir := t.TempDir()
	state := `{
  "version": 1,
  "nodeId": "restore-node",
  "savedAt": "2026-01-01T00:00:00Z",
  "workloads": [
    {
      "spec": {"id": "bad", "orgId": "org-a", "command": []},
      "desired": "running",
      "restarts": 0,
      "createdAt": "2026-01-01T00:00:00Z"
    }
  ]
}`
	if err := os.WriteFile(filepath.Join(dir, "node-state.json"), []byte(state), 0o640); err != nil {
		t.Fatalf("write state: %v", err)
	}
	manager, err := NewManager(Options{StateDir: dir, Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}
	t.Cleanup(func() { shutdownManager(t, manager) })
	if _, err := manager.Restore(); err == nil {
		t.Fatal("expected invalid state to be rejected")
	}
}

func TestMemorySampleUpdatesRSS(t *testing.T) {
	manager := newTestManager(t, func(opts *Options) {
		opts.RSSReader = func(pid int) (int64, error) { return 5 << 20, nil }
	})
	view, err := manager.Create(Spec{
		OrgID: "org-a", Command: []string{workloadBin, "-sleep", "30s"},
		MemoryLimitMB: 64, RestartPolicy: RestartNever,
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	waitFor(t, 3*time.Second, "rss sample", func() bool {
		current, err := manager.Get(view.Spec.ID, "org-a")
		return err == nil && current.RSSBytes == 5<<20
	})
}

func TestReadRSSPlatform(t *testing.T) {
	if goruntime.GOOS != "linux" && goruntime.GOOS != "darwin" {
		t.Skip("RSS sampling is unsupported on this platform")
	}
	command := exec.Command(workloadBin, "-mb", "4", "-sleep", "10s")
	if err := command.Start(); err != nil {
		t.Fatalf("start memory workload: %v", err)
	}
	t.Cleanup(func() {
		_ = command.Process.Kill()
		_ = command.Wait()
	})

	// Start returns before the child has touched its memory pages.
	waitFor(t, 3*time.Second, "memory workload to become resident", func() bool {
		rss, err := readRSSBytes(command.Process.Pid)
		if err != nil {
			t.Fatalf("sample workload RSS: %v", err)
		}
		const minimumResident = 2 << 20
		return rss >= minimumResident
	})
}

func TestHTTPReadinessColdStart(t *testing.T) {
	health := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer health.Close()

	manager := newTestManager(t, nil)
	view, err := manager.Create(Spec{
		OrgID:         "org-a",
		Command:       []string{workloadBin, "-sleep", "30s"},
		MemoryLimitMB: 32,
		RestartPolicy: RestartNever,
		HealthCheck: &HealthCheck{
			Type:             "http",
			URL:              health.URL,
			IntervalSeconds:  1,
			TimeoutSeconds:   1,
			FailureThreshold: 3,
		},
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	waitFor(t, 3*time.Second, "http readiness", func() bool {
		current, err := manager.Get(view.Spec.ID, "org-a")
		return err == nil && current.Ready && current.ColdStartMs > 0
	})
	metrics := manager.Metrics()
	if metrics.ColdStart.Samples == 0 || metrics.ColdStart.P95Ms <= 0 {
		t.Fatalf("cold start stats not recorded: %+v", metrics.ColdStart)
	}
}

func TestDensity40ProcessWorkloads(t *testing.T) {
	manager := newTestManager(t, func(opts *Options) {
		opts.MaxWorkloads = 40
		opts.MemorySampleInterval = 10 * time.Second
	})

	views := make([]View, 0, 40)
	for i := 0; i < 40; i++ {
		view, err := manager.Create(Spec{
			OrgID:         fmt.Sprintf("org-%02d", i%10),
			Command:       []string{workloadBin, "-sleep", "30s"},
			MemoryLimitMB: 32,
			RestartPolicy: RestartNever,
		})
		if err != nil {
			t.Fatalf("create workload %d: %v", i, err)
		}
		views = append(views, view)
	}

	info := manager.NodeInfo()
	if info.Usage.Running != 40 || info.Usage.Workloads != 40 {
		t.Fatalf("expected 40 running workloads, got %+v", info.Usage)
	}
	if info.Usage.ReservedMemoryMB != 40*32 {
		t.Fatalf("unexpected reserved memory: %d", info.Usage.ReservedMemoryMB)
	}
	metrics := manager.Metrics()
	if metrics.ColdStart.Samples < 40 || metrics.ColdStart.P95Ms <= 0 {
		t.Fatalf("unexpected cold start stats: %+v", metrics.ColdStart)
	}
	t.Logf("density: running=%d reserved=%dMB coldStart=%+v",
		info.Usage.Running, info.Usage.ReservedMemoryMB, metrics.ColdStart)

	victim := views[0]
	if err := syscall.Kill(-victim.PID, syscall.SIGKILL); err != nil {
		t.Fatalf("kill victim: %v", err)
	}
	waitFor(t, 5*time.Second, "victim crashed", func() bool {
		current, err := manager.Get(victim.Spec.ID, victim.Spec.OrgID)
		return err == nil && current.Status == StatusCrashed
	})
	if running := manager.NodeInfo().Usage.Running; running != 39 {
		t.Fatalf("expected 39 running workloads after one crash, got %d", running)
	}
}

func TestPercentile(t *testing.T) {
	values := []float64{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}
	if got := percentile(values, 0.5); got != 5 {
		t.Fatalf("p50 = %v, want 5", got)
	}
	if got := percentile(values, 0.95); got != 10 {
		t.Fatalf("p95 = %v, want 10", got)
	}
	if got := percentile(nil, 0.95); got != 0 {
		t.Fatalf("empty p95 = %v, want 0", got)
	}
}

func TestNodeInfoAdvertisesProgramAIEgressOnlyForContainerBackend(t *testing.T) {
	allowed := &EgressRule{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}

	container := newContainerTestManager(t, newFakeContainerRuntime(), func(opts *Options) {
		opts.ProgramAIEgress = allowed
	})
	if !container.NodeInfo().ProgramAIEgress {
		t.Fatal("program AI egress not advertised for nerdctl with a configured rule")
	}

	unconfigured := newContainerTestManager(t, newFakeContainerRuntime(), nil)
	if unconfigured.NodeInfo().ProgramAIEgress {
		t.Fatal("program AI egress advertised without a configured rule")
	}

	exec := newTestManager(t, func(opts *Options) { opts.ProgramAIEgress = allowed })
	if exec.NodeInfo().ProgramAIEgress {
		t.Fatal("program AI egress advertised for the exec backend")
	}
}
