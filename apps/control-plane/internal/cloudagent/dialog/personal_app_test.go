package dialog

import (
	"context"
	"errors"
	"io"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	stores "github.com/deos/control-plane/internal/store"
)

// personalAppQueue adds the opt-in personal app claim capability to the dialog
// store fake.
type personalAppQueue struct {
	*fakeStore

	mu     sync.Mutex
	jobs   []Job
	claims int
	err    error
}

func (q *personalAppQueue) ClaimPersonalApp(context.Context, string, time.Duration) (*Job, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.claims++
	if q.err != nil {
		return nil, q.err
	}
	if len(q.jobs) == 0 {
		return nil, nil
	}
	job := q.jobs[0]
	q.jobs = q.jobs[1:]
	return &job, nil
}

func (q *personalAppQueue) personalClaims() int {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.claims
}

type fakeDraftWriter struct {
	mu     sync.Mutex
	drafts []PersonalAppDraft
	err    error
}

func (w *fakeDraftWriter) RecordPersonalAppDraft(_ context.Context, draft PersonalAppDraft) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.drafts = append(w.drafts, draft)
	return w.err
}

func (w *fakeDraftWriter) snapshot() []PersonalAppDraft {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]PersonalAppDraft(nil), w.drafts...)
}

func personalAppTestWorker(
	t *testing.T, store Store, model *fakeModel, writer PersonalAppDraftWriter,
	decode personalAppDefinitionDecoder,
) *Worker {
	t.Helper()
	worker, err := NewWorker(WorkerConfig{
		Store: store, Directory: activeDirectory(), Volumes: nodeagent.NewFakeVolumes(),
		Model: model, NodeID: "node-1", PersonalAppDrafts: writer,
		decodeDefinition: decode,
		LeaseTTL:         200 * time.Millisecond, Heartbeat: 5 * time.Millisecond,
		PollInterval: 5 * time.Millisecond, MaxRuntime: 2 * time.Second,
	})
	if err != nil {
		t.Fatalf("NewWorker: %v", err)
	}
	return worker
}

func testPersonalAppJob() Job {
	const appID = "dcd3521a-5d63-4726-b4a0-f5ae8b43f099"
	return Job{
		RunID: "87cf4533-fbc4-4d1c-97a2-fd5e0a394ecf", ConversationID: "conv-app-1", WorkspaceID: "ws-1",
		OrgID: "org", OwnerID: "user-1", LeaseID: "lease-1",
		Purpose: dialogstore.PurposePersonalAppBuild,
		AppID:   appID, ProjectID: "personal-apps/" + appID, ExpectedVersion: 3,
	}
}

func runWorkerUntilFinish(t *testing.T, worker *Worker, store *fakeStore) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		worker.Run(ctx)
	}()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if _, _, finishes := store.snapshot(); len(finishes) > 0 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("worker did not join after cancellation")
	}
}

