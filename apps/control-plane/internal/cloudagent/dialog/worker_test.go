package dialog

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
)

type finishCall struct {
	status  string
	content string
}

type fakeStore struct {
	mu sync.Mutex

	job       *Job
	history   []Message
	checkErr  error
	finishErr error

	claims   int
	renews   int
	records  int
	finishes []finishCall
}

func (s *fakeStore) Claim(context.Context, string, time.Duration) (*Job, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.claims++
	if s.job == nil {
		return nil, nil
	}
	job := *s.job
	s.job = nil
	return &job, nil
}

func (s *fakeStore) Renew(context.Context, Job, time.Duration) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.renews++
	return nil
}

func (s *fakeStore) CheckLease(context.Context, Job) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.checkErr
}

func (s *fakeStore) History(context.Context, Job) ([]Message, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Message(nil), s.history...), nil
}

func (s *fakeStore) RecordTool(context.Context, Job, string, string, string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.records++
	return nil
}

func (s *fakeStore) Finish(_ context.Context, _ Job, status, content string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.finishes = append(s.finishes, finishCall{status: status, content: content})
	return s.finishErr
}

func (s *fakeStore) snapshot() (int, int, []finishCall) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.renews, s.records, append([]finishCall(nil), s.finishes...)
}

type fakeDirectory struct {
	user     domain.User
	ws       domain.Workspace
	pilotErr error
}

func (d fakeDirectory) GetUser(context.Context, string, string) (domain.User, error) {
	return d.user, nil
}

func (d fakeDirectory) GetWorkspace(context.Context, string, string) (domain.Workspace, error) {
	return d.ws, nil
}

func (d fakeDirectory) CheckPilotAdmission(context.Context, string, string, bool) error {
	return d.pilotErr
}

type modelCall struct {
	orgID    string
	ownerID  string
	runID    string
	step     int
	messages []ChatMessage
}

type fakeModel struct {
	mu        sync.Mutex
	calls     []modelCall
	content   string
	responses []string
	err       error
	delay     time.Duration
	started   chan struct{}
}

func (m *fakeModel) ForDialogRun(_ context.Context, orgID, ownerID, runID string) (dialogofficial.DialogRun, error) {
	return dialogofficial.DialogRun{Legacy: m.ForRun(orgID, ownerID, runID)}, nil
}

func (m *fakeModel) ForRun(orgID, ownerID, runID string) dialogofficial.RunCompletion {
	return func(ctx context.Context, step int, messages []ChatMessage) (string, error) {
		return m.complete(ctx, orgID, ownerID, runID, step, messages)
	}
}

func (m *fakeModel) complete(
	ctx context.Context, orgID, ownerID, runID string, step int, messages []ChatMessage,
) (string, error) {
	m.mu.Lock()
	index := len(m.calls)
	m.calls = append(m.calls, modelCall{
		orgID: orgID, ownerID: ownerID, runID: runID, step: step,
		messages: append([]ChatMessage(nil), messages...),
	})
	m.mu.Unlock()
	if m.started != nil {
		select {
		case m.started <- struct{}{}:
		default:
		}
	}
	if m.delay > 0 {
		timer := time.NewTimer(m.delay)
		defer timer.Stop()
		select {
		case <-timer.C:
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
	if m.err != nil {
		return "", m.err
	}
	if len(m.responses) > 0 {
		if index >= len(m.responses) {
			index = len(m.responses) - 1
		}
		return m.responses[index], nil
	}
	return m.content, nil
}

func (m *fakeModel) callCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.calls)
}

func (m *fakeModel) snapshot() []modelCall {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]modelCall(nil), m.calls...)
}

func testWorker(t *testing.T, store *fakeStore, directory fakeDirectory, model *fakeModel) *Worker {
	t.Helper()
	return testWorkerWithLogger(t, store, directory, model, nil)
}

func testWorkerWithLogger(
	t *testing.T, store *fakeStore, directory fakeDirectory, model *fakeModel, logger *slog.Logger,
) *Worker {
	t.Helper()
	worker, err := NewWorker(WorkerConfig{
		Store: store, Directory: directory, Volumes: nodeagent.NewFakeVolumes(),
		Model: model, NodeID: "node-1", Logger: logger,
		LeaseTTL: 200 * time.Millisecond, Heartbeat: 5 * time.Millisecond,
		PollInterval: 5 * time.Millisecond, MaxRuntime: 2 * time.Second,
	})
	if err != nil {
		t.Fatalf("NewWorker: %v", err)
	}
	return worker
}

func testJob() *Job {
	return &Job{
		RunID: "run-1", ConversationID: "conv-1", WorkspaceID: "ws-1",
		OrgID: "org", OwnerID: "user-1", LeaseID: "lease-1",
	}
}

