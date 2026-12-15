package runtime

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/node-agent/internal/containerruntime"
)

type fakeContainerRuntime struct {
	mu         sync.Mutex
	states     map[string]containerruntime.State
	starts     int
	stops      int
	pauses     int
	lastSpec   containerruntime.Spec
	startErr   error
	listErr    error
	inspectErr error
	stopErr    error
	removeErr  error
	keepOnStop bool
	stopHook   func(string)
	startDelay time.Duration
}

func newFakeContainerRuntime() *fakeContainerRuntime {
	return &fakeContainerRuntime{states: map[string]containerruntime.State{}}
}

func (f *fakeContainerRuntime) Start(ctx context.Context, spec containerruntime.Spec) (containerruntime.State, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.starts++
	f.lastSpec = spec
	if f.startDelay > 0 {
		time.Sleep(f.startDelay)
	}
	if f.startErr != nil {
		return containerruntime.State{}, f.startErr
	}
	var labels map[string]string
	if spec.BrowserOwnerID != "" {
		labels = map[string]string{containerruntime.BrowserSnapshotOwnerLabel: spec.BrowserOwnerID}
	}
	state := containerruntime.State{
		Name:    spec.Name,
		ID:      fmt.Sprintf("cid-%d", f.starts),
		Status:  "running",
		Running: true,
		PID:     10000 + f.starts,
		Mounts:  spec.Mounts,
		Labels:  labels,
	}
	f.states[spec.Name] = state
	return state, nil
}

func (f *fakeContainerRuntime) List(ctx context.Context) ([]containerruntime.State, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.listErr != nil {
		return nil, f.listErr
	}
	result := make([]containerruntime.State, 0, len(f.states))
	for _, state := range f.states {
		result = append(result, state)
	}
	return result, nil
}

func (f *fakeContainerRuntime) resolveLocked(key string) (string, containerruntime.State, bool) {
	if state, ok := f.states[key]; ok {
		return key, state, true
	}
	for name, state := range f.states {
		if state.ID == key {
			return name, state, true
		}
	}
	for name, state := range f.states {
		if len(key) >= 4 && strings.HasPrefix(state.ID, key) {
			return name, state, true
		}
	}
	return "", containerruntime.State{}, false
}

func (f *fakeContainerRuntime) Inspect(ctx context.Context, name string) (containerruntime.State, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.inspectErr != nil {
		return containerruntime.State{}, f.inspectErr
	}
	_, state, ok := f.resolveLocked(name)
	if !ok {
		return containerruntime.State{}, errors.New("not found")
	}
	return state, nil
}

func (f *fakeContainerRuntime) Stop(ctx context.Context, name string, timeout time.Duration) error {
	f.mu.Lock()
	hook := f.stopHook
	f.mu.Unlock()
	if hook != nil {
		hook(name)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.stops++
	if f.stopErr != nil {
		return f.stopErr
	}
	resolved, _, ok := f.resolveLocked(name)
	if ok && !f.keepOnStop {
		delete(f.states, resolved)
	}
	return nil
}

func (f *fakeContainerRuntime) Remove(ctx context.Context, name string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.removeErr != nil {
		return f.removeErr
	}
	if resolved, _, ok := f.resolveLocked(name); ok {
		delete(f.states, resolved)
	}
	return nil
}

func (f *fakeContainerRuntime) Pause(ctx context.Context, name string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	resolved, state, ok := f.resolveLocked(name)
	if !ok {
		return errors.New("not found")
	}
	f.pauses++
	state.Status = "Paused"
	state.Running = false
	state.Paused = true
	f.states[resolved] = state
	return nil
}

func (f *fakeContainerRuntime) Unpause(ctx context.Context, name string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	resolved, state, ok := f.resolveLocked(name)
	if !ok {
		return errors.New("not found")
	}
	state.Status = "Up"
	state.Running = true
	state.Paused = false
	f.states[resolved] = state
	return nil
}

func (f *fakeContainerRuntime) Exec(_ context.Context, _ string, _ containerruntime.ExecOptions) (containerruntime.ExecSession, error) {
	return nil, errors.New("exec is not supported by the runtime fake")
}

func (f *fakeContainerRuntime) exit(name string, code int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	state := f.states[name]
	state.Status = fmt.Sprintf("Exited (%d)", code)
	state.Running = false
	state.Paused = false
	state.ExitCode = code
	f.states[name] = state
}

func (f *fakeContainerRuntime) startCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.starts
}

