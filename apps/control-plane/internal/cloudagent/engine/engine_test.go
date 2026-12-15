package engine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"testing"
	"time"
)

// runTestSession connects the real runner implementation to the host protocol
// loop in-process. The supplied tool/save functions are the fake broker.
func runTestSession(t *testing.T, ctx context.Context, start Start, tool ToolFunc, save SaveCheckpoint) (json.RawMessage, error) {
	t.Helper()
	hostToRunnerReader, hostToRunnerWriter := io.Pipe()
	runnerToHostReader, runnerToHostWriter := io.Pipe()
	done := make(chan error, 1)
	go func() {
		err := Serve(ctx, hostToRunnerReader, runnerToHostWriter)
		_ = runnerToHostWriter.Close()
		_ = hostToRunnerReader.Close()
		done <- err
	}()
	result, err := runHostSession(ctx, start, tool, save, runnerToHostReader, hostToRunnerWriter)
	_ = hostToRunnerWriter.Close()
	_ = runnerToHostReader.Close()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("runner did not stop after the session ended")
	}
	return result, err
}

type checkpointRecorder struct {
	states []checkpointState
	raw    []json.RawMessage
}

func (r *checkpointRecorder) save(_ context.Context, state json.RawMessage) error {
	var checkpoint checkpointState
	if err := decodeStrict(state, &checkpoint); err != nil {
		return err
	}
	r.states = append(r.states, checkpoint)
	r.raw = append(r.raw, append(json.RawMessage(nil), state...))
	return nil
}

func decodeResult(t *testing.T, raw json.RawMessage) Result {
	t.Helper()
	var result Result
	if err := decodeStrict(raw, &result); err != nil {
		t.Fatalf("decode result: %v", err)
	}
	return result
}

func TestDailyBriefWorkflow(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	start := Start{
		RunID: "run-daily-1",
		Skill: SkillDailyBrief,
		Spec:  Spec{Topic: "人工智能", Recipient: "owner@example.com"},
	}
	var calls []string
	writeArgsSeen := ""
	tool := func(_ context.Context, name, key string, args json.RawMessage) (json.RawMessage, error) {
		calls = append(calls, key)
		switch name {
		case ToolSourcesRead:
			if string(args) != "{}" {
				t.Errorf("sources.read args = %s, want {}", args)
			}
			return json.RawMessage(`{"content":"source body"}`), nil
		case ToolModelSummarize:
			var input summarizeArgs
			if err := json.Unmarshal(args, &input); err != nil {
				t.Errorf("summarize args: %v", err)
			}
			if input.Content != "source body" || input.Topic != "人工智能" {
				t.Errorf("unexpected summarize args: %+v", input)
			}
			return json.RawMessage(`{"content":"# 每日简报\n内容"}`), nil
		case ToolFilesWrite:
			var input writeArgs
			if err := json.Unmarshal(args, &input); err != nil {
				t.Errorf("write args: %v", err)
			}
			if !strings.Contains(input.Markdown, "每日简报") {
				t.Errorf("unexpected markdown: %q", input.Markdown)
			}
			writeArgsSeen = input.Markdown
			return json.RawMessage(`{"path":"briefs/2026-12-02.md"}`), nil
		case ToolMailSend:
			var input writeArgs
			if err := json.Unmarshal(args, &input); err != nil {
				t.Errorf("mail args: %v", err)
			}
			if input.Markdown != writeArgsSeen {
				t.Errorf("mail markdown did not match artifact")
			}
			if strings.Contains(string(args), "owner@example.com") {
				t.Errorf("recipient leaked into tool args: %s", args)
			}
			return json.RawMessage(`{"status":"sent"}`), nil
		default:
			t.Errorf("unexpected tool %q", name)
			return nil, nil
		}
	}
	recorder := &checkpointRecorder{}
	result, err := runTestSession(t, ctx, start, tool, recorder.save)
	if err != nil {
		t.Fatalf("run: %v", err)
	}
	got := decodeResult(t, result)
	if got.Path != "briefs/2026-12-02.md" || got.DeliveryStatus != "sent" {
		t.Fatalf("result = %+v", got)
	}
	wantCalls := []string{StepSourcesRead, StepModelSummarize, StepFilesWrite, StepMailSend}
	if strings.Join(calls, ",") != strings.Join(wantCalls, ",") {
		t.Fatalf("calls = %v, want %v", calls, wantCalls)
	}
	if len(recorder.states) != 4 {
		t.Fatalf("checkpoints = %d, want 4", len(recorder.states))
	}
	for i, checkpoint := range recorder.states {
		if len(checkpoint.Completed) != i+1 || checkpoint.Completed[i] != wantCalls[i] {
			t.Errorf("checkpoint %d completed = %v", i, checkpoint.Completed)
		}
		if checkpoint.Skill != SkillDailyBrief || checkpoint.Version != checkpointVersion {
			t.Errorf("checkpoint %d metadata = %+v", i, checkpoint)
		}
	}
	last := recorder.states[len(recorder.states)-1]
	if last.Path != got.Path || last.DeliveryStatus != "sent" {
		t.Errorf("final checkpoint = %+v", last)
	}
	if recorder.states[1].Source != "" {
		t.Errorf("source was not released after summarization: %q", recorder.states[1].Source)
	}
}

