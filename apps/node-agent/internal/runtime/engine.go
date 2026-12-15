package runtime

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"sync"
	"time"

	"github.com/deos/node-agent/internal/containerruntime"
)

const (
	// maxEngineSourceBytes bounds the engine bundle accepted from the control
	// plane for one run.
	maxEngineSourceBytes = 8 << 20
	engineEntryDir       = "/run/deos-engine"
	engineUser           = "65532:65532"
	engineWorkDir        = "/workspace"
	engineCleanupTimeout = 5 * time.Second
)

// OpenEngine runs a trusted engine source inside a running workspace container
// and returns its stdin/stdout stream. The source is written as root to a
// root-owned, read-only file under /run/deos-engine so the workspace user
// cannot rewrite the program that runs under its own uid.
func (m *Manager) OpenEngine(ctx context.Context, id, orgID string, source []byte) (containerruntime.ExecSession, error) {
	if len(source) > maxEngineSourceBytes {
		return nil, fmt.Errorf("%w: engine source exceeds %d bytes", ErrInvalid, maxEngineSourceBytes)
	}
	if m.containers == nil {
		return nil, fmt.Errorf("%w: container runtime is not configured", ErrInvalid)
	}

	m.mu.Lock()
	w, err := m.lookupLocked(id, orgID)
	if err != nil {
		m.mu.Unlock()
		return nil, err
	}
	if w.status != StatusRunning {
		m.mu.Unlock()
		return nil, fmt.Errorf("%w: workload is not running", ErrConflict)
	}
	container := ""
	if w.container != nil {
		container = w.container.name
	}
	m.mu.Unlock()
	if container == "" {
		return nil, fmt.Errorf("%w: workload is not a container", ErrConflict)
	}

	var suffix [16]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return nil, fmt.Errorf("generate engine entry: %w", err)
	}
	entry := engineEntryDir + "/" + hex.EncodeToString(suffix[:]) + ".cjs"

	write, err := m.containers.Exec(ctx, container, containerruntime.ExecOptions{
		User:    "0:0",
		Command: []string{"sh", "-c", "mkdir -p " + engineEntryDir + " && cat > " + entry + " && chmod 0444 " + entry},
		Stdin:   bytes.NewReader(source),
	})
	if err != nil {
		return nil, fmt.Errorf("write engine source: %w", err)
	}
	writeErr := write.Wait()
	_ = write.Close()
	if writeErr != nil {
		m.removeEngineEntry(container, entry)
		return nil, fmt.Errorf("write engine source: %w", writeErr)
	}

	session, err := m.containers.Exec(ctx, container, containerruntime.ExecOptions{
		User:    engineUser,
		WorkDir: engineWorkDir,
		Command: []string{"node", "--permission", "--allow-fs-read=" + entry, entry},
	})
	if err != nil {
		m.removeEngineEntry(container, entry)
		return nil, fmt.Errorf("start engine: %w", err)
	}
	return &managedEngineSession{
		ExecSession: session,
		remove:      func() { m.removeEngineEntry(container, entry) },
	}, nil
}

// managedEngineSession removes the run's entry file when the stream is closed.
type managedEngineSession struct {
	containerruntime.ExecSession
	remove func()
	once   sync.Once
}

func (s *managedEngineSession) Close() error {
	err := s.ExecSession.Close()
	s.once.Do(s.remove)
	return err
}

// removeEngineEntry terminates any process still running the entry and then
// deletes it, both as root. The two steps are separate execs on purpose: pkill
// must not kill the shell that is about to run rm.
func (m *Manager) removeEngineEntry(container, entry string) {
	// The bracketed pattern prevents pkill from matching this cleanup shell's
	// own argv, which also contains the entry path.
	m.runEngineCleanup(container, "pkill -f '[n]ode --permission --allow-fs-read="+entry+"' || true")
	m.runEngineCleanup(container, "rm -f "+entry)
}

func (m *Manager) runEngineCleanup(container, script string) {
	ctx, cancel := context.WithTimeout(context.Background(), engineCleanupTimeout)
	defer cancel()
	session, err := m.containers.Exec(ctx, container, containerruntime.ExecOptions{
		User:    "0:0",
		Command: []string{"sh", "-c", script},
	})
	if err != nil {
		m.logger.Warn("clean engine entry", "container", container, "err", err)
		return
	}
	_ = session.Wait()
	_ = session.Close()
}