func (f *fakeContainerRuntime) running() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	count := 0
	for _, state := range f.states {
		if state.Running || state.Paused {
			count++
		}
	}
	return count
}

func (f *fakeContainerRuntime) snapshot() map[string]containerruntime.State {
	f.mu.Lock()
	defer f.mu.Unlock()
	result := make(map[string]containerruntime.State, len(f.states))
	for name, state := range f.states {
		result[name] = state
	}
	return result
}

func containerSpec(org string, policy RestartPolicy) Spec {
	return Spec{
		OrgID:          org,
		AppID:          "copilot",
		Command:        []string{"-config", "/etc/deos/agentd.json"},
		MemoryLimitMB:  32,
		CPUQuotaMillis: 100,
		RestartPolicy:  policy,
		Container: &ContainerSpec{
			Image:   "deos/agentd:m53",
			Network: "host",
			Mounts:  []ContainerMount{{Source: "/tmp/a.json", Target: "/etc/deos/agentd.json", ReadOnly: true}},
		},
	}
}

func newContainerTestManager(t *testing.T, fake *fakeContainerRuntime, mutate func(*Options)) *Manager {
	t.Helper()
	return newTestManager(t, func(opts *Options) {
		opts.Backend = "nerdctl"
		opts.ContainerRuntime = fake
		opts.ContainerPollInterval = 20 * time.Millisecond
		if mutate != nil {
			mutate(opts)
		}
	})
}

func TestContainerLifecycle(t *testing.T) {
	fake := newFakeContainerRuntime()
	manager := newContainerTestManager(t, fake, nil)
	view, err := manager.Create(containerSpec("org-a", RestartNever))
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if view.Status != StatusRunning || view.PID == 0 || !view.Ready || view.Spec.Container == nil {
		t.Fatalf("unexpected view: %+v", view)
	}
	if fake.startCount() != 1 {
		t.Fatalf("starts = %d", fake.startCount())
	}
	info := manager.NodeInfo()
	if info.Backend != "nerdctl" || info.CgroupActive {
		t.Fatalf("unexpected node info: %+v", info)
	}

	slept, err := manager.Sleep(view.Spec.ID, "org-a")
	if err != nil {
		t.Fatalf("sleep: %v", err)
	}
	if slept.Status != StatusSleeping {
		t.Fatalf("sleep status = %s", slept.Status)
	}
	awake, err := manager.Wake(view.Spec.ID, "org-a")
	if err != nil {
		t.Fatalf("wake: %v", err)
	}
	if awake.Status != StatusRunning {
		t.Fatalf("wake status = %s", awake.Status)
	}

	stopped, err := manager.Stop(view.Spec.ID, "org-a")
	if err != nil {
		t.Fatalf("stop: %v", err)
	}
	if stopped.Status != StatusStopped || stopped.PID != 0 {
		t.Fatalf("stop view: %+v", stopped)
	}
	if fake.running() != 0 {
		t.Fatalf("container still running after stop")
	}

	restarted, err := manager.Start(view.Spec.ID, "org-a")
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	if restarted.Status != StatusRunning || fake.startCount() != 2 {
		t.Fatalf("restart view: %+v starts=%d", restarted, fake.startCount())
	}
	if err := manager.Delete(view.Spec.ID, "org-a"); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if _, err := manager.Get(view.Spec.ID, "org-a"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected not found, got %v", err)
	}
}

