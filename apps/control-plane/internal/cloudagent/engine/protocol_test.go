package engine

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

func testStart() Start {
	return Start{
		RunID: "run-protocol-1",
		Skill: SkillDailyBrief,
		Spec:  Spec{Topic: "AI"},
	}
}

func hostStartLine(t *testing.T, start Start) string {
	t.Helper()
	line, err := json.Marshal(hostMessage{Type: startMessageType, Start: &start})
	if err != nil {
		t.Fatal(err)
	}
	return string(line) + "\n"
}

func hostToolResultLine(t *testing.T, key string, result json.RawMessage) string {
	t.Helper()
	line, err := json.Marshal(hostMessage{Type: toolResultType, Key: key, Result: result})
	if err != nil {
		t.Fatal(err)
	}
	return string(line) + "\n"
}

func hostToolErrorLine(t *testing.T, key, code, message string) string {
	t.Helper()
	line, err := json.Marshal(hostMessage{Type: toolResultType, Key: key, Error: &wireError{Code: code, Message: message}})
	if err != nil {
		t.Fatal(err)
	}
	return string(line) + "\n"
}

func hostCheckpointAckLine(t *testing.T, key string) string {
	t.Helper()
	line, err := json.Marshal(hostMessage{Type: checkpointAckType, Key: key})
	if err != nil {
		t.Fatal(err)
	}
	return string(line) + "\n"
}

func decodeRunnerLines(t *testing.T, output []byte) []runnerMessage {
	t.Helper()
	var messages []runnerMessage
	scanner := bufio.NewScanner(bytes.NewReader(output))
	scanner.Buffer(make([]byte, 4096), maxLineBytes)
	for scanner.Scan() {
		var message runnerMessage
		if err := decodeStrict(scanner.Bytes(), &message); err != nil {
			t.Fatalf("invalid runner output %q: %v", scanner.Text(), err)
		}
		messages = append(messages, message)
	}
	if err := scanner.Err(); err != nil {
		t.Fatalf("scan runner output: %v", err)
	}
	return messages
}

func lastRunnerError(t *testing.T, messages []runnerMessage) *wireError {
	t.Helper()
	if len(messages) == 0 {
		t.Fatal("runner produced no messages")
	}
	last := messages[len(messages)-1]
	if last.Type != errorMessageType || last.Error == nil {
		t.Fatalf("last runner message = %+v, want terminal error", last)
	}
	return last.Error
}

func TestRunnerRejectsMalformedProtocol(t *testing.T) {
	start := testStart()
	cases := []struct {
		name  string
		input string
		code  string
	}{
		{name: "missing start", input: "", code: CodeProtocol},
		{name: "unknown start field", input: `{"type":"start","start":{"runId":"run-protocol-1","skill":"daily-brief","spec":{"topic":"AI","sourcePath":"","recipient":""}},"extra":1}` + "\n", code: CodeProtocol},
		{name: "unknown operation", input: `{"type":"exec"}` + "\n", code: CodeProtocol},
		{name: "unknown skill", input: hostStartLine(t, Start{RunID: "run-protocol-1", Skill: "other"}), code: CodeInvalidRequest},
		{name: "invalid run id", input: hostStartLine(t, Start{RunID: "bad id", Skill: SkillDailyBrief, Spec: Spec{Topic: "AI"}}), code: CodeInvalidRequest},
		{name: "unknown tool result field", input: hostStartLine(t, start) + `{"type":"tool_result","key":"sources.read","result":{"content":"x"},"extra":1}` + "\n", code: CodeProtocol},
		{name: "mismatched checkpoint ack", input: hostStartLine(t, start) + hostToolResultLine(t, StepSourcesRead, json.RawMessage(`{"content":"x"}`)) + hostCheckpointAckLine(t, StepModelSummarize), code: CodeProtocol},
		{name: "tool error preserved", input: hostStartLine(t, start) + hostToolErrorLine(t, StepSourcesRead, CodeLeaseLost, "lease expired"), code: CodeLeaseLost},
		{name: "oversized line", input: hostStartLine(t, start) + strings.Repeat("x", maxLineBytes+1) + "\n", code: CodeProtocol},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			var output bytes.Buffer
			err := Serve(context.Background(), strings.NewReader(test.input), &output)
			if err == nil {
				t.Fatal("Serve accepted malformed input")
			}
			if got := ErrorCode(err); got != test.code {
				t.Fatalf("code = %q, want %q (%v)", got, test.code, err)
			}
			terminal := lastRunnerError(t, decodeRunnerLines(t, output.Bytes()))
			if terminal.Code != test.code {
				t.Fatalf("terminal code = %q, want %q", terminal.Code, test.code)
			}
			if len(terminal.Message) > maxWireMessageError || strings.ContainsAny(terminal.Message, "\r\n") {
				t.Fatalf("terminal message is not bounded: %q", terminal.Message)
			}
		})
	}
}

