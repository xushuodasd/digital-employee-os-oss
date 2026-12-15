package dialog

import (
	"context"
	"errors"
	"strings"
	"testing"
)

type recordedTool struct {
	tool     string
	content  string
	artifact string
}

func TestRunnerObservesRealToolsAndWritesArtifact(t *testing.T) {
	ctx := context.Background()
	files, volumes := newTestFiles(t)
	volumes.Files["vol"]["notes.txt"] = []byte("the needle is 42")

	history := []Message{
		{Role: "assistant", Content: "Earlier we agreed on plan alpha."},
		{Role: "user", Content: "Read notes.txt and write the report."},
	}

	var (
		chats   int
		checks  int
		records []recordedTool
	)
	chat := func(_ context.Context, messages []ChatMessage) (string, error) {
		chats++
		last := messages[len(messages)-1].Content
		switch chats {
		case 1:
			if !strings.Contains(last, "plan alpha") || !strings.Contains(last, "notes.txt") {
				t.Fatalf("first context lost the thread:\n%s", last)
			}
			return `{"action":"list_files","path":"."}`, nil
		case 2:
			if !strings.Contains(last, `"notes.txt"`) || !strings.Contains(last, "status: ok") {
				t.Fatalf("list observation missing the real file:\n%s", last)
			}
			return `{"action":"read_file","path":"notes.txt"}`, nil
		case 3:
			if !strings.Contains(last, "the needle is 42") {
				t.Fatalf("read observation missing file content:\n%s", last)
			}
			return "```json\n{\"action\":\"write_report\",\"content\":\"# Report\\nAnswer: 42\"}\n```", nil
		case 4:
			if !strings.Contains(last, "agent-runs/run-1.md") || !strings.Contains(last, "status: ok") {
				t.Fatalf("write observation missing the real artifact path:\n%s", last)
			}
			return `{"action":"final","content":"Report written to agent-runs/run-1.md"}`, nil
		default:
			t.Fatalf("unexpected model call %d", chats)
			return "", nil
		}
	}
	check := func(context.Context) error {
		checks++
		return nil
	}
	record := func(_ context.Context, tool, content, artifact string) error {
		records = append(records, recordedTool{tool: tool, content: content, artifact: artifact})
		return nil
	}

	result, err := Run(ctx, RunnerConfig{
		Files: files, Chat: chat, Check: check, Record: record, MaxCalls: 8,
	}, history)
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if chats != 4 {
		t.Fatalf("model calls = %d, want 4", chats)
	}
	if checks != 7 {
		t.Fatalf("authorization checks = %d, want 7", checks)
	}
	if result.Content != "Report written to agent-runs/run-1.md" ||
		result.ArtifactPath != "agent-runs/run-1.md" {
		t.Fatalf("result = %#v", result)
	}
	if got := string(volumes.Files["vol"]["agent-runs/run-1.md"]); got != "# Report\nAnswer: 42" {
		t.Fatalf("artifact = %q", got)
	}
	if len(records) != 3 {
		t.Fatalf("recorded tools = %d, want 3", len(records))
	}
	if records[0].tool != ActionListFiles || records[1].tool != ActionReadFile ||
		records[2].tool != ActionWrite || records[2].artifact != "agent-runs/run-1.md" {
		t.Fatalf("records = %#v", records)
	}
	for _, record := range records {
		if len(record.content) > maxObservationBytes {
			t.Fatalf("recorded tool content exceeds bound: %d", len(record.content))
		}
	}
}

func TestRunnerFinalWithoutWriteHasNoArtifact(t *testing.T) {
	files, _ := newTestFiles(t)
	result, err := Run(context.Background(), RunnerConfig{
		Files: files,
		Chat: func(context.Context, []ChatMessage) (string, error) {
			return `{"action":"final","content":"plain answer"}`, nil
		},
		Check: func(context.Context) error { return nil },
	}, []Message{{Role: "user", Content: "hello"}})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if result.Content != "plain answer" || result.ArtifactPath != "" {
		t.Fatalf("result = %#v, want a reply without an artifact", result)
	}
}

func TestRunnerFailsOnStaticPlainText(t *testing.T) {
	files, _ := newTestFiles(t)
	chat := func(context.Context, []ChatMessage) (string, error) {
		return "I will read the file now.", nil
	}
	_, err := Run(context.Background(), RunnerConfig{
		Files: files,
		Chat:  chat,
		Check: func(context.Context) error { return nil },
	}, []Message{{Role: "user", Content: "hello"}})
	if !errors.Is(err, ErrInvalidAction) {
		t.Fatalf("error = %v, want ErrInvalidAction", err)
	}
}

const greetingReplayText = "哈喽！我是七曜巡星 👋\n\n我可以帮你查看当前工作区的文件：列目录、读文本内容，也可以把结果整理成一份报告。\n\n你可以直接说想做什么，比如：\n- 「看看根目录有哪些文件」\n- 「读一下 xxx.md 的内容」\n- 「把刚才的了解整理成报告」\n\n想从哪儿开始？"
const greetingReplayRaw = "```json\n" + `{"action":"final","content":"哈喽！我是七曜巡星 👋\n\n我可以帮你查看当前工作区的文件：列目录、读文本内容，也可以把结果整理成一份报告。\n\n你可以直接说想做什么，比如：\n- 「看看根目录有哪些文件」\n- 「读一下 xxx.md 的内容」\n- 「把刚才的了解整理成报告」\n\n想从哪儿开始？"}`

