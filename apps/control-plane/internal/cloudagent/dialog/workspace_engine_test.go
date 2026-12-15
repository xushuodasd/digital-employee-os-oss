package dialog

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"sync"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/cloudagent/qiyaoengine"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
)

type fakeWorkspacePolicyStore struct {
	mu     sync.Mutex
	policy workspace.RuntimePolicy
	err    error
	calls  int
}

func (s *fakeWorkspacePolicyStore) GetWorkspaceRuntimePolicy(context.Context, string, string) (workspace.RuntimePolicy, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.calls++
	return s.policy, s.err
}

func (s *fakeWorkspacePolicyStore) SetWorkspaceRuntimePolicy(
	context.Context, string, string, string, workspace.RuntimePolicy,
) (workspace.RuntimePolicy, error) {
	return workspace.RuntimePolicy{}, errors.New("not used")
}

func (s *fakeWorkspacePolicyStore) snapshot() (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.calls, s.err
}

type fakeWorkspaceEngineLock struct {
	mu       sync.Mutex
	acquired bool
	err      error
	calls    int
	releases int
}

func (l *fakeWorkspaceEngineLock) TryWorkspaceEngineLock(
	context.Context, string, string,
) (func(), bool, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.calls++
	if !l.acquired {
		return nil, false, l.err
	}
	var once sync.Once
	return func() {
		once.Do(func() {
			l.mu.Lock()
			defer l.mu.Unlock()
			l.releases++
		})
	}, true, l.err
}

func (l *fakeWorkspaceEngineLock) snapshot() (int, int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.calls, l.releases
}

type fakeWorkspaceActivities struct {
	mu        sync.Mutex
	leases    []workspace.ActivityLease
	ttls      []time.Duration
	renews    int
	renewals  []workspace.ActivityLease
	renewTTLs []time.Duration
	result    domain.Workspace
	err       error
}

func (s *fakeWorkspaceActivities) AcquireWorkspaceActivity(
	_ context.Context, lease workspace.ActivityLease, ttl time.Duration,
) (domain.Workspace, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.leases = append(s.leases, lease)
	s.ttls = append(s.ttls, ttl)
	if s.err != nil {
		return domain.Workspace{}, s.err
	}
	return s.result, nil
}

func (s *fakeWorkspaceActivities) RenewWorkspaceActivity(
	_ context.Context, lease workspace.ActivityLease, ttl time.Duration,
) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.renews++
	s.renewals = append(s.renewals, lease)
	s.renewTTLs = append(s.renewTTLs, ttl)
	return nil
}

func (s *fakeWorkspaceActivities) snapshot() ([]workspace.ActivityLease, []time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]workspace.ActivityLease(nil), s.leases...), append([]time.Duration(nil), s.ttls...)
}

func (s *fakeWorkspaceActivities) renewSnapshot() (int, []workspace.ActivityLease, []time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.renews, append([]workspace.ActivityLease(nil), s.renewals...),
		append([]time.Duration(nil), s.renewTTLs...)
}

type fakeWorkspaceActivityReleaser struct {
	mu     sync.Mutex
	leases []workspace.ActivityLease
}

func (r *fakeWorkspaceActivityReleaser) ReleaseWorkspaceActivity(_ context.Context, lease workspace.ActivityLease) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.leases = append(r.leases, lease)
	return nil
}

func (r *fakeWorkspaceActivityReleaser) snapshot() []workspace.ActivityLease {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]workspace.ActivityLease(nil), r.leases...)
}

type fakeWorkspaceReconciler struct {
	mu             sync.Mutex
	calls          int
	orgID          string
	workspaceID    string
	result         domain.Workspace
	err            error
	waitForContext bool
}

func (r *fakeWorkspaceReconciler) Reconcile(ctx context.Context, orgID, workspaceID string) (domain.Workspace, error) {
	r.mu.Lock()
	r.calls++
	r.orgID, r.workspaceID = orgID, workspaceID
	waitForContext, err, result := r.waitForContext, r.err, r.result
	r.mu.Unlock()
	if waitForContext {
		<-ctx.Done()
		return domain.Workspace{}, ctx.Err()
	}
	if err != nil {
		return domain.Workspace{}, err
	}
	return result, nil
}

