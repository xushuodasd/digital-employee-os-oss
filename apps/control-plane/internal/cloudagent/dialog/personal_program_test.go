package dialog

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"os/exec"
	"strings"
	"testing"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/programapp"
	"github.com/deos/control-plane/internal/workspace"
)

type programRuntimeFixture struct {
	project      programapp.Project
	files        map[string]string
	checks       int
	expectedMain string
}

func (runtime *programRuntimeFixture) SeedDraft(context.Context, programapp.Project, string, string) ([]string, error) {
	return nil, errors.New("unexpected seed for a new program")
}

func (runtime *programRuntimeFixture) Read(_ context.Context, project programapp.Project, name string) ([]byte, error) {
	if project != runtime.project {
		return nil, errors.New("unexpected project binding")
	}
	file, ok := runtime.files[name]
	if !ok {
		return nil, nodeagent.ErrNotFound
	}
	return []byte(file), nil
}

func (runtime *programRuntimeFixture) Write(_ context.Context, project programapp.Project, name string, content []byte) error {
	if project != runtime.project {
		return errors.New("unexpected project binding")
	}
	runtime.files[name] = string(content)
	return nil
}

func (runtime *programRuntimeFixture) ImportImage(_ context.Context, project programapp.Project, content []byte) (programapp.ImageInfo, error) {
	if project != runtime.project {
		return programapp.ImageInfo{}, errors.New("unexpected project binding")
	}
	info, err := programapp.InspectImage(content)
	if err == nil {
		runtime.files[info.Name] = string(content)
	}
	return info, err
}

func (runtime *programRuntimeFixture) Check(_ context.Context, project programapp.Project) (string, error) {
	if project != runtime.project {
		return "", errors.New("unexpected project binding")
	}
	runtime.checks++
	if runtime.files["main.py"] != runtime.expectedMain {
		return "", fmt.Errorf("%w: health check failed", programapp.ErrCheckFailed)
	}
	return strings.Repeat("a", 64), nil
}

type programDraftFixture struct {
	fakeDraftWriter
	job         Job
	definitions []domain.PersonalProgramDefinition
}

func (writer *programDraftFixture) RecordProgramAppDraft(_ context.Context, job Job, definition domain.PersonalProgramDefinition) error {
	writer.job = job
	writer.definitions = append(writer.definitions, definition)
	return nil
}

var programMetadata = map[string]string{"title": "个人记账", "summary": "在 Linux 中保存和浏览账目"}

func TestProgramBuildChecksRepairsAndRecordsTestedDigest(t *testing.T) {
	job, worker, writer, runtime, store := programTestWorker(t, 2048, func(_ context.Context, step int, messages, tools json.RawMessage) (dialogofficial.ToolTurn, error) {
		if !strings.Contains(string(tools), "check_program") || strings.Contains(string(tools), "validate_candidate") {
			t.Fatalf("model tools = %s", tools)
		}
		switch step {
		case 1:
			return personalAppEngineToolCall(t, "read_program_file", "read", map[string]string{"name": "main.py"}), nil
		case 2:
			if !strings.Contains(string(messages), "候选中还没有该文件") {
				t.Fatalf("model did not receive the read result: %s", messages)
			}
			return writeProgramFileCall(t, "write-2", "main.py", "failed source"), nil
		case 3:
			return personalAppEngineToolCall(t, "check_program", "check-3", programMetadata), nil
		case 4:
			if !strings.Contains(string(messages), "health check failed") {
				t.Fatalf("model did not receive the program check failure: %s", messages)
			}
			return writeProgramFileCall(t, "write-4", "main.py", "checked source"), nil
		case 5:
			return writeProgramFileCall(t, "write-5", "index.html", "page"), nil
		case 6:
			return writeProgramFileCall(t, "write-6", "styles.css", "styles"), nil
		case 7:
			return personalAppEngineToolCall(t, "check_program", "check-7", programMetadata), nil
		case 8:
			if !strings.Contains(string(messages), "GET /healthz") {
				t.Fatalf("model did not receive the successful entry check: %s", messages)
			}
			return dialogofficial.ToolTurn{Text: "程序可以打开。", Model: "fixture", Finish: "stop"}, nil
		default:
			t.Fatalf("unexpected model step %d", step)
			return dialogofficial.ToolTurn{}, nil
		}
	})

	result, err := worker.executePersonalApp(t.Context(), job)
	if err != nil || result.Content != qiyaoProgramCompletion {
		t.Fatalf("program build result = %+v, %v", result, err)
	}
	_, records, _ := store.snapshot()
	if runtime.checks != 2 || records != 7 || writer.job != job || len(writer.definitions) != 1 || len(writer.snapshot()) != 0 {
		t.Fatalf("runtime checks = %d, receipts = %d, writer = %+v", runtime.checks, records, writer)
	}
	draft := writer.definitions[0]
	if draft.Kind != domain.PersonalAppKindLinuxWebProgram || draft.Digest != strings.Repeat("a", 64) || draft.Title != "个人记账" {
		t.Fatalf("program draft = %+v", draft)
	}
}