func TestHostRejectsUnknownOperations(t *testing.T) {
	cases := []struct {
		name  string
		input string
		code  string
	}{
		{name: "unknown operation", input: `{"type":"exec"}` + "\n", code: CodeProtocol},
		{name: "unknown field", input: `{"type":"tool","key":"sources.read","name":"sources.read","args":{},"extra":1}` + "\n", code: CodeProtocol},
		{name: "unknown tool", input: `{"type":"tool","key":"sources.read","name":"shell.exec","args":{}}` + "\n", code: CodeUnknownTool},
		{name: "internal step is not a tool", input: `{"type":"tool","key":"csv.summarize","name":"files.write","args":{}}` + "\n", code: CodeUnknownTool},
		{name: "non-object arguments", input: `{"type":"tool","key":"sources.read","name":"sources.read","args":"x"}` + "\n", code: CodeProtocol},
		{name: "unknown checkpoint step", input: `{"type":"checkpoint","key":"shell.exec","state":{"version":1,"skill":"daily-brief"}}` + "\n", code: CodeProtocol},
		{name: "invalid terminal result", input: `{"type":"result","result":{"path":"","deliveryStatus":"skipped"}}` + "\n", code: CodeProtocol},
		{name: "oversized line", input: strings.Repeat("x", maxLineBytes+1) + "\n", code: CodeProtocol},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			toolCalled := false
			tool := func(context.Context, string, string, json.RawMessage) (json.RawMessage, error) {
				toolCalled = true
				return json.RawMessage(`{}`), nil
			}
			save := func(context.Context, json.RawMessage) error { return nil }
			var output bytes.Buffer
			_, err := runHostSession(context.Background(), testStart(), tool, save, strings.NewReader(test.input), &output)
			if err == nil {
				t.Fatal("host accepted malformed input")
			}
			if got := ErrorCode(err); got != test.code {
				t.Fatalf("code = %q, want %q (%v)", got, test.code, err)
			}
			if toolCalled {
				t.Fatal("host executed a tool before validating the message")
			}
		})
	}
}

func TestHostPreservesToolErrorAndAcceptsResult(t *testing.T) {
	toolFailure := errors.New("broker unavailable")
	completed := testStart()
	completed.Checkpoint = json.RawMessage(`{"version":1,"skill":"daily-brief","completed":["sources.read","model.summarize","files.write"],"markdown":"# Brief","path":"brief.md"}`)
	cases := []struct {
		name       string
		start      Start
		input      string
		toolResult json.RawMessage
		toolErr    error
		code       string
		wantResult bool
	}{
		{
			name:       "typed tool error",
			input:      `{"type":"tool","key":"sources.read","name":"sources.read","args":{}}` + "\n" + `{"type":"error","error":{"code":"lease_lost","message":"lease expired"}}` + "\n",
			toolErr:    &Error{Code: CodeLeaseLost, Message: "lease expired"},
			code:       CodeLeaseLost,
			wantResult: false,
		},
		{
			name:       "generic tool error",
			input:      `{"type":"tool","key":"sources.read","name":"sources.read","args":{}}` + "\n" + `{"type":"error","error":{"code":"tool_failed","message":"broker unavailable"}}` + "\n",
			toolErr:    toolFailure,
			code:       CodeToolFailed,
			wantResult: false,
		},
		{
			name:       "valid result after a complete checkpoint",
			start:      completed,
			input:      `{"type":"result","result":{"path":"brief.md","deliveryStatus":"skipped"}}` + "\n",
			code:       "",
			wantResult: true,
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			tool := func(context.Context, string, string, json.RawMessage) (json.RawMessage, error) {
				return test.toolResult, test.toolErr
			}
			save := func(context.Context, json.RawMessage) error { return nil }
			start := test.start
			if start.RunID == "" {
				start = testStart()
			}
			var output bytes.Buffer
			result, err := runHostSession(context.Background(), start, tool, save, strings.NewReader(test.input), &output)
			if test.wantResult {
				if err != nil {
					t.Fatalf("run: %v", err)
				}
				if got := decodeResult(t, result); got.Path != "brief.md" || got.DeliveryStatus != "skipped" {
					t.Fatalf("result = %+v", got)
				}
				return
			}
			if got := ErrorCode(err); got != test.code {
				t.Fatalf("code = %q, want %q (%v)", got, test.code, err)
			}
		})
	}
}

