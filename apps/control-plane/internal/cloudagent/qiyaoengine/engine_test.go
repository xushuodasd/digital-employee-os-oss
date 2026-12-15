package qiyaoengine

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

var messageFixture = json.RawMessage(`[{"role":"user","content":"Build a ledger"}]`)

func TestDesktopSourceMatchesPinnedCommit(t *testing.T) {
	hashes := map[string]string{
		"pi-engine.js":         "598ceb40cd22c447f3a06be89b2b032751b216fcaaebf8a9503408a076c807ba",
		"pi-context.js":        "ad1f1cfaa65ddddeba4f6abf6c1ce442af6171a8e4026952b88120d385f98bcc",
		"vendor/pi/pi-core.js": "91e75eb3e733b947f07eee5f05c8e68d5872c48d6cad6c6fb8a42cc46aeb68af",
		"vendor/pi/LICENSE":    "0457f5bcec3b3b211605dfb5d1a49042fd638f3686a410fe099c24a25af13c48",
		"vendor/pi/THIRD_PARTY_NOTICES/typebox-LICENSE": "e8a7cc256941a26ba8234f04390165243a4d42f74fd6491934140605bf7eae2d",
	}
	for path, expected := range hashes {
		data, err := runtimeFiles.ReadFile("desktop/" + path)
		if err != nil || fmt.Sprintf("%x", sha256.Sum256(data)) != expected {
			t.Errorf("desktop resource %s does not match aa5a15b: %v", path, err)
		}
	}
}

func TestRunStreamUsesProvidedStream(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	go func() {
		// 读初始消息一行，完成一次模型往返后返回 done。
		reader := bufio.NewReader(server)
		if _, err := reader.ReadString('\n'); err != nil {
			return
		}
		if _, err := server.Write([]byte(`{"method":"model","id":1,"key":"turn","messages":[],"tools":[]}` + "\n")); err != nil {
			return
		}
		if _, err := reader.ReadString('\n'); err != nil {
			return
		}
		_, _ = server.Write([]byte(`{"method":"done","id":0,"result":{"text":"streamed","finish":"stop"}}` + "\n"))
	}()
	result, err := RunStream(context.Background(), Config{
		Messages: json.RawMessage(`[{"role":"user","content":"hi"}]`),
		Ask: func(context.Context, int, json.RawMessage, json.RawMessage) (json.RawMessage, error) {
			return json.RawMessage(`{"text":"streamed","finish":"stop"}`), nil
		},
	}, pipeStream{client})
	if err != nil || result.Text != "streamed" {
		t.Fatalf("RunStream = %+v, %v", result, err)
	}
}

func TestSourceMatchesLocalEntry(t *testing.T) {
	source, err := Source()
	if err != nil || len(source) == 0 {
		t.Fatalf("Source() = %d bytes, %v", len(source), err)
	}
	for _, fragment := range []string{
		"const { createInterface } = require('node:readline');",
		"Pi owns turn sequencing, tool validation",
	} {
		if !bytes.Contains(source, []byte(fragment)) {
			t.Fatalf("Source() is missing %q", fragment)
		}
	}
}

type pipeStream struct {
	net.Conn
}