func (r *fakeWorkspaceReconciler) snapshot() (int, string, string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.calls, r.orgID, r.workspaceID
}

type fakeWorkspaceEngineRuntime struct {
	mu         sync.Mutex
	calls      int
	workloadID string
	orgID      string
	source     []byte
	budget     time.Duration
	session    nodeagent.EngineSession
	err        error
}

func (r *fakeWorkspaceEngineRuntime) OpenEngine(
	_ context.Context, workloadID, orgID string, source []byte, budget time.Duration,
) (nodeagent.EngineSession, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.calls++
	r.workloadID, r.orgID = workloadID, orgID
	r.source = append([]byte(nil), source...)
	r.budget = budget
	if r.err != nil {
		return nil, r.err
	}
	return r.session, nil
}

func (r *fakeWorkspaceEngineRuntime) snapshot() (int, string, string, []byte, time.Duration) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.calls, r.workloadID, r.orgID, append([]byte(nil), r.source...), r.budget
}

type fakeWorkspaceEngineSession struct {
	mu      sync.Mutex
	closes  int
	err     error
	readErr error
}

func (s *fakeWorkspaceEngineSession) Read([]byte) (int, error) {
	if s.readErr != nil {
		return 0, s.readErr
	}
	return 0, io.EOF
}
func (s *fakeWorkspaceEngineSession) Write(p []byte) (int, error) { return len(p), nil }
func (s *fakeWorkspaceEngineSession) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closes++
	return s.err
}
func (s *fakeWorkspaceEngineSession) Wait() error { return nil }

func (s *fakeWorkspaceEngineSession) snapshot() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closes
}

type workspaceEngineFixture struct {
	host       *WorkspaceEngineHost
	policies   *fakeWorkspacePolicyStore
	locks      *fakeWorkspaceEngineLock
	activities *fakeWorkspaceActivities
	releaser   *fakeWorkspaceActivityReleaser
	reconciler *fakeWorkspaceReconciler
	runtime    *fakeWorkspaceEngineRuntime
}

func newWorkspaceEngineFixture(t *testing.T) *workspaceEngineFixture {
	t.Helper()
	f := &workspaceEngineFixture{
		policies: &fakeWorkspacePolicyStore{
			policy: workspace.RuntimePolicy{AIEngineEnabled: true},
		},
		locks:      &fakeWorkspaceEngineLock{acquired: true},
		activities: &fakeWorkspaceActivities{result: domain.Workspace{ID: "ws-1", OrgID: "org", WorkloadID: "wl-acquired", Generation: 8}},
		releaser:   &fakeWorkspaceActivityReleaser{},
		reconciler: &fakeWorkspaceReconciler{result: domain.Workspace{ID: "ws-1", OrgID: "org", WorkloadID: "wl-ready", Generation: 8}},
		runtime: &fakeWorkspaceEngineRuntime{
			session: &fakeWorkspaceEngineSession{},
		},
	}
	f.host = &WorkspaceEngineHost{
		Directory: fakeDirectory{ws: domain.Workspace{
			ID: "ws-1", OrgID: "org", Kind: domain.WorkspaceKindPersonal,
			OwnerUserID: "user-1", NodeID: "node-1", WorkloadID: "wl-before", Generation: 7,
		}},
		Policies:   f.policies,
		Activities: f.activities,
		Releaser:   f.releaser,
		Reconciler: f.reconciler,
		Locks:      f.locks,
		Runtime:    f.runtime,
		LeaseTTL:   45 * time.Second,
	}
	return f
}

func workspaceEngineJob() Job {
	return Job{RunID: "run-1", WorkspaceID: "ws-1", OrgID: "org", OwnerID: "user-1"}
}

