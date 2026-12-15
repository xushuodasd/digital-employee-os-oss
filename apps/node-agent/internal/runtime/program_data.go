package runtime

import (
	"context"
	"fmt"
	"path"
	"strings"
	"time"

	"github.com/deos/node-agent/internal/containerruntime"
)

func programDataSource(spec Spec) string {
	if !strings.HasPrefix(spec.ID, "qy-app-") || spec.Container == nil ||
		spec.Container.SecurityProfile != isolatedProgramProfile {
		return ""
	}
	for _, mount := range spec.Container.Mounts {
		if mount.Target == "/data" && !mount.ReadOnly {
			return path.Clean(mount.Source)
		}
	}
	return ""
}

// prepareProgramDataLocked runs before any formal program container can start.
// The manager mutex serializes load, lifecycle changes and automatic restarts.
// Checking backend inventory also covers containers left behind by a process
// crash before the previous workload record was persisted.
func (m *Manager) prepareProgramDataLocked(ctx context.Context, incoming *workload, source string) error {
	states, err := m.containers.List(ctx)
	if err != nil {
		return fmt.Errorf("find existing program writers: %w", err)
	}
	previous := make(map[string]*workload)
	known := make(map[string]bool)
	for _, w := range m.workloads {
		if mounted := programDataSource(w.spec); mounted != "" {
			name := containerName(w.spec.ID)
			known[name] = true
			if w != incoming && mounted == source {
				previous[name] = w
			}
		}
	}

	currentName := containerName(incoming.spec.ID)
	stopped := make(map[string]bool)
	for _, state := range states {
		if state.Name == currentName || !strings.HasPrefix(state.Name, "deos-qy-app-") {
			continue
		}
		if previous[state.Name] == nil {
			if known[state.Name] {
				continue
			}
			observed, err := m.containers.Inspect(ctx, state.Name)
			if err != nil {
				return fmt.Errorf("inspect existing program writer %s: %w", state.Name, err)
			}
			if !hasProgramDataMount(observed.Mounts, source) {
				continue
			}
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := m.containers.Stop(ctx, state.Name, m.opts.StopTimeout); err != nil {
			return fmt.Errorf("stop previous program writer %s: %w", state.Name, err)
		}
		stopped[state.Name] = true
	}
	if len(stopped) > 0 {
		observed, err := m.containers.List(ctx)
		if err != nil {
			return fmt.Errorf("confirm previous program writers stopped: %w", err)
		}
		for _, state := range observed {
			if stopped[state.Name] {
				return fmt.Errorf("previous program writer %s still exists", state.Name)
			}
		}
	}

	for _, w := range previous {
		m.markContainerStoppedLocked(w)
	}
	// Record the single desired writer before starting the container so a
	// manager restart cannot restore the workload that just released the data.
	return m.persistLocked()
}

func hasProgramDataMount(mounts []containerruntime.Mount, source string) bool {
	for _, mount := range mounts {
		if mount.Target == "/data" && !mount.ReadOnly && path.Clean(mount.Source) == source {
			return true
		}
	}
	return false
}

// Older releases could leave several desired writers for one app. A restored
// node cannot decide which version is published, so defer to the next open.
func (m *Manager) restoreProgramDataLocked() error {
	writers := make(map[string]int)
	for _, w := range m.workloads {
		if source := programDataSource(w.spec); source != "" && w.desired != DesiredStopped {
			writers[source]++
		}
	}
	stopping := make(map[string]*workload)
	for _, w := range m.workloads {
		if source := programDataSource(w.spec); source != "" && writers[source] > 1 {
			stopping[containerName(w.spec.ID)] = w
		}
	}
	if len(stopping) == 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	states, err := m.containers.List(ctx)
	if err != nil {
		return fmt.Errorf("find restored program writers: %w", err)
	}
	for _, state := range states {
		if stopping[state.Name] != nil {
			if err := m.stopAndConfirmContainerLocked(ctx, state.Name); err != nil {
				return fmt.Errorf("stop restored program writer %s: %w", state.Name, err)
			}
		}
	}
	for _, w := range stopping {
		m.markContainerStoppedLocked(w)
	}
	return m.persistLocked()
}