func TestCheckpointSaveFailureStopsTheRun(t *testing.T) {
	cause := errors.New("checkpoint store unavailable")
	input := `{"type":"tool","key":"sources.read","name":"sources.read","args":{}}` + "\n" +
		`{"type":"checkpoint","key":"sources.read","state":{"version":1,"skill":"daily-brief","completed":["sources.read"],"source":"body"}}` + "\n"
	var output bytes.Buffer
	_, err := runHostSession(
		context.Background(),
		testStart(),
		func(context.Context, string, string, json.RawMessage) (json.RawMessage, error) {
			return json.RawMessage(`{"content":"body"}`), nil
		},
		func(context.Context, json.RawMessage) error { return cause },
		strings.NewReader(input),
		&output,
	)
	if got := ErrorCode(err); got != CodeCheckpointFailed {
		t.Fatalf("code = %q, want %q (%v)", got, CodeCheckpointFailed, err)
	}
	if !errors.Is(err, cause) {
		t.Fatalf("cause was not preserved: %v", err)
	}
}

func TestHostRejectsUntrustedProgress(t *testing.T) {
	sourcesTool := `{"type":"tool","key":"sources.read","name":"sources.read","args":{}}` + "\n"
	sourcesCheckpoint := `{"type":"checkpoint","key":"sources.read","state":{"version":1,"skill":"daily-brief","completed":["sources.read"],"source":"trusted"}}` + "\n"
	cases := []struct {
		name  string
		input string
	}{
		{name: "out-of-order tool", input: `{"type":"tool","key":"files.write","name":"files.write","args":{"markdown":"x"}}` + "\n"},
		{name: "duplicate tool", input: sourcesTool + sourcesTool},
		{name: "checkpoint before tool result", input: sourcesCheckpoint},
		{name: "fabricated checkpoint", input: sourcesTool + `{"type":"checkpoint","key":"sources.read","state":{"version":1,"skill":"daily-brief","completed":["sources.read"],"source":"fabricated"}}` + "\n"},
		{name: "checkpoint advances two steps", input: sourcesTool + `{"type":"checkpoint","key":"sources.read","state":{"version":1,"skill":"daily-brief","completed":["sources.read","model.summarize"],"markdown":"# Brief"}}` + "\n"},
		{name: "duplicate checkpoint", input: sourcesTool + sourcesCheckpoint + sourcesCheckpoint},
		{name: "result before all steps", input: `{"type":"result","result":{"path":"brief.md","deliveryStatus":"skipped"}}` + "\n"},
	}
	tool := func(_ context.Context, name, _ string, _ json.RawMessage) (json.RawMessage, error) {
		switch name {
		case ToolSourcesRead:
			return json.RawMessage(`{"content":"trusted"}`), nil
		case ToolModelSummarize:
			return json.RawMessage(`{"content":"# Brief"}`), nil
		default:
			return json.RawMessage(`{"path":"brief.md"}`), nil
		}
	}
	save := func(context.Context, json.RawMessage) error { return nil }
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			var output bytes.Buffer
			_, err := runHostSession(context.Background(), testStart(), tool, save, strings.NewReader(test.input), &output)
			if got := ErrorCode(err); got != CodeProtocol {
				t.Fatalf("code = %q, want %q (%v)", got, CodeProtocol, err)
			}
		})
	}

	complete := testStart()
	complete.Checkpoint = json.RawMessage(`{"version":1,"skill":"daily-brief","completed":["sources.read","model.summarize","files.write"],"markdown":"# Brief","path":"brief.md"}`)
	var output bytes.Buffer
	_, err := runHostSession(context.Background(), complete, tool, save,
		strings.NewReader(`{"type":"result","result":{"path":"other.md","deliveryStatus":"skipped"}}`+"\n"), &output)
	if got := ErrorCode(err); got != CodeProtocol {
		t.Fatalf("fabricated terminal result code = %q, want %q (%v)", got, CodeProtocol, err)
	}
}