func TestWorkspaceEngineDisabledPolicy(t *testing.T) {
	f := newWorkspaceEngineFixture(t)
	f.policies.policy = workspace.RuntimePolicy{AIEngineEnabled: false}

	stream, err := f.host.Open(t.Context(), workspaceEngineJob(), []byte("engine"), time.Minute)
	if !errors.Is(err, ErrAIEngineDisabled) {
		t.Fatalf("open error = %v, want %v", err, ErrAIEngineDisabled)
	}
	if stream != nil {
		t.Fatal("disabled policy returned a stream")
	}
	if calls, _ := f.locks.snapshot(); calls != 0 {
		t.Fatalf("disabled policy tried the engine lock %d times", calls)
	}
	if leases, _ := f.activities.snapshot(); len(leases) != 0 {
		t.Fatalf("disabled policy acquired activity leases: %+v", leases)
	}
	if calls, _, _, _, _ := f.runtime.snapshot(); calls != 0 {
		t.Fatalf("disabled policy opened the runtime %d times", calls)
	}
}

func TestWorkspaceEngineBusy(t *testing.T) {
	f := newWorkspaceEngineFixture(t)
	f.locks.acquired = false

	stream, err := f.host.Open(t.Context(), workspaceEngineJob(), []byte("engine"), time.Minute)
	if !errors.Is(err, ErrEngineBusy) {
		t.Fatalf("open error = %v, want %v", err, ErrEngineBusy)
	}
	if stream != nil {
		t.Fatal("busy workspace returned a stream")
	}
	if leases, _ := f.activities.snapshot(); len(leases) != 0 {
		t.Fatalf("busy workspace acquired activity leases: %+v", leases)
	}
	if calls, _, _, _, _ := f.runtime.snapshot(); calls != 0 {
		t.Fatalf("busy workspace opened the runtime %d times", calls)
	}
}

func TestWorkspaceEngineNotReady(t *testing.T) {
	f := newWorkspaceEngineFixture(t)
	f.activities.err = errors.New("lease conflict")

	stream, err := f.host.Open(t.Context(), workspaceEngineJob(), []byte("engine"), time.Minute)
	if !errors.Is(err, ErrWorkspaceNotReady) {
		t.Fatalf("open error = %v, want %v", err, ErrWorkspaceNotReady)
	}
	if stream != nil {
		t.Fatal("not-ready workspace returned a stream")
	}
	if _, releases := f.locks.snapshot(); releases != 1 {
		t.Fatalf("lock releases = %d, want 1", releases)
	}
	if leases := f.releaser.snapshot(); len(leases) != 0 {
		t.Fatalf("released a lease that was not acquired: %+v", leases)
	}
	if calls, _, _, _, _ := f.runtime.snapshot(); calls != 0 {
		t.Fatalf("not-ready workspace opened the runtime %d times", calls)
	}
}

