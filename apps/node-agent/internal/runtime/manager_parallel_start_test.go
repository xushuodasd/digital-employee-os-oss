package runtime

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/node-agent/internal/containerruntime"
)

// gatedStartRuntime blocks inside Start until the test opens the gate. The gate
// runs before the fake mutates its inventory, so a test can prove exactly which
// calls reached the backend while the manager lock was free.
type gatedStartRuntime struct {
	*fakeContainerRuntime
	gate func(containerruntime.Spec)
}

func (g *gatedStartRuntime) Start(ctx context.Context, spec containerruntime.Spec) (containerruntime.State, error) {
	if g.gate != nil {
		g.gate(spec)
	}
	return g.fakeContainerRuntime.Start(ctx, spec)
}

func newParallelContainerTestManager(t *testing.T, fake *fakeContainerRuntime, max int, gate func(containerruntime.Spec)) *Manager {
	t.Helper()
	return newContainerTestManager(t, fake, func(opts *Options) {
		opts.ContainerRuntime = &gatedStartRuntime{fakeContainerRuntime: fake, gate: gate}
		opts.MaxParallelContainerStarts = max
		opts.ContainerPollInterval = time.Hour
	})
}

func identifiedContainerSpec(id string) Spec {
	spec := containerSpec("org-"+id, RestartNever)
	spec.ID = id
	return spec
}

// TestOnlyOrdinaryContainersUseParallelStart pins the safety boundary: program
// single-writer activations, browser captures and non-container backends keep
// their previous serialized path.
func TestOnlyOrdinaryContainersUseParallelStart(t *testing.T) {
	manager := &Manager{backend: "nerdctl"}
	ordinary := &workload{spec: containerSpec("org-a", RestartNever)}
	if !manager.canStartContainerInParallel(ordinary) {
		t.Fatal("ordinary container should use the bounded parallel path")
	}
	program := &workload{spec: Spec{Container: &ContainerSpec{
		Image: "python:3.12-alpine", SecurityProfile: isolatedProgramProfile,
	}}}
	if manager.canStartContainerInParallel(program) {
		t.Fatal("program single-writer start must stay serialized")
	}
	reservedID := &workload{spec: containerSpec("org-a", RestartNever)}
	reservedID.spec.ID = "qy-app-lookalike"
	if manager.canStartContainerInParallel(reservedID) {
		t.Fatal("reserved program identifier must stay on the serialized path")
	}
	browser := &workload{spec: Spec{Container: &ContainerSpec{
		Image: "chrome:latest", BrowserSnapshot: true,
	}}}
	if manager.canStartContainerInParallel(browser) {
		t.Fatal("browser capture start must stay serialized")
	}
	if (&Manager{backend: "exec"}).canStartContainerInParallel(ordinary) {
		t.Fatal("non-container backend must not use the container start path")
	}
}

func TestDefaultParallelContainerStartsIsBounded(t *testing.T) {
	if got := withDefaults(Options{}).MaxParallelContainerStarts; got != defaultMaxParallelContainerStarts {
		t.Fatalf("default parallel container starts = %d, want %d", got, defaultMaxParallelContainerStarts)
	}
	if defaultMaxParallelContainerStarts > 3 {
		t.Fatalf("default parallel bound %d exceeds the conservative limit", defaultMaxParallelContainerStarts)
	}
}