func TestDeliveryUnknownSurvivesCancellation(t *testing.T) {
	start := Start{RunID: "run-mail-cancel", Skill: SkillDailyBrief, Spec: Spec{Topic: "AI", Recipient: "ops@example.com"}}
	start.Checkpoint = json.RawMessage(`{"version":1,"skill":"daily-brief","completed":["sources.read","model.summarize","files.write"],"markdown":"# Brief","path":"brief.md"}`)
	input := `{"type":"tool","key":"mail.send","name":"mail.send","args":{"markdown":"# Brief"}}` + "\n"

	// The callback observes an unknown delivery outcome at the same time the
	// attempt is cancelled. The known cause must win over the cancellation.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var output bytes.Buffer
	_, err := runHostSession(
		ctx,
		start,
		func(context.Context, string, string, json.RawMessage) (json.RawMessage, error) {
			cancel()
			return nil, &Error{Code: CodeDeliveryUnknown, Message: "mail receipt unknown"}
		},
		func(context.Context, json.RawMessage) error { return nil },
		strings.NewReader(input),
		&output,
	)
	if got := ErrorCode(err); got != CodeDeliveryUnknown {
		t.Fatalf("code = %q, want %q (%v)", got, CodeDeliveryUnknown, err)
	}

	// Without cancellation, the host returns the callback's typed cause before
	// the runner can crash or finish.
	_, err = runHostSession(
		context.Background(),
		start,
		func(context.Context, string, string, json.RawMessage) (json.RawMessage, error) {
			return nil, &Error{Code: CodeDeliveryUnknown, Message: "mail receipt unknown", Cause: errors.New("smtp dependency detail")}
		},
		func(context.Context, json.RawMessage) error { return nil },
		strings.NewReader(input),
		&output,
	)
	if got := ErrorCode(err); got != CodeDeliveryUnknown {
		t.Fatalf("code = %q, want %q (%v)", got, CodeDeliveryUnknown, err)
	}
	var typed *Error
	if !errors.As(err, &typed) || typed.Message != "mail receipt unknown" {
		t.Fatalf("known callback cause was not preserved: %v", err)
	}
}

func TestHostDoesNotSerializeRawDependencyErrors(t *testing.T) {
	input := `{"type":"tool","key":"sources.read","name":"sources.read","args":{}}` + "\n" +
		`{"type":"error","error":{"code":"tool_failed","message":"dependency failed"}}` + "\n"
	var output bytes.Buffer
	_, err := runHostSession(
		context.Background(),
		testStart(),
		func(context.Context, string, string, json.RawMessage) (json.RawMessage, error) {
			return nil, errors.New("dial smtp.internal:25: connection refused (host secret detail)")
		},
		func(context.Context, json.RawMessage) error { return nil },
		strings.NewReader(input),
		&output,
	)
	if got := ErrorCode(err); got != CodeToolFailed {
		t.Fatalf("code = %q, want %q (%v)", got, CodeToolFailed, err)
	}
	if strings.Contains(output.String(), "smtp.internal") || strings.Contains(output.String(), "host secret detail") {
		t.Fatalf("raw dependency error crossed the runner boundary: %s", output.String())
	}
	if !strings.Contains(output.String(), "tool execution failed") {
		t.Fatalf("expected a safe generic tool error, got: %s", output.String())
	}
}