func TestContainerCrashRestart(t *testing.T) {
	fake := newFakeContainerRuntime()
	manager := newContainerTestManager(t, fake, nil)
	view, err := manager.Create(containerSpec("org-a", RestartOnFailure))
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	fake.exit(containerName(view.Spec.ID), 1)
	deadline := time.Now().Add(5 * time.Second)
	var current View
	for time.Now().Before(deadline) {
		value, err := manager.Get(view.Spec.ID, "org-a")
		if err == nil {
			current = value
			if current.Status == StatusRunning && current.Restarts >= 1 {
				break
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	if current.Status != StatusRunning || current.Restarts < 1 {
		t.Fatalf("container did not restart: view=%+v starts=%d", current, fake.startCount())
	}
	if fake.startCount() < 2 {
		t.Fatalf("expected restart, starts=%d", fake.startCount())
	}
}

func TestContainerOOM(t *testing.T) {
	fake := newFakeContainerRuntime()
	manager := newContainerTestManager(t, fake, func(opts *Options) {
		opts.MemorySampleInterval = 20 * time.Millisecond
	})
	view, err := manager.Create(containerSpec("org-oom", RestartNever))
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	fake.exit(containerName(view.Spec.ID), 137)
	deadline := time.Now().Add(5 * time.Second)
	var current View
	for time.Now().Before(deadline) {
		value, err := manager.Get(view.Spec.ID, "org-oom")
		if err == nil {
			current = value
			if current.Status == StatusOOM {
				break
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	if current.Status != StatusOOM {
		manager.mu.Lock()
		internal := manager.workloads[view.Spec.ID]
		container := internal.container
		status := internal.status
		desired := internal.desired
		gen := internal.gen
		manager.mu.Unlock()
		t.Fatalf("container did not become oom: view=%+v states=%+v container=%+v status=%v desired=%v gen=%d",
			current, fake.snapshot(), container, status, desired, gen)
	}
	if current.LastExitCode == nil || *current.LastExitCode != 137 || current.Desired != DesiredStopped {
		t.Fatalf("unexpected oom view: %+v", current)
	}
}

func TestContainerRestoreAfterShutdown(t *testing.T) {
	dir := t.TempDir()
	options := func(fake *fakeContainerRuntime) Options {
		return Options{
			NodeID:                "container-node",
			StateDir:              dir,
			CPUMillis:             4000,
			MemoryMB:              8192,
			MaxWorkloads:          40,
			DefaultMemoryLimitMB:  64,
			HealthInterval:        100 * time.Millisecond,
			MemorySampleInterval:  100 * time.Millisecond,
			StartupTimeout:        2 * time.Second,
			StopTimeout:           2 * time.Second,
			RestartBackoff:        20 * time.Millisecond,
			Backend:               "nerdctl",
			ContainerRuntime:      fake,
			ContainerPollInterval: 20 * time.Millisecond,
			Logger:                slog.New(slog.NewTextHandler(io.Discard, nil)),
		}
	}
	firstFake := newFakeContainerRuntime()
	first, err := NewManager(options(firstFake))
	if err != nil {
		t.Fatalf("new first: %v", err)
	}
	view, err := first.Create(containerSpec("org-a", RestartNever))
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	shutdownManager(t, first)

	secondFake := newFakeContainerRuntime()
	second, err := NewManager(options(secondFake))
	if err != nil {
		t.Fatalf("new second: %v", err)
	}
	t.Cleanup(func() { shutdownManager(t, second) })
	started, err := second.Restore()
	if err != nil {
		t.Fatalf("restore: %v", err)
	}
	if started != 1 || secondFake.startCount() != 1 {
		t.Fatalf("started=%d fakeStarts=%d", started, secondFake.startCount())
	}
	restored, err := second.Get(view.Spec.ID, "org-a")
	if err != nil {
		t.Fatalf("get restored: %v", err)
	}
	if restored.Status != StatusRunning || !restored.Recovered || restored.Spec.Container == nil {
		t.Fatalf("unexpected restored view: %+v", restored)
	}
}

func TestContainerBackendCompatibility(t *testing.T) {
	execManager := newTestManager(t, nil)
	if _, err := execManager.Create(containerSpec("org-a", RestartNever)); !errors.Is(err, ErrInvalid) {
		t.Fatalf("exec backend should reject container spec, got %v", err)
	}

	fake := newFakeContainerRuntime()
	containerManager := newContainerTestManager(t, fake, nil)
	spec := containerSpec("org-a", RestartNever)
	spec.Container = nil
	if _, err := containerManager.Create(spec); !errors.Is(err, ErrInvalid) {
		t.Fatalf("container backend should require container spec, got %v", err)
	}
}

func programEgressSpec(id string, egress []EgressRule) Spec {
	return Spec{
		ID: id, OrgID: "org-a", AppID: "program",
		Command: []string{"python3", "/program/main.py"}, MemoryLimitMB: 32,
		RestartPolicy: RestartNever,
		Container: &ContainerSpec{
			Image: "python:3.12-alpine", User: "65532:65532", ReadOnlyRootfs: true,
			SecurityProfile: isolatedProgramProfile,
			NetworkPolicy:   &NetworkPolicy{Mode: "isolated", Egress: egress},
		},
	}
}

func TestCreateProgramWorkloadHonoursConfiguredAIEgress(t *testing.T) {
	allowed := &EgressRule{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}
	exact := []EgressRule{{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}}

	configured := newContainerTestManager(t, newFakeContainerRuntime(), func(opts *Options) {
		opts.ProgramAIEgress = allowed
		opts.Networks = &fakeNetworkManager{}
	})
	if _, err := configured.Create(programEgressSpec("program-configured", exact)); err != nil {
		t.Fatalf("configured program create: %v", err)
	}

	unconfigured := newContainerTestManager(t, newFakeContainerRuntime(), func(opts *Options) {
		opts.Networks = &fakeNetworkManager{}
	})
	if _, err := unconfigured.Create(programEgressSpec("program-unconfigured", exact)); !errors.Is(err, ErrInvalid) {
		t.Fatalf("unconfigured program create should be rejected, got %v", err)
	}
}

func TestRestoreQuarantinesStaleProgramEgress(t *testing.T) {
	dir := t.TempDir()
	allowed := &EgressRule{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}
	stale := programEgressSpec("program-stale", []EgressRule{
		{CIDR: "10.70.0.11/32", Protocol: "tcp", Ports: []int{8090}},
	})
	valid := programEgressSpec("program-valid", []EgressRule{
		{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}},
	})
	ordinary := containerSpec("org-a", RestartNever)
	ordinary.ID = "workspace-ordinary"

	backend := newFakeContainerRuntime()
	if _, err := backend.Start(context.Background(), containerruntime.Spec{Name: containerName(stale.ID)}); err != nil {
		t.Fatalf("seed stale container: %v", err)
	}
	stateData, err := json.Marshal(persistedState{
		Version: stateVersion,
		Workloads: []persistedWorkload{
			{Spec: stale, Desired: DesiredRunning},
			{Spec: valid, Desired: DesiredRunning},
			{Spec: ordinary, Desired: DesiredRunning},
		},
	})
	if err != nil {
		t.Fatalf("marshal state: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node-state.json"), stateData, 0o600); err != nil {
		t.Fatalf("write state: %v", err)
	}

	networks := &fakeNetworkManager{}
	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.StateDir = dir
		opts.ContainerPollInterval = time.Hour
		opts.Networks = networks
		opts.ProgramAIEgress = allowed
	})
	started, err := manager.Restore()
	if err != nil {
		t.Fatalf("restore with one stale program workload: %v", err)
	}
	if started != 2 {
		t.Fatalf("expected the two valid workloads to start, got %d", started)
	}
	if _, err := manager.Get(stale.ID, "org-a"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("stale program workload was restored: %v", err)
	}
	if _, err := backend.Inspect(context.Background(), containerName(stale.ID)); err == nil {
		t.Fatal("stale program container was not removed")
	}
	validView, err := manager.Get(valid.ID, "org-a")
	if err != nil || validView.Status != StatusRunning {
		t.Fatalf("valid program workload not restored: %+v err=%v", validView, err)
	}
	ordinaryView, err := manager.Get(ordinary.ID, "org-a")
	if err != nil || ordinaryView.Status != StatusRunning {
		t.Fatalf("ordinary workload not restored: %+v err=%v", ordinaryView, err)
	}
	released := false
	for _, id := range networks.released {
		if id == stale.ID {
			released = true
		}
	}
	if !released {
		t.Fatalf("stale program network was not released: %v", networks.released)
	}
}

func TestRestoreKeepsOtherProgramValidationFailuresFatal(t *testing.T) {
	dir := t.TempDir()
	invalid := programEgressSpec("program-invalid", []EgressRule{
		{CIDR: "10.70.0.11/32", Protocol: "tcp", Ports: []int{8090}},
	})
	invalid.Container.User = "0:0"
	stateData, err := json.Marshal(persistedState{
		Version:   stateVersion,
		Workloads: []persistedWorkload{{Spec: invalid, Desired: DesiredRunning}},
	})
	if err != nil {
		t.Fatalf("marshal state: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node-state.json"), stateData, 0o600); err != nil {
		t.Fatalf("write state: %v", err)
	}

	manager := newContainerTestManager(t, newFakeContainerRuntime(), func(opts *Options) {
		opts.StateDir = dir
		opts.ContainerPollInterval = time.Hour
		opts.Networks = &fakeNetworkManager{}
		opts.ProgramAIEgress = &EgressRule{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}
	})
	if _, err := manager.Restore(); err == nil {
		t.Fatal("a persisted program workload with an invalid user must still fail restore")
	}
}

func TestRestoreRetainsStaleProgramWhenContainerRemovalUnconfirmed(t *testing.T) {
	dir := t.TempDir()
	stale := programEgressSpec("program-stale", []EgressRule{
		{CIDR: "10.70.0.11/32", Protocol: "tcp", Ports: []int{8090}},
	})
	valid := programEgressSpec("program-valid", []EgressRule{
		{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}},
	})
	stateData, err := json.Marshal(persistedState{
		Version: stateVersion,
		Workloads: []persistedWorkload{
			{Spec: stale, Desired: DesiredRunning},
			{Spec: valid, Desired: DesiredRunning},
		},
	})
	if err != nil {
		t.Fatalf("marshal state: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node-state.json"), stateData, 0o600); err != nil {
		t.Fatalf("write state: %v", err)
	}

	backend := newFakeContainerRuntime()
	if _, err := backend.Start(context.Background(), containerruntime.Spec{Name: containerName(stale.ID)}); err != nil {
		t.Fatalf("seed stale container: %v", err)
	}
	backend.stopErr = errors.New("stop refused")
	networks := &fakeNetworkManager{}
	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.StateDir = dir
		opts.ContainerPollInterval = time.Hour
		opts.Networks = networks
		opts.ProgramAIEgress = &EgressRule{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}
	})
	started, err := manager.Restore()
	if err != nil {
		t.Fatalf("restore with unconfirmed stale container: %v", err)
	}
	if started != 1 {
		t.Fatalf("expected the valid workload to start, got %d", started)
	}
	retainedView, err := manager.Get(stale.ID, "org-a")
	if err != nil {
		t.Fatalf("stale program record was not retained: %v", err)
	}
	if retainedView.Status != StatusStopped || retainedView.Desired != DesiredStopped {
		t.Fatalf("retained stale program has unexpected state: %+v", retainedView)
	}
	if len(networks.released) != 0 {
		t.Fatalf("network released before container removal was confirmed: %v", networks.released)
	}
	if _, err := backend.Inspect(context.Background(), containerName(stale.ID)); err != nil {
		t.Fatalf("unconfirmed container was removed: %v", err)
	}
	if len(networks.liveSets) == 0 {
		t.Fatal("expected a network reconcile pass")
	}
	live := networks.liveSets[len(networks.liveSets)-1]
	if _, ok := live[stale.ID]; !ok {
		t.Fatal("retained stale program ID is missing from the reconcile live set")
	}

	// A later node restart retries the cleanup once the runtime can confirm the
	// container is gone: the network is released and the record is dropped.
	backend.stopErr = nil
	shutdownManager(t, manager)
	retry := newContainerTestManager(t, backend, func(opts *Options) {
		opts.StateDir = dir
		opts.ContainerPollInterval = time.Hour
		opts.Networks = networks
		opts.ProgramAIEgress = &EgressRule{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}
	})
	if _, err := retry.Restore(); err != nil {
		t.Fatalf("retry restore: %v", err)
	}
	if _, err := retry.Get(stale.ID, "org-a"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("stale record not dropped after confirmed cleanup: %v", err)
	}
	released := false
	for _, id := range networks.released {
		if id == stale.ID {
			released = true
		}
	}
	if !released {
		t.Fatalf("stale network not released on retry: %v", networks.released)
	}
}

