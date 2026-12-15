package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func engineHeaders() http.Header {
	headers := http.Header{}
	headers.Set("Authorization", "Bearer "+testToken)
	headers.Set("X-Deos-Engine-Budget-Seconds", "60")
	return headers
}

func dialEngine(t *testing.T, serverURL, workloadID, orgID string, headers http.Header) (*websocket.Conn, context.Context) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	wsURL := "ws" + strings.TrimPrefix(serverURL, "http") +
		"/v1/workloads/" + workloadID + "/ai-engine?orgId=" + orgID
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{HTTPHeader: headers})
	if err != nil {
		t.Fatalf("dial engine websocket: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close(websocket.StatusNormalClosure, "") })
	return conn, ctx
}

type engineTextFrame struct {
	Type string `json:"type"`
	Code string `json:"code"`
}

func readEngineErrorCode(t *testing.T, ctx context.Context, conn *websocket.Conn) string {
	t.Helper()
	msgType, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read engine frame: %v", err)
	}
	if msgType != websocket.MessageText {
		t.Fatalf("frame type = %v, want text", msgType)
	}
	var frame engineTextFrame
	if err := json.Unmarshal(data, &frame); err != nil {
		t.Fatalf("decode engine frame %q: %v", data, err)
	}
	if frame.Type != "error" {
		t.Fatalf("frame type = %q, want error (frame %q)", frame.Type, data)
	}
	return frame.Code
}

func TestWorkloadAIEngineRunsSourceInContainer(t *testing.T) {
	server, _, containers := newWebTestStack(t, func(http.ResponseWriter, *http.Request) {})
	const engineOutput = "engine-says-hello"
	containers.setEngineOutput([]byte(engineOutput))

	conn, ctx := dialEngine(t, server.URL, "workspace-1", "org-1", engineHeaders())
	source := []byte(`console.log("hi")`)
	if err := conn.Write(ctx, websocket.MessageBinary, source); err != nil {
		t.Fatalf("write engine source: %v", err)
	}

	var output []byte
	sawExit := false
	for !sawExit {
		msgType, data, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("read engine frame: %v", err)
		}
		if msgType == websocket.MessageBinary {
			output = append(output, data...)
			continue
		}
		var frame engineTextFrame
		if err := json.Unmarshal(data, &frame); err != nil {
			t.Fatalf("decode engine frame %q: %v", data, err)
		}
		switch frame.Type {
		case "exit":
			sawExit = true
		case "error":
			t.Fatalf("engine returned error frame %q", data)
		default:
			t.Fatalf("unexpected engine frame %q", data)
		}
	}
	if string(output) != engineOutput {
		t.Fatalf("engine output = %q, want %q", output, engineOutput)
	}

	calls := containers.execCalls()
	if len(calls) < 2 {
		t.Fatalf("exec calls = %d, want at least 2", len(calls))
	}

	writeCommand := strings.Join(calls[0].Command, " ")
	for _, want := range []string{"mkdir -p /run/deos-engine", "cat > /run/deos-engine/", "chmod 0444"} {
		if !strings.Contains(writeCommand, want) {
			t.Fatalf("write command %q does not contain %q", writeCommand, want)
		}
	}
	if calls[0].User != "0:0" {
		t.Fatalf("write exec user = %q, want 0:0", calls[0].User)
	}
	stdin, err := io.ReadAll(calls[0].Stdin)
	if err != nil {
		t.Fatalf("read engine source stdin: %v", err)
	}
	if !bytes.Equal(stdin, source) {
		t.Fatalf("write stdin = %q, want %q", stdin, source)
	}

	run := calls[1]
	if len(run.Command) != 4 {
		t.Fatalf("run command = %q, want 4 arguments", run.Command)
	}
	entry := run.Command[3]
	if !strings.HasPrefix(entry, "/run/deos-engine/") || !strings.HasSuffix(entry, ".cjs") {
		t.Fatalf("engine entry = %q, want /run/deos-engine/<hex>.cjs", entry)
	}
	if run.Command[0] != "node" || run.Command[1] != "--permission" ||
		run.Command[2] != "--allow-fs-read="+entry {
		t.Fatalf("run command = %q", run.Command)
	}
	if run.User != "65532:65532" {
		t.Fatalf("run user = %q, want 65532:65532", run.User)
	}
	if run.WorkDir != "/workspace" {
		t.Fatalf("run workdir = %q, want /workspace", run.WorkDir)
	}

	// Closing the client lets the handler finish and remove the entry. The
	// engine may already have ended the stream, so a close handshake error is
	// expected and irrelevant here.
	_ = conn.Close(websocket.StatusNormalClosure, "")
	deadline := time.Now().Add(2 * time.Second)
	for len(containers.execCalls()) < 4 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	calls = containers.execCalls()
	if len(calls) < 4 {
		t.Fatalf("exec calls = %d, want pkill and rm cleanup execs after close", len(calls))
	}
	pkillCommand := strings.Join(calls[2].Command, " ")
	if calls[2].User != "0:0" {
		t.Fatalf("pkill exec user = %q, want 0:0", calls[2].User)
	}
	wantPattern := "pkill -f '[n]ode --permission --allow-fs-read=" + entry + "'"
	if !strings.Contains(pkillCommand, wantPattern) {
		t.Fatalf("pkill command = %q, want %q", pkillCommand, wantPattern)
	}
	rmCommand := strings.Join(calls[3].Command, " ")
	if calls[3].User != "0:0" {
		t.Fatalf("rm exec user = %q, want 0:0", calls[3].User)
	}
	if !strings.Contains(rmCommand, "rm -f "+entry) {
		t.Fatalf("rm command = %q, want rm -f %s", rmCommand, entry)
	}
}