func TestRunnerFollowUpWithUnclosedJSONFence(t *testing.T) {
	files, _ := newTestFiles(t)
	calls := 0
	result, err := Run(context.Background(), RunnerConfig{
		Files: files,
		Chat: func(_ context.Context, messages []ChatMessage) (string, error) {
			calls++
			if !strings.Contains(messages[1].Content, "哈喽") {
				t.Fatal("missing question")
			}
			return greetingReplayRaw, nil
		},
		Check:  func(context.Context) error { return nil },
		Record: func(context.Context, string, string, string) error { t.Fatal("unexpected tool"); return nil },
	}, []Message{{Role: "user", Content: "哈喽"}, {Role: "assistant", Content: "你好。"}, {Role: "user", Content: "哈喽"}})
	if err != nil || calls != 1 || result.Content != greetingReplayText {
		t.Fatalf("calls=%d result=%#v err=%v", calls, result, err)
	}
}

func TestRunnerRecoversFromToolFailureAndDecidesAgain(t *testing.T) {
	files, volumes := newTestFiles(t)
	volumes.Files["vol"]["present.txt"] = []byte("found")

	chats := 0
	chat := func(_ context.Context, messages []ChatMessage) (string, error) {
		chats++
		if chats == 1 {
			return `{"action":"read_file","path":"missing.txt"}`, nil
		}
		last := messages[len(messages)-1].Content
		if !strings.Contains(last, "status: error") || !strings.Contains(last, "not found") {
			t.Fatalf("bad tool result was not observable:\n%s", last)
		}
		return `{"action":"final","content":"That file does not exist."}`, nil
	}
	result, err := Run(context.Background(), RunnerConfig{
		Files: files, Chat: chat, Check: func(context.Context) error { return nil },
	}, []Message{{Role: "user", Content: "read missing.txt"}})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if chats != 2 || !strings.Contains(result.Content, "does not exist") {
		t.Fatalf("chats=%d result=%#v", chats, result)
	}
}

func TestRunnerRecoversFromInvalidPath(t *testing.T) {
	files, _ := newTestFiles(t)
	chats := 0
	chat := func(_ context.Context, messages []ChatMessage) (string, error) {
		chats++
		if chats == 1 {
			return `{"action":"read_file","path":"../secret"}`, nil
		}
		last := messages[len(messages)-1].Content
		if !strings.Contains(last, "status: error") || !strings.Contains(last, "path is invalid") {
			t.Fatalf("invalid path was not observable:\n%s", last)
		}
		return `{"action":"ask","content":"Which workspace-relative file should I read?"}`, nil
	}
	result, err := Run(context.Background(), RunnerConfig{
		Files: files, Chat: chat, Check: func(context.Context) error { return nil },
	}, []Message{{Role: "user", Content: "read ../secret"}})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if chats != 2 || !strings.Contains(result.Content, "workspace-relative") {
		t.Fatalf("chats=%d result=%#v", chats, result)
	}
}

func TestRunnerStepBound(t *testing.T) {
	files, _ := newTestFiles(t)
	chats := 0
	chat := func(context.Context, []ChatMessage) (string, error) {
		chats++
		return `{"action":"list_files","path":"."}`, nil
	}
	_, err := Run(context.Background(), RunnerConfig{
		Files: files, Chat: chat, Check: func(context.Context) error { return nil },
		MaxCalls: 3,
	}, []Message{{Role: "user", Content: "loop"}})
	if !errors.Is(err, ErrStepLimit) {
		t.Fatalf("error = %v, want ErrStepLimit", err)
	}
	if chats != 3 {
		t.Fatalf("model calls = %d, want 3", chats)
	}
}

func TestRunnerRequiresUserMessage(t *testing.T) {
	files, _ := newTestFiles(t)
	_, err := Run(context.Background(), RunnerConfig{
		Files: files,
		Chat:  func(context.Context, []ChatMessage) (string, error) { return "", nil },
		Check: func(context.Context) error { return nil },
	}, []Message{{Role: "assistant", Content: "hello"}})
	if !errors.Is(err, ErrNoUserMessage) {
		t.Fatalf("error = %v, want ErrNoUserMessage", err)
	}
}

func TestRunnerStopsOnLeaseCheckFailure(t *testing.T) {
	files, _ := newTestFiles(t)
	chats := 0
	_, err := Run(context.Background(), RunnerConfig{
		Files: files,
		Chat: func(context.Context, []ChatMessage) (string, error) {
			chats++
			return `{"action":"final","content":"should not run"}`, nil
		},
		Check: func(context.Context) error { return ErrLeaseLost },
	}, []Message{{Role: "user", Content: "hello"}})
	if !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("error = %v, want ErrLeaseLost", err)
	}
	if chats != 0 {
		t.Fatalf("model was called %d times after authorization failed", chats)
	}
}