func TestContainerColdStartsRunBoundedWithoutManagerLock(t *testing.T) {
	backend := newFakeContainerRuntime()
	var mu sync.Mutex
	inFlight, peak, entries := 0, 0, 0
	entered := make(chan string, 8)
	release := make(chan struct{})
	gate := func(spec containerruntime.Spec) {
		mu.Lock()
		inFlight++
		entries++
		if inFlight > peak {
			peak = inFlight
		}
		mu.Unlock()
		entered <- spec.Name
		<-release
		mu.Lock()
		inFlight--
		mu.Unlock()
	}
	manager := newParallelContainerTestManager(t, backend, 3, gate)

	const total = 4
	results := make(chan error, total)
	for i := 0; i < total; i++ {
		go func(index int) {
			_, err := manager.Create(identifiedContainerSpec(fmt.Sprintf("par-%d", index)))
			results <- err
		}(i)
	}

	for i := 0; i < 3; i++ {
		select {
		case <-entered:
		case <-time.After(5 * time.Second):
			t.Fatal("three bounded starts did not reach the runtime")
		}
	}

	// A blocked backend call must not hold the manager lock: an unrelated read
	// has to complete while all three allowed starts are still blocked.
	readDone := make(chan struct{})
	go func() {
		_ = manager.NodeInfo()
		close(readDone)
	}()
	select {
	case <-readDone:
	case <-time.After(2 * time.Second):
		t.Fatal("manager lock is held across a blocked container start")
	}

	// The fourth start must stay queued behind the bound.
	select {
	case name := <-entered:
		t.Fatalf("start %q exceeded the bounded parallelism", name)
	case <-time.After(150 * time.Millisecond):
	}

	close(release)
	for i := 0; i < total; i++ {
		select {
		case err := <-results:
			if err != nil {
				t.Fatalf("create: %v", err)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("create did not finish after the gate opened")
		}
	}
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("queued start never reached the runtime")
	}

	mu.Lock()
	gotPeak, gotEntries := peak, entries
	mu.Unlock()
	if gotPeak > 3 {
		t.Fatalf("peak concurrent starts = %d, want <= 3", gotPeak)
	}
	if gotEntries != total {
		t.Fatalf("starts reaching backend = %d, want %d", gotEntries, total)
	}
	if got := backend.startCount(); got != total {
		t.Fatalf("backend starts = %d, want %d", got, total)
	}
}

