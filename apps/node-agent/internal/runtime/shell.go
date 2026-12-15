package runtime

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"sync"
)

var ErrShellUnsupported = errors.New("interactive shell is not supported on this node")

// Shell is an interactive PTY attached to a running workload.
type Shell interface {
	Write(p []byte) (int, error)
	Read(p []byte) (int, error)
	Resize(cols, rows uint16) error
	Close() error
}

type shellSession struct {
	cmd    *exec.Cmd
	pty    *os.File
	once   sync.Once
	closed chan struct{}
}

func (s *shellSession) Write(p []byte) (int, error) { return s.pty.Write(p) }
func (s *shellSession) Read(p []byte) (int, error)  { return s.pty.Read(p) }

func (s *shellSession) Close() error {
	var err error
	s.once.Do(func() {
		_ = s.pty.Close()
		if s.cmd.Process != nil {
			_ = s.cmd.Process.Kill()
			_, _ = s.cmd.Process.Wait()
		}
		close(s.closed)
	})
	return err
}

// OpenShell starts a non-root interactive shell inside a running workload.
func (m *Manager) OpenShell(id, orgID string) (Shell, error) {
	m.mu.Lock()
	w, err := m.lookupLocked(id, orgID)
	if err != nil {
		m.mu.Unlock()
		return nil, err
	}
	if w.status != StatusRunning && w.status != StatusStarting {
		m.mu.Unlock()
		return nil, fmt.Errorf("%w: workload is not running", ErrConflict)
	}
	backend := m.opts.Backend
	container := ""
	if w.container != nil {
		container = w.container.name
	}
	workDir := w.spec.WorkDir
	m.mu.Unlock()

	return startShell(backend, m.opts.ContainerBin, container, workDir)
}

type discardCloser struct{ io.Writer }

func (d discardCloser) Close() error { return nil }
