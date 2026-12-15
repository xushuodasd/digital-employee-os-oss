package runtime

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/deos/node-agent/internal/containerruntime"
)

func publishedProgramSpec(id, dataPath string) Spec {
	return Spec{
		ID: id, OrgID: "org-a", AppID: "qiyao-web-program",
		Command: []string{"python3", "/program/main.py"}, MemoryLimitMB: 128, RestartPolicy: RestartOnFailure,
		Container: &ContainerSpec{
			Image: "python:3.12-alpine", User: "65532:65532", ReadOnlyRootfs: true,
			NetworkPolicy: &NetworkPolicy{Mode: "isolated"}, SecurityProfile: isolatedProgramProfile,
			Mounts: []ContainerMount{{Source: dataPath, Target: "/data"}},
		},
	}
}

func TestPublishedProgramWaitsForExplicitStopBeforeSwitchAndRollback(t *testing.T) {
	backend := newFakeContainerRuntime()
	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.Networks = &fakeNetworkManager{}
	})
	first := publishedProgramSpec("qy-app-first", "/volumes/org-a/qy-data-sample")
	second := publishedProgramSpec("qy-app-second", first.Container.Mounts[0].Source)
	if _, err := manager.Create(first); err != nil {
		t.Fatal(err)
	}
	stopEntered := make(chan struct{})
	releaseStop := make(chan struct{})
	var firstStop atomic.Bool
	backend.mu.Lock()
	backend.stopHook = func(name string) {
		if name == containerName(first.ID) && firstStop.CompareAndSwap(false, true) {
			close(stopEntered)
			<-releaseStop
		}
	}
	backend.mu.Unlock()
	stopDone := make(chan error, 1)
	go func() {
		_, err := manager.Stop(first.ID, first.OrgID)
		stopDone <- err
	}()
	<-stopEntered

	switched := make(chan error, 1)
	go func() {
		if _, err := manager.Create(second); err != nil {
			switched <- err
			return
		}
		_, err := manager.Start(first.ID, first.OrgID)
		switched <- err
	}()
	select {
	case err := <-switched:
		close(releaseStop)
		<-stopDone
		t.Fatalf("switch and rollback finished during the earlier native stop: %v", err)
	case <-time.After(100 * time.Millisecond):
		close(releaseStop)
	}
	if err := <-stopDone; err != nil {
		t.Fatal(err)
	}
	if err := <-switched; err != nil {
		t.Fatal(err)
	}
	view, err := manager.Get(first.ID, first.OrgID)
	if err != nil || view.Status != StatusRunning || backend.running() != 1 {
		t.Fatalf("rollback writer did not survive: state=%s running=%d err=%v", view.Status, backend.running(), err)
	}
}

func TestPublishedProgramStopsPreviousWriterBeforeSwitchAndRollback(t *testing.T) {
	backend := newFakeContainerRuntime()
	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.Networks = &fakeNetworkManager{}
		opts.MaxWorkloads = 3
	})
	previous := publishedProgramSpec("qy-app-previous", "/volumes/org-a/qy-data-sample")
	next := publishedProgramSpec("qy-app-next", previous.Container.Mounts[0].Source)
	other := publishedProgramSpec("qy-app-other", "/volumes/org-a/qy-data-other")
	preview := publishedProgramSpec("qy-preview-version", "")
	preview.Container.Mounts = nil
	for _, spec := range []Spec{previous, other, preview, next} {
		if _, err := manager.Create(spec); err != nil {
			t.Fatalf("start %s: %v", spec.ID, err)
		}
	}
	oldView, err := manager.Get(previous.ID, previous.OrgID)
	if err != nil || oldView.Desired != DesiredStopped || oldView.Status != StatusStopped || backend.running() != 3 {
		t.Fatalf("old writer did not stop on switch: %+v, %v, running=%d", oldView, err, backend.running())
	}
	if _, err := manager.Start(previous.ID, previous.OrgID); err != nil {
		t.Fatalf("restart original version: %v", err)
	}
	nextView, err := manager.Get(next.ID, next.OrgID)
	if err != nil || nextView.Desired != DesiredStopped || nextView.Status != StatusStopped || backend.running() != 3 {
		t.Fatalf("new writer did not stop on rollback: %+v, %v, running=%d", nextView, err, backend.running())
	}
	for _, id := range []string{previous.ID, other.ID, preview.ID} {
		if _, ok := backend.snapshot()[containerName(id)]; !ok {
			t.Fatalf("%s must keep running after rollback", id)
		}
	}
}

func TestPublishedProgramDoesNotStartWhenStoppingOrphanWriterFails(t *testing.T) {
	backend := newFakeContainerRuntime()
	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.Networks = &fakeNetworkManager{}
	})
	old := publishedProgramSpec("qy-app-orphan", "/volumes/org-a/qy-data-sample")
	next := publishedProgramSpec("qy-app-next", old.Container.Mounts[0].Source)
	if _, err := backend.Start(t.Context(), containerruntime.Spec{
		Name: containerName(old.ID), Image: old.Container.Image, Mounts: containerMounts(old.Container.Mounts),
	}); err != nil {
		t.Fatal(err)
	}
	backend.mu.Lock()
	backend.stopErr = errors.New("runtime stop failed")
	backend.mu.Unlock()
	if _, err := manager.Create(next); err == nil || backend.startCount() != 1 || backend.running() != 1 {
		t.Fatalf("start with existing writer must fail closed, err=%v starts=%d running=%d", err, backend.startCount(), backend.running())
	}
	backend.mu.Lock()
	backend.stopErr = nil
	backend.mu.Unlock()
	if _, err := manager.Create(next); err != nil || backend.running() != 1 {
		t.Fatalf("retry must stop the orphan before starting, err=%v running=%d", err, backend.running())
	}
}

func TestRestoreDefersHistoricalConflictingWritersUntilNextOpen(t *testing.T) {
	backend := newFakeContainerRuntime()
	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.Networks = &fakeNetworkManager{}
	})
	first := publishedProgramSpec("qy-app-first", "/volumes/org-a/qy-data-sample")
	second := publishedProgramSpec("qy-app-second", first.Container.Mounts[0].Source)
	for _, spec := range []Spec{first, second} {
		if _, err := backend.Start(context.Background(), containerruntime.Spec{
			Name: containerName(spec.ID), Image: spec.Container.Image, Mounts: containerMounts(spec.Container.Mounts),
		}); err != nil {
			t.Fatal(err)
		}
	}
	manager.loaded = []persistedWorkload{{Spec: first, Desired: DesiredRunning}, {Spec: second, Desired: DesiredRunning}}
	if started, err := manager.Restore(); err != nil || started != 0 || backend.running() != 0 {
		t.Fatalf("restore must defer both ambiguous legacy writers, started=%d running=%d err=%v", started, backend.running(), err)
	}
	if _, err := manager.Start(second.ID, second.OrgID); err != nil || backend.running() != 1 {
		t.Fatalf("open can start the published version after recovery, running=%d err=%v", backend.running(), err)
	}
}