func TestWorkspaceEngineRunsInWorkspace(t *testing.T) {
	f := newWorkspaceEngineFixture(t)
	job := workspaceEngineJob()
	source := []byte("// engine source\n")
	budget := 42 * time.Second

	stream, err := f.host.Open(t.Context(), job, source, budget)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if stream == nil {
		t.Fatal("open returned no stream")
	}

	leases, ttls := f.activities.snapshot()
	if len(leases) != 1 {
		t.Fatalf("activity acquisitions = %d, want 1", len(leases))
	}
	lease := leases[0]
	if lease.OrgID != job.OrgID || lease.WorkspaceID != job.WorkspaceID ||
		lease.WorkloadID != "wl-before" || lease.Generation != 7 ||
		lease.Kind != workspace.ActivityTask || lease.ID != job.RunID || lease.ActorID != "" || lease.RunningOnly {
		t.Fatalf("activity lease = %+v", lease)
	}
	if len(ttls) != 1 || ttls[0] != 45*time.Second {
		t.Fatalf("activity ttls = %v", ttls)
	}
	if calls, orgID, workspaceID := f.reconciler.snapshot(); calls != 1 || orgID != job.OrgID || workspaceID != job.WorkspaceID {
		t.Fatalf("reconcile calls = %d, %s/%s", calls, orgID, workspaceID)
	}
	calls, workloadID, orgID, gotSource, gotBudget := f.runtime.snapshot()
	if calls != 1 || workloadID != "wl-ready" || orgID != job.OrgID ||
		string(gotSource) != string(source) || gotBudget != budget {
		t.Fatalf("open engine = %d, %s, %s, %q, %s", calls, workloadID, orgID, gotSource, gotBudget)
	}
	if leases := f.releaser.snapshot(); len(leases) != 0 {
		t.Fatalf("released before close: %+v", leases)
	}
	if _, releases := f.locks.snapshot(); releases != 0 {
		t.Fatalf("lock released before close: %d", releases)
	}

	if err := stream.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	released := f.releaser.snapshot()
	if len(released) != 1 {
		t.Fatalf("released leases = %d, want 1", len(released))
	}
	if released[0].WorkloadID != "wl-acquired" || released[0].Generation != 8 ||
		released[0].Kind != workspace.ActivityTask || released[0].ID != job.RunID {
		t.Fatalf("released lease = %+v", released[0])
	}
	if _, releases := f.locks.snapshot(); releases != 1 {
		t.Fatalf("lock releases = %d, want 1", releases)
	}

	// RunStream closes a failed stream before the worker defers Close.
	if err := stream.Close(); err != nil {
		t.Fatalf("second close: %v", err)
	}
	if released := f.releaser.snapshot(); len(released) != 1 {
		t.Fatalf("idempotent close released %d leases", len(released))
	}
	if _, releases := f.locks.snapshot(); releases != 1 {
		t.Fatalf("idempotent close released the lock %d times", releases)
	}
}

func TestWorkspaceEngineRenewsLease(t *testing.T) {
	f := newWorkspaceEngineFixture(t)
	f.host.LeaseTTL = 30 * time.Millisecond

	stream, err := f.host.Open(t.Context(), workspaceEngineJob(), []byte("engine"), time.Minute)
	if err != nil {
		t.Fatalf("open: %v", err)
	}

	deadline := time.Now().Add(2 * time.Second)
	for {
		renews, _, _ := f.activities.renewSnapshot()
		if renews > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("activity lease was not renewed while the stream was open")
		}
		time.Sleep(5 * time.Millisecond)
	}
	_, renewals, renewTTLs := f.activities.renewSnapshot()
	last := renewals[len(renewals)-1]
	if last.WorkloadID != "wl-acquired" || last.Generation != 8 ||
		last.Kind != workspace.ActivityTask || last.ID != "run-1" {
		t.Fatalf("renewed lease = %+v", last)
	}
	if renewTTLs[len(renewTTLs)-1] != 30*time.Millisecond {
		t.Fatalf("renewal ttl = %s", renewTTLs[len(renewTTLs)-1])
	}

	if err := stream.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	if released := f.releaser.snapshot(); len(released) != 1 {
		t.Fatalf("released leases = %d, want 1", len(released))
	}
	if _, releases := f.locks.snapshot(); releases != 1 {
		t.Fatalf("lock releases = %d, want 1", releases)
	}
	afterClose, _, _ := f.activities.renewSnapshot()
	time.Sleep(100 * time.Millisecond)
	if afterWait, _, _ := f.activities.renewSnapshot(); afterWait != afterClose {
		t.Fatalf("renewals continued after close: %d -> %d", afterClose, afterWait)
	}
}

func TestWorkspaceEngineWakeTimeout(t *testing.T) {
	previous := workspaceEngineWakeTimeout
	workspaceEngineWakeTimeout = 30 * time.Millisecond
	t.Cleanup(func() { workspaceEngineWakeTimeout = previous })

	f := newWorkspaceEngineFixture(t)
	f.host.LeaseTTL = 30 * time.Millisecond
	f.reconciler.waitForContext = true

	stream, err := f.host.Open(t.Context(), workspaceEngineJob(), []byte("engine"), time.Minute)
	if !errors.Is(err, ErrWorkspaceNotReady) {
		t.Fatalf("open error = %v, want %v", err, ErrWorkspaceNotReady)
	}
	if stream != nil {
		t.Fatal("wake timeout returned a stream")
	}
	if released := f.releaser.snapshot(); len(released) != 1 {
		t.Fatalf("released leases = %d, want 1", len(released))
	}
	if _, releases := f.locks.snapshot(); releases != 1 {
		t.Fatalf("lock releases = %d, want 1", releases)
	}
	if calls, _, _, _, _ := f.runtime.snapshot(); calls != 0 {
		t.Fatalf("wake timeout opened the runtime %d times", calls)
	}
	afterReturn, _, _ := f.activities.renewSnapshot()
	time.Sleep(100 * time.Millisecond)
	if afterWait, _, _ := f.activities.renewSnapshot(); afterWait != afterReturn {
		t.Fatalf("renewals continued after wake failure: %d -> %d", afterReturn, afterWait)
	}
}