func activeDirectory() fakeDirectory {
	return fakeDirectory{
		user: domain.User{
			ID: "user-1", OrgID: "org", Status: "active",
			Permissions: []string{string(domain.PermissionCopilotUse)},
		},
		ws: domain.Workspace{
			ID: "ws-1", OrgID: "org", Kind: domain.WorkspaceKindPersonal,
			OwnerUserID: "user-1", NodeID: "node-1",
		},
	}
}

func TestWorkerClaimsRenewsAndFinishes(t *testing.T) {
	store := &fakeStore{
		job:     testJob(),
		history: []Message{{Role: "user", Content: "hello"}},
	}
	model := &fakeModel{
		content: `{"action":"final","content":"hi there"}`,
		delay:   30 * time.Millisecond,
	}
	worker := testWorker(t, store, activeDirectory(), model)

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		worker.Run(ctx)
	}()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		_, _, finishes := store.snapshot()
		if len(finishes) > 0 {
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

	renews, _, finishes := store.snapshot()
	if renews == 0 {
		t.Fatal("lease was not renewed during a long model call")
	}
	if len(finishes) != 1 {
		t.Fatalf("finishes = %#v", finishes)
	}
	if finishes[0].status != StatusSucceeded || finishes[0].content != "hi there" {
		t.Fatalf("finish = %#v", finishes[0])
	}
}

func TestWorkerNeverSucceedsAfterLostLease(t *testing.T) {
	store := &fakeStore{
		job:      testJob(),
		history:  []Message{{Role: "user", Content: "hello"}},
		checkErr: errors.New("lease revoked"),
	}
	model := &fakeModel{content: `{"action":"final","content":"should not run"}`}
	worker := testWorker(t, store, activeDirectory(), model)

	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	worker.Run(ctx)

	if model.callCount() != 0 {
		t.Fatalf("model was called %d times with a lost lease", model.callCount())
	}
	_, _, finishes := store.snapshot()
	for _, finish := range finishes {
		if finish.status == StatusSucceeded {
			t.Fatalf("lost lease produced success: %#v", finish)
		}
	}
}

func TestWorkerRejectsInactiveOwnerBeforeModel(t *testing.T) {
	store := &fakeStore{
		job:     testJob(),
		history: []Message{{Role: "user", Content: "hello"}},
	}
	directory := activeDirectory()
	directory.user.Status = "disabled"
	model := &fakeModel{content: `{"action":"final","content":"should not run"}`}
	worker := testWorker(t, store, directory, model)

	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	worker.Run(ctx)

	if model.callCount() != 0 {
		t.Fatalf("model was called %d times for an inactive owner", model.callCount())
	}
	_, _, finishes := store.snapshot()
	if len(finishes) == 0 || finishes[0].status != StatusFailed {
		t.Fatalf("finishes = %#v", finishes)
	}
	if finishes[0].content != "运行授权已失效，任务已停止。" {
		t.Fatalf("failure content = %q", finishes[0].content)
	}
}

func TestWorkerRejectsMissingCopilotPermissionBeforeModel(t *testing.T) {
	store := &fakeStore{
		job:     testJob(),
		history: []Message{{Role: "user", Content: "hello"}},
	}
	directory := activeDirectory()
	directory.user.Permissions = []string{string(domain.PermissionEmployeeRead)}
	model := &fakeModel{content: `{"action":"final","content":"should not run"}`}
	worker := testWorker(t, store, directory, model)

	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	worker.Run(ctx)

	if model.callCount() != 0 {
		t.Fatalf("model was called %d times without copilot.use", model.callCount())
	}
	_, _, finishes := store.snapshot()
	if len(finishes) == 0 || finishes[0].status != StatusFailed ||
		finishes[0].content != "运行授权已失效，任务已停止。" {
		t.Fatalf("finishes = %#v", finishes)
	}
}

func TestWorkerRejectsFailedPilotAdmissionBeforeModel(t *testing.T) {
	store := &fakeStore{
		job:     testJob(),
		history: []Message{{Role: "user", Content: "hello"}},
	}
	directory := activeDirectory()
	directory.pilotErr = errors.New("pilot required")
	model := &fakeModel{content: `{"action":"final","content":"should not run"}`}
	worker := testWorker(t, store, directory, model)

	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	worker.Run(ctx)

	if model.callCount() != 0 {
		t.Fatalf("model was called %d times without pilot admission", model.callCount())
	}
	_, _, finishes := store.snapshot()
	if len(finishes) == 0 || finishes[0].status != StatusFailed ||
		finishes[0].content != "七曜内测准入未通过，任务已停止。" {
		t.Fatalf("finishes = %#v", finishes)
	}
}