func TestWorkerRecordsPersonalAppDraftFromPersistedJob(t *testing.T) {
	job := testPersonalAppJob()
	store := &personalAppQueue{
		fakeStore: &fakeStore{
			history: []Message{{Role: "user", Content: "做一个记录每天喝水的小应用"}},
		},
		jobs: []Job{job},
	}
	model := &fakeModel{
		content: "```json\n{\"title\":\"饮水记录\"}\n```",
		delay:   30 * time.Millisecond,
	}
	writer := &fakeDraftWriter{}
	var (
		decoderCalled  bool
		decodedPayload []byte
	)
	decode := func(payload []byte) (domain.PersonalAppDefinition, error) {
		decoderCalled = true
		decodedPayload = append([]byte(nil), payload...)
		var definition domain.PersonalAppDefinition
		return definition, nil
	}
	worker := personalAppTestWorker(t, store, model, writer, decode)
	runWorkerUntilFinish(t, worker, store.fakeStore)

	calls := model.snapshot()
	if len(calls) != 1 {
		t.Fatalf("model calls = %d, want 1", len(calls))
	}
	call := calls[0]
	if call.orgID != job.OrgID || call.ownerID != job.OwnerID ||
		call.runID != job.RunID || call.step != 1 {
		t.Fatalf("model identity = %s/%s/%s step %d", call.orgID, call.ownerID, call.runID, call.step)
	}
	if !strings.Contains(call.messages[len(call.messages)-1].Content, "每天喝水") {
		t.Fatalf("model did not receive the persisted user request: %#v", call.messages)
	}
	if !decoderCalled || string(decodedPayload) != `{"title":"饮水记录"}` {
		t.Fatalf("decoder payload = %q, called = %v", decodedPayload, decoderCalled)
	}

	drafts := writer.snapshot()
	if len(drafts) != 1 {
		t.Fatalf("drafts = %#v", drafts)
	}
	draft := drafts[0]
	if draft.OrgID != job.OrgID || draft.OwnerID != job.OwnerID ||
		draft.WorkspaceID != job.WorkspaceID || draft.AppID != job.AppID ||
		draft.ProjectID != job.ProjectID || draft.ExpectedVersion != 3 ||
		draft.RunID != job.RunID {
		t.Fatalf("draft = %#v", draft)
	}
	var zero domain.PersonalAppDefinition
	if !reflect.DeepEqual(draft.Definition, zero) {
		t.Fatalf("draft definition was not the validated value: %#v", draft.Definition)
	}

	renews, records, finishes := store.fakeStore.snapshot()
	if renews == 0 {
		t.Fatal("personal app build did not renew its lease")
	}
	if records != 0 {
		t.Fatalf("ordinary dialog tools ran %d times", records)
	}
	if len(finishes) != 1 || finishes[0].status != StatusSucceeded ||
		finishes[0].content != personalAppCompletionContent {
		t.Fatalf("finishes = %#v", finishes)
	}
	if store.personalClaims() == 0 {
		t.Fatal("personal app queue was not claimed")
	}
}

func TestPersonalAppBuildUsesBoundProjectRulesAndWritesValidLedger(t *testing.T) {
	job := testPersonalAppJob()
	store := &personalAppQueue{fakeStore: &fakeStore{
		history: []Message{{Role: "user", Content: "做一个个人记账应用"}},
	}}
	model := &fakeModel{content: `{"version":1,"kind":"personal-records","title":"个人记账","summary":"记录每日支出","fields":[{"key":"amount_cents","label":"金额（分）","type":"integer","required":true}]}`}
	writer := &fakeDraftWriter{}
	worker := personalAppTestWorker(t, store, model, writer, nil)
	ctx := context.Background()
	volume, err := worker.volumes.EnsureVolume(ctx, nodeagent.VolumeEnsureRequest{ID: job.WorkspaceID, OrgID: job.OrgID})
	if err != nil {
		t.Fatal(err)
	}
	for file, content := range map[string]string{
		"AGENTS.md":                           "workspace root is outside this project",
		job.ProjectID + "/AGENTS.md":          "金额单位写成分",
		job.ProjectID + "/versions/AGENTS.md": "金额必须填写",
	} {
		if err := worker.volumes.Upload(ctx, volume.ID, job.OrgID, file, strings.NewReader(content), int64(len(content))); err != nil {
			t.Fatal(err)
		}
	}

	result, err := worker.executePersonalApp(ctx, job)
	if err != nil || result.Content != personalAppCompletionContent {
		t.Fatalf("build result = %+v, %v", result, err)
	}
	calls := model.snapshot()
	if len(calls) != 1 || calls[0].step != 1 {
		t.Fatalf("model calls = %#v", calls)
	}
	prompt := calls[0].messages[0].Content
	for _, want := range []string{`"version":1,"kind":"personal-records"`, `"path":"AGENTS.md","scope":"."`, `"path":"versions/AGENTS.md","scope":"versions"`, "金额单位写成分", "金额必须填写"} {
		if !strings.Contains(prompt, want) {
			t.Errorf("model prompt lacks %q", want)
		}
	}
	if strings.Contains(prompt, "workspace root is outside this project") {
		t.Error("model received rules outside the bound project")
	}

	file, _, err := worker.volumes.Download(ctx, volume.ID, job.OrgID, job.ProjectID+"/versions/"+job.RunID+".json")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	raw, err := io.ReadAll(file)
	if err != nil {
		t.Fatal(err)
	}
	definition, err := domain.DecodePersonalAppDefinition(raw)
	drafts := writer.snapshot()
	if err != nil || len(drafts) != 1 || !reflect.DeepEqual(definition, drafts[0].Definition) {
		t.Fatalf("stored definition = %#v, error = %v, drafts = %#v", definition, err, drafts)
	}
}