func TestRestoreRetainsStaleProgramWhenNetworkReleaseFails(t *testing.T) {
	dir := t.TempDir()
	stale := programEgressSpec("program-stale", []EgressRule{
		{CIDR: "10.70.0.11/32", Protocol: "tcp", Ports: []int{8090}},
	})
	stateData, err := json.Marshal(persistedState{
		Version:   stateVersion,
		Workloads: []persistedWorkload{{Spec: stale, Desired: DesiredRunning}},
	})
	if err != nil {
		t.Fatalf("marshal state: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node-state.json"), stateData, 0o600); err != nil {
		t.Fatalf("write state: %v", err)
	}
	backend := newFakeContainerRuntime()
	if _, err := backend.Start(context.Background(), containerruntime.Spec{Name: containerName(stale.ID)}); err != nil {
		t.Fatalf("seed stale container: %v", err)
	}
	networks := &fakeNetworkManager{releaseErr: errors.New("release failed")}
	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.StateDir = dir
		opts.ContainerPollInterval = time.Hour
		opts.Networks = networks
		opts.ProgramAIEgress = &EgressRule{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}
	})
	if _, err := manager.Restore(); err != nil {
		t.Fatalf("restore with network release failure: %v", err)
	}
	retainedView, err := manager.Get(stale.ID, "org-a")
	if err != nil {
		t.Fatalf("stale program record was not retained after release failure: %v", err)
	}
	if retainedView.Status != StatusStopped {
		t.Fatalf("retained stale program has unexpected state: %+v", retainedView)
	}
	if len(networks.released) != 0 {
		t.Fatalf("network release was reported despite the error: %v", networks.released)
	}
	if _, err := backend.Inspect(context.Background(), containerName(stale.ID)); err == nil {
		t.Fatal("confirmed-removed container is still present")
	}
}