func TestDesktopPiReadsWritesAndCorrectsFromToolFeedback(t *testing.T) {
	ctx := runtimeContext(t)
	// Inheriting this option would cause Node to stop before loading the engine.
	t.Setenv("NODE_OPTIONS", "--require=qiyao-nonexistent-testruntime")
	project := filepath.Join(t.TempDir(), "definition.json")
	if err := os.WriteFile(project, []byte(`{"currency":"CNY"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	var toolsCalled []string
	result, err := Run(ctx, Config{
		Messages: messageFixture,
		Tools: []Tool{
			{Name: "read_candidate", Description: "Read the project candidate"},
			{Name: "write_candidate", Description: "Write the project candidate", Fields: map[string]string{"text": "JSON content"}, Mutation: true},
			{Name: "check_candidate", Description: "Check that the candidate has a currency"},
		},
		CallTool: func(_ context.Context, name string, args map[string]string) (any, error) {
			toolsCalled = append(toolsCalled, name)
			switch name {
			case "read_candidate":
				data, err := os.ReadFile(project)
				return map[string]any{"content": string(data)}, err
			case "write_candidate":
				return map[string]any{"written": true}, os.WriteFile(project, []byte(args["text"]), 0o600)
			case "check_candidate":
				data, err := os.ReadFile(project)
				return map[string]any{"valid": strings.Contains(string(data), `"currency":"CNY"`)}, err
			default:
				return nil, errors.New("unexpected tool")
			}
		},
		Ask: func(_ context.Context, step int, batch, declarations json.RawMessage) (json.RawMessage, error) {
			var tools []map[string]any
			if err := json.Unmarshal(declarations, &tools); err != nil || len(tools) != 3 {
				t.Fatalf("invalid tool declarations: %s, %v", declarations, err)
			}
			switch step {
			case 1:
				return toolReply(call("read", "read_candidate", struct{}{})), nil
			case 2:
				assertToolFeedback(t, batch, "read", "CNY")
				return toolReply(
					call("write1", "write_candidate", map[string]string{"text": "{}"}),
					call("check1", "check_candidate", struct{}{}),
				), nil
			case 3:
				assertToolFeedback(t, batch, "check1", `"valid":false`)
				return toolReply(
					call("write2", "write_candidate", map[string]string{"text": `{"currency":"CNY"}`}),
					call("check2", "check_candidate", struct{}{}),
				), nil
			case 4:
				assertToolFeedback(t, batch, "check2", `"valid":true`)
				return json.RawMessage(`{"text":"Checked","model":"deepseek-flash","finish":"stop"}`), nil
			default:
				return nil, fmt.Errorf("unexpected model step %d", step)
			}
		},
	})
	if err != nil || result.Text != "Checked" || result.Model != "deepseek-flash" || result.ModelCalls != 4 {
		t.Fatalf("run = %+v, %v", result, err)
	}
	expected := []string{"read_candidate", "write_candidate", "check_candidate", "write_candidate", "check_candidate"}
	if !reflect.DeepEqual(toolsCalled, expected) {
		t.Fatalf("called tools = %v, want %v", toolsCalled, expected)
	}
}

func TestDesktopPiRetriesModelUsingSameStepWithinBudget(t *testing.T) {
	ctx := runtimeContext(t)
	transient := errors.New("transient model failure")
	var steps []int
	cfg := Config{
		Messages:            messageFixture,
		MaxModelCalls:       2,
		RetryableModelError: func(err error) bool { return errors.Is(err, transient) },
		Ask: func(_ context.Context, step int, _, _ json.RawMessage) (json.RawMessage, error) {
			steps = append(steps, step)
			if len(steps) == 1 {
				return nil, transient
			}
			return json.RawMessage(`{"text":"finished","finish":"stop"}`), nil
		},
	}
	result, err := Run(ctx, cfg)
	if err != nil || result.ModelCalls != 2 || !reflect.DeepEqual(steps, []int{1, 1}) {
		t.Fatalf("retry = %+v, %v, steps %v", result, err, steps)
	}

	steps = nil
	cfg.MaxModelCalls = 1
	if _, err := Run(ctx, cfg); !errors.Is(err, ErrCallLimit) || !reflect.DeepEqual(steps, []int{1}) {
		t.Fatalf("budget error = %v, steps = %v", err, steps)
	}
}

func TestDesktopPiRejectsMalformedToolCallBeforeHostDispatch(t *testing.T) {
	ctx := runtimeContext(t)
	toolCalls := 0
	cfg := Config{
		Messages: messageFixture,
		Tools:    []Tool{{Name: "read_rule", Fields: map[string]string{"key": "rule key"}}},
		CallTool: func(context.Context, string, map[string]string) (any, error) {
			toolCalls++
			return nil, errors.New("malformed arguments reached the host")
		},
		Ask: func(_ context.Context, step int, batch, _ json.RawMessage) (json.RawMessage, error) {
			if step == 1 {
				return toolReply(call("read", "read_rule", struct{}{})), nil
			}
			assertToolFeedback(t, batch, "read", "Validation failed")
			return json.RawMessage(`{"text":"stopped","finish":"stop"}`), nil
		},
	}
	if _, err := Run(ctx, cfg); err != nil || toolCalls != 0 {
		t.Fatalf("run error = %v, malformed host calls = %d", err, toolCalls)
	}
}

func TestDesktopPiCancelsInFlightModel(t *testing.T) {
	ctx, cancel := context.WithCancel(runtimeContext(t))
	defer cancel()
	asked := false
	_, err := Run(ctx, Config{
		Messages: messageFixture,
		Ask: func(callCtx context.Context, _ int, _, _ json.RawMessage) (json.RawMessage, error) {
			asked = true
			cancel()
			return nil, callCtx.Err()
		},
	})
	if !asked || !errors.Is(err, context.Canceled) {
		t.Fatalf("cancellation: asked = %v, err = %v", asked, err)
	}
}

func runtimeContext(t *testing.T) context.Context {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("Node.js is not installed")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
	t.Cleanup(cancel)
	return ctx
}

func assertToolFeedback(t *testing.T, batch json.RawMessage, id, text string) {
	t.Helper()
	var messages []struct {
		Role    string `json:"role"`
		CallID  string `json:"tool_call_id"`
		Content string `json:"content"`
	}
	if err := json.Unmarshal(batch, &messages); err != nil {
		t.Fatal(err)
	}
	last := messages[len(messages)-1]
	if last.Role != "tool" || last.CallID != id || !strings.Contains(last.Content, text) {
		t.Fatalf("feedback for %s = %+v, want text %q", id, last, text)
	}
}

func call(id, name string, args any) map[string]any {
	content, _ := json.Marshal(args)
	return map[string]any{
		"id":   id,
		"type": "function",
		"function": map[string]any{
			"name":      name,
			"arguments": string(content),
		},
	}
}

func toolReply(calls ...map[string]any) json.RawMessage {
	data, _ := json.Marshal(map[string]any{"toolCalls": calls, "finish": "tool_calls"})
	return data
}
