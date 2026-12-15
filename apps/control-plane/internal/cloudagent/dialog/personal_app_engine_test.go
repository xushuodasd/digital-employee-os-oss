package dialog

import (
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"strings"
	"testing"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/cloudagent/qiyaoengine"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
)

type personalAppEngineTestModel struct {
	*fakeModel
	run dialogofficial.ToolRun
}

func (m personalAppEngineTestModel) ForToolRun(_ context.Context, _, _, _ string) (dialogofficial.ToolRun, error) {
	return m.run, nil
}

const validLedgerCandidate = `{"version":1,"kind":"personal-records","title":"个人记账","summary":"记录支出","fields":[{"key":"amount_cents","label":"金额（分）","type":"integer","required":true}]}`

func TestQiyaoAppToolEngineUsesPinnedContext(t *testing.T) {
	const marker = "prior uncompressed turn"
	const summary = "prior progress summary"
	messages, err := json.Marshal([]ChatMessage{
		{Role: "user", Content: "Prior conversation"},
		{Role: "assistant", Content: marker + strings.Repeat("中", 28_000)},
		{Role: "user", Content: "Continue the project"},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		name          string
		contextTokens int
		wantSummary   bool
	}{
		{name: "legacy unknown context", wantSummary: true},
		{name: "published one million token context", contextTokens: 1_048_576},
	} {
		t.Run(test.name, func(t *testing.T) {
			summaries := 0
			job, worker, _, _ := personalAppEngineTestWorker(t, func(_ context.Context, _ int, batch, tools json.RawMessage) (dialogofficial.ToolTurn, error) {
				if string(tools) == "[]" {
					summaries++
					return dialogofficial.ToolTurn{Text: summary, Finish: "stop"}, nil
				}
				if strings.Contains(string(batch), marker) == test.wantSummary {
					t.Error("model received the wrong conversation history")
				}
				return dialogofficial.ToolTurn{Text: "Done", Finish: "stop"}, nil
			})
			model := worker.personalAppTools.(personalAppEngineTestModel)
			model.run.ContextTokens = test.contextTokens
			model.run.MaxOutputTokens = 65_536
			worker.personalAppTools = model

			result, err := worker.runPersonalAppToolEngine(t.Context(), job, qiyaoengine.Config{
				Messages: messages, MaxModelCalls: 3,
				Tools: []qiyaoengine.Tool{{Name: "read_candidate"}},
				CallTool: func(context.Context, string, map[string]string) (any, error) {
					return nil, errors.New("no tool call expected")
				},
			})
			if err != nil || result.Model != "fixture" || result.Text != "Done" {
				t.Fatalf("tool run = %+v, %v", result, err)
			}
			if (summaries > 0) != test.wantSummary {
				t.Fatalf("got %d summary calls, want summary = %t", summaries, test.wantSummary)
			}
		})
	}
}

func TestQiyaoAIEngineRepairsAndPublishesPersonalAppDraft(t *testing.T) {
	job, worker, writer, store := personalAppEngineTestWorker(t, func(_ context.Context, step int, messages, tools json.RawMessage) (dialogofficial.ToolTurn, error) {
		if !strings.Contains(string(tools), "validate_candidate") {
			t.Fatalf("model tools = %s", tools)
		}
		switch step {
		case 1:
			if !strings.Contains(string(messages), "做一个个人记账应用") {
				t.Fatalf("model did not receive the requested app: %s", messages)
			}
			return personalAppEngineToolCall(t, "read_candidate", "read-1", nil), nil
		case 2:
			return personalAppEngineToolCall(t, "write_candidate", "write-2", map[string]string{
				"definition": strings.Replace(validLedgerCandidate, `"version":1`, `"version":2`, 1),
			}), nil
		case 3:
			return personalAppEngineToolCall(t, "validate_candidate", "validate-3", nil), nil
		case 4:
			if !strings.Contains(string(messages), "version must be 1") {
				t.Fatalf("validation failure did not reach the model: %s", messages)
			}
			return personalAppEngineToolCall(t, "write_candidate", "write-4", map[string]string{"definition": validLedgerCandidate}), nil
		case 5:
			return personalAppEngineToolCall(t, "validate_candidate", "validate-5", nil), nil
		case 6:
			if !strings.Contains(string(messages), "工作区草稿通过 WebOS v1 定义校验") {
				t.Fatalf("validation success did not reach the model: %s", messages)
			}
			return dialogofficial.ToolTurn{Text: "记账草稿校验通过。", Model: "fixture", Finish: "stop"}, nil
		default:
			t.Fatalf("unexpected model step %d", step)
			return dialogofficial.ToolTurn{}, nil
		}
	})

	result, err := worker.executePersonalApp(t.Context(), job)
	if err != nil || result.Content != qiyaoPersonalAppCompletionContent {
		t.Fatalf("build result = %+v, %v", result, err)
	}
	drafts := writer.snapshot()
	if len(drafts) != 1 || drafts[0].Definition.Title != "个人记账" || drafts[0].Definition.Version != 1 {
		t.Fatalf("published drafts = %+v", drafts)
	}
	_, records, _ := store.snapshot()
	if records != 5 {
		t.Fatalf("tool receipts = %d, want 5", records)
	}
}

func TestQiyaoAIEngineRejectsPersonalAppDraftWithoutValidation(t *testing.T) {
	job, worker, writer, _ := personalAppEngineTestWorker(t, func(_ context.Context, step int, _, _ json.RawMessage) (dialogofficial.ToolTurn, error) {
		if step == 1 {
			return personalAppEngineToolCall(t, "write_candidate", "write-1", map[string]string{"definition": validLedgerCandidate}), nil
		}
		return dialogofficial.ToolTurn{Text: "我已完成。", Model: "fixture", Finish: "stop"}, nil
	})

	if _, err := worker.executePersonalApp(t.Context(), job); !errors.Is(err, errQiyaoUnverifiedDraft) {
		t.Fatalf("build error = %v, want %v", err, errQiyaoUnverifiedDraft)
	}
	if len(writer.snapshot()) != 0 {
		t.Fatal("the model published an unverified draft")
	}
}

func TestQiyaoAIEngineRestoresEarlierWorkingDraft(t *testing.T) {
	job, worker, writer, store := personalAppEngineTestWorker(t, func(_ context.Context, step int, _, _ json.RawMessage) (dialogofficial.ToolTurn, error) {
		write := func(id, definition string) dialogofficial.ToolTurn {
			return personalAppEngineToolCall(t, "write_candidate", id, map[string]string{"definition": definition})
		}
		switch step {
		case 1:
			return write("write-1", validLedgerCandidate), nil
		case 2:
			return write("write-2", strings.Replace(validLedgerCandidate, "个人记账", "新草稿", 1)), nil
		case 3:
			return write("write-3", validLedgerCandidate), nil
		case 4:
			return personalAppEngineToolCall(t, "validate_candidate", "validate-4", nil), nil
		default:
			return dialogofficial.ToolTurn{Text: "已恢复原草稿。", Model: "fixture", Finish: "stop"}, nil
		}
	})

	if _, err := worker.executePersonalApp(t.Context(), job); err != nil {
		t.Fatal(err)
	}
	drafts := writer.snapshot()
	_, records, _ := store.snapshot()
	if records != 4 || len(drafts) != 1 || drafts[0].Definition.Title != "个人记账" {
		t.Fatalf("tool receipts = %d, published drafts = %+v", records, drafts)
	}
}

func TestQiyaoAIEngineReadsUnpublishedBaseAndWritesOnlyNewDraft(t *testing.T) {
	const oldRun = "1254be66-7154-404c-8848-0625cf7e2ca6"
	oldDefinition := strings.Replace(validLedgerCandidate, "个人记账", "原有应用", 1)
	job, worker, writer, store := personalAppEngineTestWorker(t, func(_ context.Context, step int, messages, _ json.RawMessage) (dialogofficial.ToolTurn, error) {
		switch step {
		case 1:
			return personalAppEngineToolCall(t, "read_candidate", "read-base", nil), nil
		case 2:
			if !strings.Contains(string(messages), "原有应用") {
				t.Fatalf("prior immutable definition was not read: %s", messages)
			}
			return personalAppEngineToolCall(t, "write_candidate", "write-new", map[string]string{"definition": validLedgerCandidate}), nil
		case 3:
			return personalAppEngineToolCall(t, "validate_candidate", "validate-new", nil), nil
		default:
			return dialogofficial.ToolTurn{Text: "已校验新草稿。", Model: "fixture", Finish: "stop"}, nil
		}
	})
	job.ExpectedVersion = 0
	store.history = []Message{
		{Role: "user", RunID: oldRun, Content: "做一个个人记账应用"},
		{Role: "user", RunID: job.RunID, Content: "重命名应用"},
	}
	worker.directory = personalAppVersionFixture{
		Directory: worker.directory, t: t, job: job,
		versions: map[string]domain.PersonalAppVersion{
			oldRun: {ID: oldRun, AppID: job.AppID, VersionNumber: 1, Definition: []byte(oldDefinition)},
		},
	}
	if _, err := worker.executePersonalApp(t.Context(), job); err != nil {
		t.Fatal(err)
	}
	drafts := writer.snapshot()
	if len(drafts) != 1 || drafts[0].RunID != job.RunID || drafts[0].Definition.Title != "个人记账" {
		t.Fatalf("wrong new draft: %+v", drafts)
	}
}

func personalAppEngineTestWorker(t *testing.T, complete dialogofficial.ToolRunCompletion) (Job, *Worker, *fakeDraftWriter, *fakeStore) {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("七曜AI引擎 regression requires the Node runtime")
	}
	model := personalAppEngineTestModel{fakeModel: &fakeModel{}, run: dialogofficial.ToolRun{ModelID: "fixture", Complete: complete}}
	store := &fakeStore{history: []Message{{Role: "user", Content: "做一个个人记账应用"}}}
	queue := &personalAppQueue{fakeStore: store}
	writer := &fakeDraftWriter{}
	worker, err := NewWorker(WorkerConfig{
		Store: queue, Directory: activeDirectory(), Volumes: nodeagent.NewFakeVolumes(),
		Model: model, NodeID: "node-1", PersonalAppDrafts: writer, QiyaoAIEngineEnabled: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	return testPersonalAppJob(), worker, writer, store
}

func personalAppEngineToolCall(t *testing.T, name, id string, args map[string]string) dialogofficial.ToolTurn {
	t.Helper()
	if args == nil {
		args = map[string]string{}
	}
	arguments, err := json.Marshal(args)
	if err != nil {
		t.Fatal(err)
	}
	calls, err := json.Marshal([]any{map[string]any{
		"id": id, "type": "function",
		"function": map[string]string{"name": name, "arguments": string(arguments)},
	}})
	if err != nil {
		t.Fatal(err)
	}
	return dialogofficial.ToolTurn{Model: "fixture", Finish: "tool_calls", ToolCalls: calls}
}