func TestStartRejectsRetainedStaleProgramEgress(t *testing.T) {
	dir := t.TempDir()
	stale := programEgressSpec("program-stale", []EgressRule{
		{CIDR: "10.70.0.11/32", Protocol: "tcp", Ports: []int{8090}},
	})
	stateData, err := json.Marshal(persistedState{
		Version:   stateVersion,
		Workloads: []persistedWorkload{{Spec: stale, Desired: DesiredRunning}},
	})
	if err != nil {
		t.Fatalf("marshal state: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node-state.json"), stateData, 0o600); err != nil {
		t.Fatalf("write state: %v", err)
	}
	backend := newFakeContainerRuntime()
	if _, err := backend.Start(context.Background(), containerruntime.Spec{Name: containerName(stale.ID)}); err != nil {
		t.Fatalf("seed stale container: %v", err)
	}
	backend.stopErr = errors.New("stop refused")
	networks := &fakeNetworkManager{}
	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.StateDir = dir
		opts.ContainerPollInterval = time.Hour
		opts.Networks = networks
		opts.ProgramAIEgress = &EgressRule{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}
	})
	if _, err := manager.Restore(); err != nil {
		t.Fatalf("restore: %v", err)
	}
	if _, err := manager.Get(stale.ID, "org-a"); err != nil {
		t.Fatalf("stale record was not retained: %v", err)
	}
	backend.stopErr = nil
	startsBefore := backend.startCount()
	if _, err := manager.Start(stale.ID, "org-a"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("Start of a retained stale program should be ErrInvalid, got %v", err)
	}
	if backend.startCount() != startsBefore {
		t.Fatal("Start created a container for a stale program workload")
	}
	if _, ok := networks.policies[stale.ID]; ok {
		t.Fatal("Start applied a network policy for a stale program workload")
	}
}

func TestRestoreStaleProgramOnExecBackendStaysFatal(t *testing.T) {
	dir := t.TempDir()
	stale := programEgressSpec("program-stale", []EgressRule{
		{CIDR: "10.70.0.11/32", Protocol: "tcp", Ports: []int{8090}},
	})
	stateData, err := json.Marshal(persistedState{
		Version:   stateVersion,
		Workloads: []persistedWorkload{{Spec: stale, Desired: DesiredRunning}},
	})
	if err != nil {
		t.Fatalf("marshal state: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node-state.json"), stateData, 0o600); err != nil {
		t.Fatalf("write state: %v", err)
	}
	manager := newTestManager(t, func(opts *Options) {
		opts.StateDir = dir
		opts.ProgramAIEgress = &EgressRule{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}
	})
	if _, err := manager.Restore(); err == nil {
		t.Fatal("a stale program record on the exec backend must stay fatal")
	}
}