func TestWorkspaceEngineUnavailable(t *testing.T) {
	for _, runtimeErr := range []error{
		nodeagent.ErrNotFound,
		nodeagent.ErrEngineUnavailable,
	} {
		t.Run(runtimeErr.Error(), func(t *testing.T) {
			f := newWorkspaceEngineFixture(t)
			f.runtime.err = runtimeErr

			stream, err := f.host.Open(t.Context(), workspaceEngineJob(), []byte("engine"), time.Minute)
			if !errors.Is(err, ErrAIEngineUnavailable) {
				t.Fatalf("open error = %v, want %v", err, ErrAIEngineUnavailable)
			}
			if stream != nil {
				t.Fatal("unavailable runtime returned a stream")
			}
			released := f.releaser.snapshot()
			if len(released) != 1 || released[0].WorkloadID != "wl-acquired" || released[0].Generation != 8 {
				t.Fatalf("released leases = %+v", released)
			}
			if _, releases := f.locks.snapshot(); releases != 1 {
				t.Fatalf("lock releases = %d, want 1", releases)
			}
		})
	}
}

func TestWorkspaceEngineLockStoreErrorIsUnavailable(t *testing.T) {
	f := newWorkspaceEngineFixture(t)
	f.locks.err = errors.New("lock store is unavailable")

	stream, err := f.host.Open(t.Context(), workspaceEngineJob(), []byte("engine"), time.Minute)
	if !errors.Is(err, ErrAIEngineUnavailable) || errors.Is(err, ErrEngineBusy) {
		t.Fatalf("open error = %v, want %v", err, ErrAIEngineUnavailable)
	}
	if stream != nil {
		t.Fatal("lock store failure returned a stream")
	}
	if leases, _ := f.activities.snapshot(); len(leases) != 0 {
		t.Fatalf("lock store failure acquired activity leases: %+v", leases)
	}
}

func TestWorkspaceEngineStreamMapsNodeUnavailable(t *testing.T) {
	stream := &workspaceEngineStream{
		session: &fakeWorkspaceEngineSession{readErr: nodeagent.ErrEngineUnavailable},
	}
	if _, err := stream.Read(make([]byte, 1)); !errors.Is(err, ErrAIEngineUnavailable) {
		t.Fatalf("read error = %v, want %v", err, ErrAIEngineUnavailable)
	}
}

