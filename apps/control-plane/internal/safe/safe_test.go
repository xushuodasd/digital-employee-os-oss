package safe

import (
	"bytes"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"
)

// syncBuffer lets the test read log output written from another goroutine
// without racing on bytes.Buffer.
type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func newTestLogger(buf *syncBuffer) *slog.Logger {
	return slog.New(slog.NewTextHandler(buf, nil))
}

func waitForLog(t *testing.T, buf *syncBuffer, substr string) string {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if out := buf.String(); strings.Contains(out, substr) {
			return out
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatalf("log did not contain %q, got %q", substr, buf.String())
	return ""
}

func TestGoRunsFunction(t *testing.T) {
	var buf syncBuffer
	logger := newTestLogger(&buf)
	done := make(chan struct{})
	Go(logger, "normal task", func() {
		close(done)
	})
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("function did not run")
	}
	if out := buf.String(); out != "" {
		t.Fatalf("unexpected log output: %q", out)
	}
}

func TestGoRecoversPanic(t *testing.T) {
	var buf syncBuffer
	logger := newTestLogger(&buf)
	Go(logger, "employee run", func() {
		panic("boom")
	})

	out := waitForLog(t, &buf, panicMessage)
	if !strings.Contains(out, "employee run") {
		t.Fatalf("log missing task name: %q", out)
	}
	if !strings.Contains(out, "boom") {
		t.Fatalf("log missing panic value: %q", out)
	}
	if !strings.Contains(out, "goroutine") {
		t.Fatalf("log missing stack trace: %q", out)
	}
}

func TestRunRecoversPanicAndCallerContinues(t *testing.T) {
	var buf syncBuffer
	logger := newTestLogger(&buf)

	reached := false
	Run(logger, "employee scheduler tick", func() {
		panic("tick failed")
	})
	reached = true

	if !reached {
		t.Fatal("caller did not continue after recovered panic")
	}
	out := buf.String()
	if !strings.Contains(out, "employee scheduler tick") {
		t.Fatalf("log missing task name: %q", out)
	}
	if !strings.Contains(out, "tick failed") {
		t.Fatalf("log missing panic value: %q", out)
	}
}

func TestRunExecutesFunctionWithoutPanic(t *testing.T) {
	var buf syncBuffer
	logger := newTestLogger(&buf)

	called := false
	Run(logger, "normal task", func() {
		called = true
	})

	if !called {
		t.Fatal("function did not run")
	}
	if out := buf.String(); out != "" {
		t.Fatalf("unexpected log output: %q", out)
	}
}
