package runtime

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/node-agent/internal/containerruntime"
)

func TestPendingContainerStopRejectsStaleStartupTimeout(t *testing.T) {
	backend := newFakeContainerRuntime()
	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.ContainerPollInterval = time.Hour
	})
	initial, err := manager.Create(containerSpec("org-a", RestartNever))
	if err != nil {
		t.Fatal(err)
	}
	manager.mu.Lock()
	w := manager.workloads[initial.Spec.ID]
	gen := w.gen
	manager.mu.Unlock()
	backend.mu.Lock()
	backend.stopErr = errors.New("stop failed")
	backend.mu.Unlock()
	if _, err := manager.Stop(initial.Spec.ID, initial.Spec.OrgID); err == nil {
		t.Fatal("expected unconfirmed stop")
	}
	manager.failStartup(w, gen)
	view, err := manager.Get(initial.Spec.ID, initial.Spec.OrgID)
	if err != nil || view.Status != StatusStopping || !backend.snapshot()[containerName(initial.Spec.ID)].Running {
		t.Fatalf("stale startup timeout changed an unconfirmed stop: status=%s err=%v", view.Status, err)
	}
}

func TestContainerStartupFailureWaitsForExitBeforeRestart(t *testing.T) {
	backend := newFakeContainerRuntime()
	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.ContainerPollInterval = time.Hour
		opts.StartupTimeout = time.Hour
	})
	spec := containerSpec("org-a", RestartOnFailure)
	spec.HealthCheck = &HealthCheck{Type: "http", URL: "http://127.0.0.1:1"}
	initial, err := manager.Create(spec)
	if err != nil {
		t.Fatal(err)
	}
	manager.mu.Lock()
	w := manager.workloads[initial.Spec.ID]
	gen := w.gen
	manager.mu.Unlock()
	backend.mu.Lock()
	backend.stopErr = errors.New("stop failed")
	backend.mu.Unlock()
	manager.failStartup(w, gen)
	view, err := manager.Get(initial.Spec.ID, initial.Spec.OrgID)
	if err != nil || view.Status != StatusStopping || view.Desired != DesiredRunning || backend.startCount() != 1 {
		t.Fatalf("startup retried before confirmed cleanup: status=%s desired=%s starts=%d err=%v", view.Status, view.Desired, backend.startCount(), err)
	}
	backend.mu.Lock()
	backend.stopErr = nil
	backend.mu.Unlock()
	manager.pollContainers()
	waitFor(t, time.Second, "restart after confirmed container exit", func() bool {
		return backend.startCount() == 2
	})
}

type pauseBarrierRuntime struct {
	*fakeContainerRuntime
	started chan struct{}
	release chan struct{}
}

func (r *pauseBarrierRuntime) Pause(ctx context.Context, name string) error {
	close(r.started)
	<-r.release
	return r.fakeContainerRuntime.Pause(ctx, name)
}

func TestContainerStopSerializesPauseByName(t *testing.T) {
	backend := newFakeContainerRuntime()
	barrier := &pauseBarrierRuntime{backend, make(chan struct{}), make(chan struct{})}
	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.ContainerRuntime = barrier
		opts.ContainerPollInterval = time.Hour
	})
	view, err := manager.Create(containerSpec("org-a", RestartNever))
	if err != nil {
		t.Fatal(err)
	}
	stopEntered := make(chan struct{})
	var enteredOnce sync.Once
	backend.mu.Lock()
	backend.stopHook = func(string) { enteredOnce.Do(func() { close(stopEntered) }) }
	backend.stopErr = errors.New("stop failed")
	backend.mu.Unlock()
	slept, stopped := make(chan error, 1), make(chan error, 1)
	go func() { _, err := manager.Sleep(view.Spec.ID, view.Spec.OrgID); slept <- err }()
	<-barrier.started
	go func() { _, err := manager.Stop(view.Spec.ID, view.Spec.OrgID); stopped <- err }()
	select {
	case <-stopEntered:
		t.Error("backend stop overtook a pause by the same name")
	case <-time.After(30 * time.Millisecond):
	}
	close(barrier.release)
	if err := <-slept; err != nil {
		t.Fatal(err)
	}
	if err := <-stopped; err == nil {
		t.Fatal("expected unconfirmed stop")
	}
	view, err = manager.Get(view.Spec.ID, view.Spec.OrgID)
	if err != nil || view.Status != StatusStopping || view.Desired != DesiredStopped {
		t.Fatalf("pause overwrote stop: status=%s desired=%s err=%v", view.Status, view.Desired, err)
	}
}