func TestDuplicateCreateRejectedWhileStartInFlight(t *testing.T) {
	backend := newFakeContainerRuntime()
	entered := make(chan struct{}, 1)
	release := make(chan struct{})
	manager := newParallelContainerTestManager(t, backend, 3, func(containerruntime.Spec) {
		entered <- struct{}{}
		<-release
	})

	first := make(chan error, 1)
	go func() {
		_, err := manager.Create(identifiedContainerSpec("dup-1"))
		first <- err
	}()
	<-entered

	duplicate := make(chan error, 1)
	go func() {
		_, err := manager.Create(identifiedContainerSpec("dup-1"))
		duplicate <- err
	}()
	select {
	case err := <-duplicate:
		if !errors.Is(err, ErrConflict) {
			t.Fatalf("duplicate create = %v, want conflict", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("duplicate create blocked behind an in-flight start")
	}

	close(release)
	if err := <-first; err != nil {
		t.Fatalf("first create: %v", err)
	}
	if got := backend.startCount(); got != 1 {
		t.Fatalf("backend starts = %d, want 1", got)
	}
}

func TestStopWaitsForInFlightContainerStart(t *testing.T) {
	backend := newFakeContainerRuntime()
	entered := make(chan struct{}, 1)
	release := make(chan struct{})
	manager := newParallelContainerTestManager(t, backend, 3, func(containerruntime.Spec) {
		entered <- struct{}{}
		<-release
	})

	createResult := make(chan error, 1)
	go func() {
		_, err := manager.Create(identifiedContainerSpec("stop-1"))
		createResult <- err
	}()
	<-entered

	stopResult := make(chan error, 1)
	var stopView View
	go func() {
		view, err := manager.Stop("stop-1", "org-stop-1")
		stopView = view
		stopResult <- err
	}()
	select {
	case <-stopResult:
		t.Fatal("stop overtook an in-flight container start")
	case <-time.After(150 * time.Millisecond):
	}

	close(release)
	if err := <-createResult; err != nil {
		t.Fatalf("create: %v", err)
	}
	select {
	case err := <-stopResult:
		if err != nil {
			t.Fatalf("stop: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("stop did not finish after the start committed")
	}
	if stopView.Status != StatusStopped {
		t.Fatalf("stop view status = %s, want stopped", stopView.Status)
	}
	if running := backend.running(); running != 0 {
		t.Fatalf("backend has %d running containers after stop", running)
	}
}

func TestOverlappingStopAndDeleteDuringStart(t *testing.T) {
	backend := newFakeContainerRuntime()
	entered := make(chan struct{}, 1)
	release := make(chan struct{})
	manager := newParallelContainerTestManager(t, backend, 3, func(containerruntime.Spec) {
		entered <- struct{}{}
		<-release
	})

	createResult := make(chan error, 1)
	go func() {
		_, err := manager.Create(identifiedContainerSpec("overlap-1"))
		createResult <- err
	}()
	<-entered

	stopResult := make(chan error, 1)
	deleteResult := make(chan error, 1)
	go func() {
		_, err := manager.Stop("overlap-1", "org-overlap-1")
		stopResult <- err
	}()
	go func() {
		deleteResult <- manager.Delete("overlap-1", "org-overlap-1")
	}()
	close(release)

	if err := <-createResult; err != nil {
		t.Fatalf("create: %v", err)
	}
	if err := <-stopResult; err != nil && !errors.Is(err, ErrNotFound) {
		t.Fatalf("stop: %v", err)
	}
	if err := <-deleteResult; err != nil {
		t.Fatalf("delete: %v", err)
	}
	if _, err := manager.Get("overlap-1", "org-overlap-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("workload still present after delete: %v", err)
	}
	if running := backend.running(); running != 0 {
		t.Fatalf("backend has %d running containers after delete", running)
	}
}

func TestShutdownWaitsForInFlightContainerStart(t *testing.T) {
	backend := newFakeContainerRuntime()
	entered := make(chan struct{}, 1)
	release := make(chan struct{})
	manager := newParallelContainerTestManager(t, backend, 3, func(containerruntime.Spec) {
		entered <- struct{}{}
		<-release
	})

	createResult := make(chan error, 1)
	go func() {
		_, err := manager.Create(identifiedContainerSpec("shutdown-1"))
		createResult <- err
	}()
	<-entered

	shutdownResult := make(chan error, 1)
	go func() {
		shutdownResult <- manager.Shutdown(context.Background())
	}()
	select {
	case <-shutdownResult:
		t.Fatal("shutdown returned while a container start was still blocked")
	case <-time.After(150 * time.Millisecond):
	}

	close(release)
	if err := <-createResult; err != nil {
		t.Fatalf("create: %v", err)
	}
	select {
	case err := <-shutdownResult:
		if err != nil {
			t.Fatalf("shutdown: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("shutdown did not finish after the start committed")
	}
	if running := backend.running(); running != 0 {
		t.Fatalf("backend has %d running containers after shutdown", running)
	}
}

func TestFailedContainerStartRollsBackReservation(t *testing.T) {
	backend := newFakeContainerRuntime()
	entered := make(chan struct{})
	release := make(chan struct{})
	manager := newParallelContainerTestManager(t, backend, 3, func(containerruntime.Spec) {
		close(entered)
		backend.mu.Lock()
		backend.startErr = errors.New("runtime unavailable")
		backend.mu.Unlock()
		<-release
	})

	createResult := make(chan error, 1)
	go func() {
		_, err := manager.Create(identifiedContainerSpec("fail-1"))
		createResult <- err
	}()
	<-entered

	stopResult := make(chan error, 1)
	go func() {
		_, err := manager.Stop("fail-1", "org-fail-1")
		stopResult <- err
	}()
	close(release)

	if err := <-createResult; err == nil {
		t.Fatal("expected the container create to fail")
	}
	select {
	case err := <-stopResult:
		if !errors.Is(err, ErrNotFound) {
			t.Fatalf("stop after a failed create = %v, want not found", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("stop did not observe the rolled-back reservation")
	}
	if _, err := manager.Get("fail-1", "org-fail-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("failed create left a workload record: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(manager.opts.StateDir, "node-state.json"))
	if err == nil && strings.Contains(string(data), "fail-1") {
		t.Fatalf("failed create left durable state: %s", data)
	}
}
