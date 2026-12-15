package runtime

import (
	"context"
	"fmt"
	"time"
)

// Container stop, delete and handoff hold the same mutex so a delayed stop
// cannot remove a new instance that reused the workload's name.
func (m *Manager) stopContainerLocked(w *workload) (View, error) {
	status, desired, ready, updatedAt, gen := w.status, w.desired, w.ready, w.updatedAt, w.gen
	w.status, w.desired, w.ready = StatusStopping, DesiredStopped, false
	w.updatedAt = time.Now().UTC()
	w.gen++
	if err := m.persistLocked(); err != nil {
		w.status, w.desired, w.ready, w.updatedAt, w.gen = status, desired, ready, updatedAt, gen
		return m.viewLocked(w), err
	}

	ctx, cancel := context.WithTimeout(context.Background(), m.opts.StopTimeout+2*time.Second)
	defer cancel()
	if err := m.stopAndConfirmContainerLocked(ctx, containerName(w.spec.ID)); err != nil {
		w.lastError = err.Error()
		return m.viewLocked(w), err
	}
	m.markContainerStoppedLocked(w)
	return m.viewLocked(w), nil
}

// A restored workload can still have a container without a local handle. Only
// a complete backend inventory establishes that the container is gone.
func (m *Manager) reconcileContainerStopsLocked() {
	var pending []*workload
	for _, w := range m.workloads {
		if w.spec.Container != nil && w.status == StatusStopping {
			pending = append(pending, w)
		}
	}
	if len(pending) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), m.opts.StopTimeout+2*time.Second)
	defer cancel()
	states, err := m.containers.List(ctx)
	if err != nil {
		for _, w := range pending {
			w.lastError = "confirm container stop: " + err.Error()
		}
		return
	}
	present := make(map[string]bool, len(states))
	for _, state := range states {
		present[state.Name] = true
	}
	for _, w := range pending {
		name := containerName(w.spec.ID)
		if present[name] {
			if err := m.stopAndConfirmContainerLocked(ctx, name); err != nil {
				w.lastError = err.Error()
				continue
			}
		}
		m.completeContainerStopLocked(w)
	}
}

func (m *Manager) completeContainerStopLocked(w *workload) {
	if w.desired == DesiredStopped {
		m.markContainerStoppedLocked(w)
		return
	}
	// A failed startup also waits in stopping, but still uses its restart policy
	// once the old container is confirmed gone.
	w.status = StatusCrashed
	w.container = nil
	w.pid = 0
	w.ready = false
	code := -1
	m.finalizeExitLocked(w, &code, false, "startup health check timed out")
}

func (m *Manager) stopAndConfirmContainerLocked(ctx context.Context, name string) error {
	if err := m.containers.Stop(ctx, name, m.opts.StopTimeout); err != nil {
		return fmt.Errorf("stop container: %w", err)
	}
	states, err := m.containers.List(ctx)
	if err != nil {
		return fmt.Errorf("confirm container stop: %w", err)
	}
	for _, state := range states {
		if state.Name == name {
			return fmt.Errorf("container %s is still present after stop", name)
		}
	}
	return nil
}

func (m *Manager) markContainerStoppedLocked(w *workload) {
	w.gen++
	w.status, w.desired = StatusStopped, DesiredStopped
	w.container = nil
	w.pid = 0
	w.ready = false
	w.lastError = ""
	w.sleepSince = time.Time{}
	w.updatedAt = time.Now().UTC()
}
