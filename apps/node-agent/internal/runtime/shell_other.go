//go:build !linux

package runtime

import (
	"fmt"
	"io"
	"sync"
)

func startShell(backend, containerBin, containerName, workDir string) (Shell, error) {
	return newEchoShell(), nil
}

type echoShell struct {
	mu     sync.Mutex
	cond   *sync.Cond
	buf    []byte
	closed bool
}

func newEchoShell() *echoShell {
	e := &echoShell{}
	e.cond = sync.NewCond(&e.mu)
	return e
}

func (e *echoShell) Write(p []byte) (int, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed {
		return 0, io.ErrClosedPipe
	}
	e.buf = append(e.buf, p...)
	e.cond.Signal()
	return len(p), nil
}

func (e *echoShell) Read(p []byte) (int, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	for len(e.buf) == 0 && !e.closed {
		e.cond.Wait()
	}
	if len(e.buf) == 0 && e.closed {
		return 0, io.EOF
	}
	n := copy(p, e.buf)
	e.buf = e.buf[n:]
	return n, nil
}

func (e *echoShell) Resize(cols, rows uint16) error {
	if cols < 1 || rows < 1 || cols > 512 || rows > 512 {
		return fmt.Errorf("%w: terminal size out of range", ErrInvalid)
	}
	return nil
}

func (e *echoShell) Close() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed {
		return nil
	}
	e.closed = true
	e.cond.Broadcast()
	return nil
}