type personalAppVersionFixture struct {
	Directory
	t        *testing.T
	job      Job
	versions map[string]domain.PersonalAppVersion
	released string
}

func (s personalAppVersionFixture) GetPersonalAppVersion(_ context.Context, orgID, ownerID, appID, versionID string) (domain.PersonalAppVersion, error) {
	s.t.Helper()
	if orgID != s.job.OrgID || ownerID != s.job.OwnerID || appID != s.job.AppID {
		s.t.Fatalf("invalid version scope: %s/%s/%s", orgID, ownerID, appID)
	}
	if version, ok := s.versions[versionID]; ok {
		return version, nil
	}
	return domain.PersonalAppVersion{}, stores.ErrNotFound
}

func (s personalAppVersionFixture) GetPersonalAppRelease(_ context.Context, orgID, ownerID, appID string) (domain.PersonalAppRelease, error) {
	s.t.Helper()
	if orgID != s.job.OrgID || ownerID != s.job.OwnerID || appID != s.job.AppID {
		s.t.Fatalf("invalid release scope: %s/%s/%s", orgID, ownerID, appID)
	}
	if s.released == "" {
		return domain.PersonalAppRelease{}, stores.ErrNotFound
	}
	return domain.PersonalAppRelease{AppID: appID, VersionID: s.released}, nil
}

func TestPersonalAppFollowupUsesExistingDefinitionAndUserRequirements(t *testing.T) {
	job := testPersonalAppJob()
	const previousRun = "1254be66-7154-404c-8848-0625cf7e2ca6"
	const oldDefinition = `{"version":1,"kind":"personal-records","title":"账户流水","summary":"保留已登记的账户流水","fields":[{"key":"existing_account_code","label":"既有账户编号","type":"text"}]}`
	const updatedDefinition = `{"version":1,"kind":"personal-records","title":"账户流水","summary":"保留已登记的账户流水","fields":[{"key":"existing_account_code","label":"既有账户编号","type":"text"},{"key":"payment_way","label":"支付方式","type":"text"}]}`
	history := []Message{{Role: "user", RunID: previousRun, Content: "仅保存我自己登记的真实流水。"}}
	for range 8 {
		history = append(history, Message{Role: "tool", RunID: previousRun, Tool: "validate_candidate", Content: "草稿工具结果"})
	}
	history = append(history, Message{Role: "user", RunID: job.RunID, Content: "加一个支付方式字段。"})
	model := &fakeModel{content: updatedDefinition}
	writer := &fakeDraftWriter{}
	worker := personalAppTestWorker(t, &personalAppQueue{fakeStore: &fakeStore{history: history}}, model, writer, nil)
	worker.directory = personalAppVersionFixture{
		Directory: worker.directory, t: t, job: job, released: previousRun,
		versions: map[string]domain.PersonalAppVersion{
			previousRun: {ID: previousRun, AppID: job.AppID, VersionNumber: job.ExpectedVersion, Definition: []byte(oldDefinition)},
		},
	}
	if _, err := worker.executePersonalApp(t.Context(), job); err != nil {
		t.Fatal(err)
	}
	calls := model.snapshot()
	if len(calls) != 1 {
		t.Fatalf("model calls = %d", len(calls))
	}
	content := calls[0].messages[len(calls[0].messages)-1].Content
	for _, expected := range []string{"existing_account_code", "仅保存我自己登记的真实流水。", "加一个支付方式字段。"} {
		if !strings.Contains(content, expected) {
			t.Fatalf("follow-up prompt is missing %q: %s", expected, content)
		}
	}
	drafts := writer.snapshot()
	if len(drafts) != 1 || drafts[0].AppID != job.AppID || drafts[0].RunID != job.RunID || len(drafts[0].Definition.Fields) != 2 {
		t.Fatalf("follow-up did not record the revised definition under the new run: %#v", drafts)
	}
	job.ExpectedVersion--
	if _, err := worker.executePersonalApp(t.Context(), job); !errors.Is(err, errPersonalAppBaseChanged) {
		t.Fatalf("stale version completed a build: %v", err)
	}
	if len(model.snapshot()) != 1 || len(writer.snapshot()) != 1 {
		t.Fatal("stale expected version reached model or draft writer")
	}
}

