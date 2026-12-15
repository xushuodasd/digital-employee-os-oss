package dialog

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/domain"
)

const redesignOldRun = "1254be66-7154-404c-8848-0625cf7e2ca6"
const redesignBase = "{\"version\":1,\"kind\":\"personal-records\",\"title\":\"个人作品集\",\"summary\":\"展示本人作品\",\"fields\":[{\"key\":\"previous_project_title\",\"label\":\"作品标题\",\"type\":\"text\"}]}"

func setRecordsRedesignBase(t *testing.T, worker *Worker, job Job, hasRecords bool) {
	t.Helper()
	worker.directory = redesignDirectory{
		personalAppVersionFixture: personalAppVersionFixture{
			Directory: worker.directory, t: t, job: job, released: redesignOldRun,
			versions: map[string]domain.PersonalAppVersion{
				redesignOldRun: {ID: redesignOldRun, AppID: job.AppID, VersionNumber: job.ExpectedVersion, Definition: []byte(redesignBase)},
			},
		},
		hasRecords: hasRecords,
	}
}

type redesignDirectory struct {
	personalAppVersionFixture
	hasRecords bool
}

func (d redesignDirectory) HasPersonalAppRecords(_ context.Context, orgID, ownerID, appID string) (bool, error) {
	d.t.Helper()
	if orgID != d.job.OrgID || ownerID != d.job.OwnerID || appID != d.job.AppID {
		d.t.Fatalf("invalid records scope: %s/%s/%s", orgID, ownerID, appID)
	}
	return d.hasRecords, nil
}

func redesignHistory(job Job, message string) []Message {
	return []Message{
		{Role: "user", RunID: redesignOldRun, Content: "制作一个个人作品集，展示我的设计项目"},
		{Role: "user", RunID: job.RunID, Content: message},
	}
}

func TestRecordsRedesignBuildsCheckedLinuxCandidateOnSameApp(t *testing.T) {
	job, worker, writer, runtime, store := programTestWorker(t, 2048, func(_ context.Context, step int, messages, tools json.RawMessage) (dialogofficial.ToolTurn, error) {
		if step == 1 {
			if !strings.Contains(string(tools), "select_web_candidate") || strings.Contains(string(tools), "write_program_file") {
				t.Fatalf("record revision did not provide the format choice: %s", tools)
			}
			return personalAppEngineToolCall(t, "select_web_candidate", "switch-web", nil), nil
		}
		if !strings.Contains(string(tools), "write_program_file") || strings.Contains(string(tools), "write_candidate") {
			t.Fatalf("explicit web redesign did not reach the Linux tools: %s", tools)
		}
		switch step {
		case 2:
			for _, want := range []string{"previous_project_title", "展示我的设计项目", "更简洁的首页"} {
				if !strings.Contains(string(messages), want) {
					t.Fatalf("program prompt did not preserve %q: %s", want, messages)
				}
			}
			return writeProgramFileCall(t, "write-web", "main.py", "checked source"), nil
		case 3:
			return personalAppEngineToolCall(t, "check_program", "check-web", map[string]string{
				"title": "个人作品集", "summary": "展示本人作品",
			}), nil
		default:
			return dialogofficial.ToolTurn{Text: "页面已经通过检查。", Model: "fixture", Finish: "stop"}, nil
		}
	})
	store.history = redesignHistory(job, "换个更简洁的首页")
	setRecordsRedesignBase(t, worker, job, true)

	result, err := worker.executePersonalApp(t.Context(), job)
	if err != nil || !strings.HasPrefix(result.Content, qiyaoProgramCompletion) || !strings.Contains(result.Content, "旧记录") {
		t.Fatalf("expected successful candidate plus records warning: %+v, %v", result, err)
	}
	if len(writer.definitions) != 1 || len(writer.snapshot()) != 0 || writer.job != job ||
		runtime.project.AppID != job.AppID || runtime.project.VersionID != job.RunID || runtime.checks != 1 {
		t.Fatalf("checked revision escaped its existing app/new run: project=%+v job=%+v", runtime.project, writer.job)
	}
}

func TestRecordsRedesignRequiresWebRuntimeWithoutCallingModel(t *testing.T) {
	job := testPersonalAppJob()
	model := &fakeModel{content: redesignBase}
	writer := &fakeDraftWriter{}
	store := &fakeStore{history: redesignHistory(job, "不好看太丑了，我要炫酷的网页")}
	worker := personalAppTestWorker(t, &personalAppQueue{fakeStore: store}, model, writer, nil)
	setRecordsRedesignBase(t, worker, job, false)

	if _, err := worker.executePersonalApp(t.Context(), job); err == nil ||
		!strings.Contains(personalAppFailureContent(err), "Linux 网页") {
		t.Fatalf("missing web runtime must report the required capability: %v", err)
	}
	if len(model.snapshot()) != 0 || len(writer.snapshot()) != 0 {
		t.Fatal("unavailable web runtime consumed a model call or wrote a record-only replacement")
	}
}

func TestRecordFieldsStayDeclarativeWithProgramRuntimeEnabled(t *testing.T) {
	job, worker, writer, runtime, store := programTestWorker(t, 2048, func(_ context.Context, step int, _, tools json.RawMessage) (dialogofficial.ToolTurn, error) {
		if !strings.Contains(string(tools), "write_candidate") || strings.Contains(string(tools), "write_program_file") {
			t.Fatalf("ordinary field change unexpectedly selected a program: %s", tools)
		}
		switch step {
		case 1:
			return personalAppEngineToolCall(t, "write_candidate", "write-records", map[string]string{"definition": redesignBase}), nil
		case 2:
			return personalAppEngineToolCall(t, "validate_candidate", "check-records", nil), nil
		default:
			return dialogofficial.ToolTurn{Text: "已校验。", Model: "fixture", Finish: "stop"}, nil
		}
	})
	store.history = redesignHistory(job, "把网页地址这个字段的名称换成项目链接，不要改成网页")
	store.history[0].Content = "我想要炫酷的网页"
	setRecordsRedesignBase(t, worker, job, false)
	if _, err := worker.executePersonalApp(t.Context(), job); err != nil {
		t.Fatal(err)
	}
	if len(writer.definitions) != 0 || len(writer.snapshot()) != 1 || runtime.checks != 0 {
		t.Fatalf("ordinary edit saved the wrong candidate type: programs=%d record drafts=%d", len(writer.definitions), len(writer.snapshot()))
	}
}