func TestPersonalAppFailureContentAIEngineErrors(t *testing.T) {
	for _, tt := range []struct {
		name string
		err  error
		want string
	}{
		{"disabled", ErrAIEngineDisabled, "请先在工作区设置中启用 AI 引擎。"},
		{"unavailable", ErrAIEngineUnavailable, "当前工作区的 AI 引擎不可用，请稍后重试。"},
		{"busy", ErrEngineBusy, "工作区正在执行另一个 AI 任务，请稍后重试。"},
		{"not ready", ErrWorkspaceNotReady, "工作区正在启动，请稍后重试。"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := personalAppFailureContent(tt.err); got != tt.want {
				t.Fatalf("failure content = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestRunPersonalAppToolEngineRequiresToolModel(t *testing.T) {
	worker := &Worker{}
	if _, err := worker.runPersonalAppToolEngine(t.Context(), Job{}, qiyaoengine.Config{}); !errors.Is(err, ErrPersonalAppUnavailable) {
		t.Fatalf("tool engine error = %v, want %v", err, ErrPersonalAppUnavailable)
	}
}

type fakeWorkspaceEngineHost struct {
	mu     sync.Mutex
	calls  int
	source []byte
	budget time.Duration
	stream qiyaoengine.Stream
	err    error
}

func (h *fakeWorkspaceEngineHost) Open(
	_ context.Context, _ Job, source []byte, budget time.Duration,
) (qiyaoengine.Stream, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.calls++
	h.source = append([]byte(nil), source...)
	h.budget = budget
	if h.err != nil {
		return nil, h.err
	}
	return h.stream, nil
}

func (h *fakeWorkspaceEngineHost) snapshot() (int, []byte, time.Duration) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.calls, append([]byte(nil), h.source...), h.budget
}

// workspaceEngineToolModel satisfies both ChatModel and personalAppToolModel so
// NewWorker registers the 七曜AI引擎 path.
type workspaceEngineToolModel struct {
	*fakeModel
	mu        sync.Mutex
	completes int
}

func (m *workspaceEngineToolModel) ForToolRun(context.Context, string, string, string) (dialogofficial.ToolRun, error) {
	return dialogofficial.ToolRun{
		ModelID: "fixture",
		Complete: func(context.Context, int, json.RawMessage, json.RawMessage) (dialogofficial.ToolTurn, error) {
			m.mu.Lock()
			defer m.mu.Unlock()
			m.completes++
			return dialogofficial.ToolTurn{Text: "must not run", Model: "fixture", Finish: "stop"}, nil
		},
	}, nil
}

func (m *workspaceEngineToolModel) completionCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.completes
}

func TestWorkspaceEngineWorkerUsesHost(t *testing.T) {
	store := &personalAppQueue{fakeStore: &fakeStore{
		history: []Message{{Role: "user", Content: "做一个个人记账应用"}},
	}}
	model := &workspaceEngineToolModel{fakeModel: &fakeModel{}}
	host := &fakeWorkspaceEngineHost{err: ErrAIEngineDisabled}
	worker, err := NewWorker(WorkerConfig{
		Store: store, Directory: activeDirectory(), Volumes: nodeagent.NewFakeVolumes(),
		Model: model, NodeID: "node-1", PersonalAppDrafts: &fakeDraftWriter{},
		QiyaoAIEngineEnabled: true, AIEngineMode: "workspace", EngineHost: host,
		MaxRuntime: 2 * time.Second,
	})
	if err != nil {
		t.Fatalf("NewWorker: %v", err)
	}

	_, err = worker.executePersonalApp(t.Context(), testPersonalAppJob())
	if !errors.Is(err, ErrAIEngineDisabled) {
		t.Fatalf("build error = %v, want %v", err, ErrAIEngineDisabled)
	}
	if got := personalAppFailureContent(err); got != "请先在工作区设置中启用 AI 引擎。" {
		t.Fatalf("failure content = %q", got)
	}
	calls, source, budget := host.snapshot()
	if calls != 1 {
		t.Fatalf("engine host calls = %d, want 1", calls)
	}
	if len(source) == 0 {
		t.Fatal("engine host received no source")
	}
	if budget != 2*time.Second {
		t.Fatalf("engine budget = %s, want 2s", budget)
	}
	if model.completionCount() != 0 || model.callCount() != 0 {
		t.Fatalf("model ran despite the unavailable workspace engine: %d completions, %d calls",
			model.completionCount(), model.callCount())
	}
}

func TestWorkspaceEngineWorkerRequiresHost(t *testing.T) {
	_, err := NewWorker(WorkerConfig{
		Store: &personalAppQueue{fakeStore: &fakeStore{}}, Directory: activeDirectory(),
		Volumes: nodeagent.NewFakeVolumes(), Model: &workspaceEngineToolModel{fakeModel: &fakeModel{}},
		NodeID: "node-1", PersonalAppDrafts: &fakeDraftWriter{},
		QiyaoAIEngineEnabled: true, AIEngineMode: "workspace",
	})
	if err == nil {
		t.Fatal("workspace engine mode was accepted without an engine host")
	}
}