func TestPersonalAppBuildRejectsOversizedProjectRuleBeforeModel(t *testing.T) {
	job := testPersonalAppJob()
	store := &personalAppQueue{fakeStore: &fakeStore{
		history: []Message{{Role: "user", Content: "做一个个人记账应用"}},
	}}
	model := &fakeModel{}
	writer := &fakeDraftWriter{}
	worker := personalAppTestWorker(t, store, model, writer, nil)
	ctx := context.Background()
	volume, err := worker.volumes.EnsureVolume(ctx, nodeagent.VolumeEnsureRequest{ID: job.WorkspaceID, OrgID: job.OrgID})
	if err != nil {
		t.Fatal(err)
	}
	content := strings.Repeat("a", maxPersonalAppRuleBytes+1)
	if err := worker.volumes.Upload(ctx, volume.ID, job.OrgID, job.ProjectID+"/AGENTS.md", strings.NewReader(content), int64(len(content))); err != nil {
		t.Fatal(err)
	}
	if _, err := worker.executePersonalApp(ctx, job); !errors.Is(err, ErrPersonalAppRules) {
		t.Fatalf("build error = %v, want %v", err, ErrPersonalAppRules)
	}
	if model.callCount() != 0 || len(writer.snapshot()) != 0 {
		t.Fatal("invalid project rules reached the model or draft store")
	}
}

func TestWorkerNeverSucceedsForInvalidPersonalAppBuild(t *testing.T) {
	tests := []struct {
		name      string
		response  string
		modelErr  error
		decodeErr error
		checkErr  error
		want      string
	}{
		{
			name:     "invalid json",
			response: "not json",
			want:     "模型返回的应用定义无效，任务已失败。",
		},
		{
			name:      "definition rejected",
			response:  `{"title":"清单"}`,
			decodeErr: errors.New("definition rejected"),
			want:      "模型返回的应用定义无效，任务已失败。",
		},
		{
			name:     "model failure",
			modelErr: errors.New("gateway down"),
			want:     "任务执行失败。",
		},
		{
			name:     "lease lost",
			checkErr: errors.New("lease revoked"),
			want:     "运行租约已失效，任务已停止。",
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			store := &personalAppQueue{
				fakeStore: &fakeStore{
					history:  []Message{{Role: "user", Content: "做一个清单"}},
					checkErr: test.checkErr,
				},
				jobs: []Job{testPersonalAppJob()},
			}
			model := &fakeModel{content: test.response, err: test.modelErr}
			writer := &fakeDraftWriter{}
			decode := func([]byte) (domain.PersonalAppDefinition, error) {
				var definition domain.PersonalAppDefinition
				return definition, test.decodeErr
			}
			worker := personalAppTestWorker(t, store, model, writer, decode)
			runWorkerUntilFinish(t, worker, store.fakeStore)

			if drafts := writer.snapshot(); len(drafts) != 0 {
				t.Fatalf("invalid build wrote a draft: %#v", drafts)
			}
			_, _, finishes := store.fakeStore.snapshot()
			if len(finishes) != 1 {
				t.Fatalf("finishes = %#v", finishes)
			}
			if finishes[0].status != StatusFailed || finishes[0].content != test.want {
				t.Fatalf("finish = %#v, want failed %q", finishes[0], test.want)
			}
		})
	}
}

func TestWorkerDoesNotReportSuccessWhenDraftWriteFails(t *testing.T) {
	store := &personalAppQueue{
		fakeStore: &fakeStore{
			history: []Message{{Role: "user", Content: "做一个清单"}},
		},
		jobs: []Job{testPersonalAppJob()},
	}
	model := &fakeModel{content: `{"title":"清单"}`}
	writer := &fakeDraftWriter{err: errors.New("version conflict")}
	decode := func([]byte) (domain.PersonalAppDefinition, error) {
		var definition domain.PersonalAppDefinition
		return definition, nil
	}
	worker := personalAppTestWorker(t, store, model, writer, decode)
	runWorkerUntilFinish(t, worker, store.fakeStore)

	if _, _, finishes := store.fakeStore.snapshot(); len(finishes) != 1 ||
		finishes[0].status != StatusFailed ||
		finishes[0].content != "任务状态无法保存，任务已失败。" {
		t.Fatalf("finishes = %#v", finishes)
	}
}