func TestCSVSummaryWorkflow(t *testing.T) {
	const input = "name,score\nalice,10\nbob,\n"
	start := Start{
		RunID: "run-csv-1",
		Skill: SkillCSVSummary,
		Spec:  Spec{SourcePath: "reports/points.csv", Topic: "成绩"},
	}
	var calls []string
	tool := func(_ context.Context, name, key string, args json.RawMessage) (json.RawMessage, error) {
		calls = append(calls, key)
		switch name {
		case ToolFilesRead:
			if string(args) != "{}" {
				t.Errorf("files.read args = %s, want {}", args)
			}
			return json.Marshal(contentResult{Content: stringPointer(input)})
		case ToolModelSummarize:
			var summarize summarizeArgs
			if err := json.Unmarshal(args, &summarize); err != nil {
				t.Fatalf("summarize args: %v", err)
			}
			for _, want := range []string{"Rows: 2", "Columns: 2", "| name | 2 |", "| score | 1 |"} {
				if !strings.Contains(summarize.Content, want) {
					t.Errorf("deterministic summary missing %q:\n%s", want, summarize.Content)
				}
			}
			if summarize.Topic != "成绩" {
				t.Errorf("topic = %q", summarize.Topic)
			}
			return json.RawMessage(`{"content":"# 成绩汇总\n模型说明"}`), nil
		case ToolFilesWrite:
			var write writeArgs
			if err := json.Unmarshal(args, &write); err != nil {
				t.Fatalf("write args: %v", err)
			}
			if !strings.Contains(write.Markdown, "模型说明") {
				t.Errorf("model prose did not replace the deterministic summary: %q", write.Markdown)
			}
			return json.RawMessage(`{"path":"reports/points-summary.md"}`), nil
		default:
			t.Errorf("unexpected tool %q", name)
			return nil, nil
		}
	}
	recorder := &checkpointRecorder{}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	result, err := runTestSession(t, ctx, start, tool, recorder.save)
	if err != nil {
		t.Fatalf("run: %v", err)
	}
	got := decodeResult(t, result)
	if got.Path != "reports/points-summary.md" || got.DeliveryStatus != "skipped" {
		t.Fatalf("result = %+v", got)
	}
	wantCalls := []string{StepFilesRead, StepModelSummarize, StepFilesWrite}
	if strings.Join(calls, ",") != strings.Join(wantCalls, ",") {
		t.Fatalf("calls = %v, want %v", calls, wantCalls)
	}
	if len(recorder.states) != 4 {
		t.Fatalf("checkpoints = %d, want 4", len(recorder.states))
	}
}