func TestWorkloadAIEngineRejectsOversizedSource(t *testing.T) {
	server, _, containers := newWebTestStack(t, func(http.ResponseWriter, *http.Request) {})
	conn, ctx := dialEngine(t, server.URL, "workspace-1", "org-1", engineHeaders())

	source := make([]byte, engineMaxSourceBytes+1)
	writeErr := conn.Write(ctx, websocket.MessageBinary, source)
	if writeErr == nil {
		for {
			if _, _, readErr := conn.Read(ctx); readErr != nil {
				writeErr = readErr
				break
			}
		}
	}
	if writeErr == nil {
		t.Fatal("expected the connection to close for an oversized source")
	}
	time.Sleep(50 * time.Millisecond)
	if calls := containers.execCalls(); len(calls) != 0 {
		t.Fatalf("exec calls = %d, want 0 after oversized source", len(calls))
	}
}

func TestWorkloadAIEngineClosesOnOversizedMessage(t *testing.T) {
	server, _, containers := newWebTestStack(t, func(http.ResponseWriter, *http.Request) {})
	containers.holdEngineOpen()

	conn, ctx := dialEngine(t, server.URL, "workspace-1", "org-1", engineHeaders())
	if err := conn.Write(ctx, websocket.MessageBinary, []byte(`console.log("hi")`)); err != nil {
		t.Fatalf("write engine source: %v", err)
	}
	// Wait for the engine exec so the source frame has been consumed and the
	// 4MB stdio limit is active.
	deadline := time.Now().Add(2 * time.Second)
	for len(containers.execCalls()) < 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if calls := containers.execCalls(); len(calls) < 2 {
		t.Fatalf("exec calls = %d, want the engine to start", len(calls))
	}

	oversized := make([]byte, engineMaxMessageBytes+1)
	writeErr := conn.Write(ctx, websocket.MessageBinary, oversized)
	if writeErr == nil {
		for {
			if _, _, readErr := conn.Read(ctx); readErr != nil {
				writeErr = readErr
				break
			}
		}
	}
	if writeErr == nil {
		t.Fatal("expected the connection to close for an oversized stdio frame")
	}
}

func TestWorkloadAIEngineRejectsForeignOrg(t *testing.T) {
	server, _, containers := newWebTestStack(t, func(http.ResponseWriter, *http.Request) {})
	conn, ctx := dialEngine(t, server.URL, "workspace-1", "org-2", engineHeaders())
	if err := conn.Write(ctx, websocket.MessageBinary, []byte(`console.log("hi")`)); err != nil {
		t.Fatalf("write engine source: %v", err)
	}
	if code := readEngineErrorCode(t, ctx, conn); code != "engine_unavailable" {
		t.Fatalf("error code = %q, want engine_unavailable", code)
	}
	if calls := containers.execCalls(); len(calls) != 0 {
		t.Fatalf("exec calls = %d, want 0 for a foreign org", len(calls))
	}
}

func TestWorkloadAIEngineReportsUnavailableOnZeroOutput(t *testing.T) {
	// An engine that exits without printing anything never reached the host
	// protocol. A workspace image without `node` behaves the same way.
	server, _, containers := newWebTestStack(t, func(http.ResponseWriter, *http.Request) {})

	conn, ctx := dialEngine(t, server.URL, "workspace-1", "org-1", engineHeaders())
	if err := conn.Write(ctx, websocket.MessageBinary, []byte(`console.log("hi")`)); err != nil {
		t.Fatalf("write engine source: %v", err)
	}
	if code := readEngineErrorCode(t, ctx, conn); code != "engine_unavailable" {
		t.Fatalf("error code = %q, want engine_unavailable", code)
	}
	if calls := containers.execCalls(); len(calls) < 2 {
		t.Fatalf("exec calls = %d, want the engine to have started", len(calls))
	}
}

func TestWorkloadAIEngineReportsUnavailableOnExecFailure(t *testing.T) {
	server, _, containers := newWebTestStack(t, func(http.ResponseWriter, *http.Request) {})
	containers.failExecAt(2)

	conn, ctx := dialEngine(t, server.URL, "workspace-1", "org-1", engineHeaders())
	if err := conn.Write(ctx, websocket.MessageBinary, []byte(`console.log("hi")`)); err != nil {
		t.Fatalf("write engine source: %v", err)
	}
	if code := readEngineErrorCode(t, ctx, conn); code != "engine_unavailable" {
		t.Fatalf("error code = %q, want engine_unavailable", code)
	}
}