func TestRecordAppWebRedesignUsesSelectedImageAsLocalAsset(t *testing.T) {
	var raw bytes.Buffer
	if err := png.Encode(&raw, image.NewRGBA(image.Rect(0, 0, 2, 3))); err != nil {
		t.Fatal(err)
	}
	info, err := programapp.InspectImage(raw.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	job, worker, writer, runtime, store := programTestWorker(t, 2048, func(_ context.Context, step int, messages, tools json.RawMessage) (dialogofficial.ToolTurn, error) {
		calls++
		if !strings.Contains(string(tools), "write_program_file") || strings.Contains(string(tools), "write_candidate") {
			t.Fatalf("webpage asset did not select the Linux program: %s", tools)
		}
		switch step {
		case 1:
			if !strings.Contains(string(messages), info.Name) || !strings.Contains(string(messages), "previous_project_title") ||
				strings.Contains(string(messages), "data:image/") {
				t.Fatalf("expected local asset metadata and record schema: %s", messages)
			}
			return writeProgramFileCall(t, "write", "main.py", "checked source"), nil
		case 2:
			return personalAppEngineToolCall(t, "check_program", "check", programMetadata), nil
		default:
			return dialogofficial.ToolTurn{Text: "已检查。", Model: "fixture", Finish: "stop"}, nil
		}
	})
	setRecordsRedesignBase(t, worker, job, true)
	store.history = redesignHistory(job, "用上传图片作首页内容")
	reference := dialogstore.ProgramImage{
		Path: "xunxing-attachments/01234567-89ab-4def-8123-456789abcdef.png",
		Name: "合成图片.png", Purpose: dialogstore.ProgramImageAsset, SHA256: strings.Repeat("0", 64),
	}
	ctx := t.Context()
	volume, err := workspace.EnsureVolume(ctx, worker.volumes, activeDirectory().ws)
	if err != nil {
		t.Fatal(err)
	}
	if err := worker.volumes.Upload(ctx, volume.ID, job.OrgID, reference.Path, bytes.NewReader(raw.Bytes()), int64(raw.Len())); err != nil {
		t.Fatal(err)
	}
	store.history[len(store.history)-1].Images = []dialogstore.ProgramImage{reference}
	if _, err := worker.executePersonalApp(ctx, job); !errors.Is(err, errProgramImagesInvalid) || calls != 0 {
		t.Fatalf("changed image reached the model or failed without a visible reason: %v, calls=%d", err, calls)
	}
	digest := sha256.Sum256(raw.Bytes())
	reference.SHA256 = hex.EncodeToString(digest[:])
	store.history[len(store.history)-1].Images[0] = reference
	result, err := worker.executePersonalApp(ctx, job)
	if err != nil || !strings.Contains(result.Content, "原版继续可用") || calls != 3 {
		t.Fatalf("result=%+v calls=%d err=%v", result, calls, err)
	}
	if len(writer.definitions) != 1 || writer.job.AppID != job.AppID || runtime.files[info.Name] != raw.String() {
		t.Fatalf("selected asset was not preserved by the same-app candidate")
	}
}

func TestProgramBuildDoesNotPublishAnUncheckedRewrite(t *testing.T) {
	job, worker, writer, _, _ := programTestWorker(t, 2048, func(_ context.Context, step int, _, _ json.RawMessage) (dialogofficial.ToolTurn, error) {
		switch step {
		case 1:
			return writeProgramFileCall(t, "write-1", "main.py", "checked source"), nil
		case 2:
			return personalAppEngineToolCall(t, "check_program", "check-2", programMetadata), nil
		case 3:
			return writeProgramFileCall(t, "write-3", "main.py", "unchecked source"), nil
		default:
			return dialogofficial.ToolTurn{Text: "我已完成。", Model: "fixture", Finish: "stop"}, nil
		}
	})
	if _, err := worker.executePersonalApp(t.Context(), job); !errors.Is(err, errQiyaoUnverifiedProgram) {
		t.Fatalf("unchecked rewrite error = %v", err)
	}
	if len(writer.definitions) != 0 {
		t.Fatal("the worker saved an unchecked program")
	}
	worker.programCalls = 3
	if _, err := worker.executePersonalApp(t.Context(), job); !errors.Is(err, ErrStepLimit) || len(writer.definitions) != 0 {
		t.Fatalf("unchecked rewrite at limit = %v, drafts = %v", err, writer.definitions)
	}
}

func TestProgramBuildRecoversTruncatedTurnAndChecksIncrementalSource(t *testing.T) {
	job, worker, writer, runtime, store := programTestWorker(t, 2048, func(_ context.Context, step int, messages, tools json.RawMessage) (dialogofficial.ToolTurn, error) {
		switch step {
		case 1:
			if !strings.Contains(string(messages), "第一轮") || !strings.Contains(string(tools), "append_program_file") {
				t.Fatalf("missing incremental build instructions: %s, tools: %s", messages, tools)
			}
			turn := writeProgramFileCall(t, "discarded", "main.py", "discarded source")
			turn.Finish = "length"
			turn.Text = "discarded text"
			return turn, nil
		case 2:
			if !strings.Contains(string(messages), "上一轮达到输出上限") || strings.Contains(string(messages), "discarded") {
				t.Fatalf("invalid recovery messages: %s", messages)
			}
			return writeProgramFileCall(t, "write", "main.py", "checked"), nil
		case 3:
			if !strings.Contains(string(messages), "源文件已写入") {
				t.Fatalf("model did not receive the successful write result: %s", messages)
			}
			return personalAppEngineToolCall(t, "append_program_file", "append", map[string]string{"name": "main.py", "content": " source"}), nil
		case 4:
			return personalAppEngineToolCall(t, "check_program", "check", programMetadata), nil
		case 5:
			if !strings.Contains(string(messages), "GET /healthz") {
				t.Fatalf("model did not receive the successful entry check: %s", messages)
			}
			return dialogofficial.ToolTurn{Text: "程序可以打开。", Model: "fixture", Finish: "stop"}, nil
		default:
			t.Fatalf("unexpected model step %d", step)
			return dialogofficial.ToolTurn{}, nil
		}
	})
	result, err := worker.executePersonalApp(t.Context(), job)
	if err != nil || result.Content != qiyaoProgramCompletion {
		t.Fatalf("program build = %+v, %v", result, err)
	}
	_, records, _ := store.snapshot()
	if runtime.files["main.py"] != "checked source" || runtime.checks != 1 || records != 3 || len(writer.definitions) != 1 || writer.definitions[0].Digest != strings.Repeat("a", 64) {
		t.Fatalf("files = %v, checks = %d, receipts = %d, drafts = %v", runtime.files, runtime.checks, records, writer.definitions)
	}
}

func TestProgramBuildWritesFullFileAndKeepsCheckAtCallLimit(t *testing.T) {
	source := "from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer\n" +
		"PAGE = b\"\"\"<main><h1>Ledger</h1>" + strings.Repeat("<p>Keep your accounts in one place.</p>", 310) + "</main>\"\"\"\n" +
		"class App(BaseHTTPRequestHandler):\n    def do_GET(self):\n        self.send_response(200)\n        self.send_header('Content-Type', 'text/html')\n        self.end_headers()\n        self.wfile.write(b'OK' if self.path == '/healthz' else PAGE)\n" +
		"ThreadingHTTPServer(('0.0.0.0', 8000), App).serve_forever()\n"
	calls := 0
	job, worker, writer, runtime, store := programTestWorker(t, 65_536, func(_ context.Context, step int, messages, _ json.RawMessage) (dialogofficial.ToolTurn, error) {
		calls++
		switch step {
		case 1:
			if !strings.Contains(string(messages), "优先每轮写完一个文件") || !strings.Contains(string(messages), "第 8 轮启动首查") {
				t.Fatalf("missing full file or check guidance: %s", messages)
			}
			return writeProgramFileCall(t, "full-file", "main.py", source), nil
		case 2:
			return personalAppEngineToolCall(t, "check_program", "check", programMetadata), nil
		default:
			t.Fatalf("unexpected model step %d", step)
			return dialogofficial.ToolTurn{}, nil
		}
	})
	runtime.expectedMain = source
	worker.programCalls = 2
	result, err := worker.executePersonalApp(t.Context(), job)
	if err != nil || result.Content != qiyaoProgramCompletion {
		t.Fatalf("program build on last check = %+v, %v", result, err)
	}
	_, records, _ := store.snapshot()
	if calls != 2 || runtime.files["main.py"] != source || runtime.checks != 1 || records != 2 || len(writer.definitions) != 1 || writer.definitions[0].Digest != strings.Repeat("a", 64) {
		t.Fatalf("calls = %d, written = %d bytes, checks = %d, receipts = %d, drafts = %v", calls, len(runtime.files["main.py"]), runtime.checks, records, writer.definitions)
	}
}

func TestProgramBuildTruncationRespectsCallLimit(t *testing.T) {
	calls := 0
	job, worker, writer, runtime, store := programTestWorker(t, 2048, func(_ context.Context, step int, messages, _ json.RawMessage) (dialogofficial.ToolTurn, error) {
		calls++
		if step != calls || (step > 1 && !strings.Contains(string(messages), "上一轮达到输出上限")) {
			t.Fatalf("invalid recovery step %d on call %d: %s", step, calls, messages)
		}
		return dialogofficial.ToolTurn{Model: "fixture", Finish: "length"}, nil
	})
	if _, err := worker.executePersonalApp(t.Context(), job); !errors.Is(err, errQiyaoProgramTruncated) || !strings.Contains(personalAppFailureContent(err), "单轮上限") {
		t.Fatalf("repeated truncation error = %v", err)
	}
	_, records, _ := store.snapshot()
	if calls != 12 || len(runtime.files) != 0 || records != 0 || len(writer.definitions) != 0 {
		t.Fatalf("calls = %d, files = %v, receipts = %d, drafts = %v", calls, runtime.files, records, writer.definitions)
	}
}

func writeProgramFileCall(t *testing.T, id, name, content string) dialogofficial.ToolTurn {
	t.Helper()
	return personalAppEngineToolCall(t, "write_program_file", id, map[string]string{"name": name, "content": content})
}

func programTestWorker(t *testing.T, maxOutputTokens int, complete dialogofficial.ToolRunCompletion) (Job, *Worker, *programDraftFixture, *programRuntimeFixture, *fakeStore) {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("七曜AI引擎 regression requires the Node runtime")
	}
	job := testPersonalAppJob()
	runtime := &programRuntimeFixture{
		project: programapp.Project{
			OrgID: job.OrgID, WorkspaceID: job.WorkspaceID, AppID: job.AppID,
			VersionID: job.RunID, ProgramID: job.AppID,
		},
		files:        make(map[string]string),
		expectedMain: "checked source",
	}
	writer := &programDraftFixture{}
	store := &fakeStore{history: []Message{{Role: "user", Content: "做一个个人记账应用"}}}
	model := personalAppEngineTestModel{fakeModel: &fakeModel{}, run: dialogofficial.ToolRun{
		ModelID: "fixture", ContextTokens: 1_000_000, MaxOutputTokens: maxOutputTokens, Complete: complete,
	}}
	worker, err := NewWorker(WorkerConfig{
		Store: &personalAppQueue{fakeStore: store}, Directory: activeDirectory(), Volumes: nodeagent.NewFakeVolumes(),
		Model: model, NodeID: "node-1",
		PersonalAppDrafts: writer, QiyaoAIEngineEnabled: true, ProgramRuntime: runtime,
	})
	if err != nil {
		t.Fatal(err)
	}
	return job, worker, writer, runtime, store
}