func TestWorkerParentCancellationDoesNotFinish(t *testing.T) {
	store := &fakeStore{
		job:     testJob(),
		history: []Message{{Role: "user", Content: "hello"}},
	}
	model := &fakeModel{
		content: `{"action":"final","content":"late"}`,
		delay:   time.Hour,
		started: make(chan struct{}, 1),
	}
	worker := testWorker(t, store, activeDirectory(), model)

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		worker.Run(ctx)
	}()

	select {
	case <-model.started:
	case <-time.After(2 * time.Second):
		t.Fatal("model was not called")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("worker did not join after parent cancellation")
	}
	_, _, finishes := store.snapshot()
	if len(finishes) != 0 {
		t.Fatalf("shutdown wrote a terminal state: %#v", finishes)
	}
}

func TestWorkerFailsInvalidActionWithClearMessage(t *testing.T) {
	store := &fakeStore{
		job:     testJob(),
		history: []Message{{Role: "user", Content: "hello"}},
	}
	// A proxy or Caddy error page is not an action protocol response; the
	// worker must fail the run with the fixed action-protocol message.
	model := &fakeModel{content: "<html><body>502 Bad Gateway</body></html>"}
	worker := testWorker(t, store, activeDirectory(), model)

	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	worker.Run(ctx)

	_, _, finishes := store.snapshot()
	if len(finishes) != 1 || finishes[0].status != StatusFailed ||
		finishes[0].content != "模型返回了无法识别的动作，任务已失败。" {
		t.Fatalf("finishes = %#v", finishes)
	}
}

func TestWorkerDispatchesOfficialRunStepIdentity(t *testing.T) {
	store := &fakeStore{
		job:     testJob(),
		history: []Message{{Role: "user", Content: "hello"}},
	}
	model := &fakeModel{responses: []string{
		`{"action":"list_files","path":"."}`,
		`{"action":"final","content":"done"}`,
	}}
	worker := testWorker(t, store, activeDirectory(), model)

	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	worker.Run(ctx)

	calls := model.snapshot()
	if len(calls) != 2 {
		t.Fatalf("model calls = %d, want 2", len(calls))
	}
	for index, call := range calls {
		if call.orgID != "org" || call.ownerID != "user-1" || call.runID != "run-1" {
			t.Fatalf("call %d identity = %s/%s/%s", index, call.orgID, call.ownerID, call.runID)
		}
		if call.step != index+1 {
			t.Fatalf("call %d step = %d, want %d", index, call.step, index+1)
		}
	}
	if !strings.Contains(calls[0].messages[len(calls[0].messages)-1].Content, "hello") {
		t.Fatalf("first call did not receive the user question: %#v", calls[0].messages)
	}
	if !strings.Contains(calls[1].messages[len(calls[1].messages)-1].Content, "status: ok") {
		t.Fatalf("second call did not receive the tool observation: %#v", calls[1].messages)
	}
}

func TestWorkerFailsWhenConversationDirectoryMissing(t *testing.T) {
	store := &fakeStore{
		job:     testJob(),
		history: []Message{{Role: "user", Content: "hello"}},
	}
	store.job.Directory = "missing"
	model := &fakeModel{content: `{"action":"final","content":"should not run"}`}
	worker, err := NewWorker(WorkerConfig{
		Store: store, Directory: activeDirectory(),
		Volumes: &missingRootVolumes{FakeVolumes: nodeagent.NewFakeVolumes()},
		Model:   model, NodeID: "node-1",
		LeaseTTL: 200 * time.Millisecond, Heartbeat: 5 * time.Millisecond,
		PollInterval: 5 * time.Millisecond, MaxRuntime: 2 * time.Second,
	})
	if err != nil {
		t.Fatalf("NewWorker: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	worker.Run(ctx)

	if model.callCount() != 0 {
		t.Fatalf("model was called %d times with a missing conversation directory", model.callCount())
	}
	_, _, finishes := store.snapshot()
	if len(finishes) != 1 || finishes[0].status != StatusFailed ||
		finishes[0].content != "会话工作目录不存在或已被删除，请恢复目录后重试。" {
		t.Fatalf("finishes = %#v", finishes)
	}
}

func TestWorkerDoesNotLogSuccessWhenFinishFails(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logs, nil))
	store := &fakeStore{
		job:       testJob(),
		history:   []Message{{Role: "user", Content: "hello"}},
		finishErr: errors.New("stale lease"),
	}
	model := &fakeModel{content: `{"action":"final","content":"done"}`}
	worker := testWorkerWithLogger(t, store, activeDirectory(), model, logger)

	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	worker.Run(ctx)

	if strings.Contains(logs.String(), "dialog run finished") {
		t.Fatalf("stale finish logged success: %s", logs.String())
	}
}
