package httpapi

import (
	"bufio"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func testLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

// TestStreamFlushOutlivesWriteTimeout proves that a wrapped SSE handler can
// disable the server write deadline. The recorder in withTrace must expose
// Unwrap for http.ResponseController to reach the real connection.
func TestStreamFlushOutlivesWriteTimeout(t *testing.T) {
	handler := withTrace(testLogger(), http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		flush := streamFlush(w)
		_, _ = w.Write([]byte("first\n"))
		_ = flush()
		time.Sleep(400 * time.Millisecond)
		_, _ = w.Write([]byte("second\n"))
	}))
	server := httptest.NewUnstartedServer(handler)
	server.Config.WriteTimeout = 100 * time.Millisecond
	server.Start()
	defer server.Close()

	resp, err := http.Get(server.URL)
	if err != nil {
		t.Fatalf("GET stream: %v", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read stream: %v", err)
	}
	if got := string(body); got != "first\nsecond\n" {
		t.Fatalf("stream body = %q, want both chunks after the server WriteTimeout", got)
	}
}

// TestExtendReadDeadlineAcceptsSlowLargeBody proves that a slow upload can
// outlive the server ReadTimeout once the handler opts in before reading.
func TestExtendReadDeadlineAcceptsSlowLargeBody(t *testing.T) {
	handler := withTrace(testLogger(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		extendReadDeadline(w)
		body, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		fmt.Fprintf(w, "read %d bytes", len(body))
	}))
	server := httptest.NewUnstartedServer(handler)
	server.Config.ReadTimeout = 100 * time.Millisecond
	server.Start()
	defer server.Close()

	conn, err := net.Dial("tcp", server.Listener.Addr().String())
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	payload := strings.Repeat("a", 4096)
	if _, err := fmt.Fprintf(conn, "POST /upload HTTP/1.1\r\nHost: test\r\nContent-Length: %d\r\n\r\n", len(payload)); err != nil {
		t.Fatalf("write headers: %v", err)
	}
	if _, err := conn.Write([]byte(payload[:512])); err != nil {
		t.Fatalf("write partial body: %v", err)
	}
	time.Sleep(400 * time.Millisecond)
	if _, err := conn.Write([]byte(payload[512:])); err != nil {
		t.Fatalf("write body remainder: %v", err)
	}

	resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK || string(body) != "read 4096 bytes" {
		t.Fatalf("slow upload = %d %q, want 200 with the full body", resp.StatusCode, body)
	}
}