func TestRestoreRejectsAmbiguousContainerNameBeforeStopping(t *testing.T) {
	backend := newFakeContainerRuntime()
	manager := newContainerTestManager(t, backend, nil)
	first, second := containerSpec("org-a", RestartNever), containerSpec("org-b", RestartNever)
	prefix := strings.Repeat("x", 50)
	first.ID, second.ID = prefix+"a", prefix+"b"
	if _, err := backend.Start(t.Context(), containerruntime.Spec{Name: containerName(first.ID)}); err != nil {
		t.Fatal(err)
	}
	manager.loaded = []persistedWorkload{
		{Spec: first, Desired: DesiredStopped}, {Spec: second, Desired: DesiredRunning},
	}
	if _, err := manager.Restore(); !errors.Is(err, ErrConflict) || !backend.snapshot()[containerName(first.ID)].Running || backend.startCount() != 1 {
		t.Fatalf("ambiguous workload name should fail before runtime mutation: starts=%d err=%v", backend.startCount(), err)
	}
}

func TestRestoreConfirmsPersistedContainerStop(t *testing.T) {
	for _, tc := range []struct {
		name       string
		listErr    error
		stopErr    error
		keepOnStop bool
	}{
		{name: "survivor"},
		{name: "inventory unavailable", listErr: errors.New("backend unavailable")},
		{name: "stop failed", stopErr: errors.New("stop failed")},
		{name: "stop acknowledged but survivor remains", keepOnStop: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			backend := newFakeContainerRuntime()
			spec := containerSpec("org-a", RestartAlways)
			spec.ID = "restored-workspace"
			name := containerName(spec.ID)
			for _, container := range []string{name, "deos-other-workspace"} {
				if _, err := backend.Start(t.Context(), containerruntime.Spec{Name: container}); err != nil {
					t.Fatal(err)
				}
			}
			backend.listErr, backend.stopErr, backend.keepOnStop = tc.listErr, tc.stopErr, tc.keepOnStop

			dir := t.TempDir()
			data, err := json.Marshal(persistedState{
				Version:   stateVersion,
				Workloads: []persistedWorkload{{Spec: spec, Desired: DesiredStopped}},
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(dir, "node-state.json"), data, 0o600); err != nil {
				t.Fatal(err)
			}
			manager := newContainerTestManager(t, backend, func(opts *Options) {
				opts.StateDir = dir
				opts.ContainerPollInterval = time.Hour
				opts.Networks = &fakeNetworkManager{}
			})
			if started, err := manager.Restore(); err != nil || started != 0 {
				t.Fatalf("restore started=%d err=%v", started, err)
			}
			view, err := manager.Get(spec.ID, spec.OrgID)
			if err != nil || !view.Recovered || view.Desired != DesiredStopped || view.Ready {
				t.Fatalf("unexpected recovered workload: %+v, %v", view, err)
			}
			if tc.listErr != nil || tc.stopErr != nil || tc.keepOnStop {
				if view.Status != StatusStopping || view.LastError == "" || !backend.snapshot()[name].Running {
					t.Fatalf("unconfirmed stop must remain pending: status=%s error=%q running=%v",
						view.Status, view.LastError, backend.snapshot()[name].Running)
				}
				if _, err := manager.Stop(spec.ID, "org-b"); !errors.Is(err, ErrNotFound) {
					t.Fatalf("cross-tenant stop error: %v", err)
				}
				if stopped, err := manager.Stop(spec.ID, spec.OrgID); err == nil || stopped.Status != StatusStopping {
					t.Fatalf("explicit retry must not claim success: status=%s err=%v", stopped.Status, err)
				}
				backend.mu.Lock()
				backend.listErr, backend.stopErr, backend.keepOnStop = nil, nil, false
				backend.mu.Unlock()
				manager.pollContainers()
			}
			view, err = manager.Get(spec.ID, spec.OrgID)
			states := backend.snapshot()
			if err != nil || view.Status != StatusStopped || view.LastError != "" || states[name].Running ||
				!states["deos-other-workspace"].Running || backend.startCount() != 2 {
				t.Fatalf("expected confirmed stop of only %s with no restart: status=%s lastError=%q states=%v starts=%d err=%v",
					name, view.Status, view.LastError, states, backend.startCount(), err)
			}
		})
	}
}