func TestWorkerRejectsPersonalAppJobWithoutPlatformBinding(t *testing.T) {
	job := testPersonalAppJob()
	job.AppID = ""
	store := &personalAppQueue{
		fakeStore: &fakeStore{
			history: []Message{{Role: "user", Content: "做一个清单"}},
		},
		jobs: []Job{job},
	}
	model := &fakeModel{content: `{"title":"清单"}`}
	writer := &fakeDraftWriter{}
	decode := func([]byte) (domain.PersonalAppDefinition, error) {
		var definition domain.PersonalAppDefinition
		return definition, errors.New("definition decoder must not run without a binding")
	}
	worker := personalAppTestWorker(t, store, model, writer, decode)
	runWorkerUntilFinish(t, worker, store.fakeStore)

	if calls := model.callCount(); calls != 0 {
		t.Fatalf("model was called %d times without a platform binding", calls)
	}
	if drafts := writer.snapshot(); len(drafts) != 0 {
		t.Fatalf("drafts = %#v", drafts)
	}
	if _, _, finishes := store.fakeStore.snapshot(); len(finishes) != 1 ||
		finishes[0].status != StatusFailed ||
		finishes[0].content != "应用构建任务缺少平台绑定，任务已停止。" {
		t.Fatalf("finishes = %#v", finishes)
	}
}

func TestWorkerDoesNotClaimPersonalAppBuildWithoutWriter(t *testing.T) {
	store := &personalAppQueue{
		fakeStore: &fakeStore{},
		jobs:      []Job{testPersonalAppJob()},
	}
	model := &fakeModel{content: `{"title":"清单"}`}
	worker := personalAppTestWorker(t, store, model, nil, nil)

	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Millisecond)
	defer cancel()
	worker.Run(ctx)

	if claims := store.personalClaims(); claims != 0 {
		t.Fatalf("personal app queue was claimed %d times without a writer", claims)
	}
	if calls := model.callCount(); calls != 0 {
		t.Fatalf("model was called %d times without a writer", calls)
	}
	if _, _, finishes := store.fakeStore.snapshot(); len(finishes) != 0 {
		t.Fatalf("finishes = %#v", finishes)
	}
}

// TestWorkerKeepsOrdinaryDialogForAppBuildRequests is the behavior regression:
// user text that mentions building an app must never route an ordinary dialog
// run into the personal app draft writer.
func TestWorkerKeepsOrdinaryDialogForAppBuildRequests(t *testing.T) {
	job := Job{
		RunID: "run-dialog-1", ConversationID: "conv-1", WorkspaceID: "ws-1",
		OrgID: "org", OwnerID: "user-1", LeaseID: "lease-1",
	}
	store := &personalAppQueue{
		fakeStore: &fakeStore{
			job:     &job,
			history: []Message{{Role: "user", Content: "帮我生成一个记录每天喝水的小应用"}},
		},
	}
	model := &fakeModel{content: `{"action":"final","content":"我先帮你梳理需求。"}`}
	writer := &fakeDraftWriter{}
	decode := func([]byte) (domain.PersonalAppDefinition, error) {
		var definition domain.PersonalAppDefinition
		return definition, errors.New("ordinary dialog reached the definition decoder")
	}
	worker := personalAppTestWorker(t, store, model, writer, decode)
	runWorkerUntilFinish(t, worker, store.fakeStore)

	calls := model.snapshot()
	if len(calls) != 1 || !strings.Contains(calls[0].messages[0].Content, "list_files") {
		t.Fatalf("ordinary dialog did not use the file-tool prompt: %#v", calls)
	}
	if _, _, finishes := store.fakeStore.snapshot(); len(finishes) != 1 ||
		finishes[0].status != StatusSucceeded || finishes[0].content != "我先帮你梳理需求。" {
		t.Fatalf("finishes = %#v", finishes)
	}
	if drafts := writer.snapshot(); len(drafts) != 0 {
		t.Fatalf("ordinary dialog wrote a personal app draft: %#v", drafts)
	}
}