func TestPersonalProgramPromptAllowsOnlyPlatformAI(t *testing.T) {
	prompt := personalProgramPrompt(nil, false)
	for _, want := range []string{
		"DEOS_AI_BASE_URL",
		"DEOS_AI_API_KEY",
		"DEOS_AI_MODEL",
		"DEOS_PROGRAM_ID",
		"/ai/v1/models",
		"X-Deos-App-Id",
		"禁止访问其他外部网络和资源",
		"部署未开启程序 AI 接入",
		"不静默降级",
	} {
		if !strings.Contains(prompt, want) {
			t.Errorf("personalProgramPrompt() missing %q", want)
		}
	}
	if strings.Contains(prompt, "程序联网") {
		t.Error("personalProgramPrompt() still contains the unconditional network ban")
	}
	for _, unwanted := range []string{"以整数分计算", "记账", "金额（元）", "合计"} {
		if strings.Contains(prompt, unwanted) {
			t.Errorf("personalProgramPrompt() still hardcodes ledger rules: %q", unwanted)
		}
	}
}

func TestProgramCheckProjectCarriesNoAppIdentity(t *testing.T) {
	job := Job{
		OrgID:       "00000000-0000-0000-0000-000000000001",
		WorkspaceID: "00000000-0000-0000-0000-000000000002",
		OwnerID:     "00000000-0000-0000-0000-000000000005",
		AppID:       "00000000-0000-0000-0000-000000000003",
		RunID:       "00000000-0000-0000-0000-000000000004",
	}
	project := programCheckProject(job)
	if project.ProgramID != "" {
		t.Fatalf("workspace source check ProgramID = %q, want empty", project.ProgramID)
	}
	if project.AppID != job.OwnerID {
		t.Fatalf("volume key AppID = %q, want owner %q", project.AppID, job.OwnerID)
	}
	if project.AppID == job.AppID {
		t.Fatal("workspace source check used the personal app ID as the volume key")
	}
}