func TestCSVSummaryWithoutTopicSkipsModel(t *testing.T) {
	const input = "a,b\n1,2\n"
	start := Start{RunID: "run-csv-2", Skill: SkillCSVSummary, Spec: Spec{SourcePath: "data.csv"}}
	var calls []string
	tool := func(_ context.Context, name, key string, args json.RawMessage) (json.RawMessage, error) {
		calls = append(calls, key)
		switch name {
		case ToolFilesRead:
			return json.Marshal(contentResult{Content: stringPointer(input)})
		case ToolFilesWrite:
			var write writeArgs
			if err := json.Unmarshal(args, &write); err != nil {
				t.Fatalf("write args: %v", err)
			}
			for _, want := range []string{"Rows: 1", "Columns: 2", "| a | 1 |", "| b | 1 |"} {
				if !strings.Contains(write.Markdown, want) {
					t.Errorf("summary missing %q:\n%s", want, write.Markdown)
				}
			}
			return json.RawMessage(`{"path":"data-summary.md"}`), nil
		default:
			t.Errorf("unexpected tool %q", name)
			return nil, nil
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	result, err := runTestSession(t, ctx, start, tool, (&checkpointRecorder{}).save)
	if err != nil {
		t.Fatalf("run: %v", err)
	}
	if got := decodeResult(t, result); got.Path != "data-summary.md" || got.DeliveryStatus != "skipped" {
		t.Fatalf("result = %+v", got)
	}
	wantCalls := []string{StepFilesRead, StepFilesWrite}
	if strings.Join(calls, ",") != strings.Join(wantCalls, ",") {
		t.Fatalf("calls = %v, want %v", calls, wantCalls)
	}
}

func TestRestartFromCheckpointSkipsAcknowledgedSteps(t *testing.T) {
	start := Start{RunID: "run-resume-1", Skill: SkillDailyBrief, Spec: Spec{Topic: "AI"}}
	var firstCalls []string
	firstTool := func(_ context.Context, name, key string, args json.RawMessage) (json.RawMessage, error) {
		firstCalls = append(firstCalls, key)
		switch name {
		case ToolSourcesRead:
			return json.RawMessage(`{"content":"source"}`), nil
		case ToolModelSummarize:
			return json.RawMessage(`{"content":"# Brief\nbody"}`), nil
		case ToolFilesWrite:
			return nil, &Error{Code: CodeLeaseLost, Message: "lease expired"}
		default:
			t.Errorf("unexpected tool %q", name)
			return nil, nil
		}
	}
	firstRecorder := &checkpointRecorder{}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if _, err := runTestSession(t, ctx, start, firstTool, firstRecorder.save); ErrorCode(err) != CodeLeaseLost {
		t.Fatalf("first run error = %v, want lease_lost", err)
	}
	if len(firstCalls) != 3 {
		t.Fatalf("first calls = %v", firstCalls)
	}
	if len(firstRecorder.raw) != 2 {
		t.Fatalf("first checkpoints = %d, want 2", len(firstRecorder.raw))
	}
	if strings.Join(firstRecorder.states[1].Completed, ",") != StepSourcesRead+","+StepModelSummarize {
		t.Fatalf("checkpoint completed = %v", firstRecorder.states[1].Completed)
	}

	resumed := start
	resumed.Checkpoint = firstRecorder.raw[1]
	var secondCalls []string
	secondTool := func(_ context.Context, name, key string, args json.RawMessage) (json.RawMessage, error) {
		secondCalls = append(secondCalls, key)
		if name != ToolFilesWrite || key != StepFilesWrite {
			t.Fatalf("resumed run requested %q/%q", name, key)
		}
		var write writeArgs
		if err := json.Unmarshal(args, &write); err != nil {
			t.Fatalf("write args: %v", err)
		}
		if !strings.Contains(write.Markdown, "# Brief\nbody") || !strings.Contains(write.Markdown, "## Sources") {
			t.Fatalf("resumed markdown = %q", write.Markdown)
		}
		return json.RawMessage(`{"path":"brief.md"}`), nil
	}
	secondRecorder := &checkpointRecorder{}
	result, err := runTestSession(t, ctx, resumed, secondTool, secondRecorder.save)
	if err != nil {
		t.Fatalf("resumed run: %v", err)
	}
	if got := decodeResult(t, result); got.Path != "brief.md" || got.DeliveryStatus != "skipped" {
		t.Fatalf("result = %+v", got)
	}
	if strings.Join(secondCalls, ",") != StepFilesWrite {
		t.Fatalf("second calls = %v", secondCalls)
	}
	if len(secondRecorder.states) != 1 || len(secondRecorder.states[0].Completed) != 3 {
		t.Fatalf("second checkpoints = %+v", secondRecorder.states)
	}

	// A checkpoint after every step returns the saved result without any tool
	// call or new checkpoint.
	complete := start
	complete.Checkpoint = secondRecorder.raw[0]
	_, err = runTestSession(t, ctx, complete, func(context.Context, string, string, json.RawMessage) (json.RawMessage, error) {
		t.Fatal("tool called after a complete checkpoint")
		return nil, nil
	}, func(context.Context, json.RawMessage) error {
		t.Fatal("checkpoint written after a complete checkpoint")
		return nil
	})
	if err != nil {
		t.Fatalf("complete checkpoint run: %v", err)
	}
}

func TestDeliveryUnknownCodeIsPreserved(t *testing.T) {
	start := Start{RunID: "run-mail-1", Skill: SkillDailyBrief, Spec: Spec{Topic: "AI", Recipient: "ops@example.com"}}
	tool := func(_ context.Context, name, key string, args json.RawMessage) (json.RawMessage, error) {
		switch name {
		case ToolSourcesRead:
			return json.RawMessage(`{"content":"body"}`), nil
		case ToolModelSummarize:
			return json.RawMessage(`{"content":"# Brief"}`), nil
		case ToolFilesWrite:
			return json.RawMessage(`{"path":"brief.md"}`), nil
		case ToolMailSend:
			return nil, &Error{Code: CodeDeliveryUnknown, Message: "SMTP receipt unknown"}
		default:
			return nil, &Error{Code: CodeToolFailed, Message: "unexpected tool"}
		}
	}
	recorder := &checkpointRecorder{}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, err := runTestSession(t, ctx, start, tool, recorder.save)
	if ErrorCode(err) != CodeDeliveryUnknown {
		t.Fatalf("error = %v, want delivery_unknown", err)
	}
	var typed *Error
	if !errors.As(err, &typed) || !strings.Contains(typed.Message, "SMTP receipt unknown") {
		t.Fatalf("typed message not preserved: %v", err)
	}
	if len(recorder.states) != 3 {
		t.Fatalf("mail failure should leave three acknowledged steps, got %d", len(recorder.states))
	}
}

func TestDailyBriefArtifactKeepsTrustedSourceReferences(t *testing.T) {
	const source = "trusted source body"
	start := Start{
		RunID: "run-daily-sources",
		Skill: SkillDailyBrief,
		Spec:  Spec{Topic: "AI", SourcePath: "feeds/ai.md"},
	}
	var written string
	// The write tool captures the markdown from its arguments.
	tool := func(_ context.Context, name, _ string, args json.RawMessage) (json.RawMessage, error) {
		switch name {
		case ToolSourcesRead:
			return json.RawMessage(`{"content":"` + source + `"}`), nil
		case ToolModelSummarize:
			// The model omits every citation.
			return json.RawMessage(`{"content":"# Brief\n\nNo citations here."}`), nil
		case ToolFilesWrite:
			var writtenArgs writeArgs
			if err := json.Unmarshal(args, &writtenArgs); err != nil {
				t.Fatalf("write args: %v", err)
			}
			written = writtenArgs.Markdown
			return json.RawMessage(`{"path":"briefs/today.md"}`), nil
		default:
			return nil, &Error{Code: CodeToolFailed, Message: "unexpected tool"}
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, err := runTestSession(t, ctx, start, tool, (&checkpointRecorder{}).save); err != nil {
		t.Fatalf("run: %v", err)
	}
	digest := sha256.Sum256([]byte(source))
	for _, want := range []string{"## Sources", "feeds/ai.md", "sha256:" + hex.EncodeToString(digest[:])} {
		if !strings.Contains(written, want) {
			t.Errorf("artifact is missing trusted source reference %q:\n%s", want, written)
		}
	}
	if len(written) > maxDailyBriefMarkdownBytes {
		t.Fatalf("artifact is %d bytes, want at most %d", len(written), maxDailyBriefMarkdownBytes)
	}
}

func TestDailyBriefArtifactDerivesArticleLinksFromDigestHeadings(t *testing.T) {
	const source = "# 每日简报 · AI\n\n" +
		"## [First article](https://example.com/a)\n\n来源：Feed\n\n" +
		"## [Second (article)](https://example.com/b?x=1&y=2)\n\n" +
		"## [First duplicate](https://example.com/a)\n\n" +
		"## [Escaped \\[title\\]](https://example.com/c)\n\n" +
		"## [Unsafe scheme](javascript:alert(1))\n\n" +
		"## [Malformed](https://example.com/broken\n\n" +
		"## [Control](https://example.com/line\x00break)\n\n" +
		"See [inline](https://evil.example/inline) in a description.\n"
	start := Start{
		RunID: "run-daily-links",
		Skill: SkillDailyBrief,
		Spec:  Spec{Topic: "AI", SourcePath: "feeds/ai.md"},
	}
	var written string
	tool := func(_ context.Context, name, _ string, args json.RawMessage) (json.RawMessage, error) {
		switch name {
		case ToolSourcesRead:
			raw, err := json.Marshal(map[string]string{"content": source})
			if err != nil {
				t.Fatalf("marshal source: %v", err)
			}
			return raw, nil
		case ToolModelSummarize:
			// The model contributes no sources of its own; anything it emits is
			// not treated as a trusted reference.
			return json.RawMessage(`{"content":"# Brief\n\n## [Model link](https://model.example/x)"}`), nil
		case ToolFilesWrite:
			var write writeArgs
			if err := json.Unmarshal(args, &write); err != nil {
				t.Fatalf("write args: %v", err)
			}
			written = write.Markdown
			return json.RawMessage(`{"path":"briefs/today.md"}`), nil
		default:
			return nil, &Error{Code: CodeToolFailed, Message: "unexpected tool"}
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, err := runTestSession(t, ctx, start, tool, (&checkpointRecorder{}).save); err != nil {
		t.Fatalf("run: %v", err)
	}

	// The appended reference section is the last "## Sources" block; the model
	// body may mention links of its own, but they must not become references.
	at := strings.LastIndex(written, "## Sources")
	if at < 0 {
		t.Fatalf("artifact has no Sources section:\n%s", written)
	}
	sources := written[at:]

	for _, want := range []string{
		"- [First article](https://example.com/a)",
		"- [Second article](https://example.com/b?x=1&y=2)",
		"- [Escaped title](https://example.com/c)",
		"feeds/ai.md",
		"sha256:",
	} {
		if !strings.Contains(sources, want) {
			t.Errorf("artifact is missing trusted source reference %q:\n%s", want, sources)
		}
	}
	for _, unwanted := range []string{
		"javascript:",
		"https://example.com/broken",
		"https://example.com/line",
		"evil.example",
		"model.example",
	} {
		if strings.Contains(sources, unwanted) {
			t.Errorf("artifact contains untrusted reference %q:\n%s", unwanted, sources)
		}
	}
	if strings.Count(sources, "https://example.com/a)") != 1 {
		t.Errorf("duplicate article link was not deduplicated:\n%s", sources)
	}
	if first, second := strings.Index(sources, "https://example.com/a)"), strings.Index(sources, "https://example.com/b?"); first < 0 || second < 0 || first > second {
		t.Errorf("article links are not in digest order:\n%s", sources)
	}
	if len(written) > maxDailyBriefMarkdownBytes {
		t.Fatalf("artifact is %d bytes, want at most %d", len(written), maxDailyBriefMarkdownBytes)
	}
}

func TestAttachSourceReferencesIsBounded(t *testing.T) {
	markdown := strings.Repeat("正文", maxDailyBriefMarkdownBytes)
	got := attachSourceReferences(markdown, Spec{SourcePath: "feeds/每日.md"}, "source")
	if len(got) > maxDailyBriefMarkdownBytes {
		t.Fatalf("markdown is %d bytes, want at most %d", len(got), maxDailyBriefMarkdownBytes)
	}
	if !strings.Contains(got, "## Sources") || !strings.Contains(got, "feeds/每日.md") {
		t.Fatalf("references were lost:\n%s", got[len(got)-200:])
	}
}

func TestSummarizeCSVDeterministic(t *testing.T) {
	summary, err := summarizeCSV("name,age\nalice,30\nbob,\n")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"Rows: 2", "Columns: 2", "| name | 2 |", "| age | 1 |"} {
		if !strings.Contains(summary, want) {
			t.Errorf("summary missing %q:\n%s", want, summary)
		}
	}
	empty, err := summarizeCSV("")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(empty, "Rows: 0") || !strings.Contains(empty, "Columns: 0") {
		t.Errorf("empty summary = %q", empty)
	}
	if _, err := summarizeCSV("a,b\n1\n"); err == nil {
		t.Error("inconsistent CSV columns were accepted")
	}
	if _, err := summarizeCSV("a\n" + strings.Repeat("1\n", maxCSVRows+1)); err == nil {
		t.Error("oversized CSV rows were accepted")
	}
	summary, err = summarizeCSV("a|b\n1\n")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(summary, `a\|b`) {
		t.Error("markdown pipe in a header was not escaped")
	}
	if _, err := summarizeCSV(strings.Repeat("a", maxSourceBytes+1)); err == nil {
		t.Error("oversized CSV input was accepted")
	}
}

func stringPointer(value string) *string {
	return &value
}