func TestClassifiedToolCodesRoundTripThroughTheExistingWireFormat(t *testing.T) {
	codes := []string{
		CodeSourceUnavailable,
		CodeNetworkBlocked,
		CodeModelUnavailable,
		CodeVolumeUnavailable,
		CodeBillingUnavailable,
	}
	for _, code := range codes {
		t.Run(code, func(t *testing.T) {
			// The decoder shipped in existing runner images accepts any code
			// matching the fixed lowercase pattern, so a new host code needs no
			// runner image change.
			if !errorCode.MatchString(code) {
				t.Fatalf("code %q does not match the existing wire format", code)
			}
			encoded := encodeHostWireError(&Error{Code: code, Message: "classified tool failure"})
			if encoded == nil || encoded.Code != code {
				t.Fatalf("encoded wire error = %+v", encoded)
			}
			if err := encoded.validate(); err != nil {
				t.Fatalf("existing wire decoder rejected %q: %v", code, err)
			}

			input := hostStartLine(t, testStart()) +
				hostToolErrorLine(t, StepSourcesRead, code, "classified tool failure")
			var output bytes.Buffer
			err := Serve(context.Background(), strings.NewReader(input), &output)
			if got := ErrorCode(err); got != code {
				t.Fatalf("runner error code = %q, want %q", got, code)
			}
			if terminal := lastRunnerError(t, decodeRunnerLines(t, output.Bytes())); terminal.Code != code {
				t.Fatalf("terminal code = %q, want %q", terminal.Code, code)
			}
		})
	}
}

func TestProtocolRejectsTrailingDataAndUnknownFields(t *testing.T) {
	var message hostMessage
	if err := decodeStrict([]byte(`{"type":"start"} {"type":"start"}`), &message); err == nil {
		t.Fatal("trailing data was accepted")
	}
	if err := decodeStrict([]byte(`{"type":"start","unknown":true}`), &message); err == nil {
		t.Fatal("unknown field was accepted")
	}
	if err := decodeStrict([]byte(""), &message); err == nil {
		t.Fatal("empty message was accepted")
	}
	if isJSONObject([]byte(`[]`)) || isJSONObject([]byte(`null`)) || isJSONObject([]byte(`{"a":1}x`)) {
		t.Fatal("non-object JSON was accepted")
	}
}

func TestCanceledContextStopsHost(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := runHostSession(
		ctx,
		testStart(),
		func(context.Context, string, string, json.RawMessage) (json.RawMessage, error) {
			return json.RawMessage(`{}`), nil
		},
		func(context.Context, json.RawMessage) error { return nil },
		strings.NewReader(""),
		&bytes.Buffer{},
	)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("error = %v, want context.Canceled", err)
	}
	if got := ErrorCode(err); got != CodeCanceled {
		t.Fatalf("code = %q, want %q", got, CodeCanceled)
	}
}

func TestCheckpointParsingRejectsMismatch(t *testing.T) {
	steps, err := stepsFor(SkillDailyBrief, Spec{Topic: "AI"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := parseCheckpoint(json.RawMessage(`{"version":1,"skill":"csv-summary"}`), SkillDailyBrief, steps); err == nil {
		t.Fatal("mismatched skill checkpoint was accepted")
	}
	if _, err := parseCheckpoint(json.RawMessage(`{"version":1,"skill":"daily-brief","completed":["files.write"]}`), SkillDailyBrief, steps); err == nil {
		t.Fatal("out-of-order checkpoint was accepted")
	}
	if _, err := parseCheckpoint(json.RawMessage(`{"version":1,"skill":"daily-brief","unknown":true}`), SkillDailyBrief, steps); err == nil {
		t.Fatal("checkpoint with an unknown field was accepted")
	}
	state, err := parseCheckpoint(nil, SkillDailyBrief, steps)
	if err != nil || len(state.Completed) != 0 || state.Version != checkpointVersion {
		t.Fatalf("fresh checkpoint = %+v, %v", state, err)
	}
}

func TestRunDurationIsBounded(t *testing.T) {
	if MaxRunDuration <= 0 || MaxRunDuration > 5*time.Minute {
		t.Fatalf("MaxRunDuration = %v", MaxRunDuration)
	}
}
