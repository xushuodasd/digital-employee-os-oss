package nodeagent

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// newEngineNode serves one engine websocket per accepted connection.
func newEngineNode(t *testing.T, handle func(*websocket.Conn, *http.Request)) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: []string{"*"}})
		if err != nil {
			t.Errorf("accept engine websocket: %v", err)
			return
		}
		defer conn.Close(websocket.StatusNormalClosure, "closed")
		handle(conn, r)
	}))
	t.Cleanup(server.Close)
	return server
}

func readEngineSource(t *testing.T, ctx context.Context, conn *websocket.Conn, want []byte) {
	t.Helper()
	msgType, data, err := conn.Read(ctx)
	if err != nil {
		t.Errorf("read engine source frame: %v", err)
		return
	}
	if msgType != websocket.MessageBinary {
		t.Errorf("source frame type = %v, want binary", msgType)
	}
	if !bytes.Equal(data, want) {
		t.Errorf("source frame = %q, want %q", data, want)
	}
}

func TestOpenEngineStreamsSourceAndOutput(t *testing.T) {
	source := []byte(`console.log("hi")`)
	server := newEngineNode(t, func(conn *websocket.Conn, r *http.Request) {
		if r.URL.Path != "/v1/workloads/w1/ai-engine" {
			t.Errorf("path = %q, want /v1/workloads/w1/ai-engine", r.URL.Path)
		}
		if org := r.URL.Query().Get("orgId"); org != "o1" {
			t.Errorf("orgId = %q, want o1", org)
		}
		if auth := r.Header.Get("Authorization"); auth != "Bearer fixture-token" {
			t.Errorf("Authorization = %q, want bearer token", auth)
		}
		if budget := r.Header.Get("X-Deos-Engine-Budget-Seconds"); budget != "60" {
			t.Errorf("budget header = %q, want 60", budget)
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		readEngineSource(t, ctx, conn, source)
		if err := conn.Write(ctx, websocket.MessageBinary, []byte("engine-output")); err != nil {
			t.Errorf("write engine output: %v", err)
			return
		}
		if err := conn.Write(ctx, websocket.MessageText, []byte(`{"type":"exit"}`)); err != nil {
			t.Errorf("write exit frame: %v", err)
		}
	})

	client, err := NewClient(server.URL, "fixture-token", nil)
	if err != nil {
		t.Fatal(err)
	}
	session, err := client.OpenEngine(t.Context(), "w1", "o1", source, time.Minute)
	if err != nil {
		t.Fatalf("open engine: %v", err)
	}
	defer session.Close()

	buffer := make([]byte, 128)
	n, err := session.Read(buffer)
	if err != nil {
		t.Fatalf("read engine output: %v", err)
	}
	if got := string(buffer[:n]); got != "engine-output" {
		t.Fatalf("engine output = %q, want engine-output", got)
	}
	if _, err := session.Read(buffer); !errors.Is(err, io.EOF) {
		t.Fatalf("read after close = %v, want io.EOF", err)
	}
	if err := session.Wait(); err != nil {
		t.Fatalf("wait = %v, want nil", err)
	}
}

func TestOpenEngineReportsUnavailable(t *testing.T) {
	server := newEngineNode(t, func(conn *websocket.Conn, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		readEngineSource(t, ctx, conn, []byte("source"))
		_ = conn.Write(ctx, websocket.MessageText, []byte(`{"type":"error","code":"engine_unavailable"}`))
	})

	client, err := NewClient(server.URL, "fixture-token", nil)
	if err != nil {
		t.Fatal(err)
	}
	session, err := client.OpenEngine(t.Context(), "w1", "o1", []byte("source"), time.Minute)
	if err != nil {
		t.Fatalf("open engine: %v", err)
	}
	defer session.Close()

	// A streaming consumer sees the declaration as an error on Read; callers
	// that only inspect the stream must not mistake it for a clean EOF.
	buffer := make([]byte, 64)
	if _, err := session.Read(buffer); !errors.Is(err, ErrEngineUnavailable) {
		t.Fatalf("read = %v, want ErrEngineUnavailable", err)
	}
	if err := session.Wait(); !errors.Is(err, ErrEngineUnavailable) {
		t.Fatalf("wait = %v, want ErrEngineUnavailable", err)
	}
}

func TestOpenEngineClosesWhenBudgetExpires(t *testing.T) {
	server := newEngineNode(t, func(conn *websocket.Conn, r *http.Request) {
		if budget := r.Header.Get("X-Deos-Engine-Budget-Seconds"); budget != "1" {
			t.Errorf("budget header = %q, want 1", budget)
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		readEngineSource(t, ctx, conn, []byte("source"))
		// Mirror the node: the run budget bounds the stream, then the
		// connection is closed.
		budgetCtx, budgetCancel := context.WithTimeout(r.Context(), time.Second)
		defer budgetCancel()
		<-budgetCtx.Done()
	})

	client, err := NewClient(server.URL, "fixture-token", nil)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	session, err := client.OpenEngine(t.Context(), "w1", "o1", []byte("source"), time.Second)
	if err != nil {
		t.Fatalf("open engine: %v", err)
	}
	defer session.Close()

	buffer := make([]byte, 64)
	if _, err := session.Read(buffer); !errors.Is(err, io.EOF) {
		t.Fatalf("read after budget timeout = %v, want io.EOF", err)
	}
	if elapsed := time.Since(start); elapsed < 500*time.Millisecond {
		t.Fatalf("connection closed after %v, want it held until the budget elapsed", elapsed)
	}
	if err := session.Wait(); err != nil {
		t.Fatalf("wait = %v, want nil", err)
	}
}

func TestOpenEngineRejectsOversizedWrite(t *testing.T) {
	unexpected := make(chan struct{}, 1)
	handlerDone := make(chan struct{})
	server := newEngineNode(t, func(conn *websocket.Conn, r *http.Request) {
		defer close(handlerDone)
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		readEngineSource(t, ctx, conn, []byte("source"))
		// The next frame must be the small stdin write below, not the rejected
		// oversized payload.
		readCtx, readCancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer readCancel()
		msgType, data, err := conn.Read(readCtx)
		if err != nil {
			return
		}
		if msgType != websocket.MessageBinary || string(data) != "stdin" {
			unexpected <- struct{}{}
		}
	})

	client, err := NewClient(server.URL, "fixture-token", nil)
	if err != nil {
		t.Fatal(err)
	}
	session, err := client.OpenEngine(t.Context(), "w1", "o1", []byte("source"), time.Minute)
	if err != nil {
		t.Fatalf("open engine: %v", err)
	}

	oversized := make([]byte, engineMessageLimitBytes+1)
	n, err := session.Write(oversized)
	if n != 0 || !errors.Is(err, ErrInvalid) || !strings.Contains(err.Error(), "4MB") {
		t.Fatalf("oversized write = %d, %v, want 0 and ErrInvalid mentioning 4MB", n, err)
	}
	// A normal write still works, so the rejection did not poison the session.
	if n, err := session.Write([]byte("stdin")); err != nil || n != len("stdin") {
		t.Fatalf("write after rejection = %d, %v", n, err)
	}
	if err := session.Close(); err != nil {
		t.Fatalf("close = %v", err)
	}

	select {
	case <-handlerDone:
	case <-time.After(5 * time.Second):
		t.Fatal("node handler did not finish")
	}
	select {
	case <-unexpected:
		t.Fatal("node received a frame for the rejected oversized write")
	default:
	}
}

func TestOpenEngineEndsOnOversizedNodeFrame(t *testing.T) {
	server := newEngineNode(t, func(conn *websocket.Conn, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		readEngineSource(t, ctx, conn, []byte("source"))
		oversized := make([]byte, engineMessageLimitBytes+1)
		if err := conn.Write(ctx, websocket.MessageBinary, oversized); err != nil {
			t.Errorf("write oversized node frame: %v", err)
		}
	})

	client, err := NewClient(server.URL, "fixture-token", nil)
	if err != nil {
		t.Fatal(err)
	}
	session, err := client.OpenEngine(t.Context(), "w1", "o1", []byte("source"), time.Minute)
	if err != nil {
		t.Fatalf("open engine: %v", err)
	}
	defer session.Close()

	// An oversized message closes the stream; Read must report it as EOF
	// instead of returning or hanging on the 4MB+1 payload.
	type readResult struct {
		n   int
		err error
	}
	result := make(chan readResult, 1)
	go func() {
		buffer := make([]byte, 64<<10)
		n, err := session.Read(buffer)
		result <- readResult{n: n, err: err}
	}()
	select {
	case got := <-result:
		if !errors.Is(got.err, io.EOF) {
			t.Fatalf("read = %d, %v, want io.EOF for an oversized node frame", got.n, got.err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("read hung on an oversized node frame")
	}
	if err := session.Wait(); err != nil {
		t.Fatalf("wait = %v, want nil", err)
	}
}
