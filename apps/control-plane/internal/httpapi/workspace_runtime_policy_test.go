package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sort"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/terminal"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/deos/control-plane/internal/webaccess"
	"github.com/deos/control-plane/internal/workspace"
)

type stubWebPageFetcher struct {
	page webaccess.Page
}

func (s stubWebPageFetcher) Fetch(context.Context, string, string) (webaccess.Page, error) {
	return s.page, nil
}

type networkPolicyTestRuntime struct {
	workspaceFenceTestRuntime
	failFence bool
	backend   string
}

func (n *networkPolicyTestRuntime) GetNode(context.Context) (nodeagent.NodeInfo, error) {
	return nodeagent.NodeInfo{NodeID: "node-a", Backend: n.backend, WorkspaceGenerationFence: true}, nil
}

func (n *networkPolicyTestRuntime) FenceWorkspaceGeneration(context.Context, string, string, int64) error {
	if n.failFence {
		return errors.New("node went offline after the preflight")
	}
	return nil
}

type cancelAfterWorkspacePolicySave struct {
	*store.Postgres
	cancel context.CancelFunc
}

func (s cancelAfterWorkspacePolicySave) SetWorkspaceRuntimePolicy(ctx context.Context, orgID, workspaceID, actorID string, input workspace.RuntimePolicy) (workspace.RuntimePolicy, error) {
	saved, err := s.Postgres.SetWorkspaceRuntimePolicy(ctx, orgID, workspaceID, actorID, input)
	if err == nil {
		s.cancel()
	}
	return saved, err
}

func TestPostgresWorkspaceRuntimePolicyAPI(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}
	st := store.NewPostgres(appPool)
	team, _, err := st.EnsureTeamWorkspace(ctx, demoOrgID, desktopUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := ownerPool.Exec(context.Background(), "DELETE FROM workspaces WHERE id=$1", team.ID); err != nil {
			t.Error(err)
		}
	})
	if _, err := st.AddWorkspaceMember(ctx, demoOrgID, team.ID, desktopUserID, viewerID, domain.WorkspaceMemberRoleMember); err != nil {
		t.Fatal(err)
	}
	manager := auth.NewManager(testSecret, time.Hour)
	router := NewRouter(slog.Default(), st, manager, internalToken, 12, "http://127.0.0.1:9")
	path := "/v1/orgs/" + demoOrgID + "/workspaces/" + team.ID + "/runtime-policy"
	owner := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	member := issueWorkspaceToken(t, manager, viewerID, demoOrgID, "viewer")
	other := issueWorkspaceToken(t, manager, "00000000-0000-0000-0000-000000000011", otherOrgID, "owner")
	var defaults workspace.RuntimePolicy
	reply := doJSON(t, router, http.MethodGet, path, owner, "", nil)
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &defaults) != nil ||
		defaults.IdleTimeoutSeconds != nil || defaults.NetworkMode != workspace.NetworkDeployment || defaults.Revision != 0 ||
		!defaults.WebAccessEnabled {
		t.Fatalf("default policy = %d: %s", reply.Code, reply.Body.String())
	}
	var unconfiguredView workspacePolicyView
	if json.Unmarshal(reply.Body.Bytes(), &unconfiguredView) != nil || unconfiguredView.WebAccessAvailable {
		t.Fatalf("deployment without a fetcher advertised web access: %s", reply.Body.String())
	}
	seconds := 30
	input := workspace.RuntimePolicy{IdleTimeoutSeconds: &seconds, NetworkMode: workspace.NetworkDeployment, WebAccessEnabled: true}
	for _, tc := range []struct {
		label, method, bearer string
		body                  any
		want                  int
	}{
		{"member can view", http.MethodGet, member, nil, http.StatusOK},
		{"member cannot update", http.MethodPut, member, input, http.StatusForbidden},
		{"no cross-tenant read", http.MethodGet, other, nil, http.StatusForbidden},
		{"unconfigured auto-idle", http.MethodPut, owner, input, http.StatusServiceUnavailable},
		{"manual can remain in use", http.MethodPut, owner, defaults, http.StatusOK},
	} {
		t.Run(tc.label, func(t *testing.T) {
			result := doJSON(t, router, tc.method, path, tc.bearer, "", tc.body)
			if result.Code != tc.want {
				t.Fatalf("policy result = %d, want %d: %s", result.Code, tc.want, result.Body.String())
			}
		})
	}

	runtime := workspaceFenceTestRuntime{nodeagent.NewFakeRuntime("node-a")}
	configured := NewRouter(slog.Default(), st, manager, internalToken, 12, "http://127.0.0.1:9",
		WithWorkspaceRuntime(runtime, nodeagent.NewFakeVolumes(), workspace.DefaultInteractiveProfile("img"), "node-a", ""),
		WithWorkspaceIdleConfigured(true),
		WithWebAccess(stubWebPageFetcher{page: webaccess.Page{URL: "https://example.com/"}}, false, 1<<20))
	memberPolicy := doJSON(t, configured, http.MethodGet, path, member, "", nil)
	var view workspacePolicyView
	if memberPolicy.Code != http.StatusOK || json.Unmarshal(memberPolicy.Body.Bytes(), &view) != nil ||
		view.CanManage || !view.IdleAvailable || !view.WebAccessAvailable {
		t.Fatalf("member policy view = %d: %s", memberPolicy.Code, memberPolicy.Body.String())
	}

	partialWeb := map[string]any{"webAccessEnabled": false, "revision": 0}
	reply = doJSON(t, configured, http.MethodPut, path, owner, "", partialWeb)
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &view) != nil ||
		view.WebAccessEnabled || view.IdleTimeoutSeconds != nil || view.NetworkMode != workspace.NetworkDeployment ||
		view.Revision != 1 {
		t.Fatalf("partial web access update changed unrelated fields: %d %s", reply.Code, reply.Body.String())
	}
	codes := make(chan int, 2)
	for _, n := range []int{30, 60} {
		go func() {
			input := workspace.RuntimePolicy{IdleTimeoutSeconds: &n, NetworkMode: workspace.NetworkDeployment, WebAccessEnabled: true, Revision: 1}
			codes <- doJSON(t, configured, http.MethodPut, path, owner, "", input).Code
		}()
	}
	codesSeen := []int{<-codes, <-codes}
	sort.Ints(codesSeen)
	if codesSeen[0] != http.StatusOK || codesSeen[1] != http.StatusConflict {
		t.Fatalf("concurrent policy revisions = %v", codesSeen)
	}
	reply = doJSON(t, configured, http.MethodGet, path, owner, "", nil)
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &view) != nil ||
		view.Revision != 2 || view.IdleTimeoutSeconds == nil || !view.CanManage || !view.IdleAvailable ||
		!view.WebAccessEnabled {
		t.Fatalf("saved runtime policy = %d: %s", reply.Code, reply.Body.String())
	}
	switchToManual := workspace.RuntimePolicy{NetworkMode: workspace.NetworkDeployment, Revision: 2, WebAccessEnabled: true}
	reply = doJSON(t, router, http.MethodPut, path, owner, "", switchToManual)
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &view) != nil ||
		view.Revision != 3 || view.IdleTimeoutSeconds != nil || view.IdleAvailable {
		t.Fatalf("manual recovery when scheduler unavailable = %d: %s", reply.Code, reply.Body.String())
	}

	profile := workspace.DefaultInteractiveProfile("img")
	shared, err := workspace.ApplyNetworkConfig(profile, "shared", "")
	if err != nil {
		t.Fatal(err)
	}
	networkRuntime := &networkPolicyTestRuntime{
		workspaceFenceTestRuntime: workspaceFenceTestRuntime{nodeagent.NewFakeRuntime("node-a")},
		backend:                   "nerdctl",
	}
	hub := terminal.NewHub()
	volumes := nodeagent.NewFakeVolumes()
	makeRouter := func(st store.Store, profile workspace.Profile) http.Handler {
		return NewRouter(slog.Default(), st, manager, internalToken, 12, "http://127.0.0.1:9",
			WithWorkspaceRuntime(networkRuntime, volumes, profile, "node-a", ""), WithTerminalHub(hub))
	}
	sharedRouter := makeRouter(st, shared)
	private := workspace.RuntimePolicy{NetworkMode: workspace.NetworkPrivate, Revision: 3, WebAccessEnabled: true}
	if reply := doJSON(t, sharedRouter, http.MethodPut, path, owner, "", private); reply.Code != http.StatusServiceUnavailable {
		t.Fatalf("shared network accepted narrowing: %d %s", reply.Code, reply.Body.String())
	}

	profile, err = workspace.ApplyNetworkConfig(profile, "isolated", "10.20.0.0/16:tcp:8080,192.0.2.15/32:tcp:8080")
	if err != nil {
		t.Fatal(err)
	}
	networkRouter := makeRouter(st, profile)
	networkRuntime.backend = "process"
	reply = doJSON(t, networkRouter, http.MethodGet, path, owner, "", nil)
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &view) != nil || len(view.NetworkModes) != 0 {
		t.Fatalf("process backend offered network overrides: %d %s", reply.Code, reply.Body.String())
	}
	if reply := doJSON(t, networkRouter, http.MethodPut, path, owner, "", private); reply.Code != http.StatusServiceUnavailable {
		t.Fatalf("process backend accepted a container network update: %d %s", reply.Code, reply.Body.String())
	}
	networkRuntime.backend = "nerdctl"
	workspacePath := "/v1/orgs/" + demoOrgID + "/workspaces/" + team.ID
	started := doJSON(t, networkRouter, http.MethodPost, workspacePath+"/start", owner, "", nil)
	var original domain.Workspace
	if started.Code != http.StatusOK || json.Unmarshal(started.Body.Bytes(), &original) != nil ||
		original.ObservedState != domain.WorkspaceObservedReady {
		t.Fatalf("prepare running workload: %d %s", started.Code, started.Body.String())
	}
	ticketReply := doJSON(t, networkRouter, http.MethodPost, workspacePath+"/terminal-sessions", owner, "", nil)
	var ticket terminalLifecycleTicket
	if ticketReply.Code != http.StatusCreated || json.Unmarshal(ticketReply.Body.Bytes(), &ticket) != nil {
		t.Fatalf("prepare existing terminal: HTTP %d", ticketReply.Code)
	}
	networkRuntime.failFence = true
	reply = doJSON(t, networkRouter, http.MethodPut, path, owner, "", private)
	if reply.Code != http.StatusAccepted || json.Unmarshal(reply.Body.Bytes(), &view) != nil ||
		view.NetworkStatus != "pending" || view.NetworkMode != workspace.NetworkPrivate || view.Revision != 4 {
		t.Fatalf("node outage claimed policy applied: %d %s", reply.Code, reply.Body.String())
	}
	if _, err := hub.ClaimByToken(ticket.ID, ticket.Token, func() {}); err == nil {
		t.Fatal("pre-policy terminal ticket survived newer network generation")
	}
	pending, err := st.GetWorkspace(ctx, demoOrgID, team.ID)
	if err != nil || pending.Generation != original.Generation+1 || pending.WorkloadID != original.WorkloadID || pending.VolumeID != original.VolumeID {
		t.Fatalf("network transition changed resource identity or failed to advance generation: %+v, %v", pending, err)
	}
	networkRuntime.failFence = false
	private.Revision = 4
	reply = doJSON(t, networkRouter, http.MethodPut, path, owner, "", private)
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &view) != nil ||
		view.NetworkStatus != "applied" || view.Revision != 4 {
		t.Fatalf("retry failed to confirm the same generation: %d %s", reply.Code, reply.Body.String())
	}
	running, err := networkRuntime.GetWorkload(ctx, original.WorkloadID, demoOrgID)
	if err != nil || running.Spec.Container == nil || running.Spec.Container.NetworkPolicy == nil {
		t.Fatalf("node policy is missing after confirmation: %v", err)
	}
	if rules := running.Spec.Container.NetworkPolicy.Egress; len(rules) != 1 || rules[0].CIDR != "10.20.0.0/16" {
		t.Fatalf("confirmed network includes unexpected rules: %+v", rules)
	}

	requestCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	disabled := workspace.RuntimePolicy{NetworkMode: workspace.NetworkDisabled, Revision: 4, WebAccessEnabled: true}
	payload, err := json.Marshal(disabled)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequestWithContext(requestCtx, http.MethodPut, path, bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+owner)
	makeRouter(cancelAfterWorkspacePolicySave{Postgres: st, cancel: cancel}, profile).ServeHTTP(httptest.NewRecorder(), req)
	confirmed, err := st.GetWorkspaceRuntimePolicy(ctx, demoOrgID, team.ID)
	if err != nil || requestCtx.Err() == nil || confirmed.NetworkPending || confirmed.Revision != 5 ||
		confirmed.NetworkMode != workspace.NetworkDisabled {
		t.Fatalf("committed network update was abandoned on client disconnect: %+v, %v", confirmed, err)
	}

	partialIdle := map[string]any{"idleTimeoutSeconds": 30, "revision": 5}
	reply = doJSON(t, configured, http.MethodPut, path, owner, "", partialIdle)
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &view) != nil ||
		view.IdleTimeoutSeconds == nil || *view.IdleTimeoutSeconds != 30 ||
		view.NetworkMode != workspace.NetworkDisabled || !view.WebAccessEnabled || view.Revision != 6 {
		t.Fatalf("partial idle update changed unrelated fields: %d %s", reply.Code, reply.Body.String())
	}

	webDisabled := NewRouter(slog.Default(), st, manager, internalToken, 12, "http://127.0.0.1:9",
		WithWebAccess(stubWebPageFetcher{page: webaccess.Page{URL: "https://example.com/"}}, true, 1<<20))
	disabledView := doJSON(t, webDisabled, http.MethodGet, path, owner, "", nil)
	if disabledView.Code != http.StatusOK || json.Unmarshal(disabledView.Body.Bytes(), &view) != nil ||
		view.WebAccessAvailable || !view.WebAccessEnabled {
		t.Fatalf("disabled deployment policy view = %d: %s", disabledView.Code, disabledView.Body.String())
	}
	// 全量回显已存储的 true 不是一次真实迁移，停用的部署上必须照常成功并保留其他字段。
	reply = doJSON(t, webDisabled, http.MethodPut, path, owner, "",
		map[string]any{"webAccessEnabled": true, "idleTimeoutSeconds": 30, "networkMode": string(workspace.NetworkDisabled), "revision": 6})
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &view) != nil ||
		!view.WebAccessEnabled || view.IdleTimeoutSeconds == nil || *view.IdleTimeoutSeconds != 30 ||
		view.NetworkMode != workspace.NetworkDisabled || view.Revision != 6 {
		t.Fatalf("disabled deployment rejected an echo of the stored web switch: %d %s", reply.Code, reply.Body.String())
	}
	// 先显式停用（真实迁移，允许），revision 递增到 7。
	reply = doJSON(t, webDisabled, http.MethodPut, path, owner, "", map[string]any{"webAccessEnabled": false, "revision": 6})
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &view) != nil ||
		view.WebAccessEnabled || view.Revision != 7 {
		t.Fatalf("disabled deployment rejected an explicit opt-out: %d %s", reply.Code, reply.Body.String())
	}
	// 已停用后再请求开启才是一次真实的停用到开启迁移，停用的部署必须拒绝。
	reply = doJSON(t, webDisabled, http.MethodPut, path, owner, "", map[string]any{"webAccessEnabled": true, "revision": 7})
	var errorBody struct {
		Code string `json:"code"`
	}
	if reply.Code != http.StatusServiceUnavailable || json.Unmarshal(reply.Body.Bytes(), &errorBody) != nil ||
		errorBody.Code != "WEB_ACCESS_UNAVAILABLE" {
		t.Fatalf("disabled deployment accepted a web access transition: %d %s", reply.Code, reply.Body.String())
	}
	// 修订号校验先于网页开关校验：陈旧修订仍返回 409，而非 503。
	stale := doJSON(t, webDisabled, http.MethodPut, path, owner, "", map[string]any{"webAccessEnabled": true, "revision": 6})
	if stale.Code != http.StatusConflict {
		t.Fatalf("stale revision on disabled deployment = %d, want 409: %s", stale.Code, stale.Body.String())
	}
	if reply := doJSON(t, webDisabled, http.MethodPut, path, owner, "", map[string]any{"revision": 7}); reply.Code != http.StatusOK {
		t.Fatalf("disabled deployment rejected a policy update without a web switch: %d %s", reply.Code, reply.Body.String())
	}

	reply = doJSON(t, sharedRouter, http.MethodPost, workspacePath+"/stop", owner, "", nil)
	var stopped domain.Workspace
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &stopped) != nil ||
		stopped.ObservedState != domain.WorkspaceObservedStopped || stopped.WorkloadID != original.WorkloadID || stopped.VolumeID != original.VolumeID {
		t.Fatalf("shared deployment could not stop a previously isolated workspace: %d %s", reply.Code, reply.Body.String())
	}
}

// aiEnginePolicyStore 在内存存储之上提供可写的运行时策略，避免 AI 引擎接口
// 用例依赖 PostgreSQL；修订号只在字段真实变化时递增，与 Postgres 实现一致。
type aiEnginePolicyStore struct {
	*store.Memory
	policy workspace.RuntimePolicy
}

func (s *aiEnginePolicyStore) GetWorkspaceRuntimePolicy(context.Context, string, string) (workspace.RuntimePolicy, error) {
	return s.policy, nil
}

func (s *aiEnginePolicyStore) SetWorkspaceRuntimePolicy(
	_ context.Context, _, _, _ string, policy workspace.RuntimePolicy,
) (workspace.RuntimePolicy, error) {
	saved := policy
	if saved.IdleTimeoutSeconds != s.policy.IdleTimeoutSeconds ||
		saved.NetworkMode != s.policy.NetworkMode ||
		saved.WebAccessEnabled != s.policy.WebAccessEnabled ||
		saved.AIEngineEnabled != s.policy.AIEngineEnabled {
		saved.Revision = s.policy.Revision + 1
	}
	s.policy = saved
	return saved, nil
}

func newAIEnginePolicyRouter(t *testing.T, st *aiEnginePolicyStore, mode string) (http.Handler, string) {
	t.Helper()
	manager := auth.NewManager(testSecret, time.Hour)
	router := NewRouter(slog.Default(), st, manager, internalToken, 12, "http://127.0.0.1:9",
		WithAIEngineMode(mode))
	token := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	return router, token
}

func TestWorkspaceAIEngineOnlyAvailableInWorkspaceMode(t *testing.T) {
	ctx := t.Context()
	memory := store.NewMemory()
	ws, _, err := memory.EnsurePersonalWorkspace(ctx, demoOrgID, desktopUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	st := &aiEnginePolicyStore{Memory: memory}
	router, token := newAIEnginePolicyRouter(t, st, "worker")
	path := "/v1/orgs/" + demoOrgID + "/workspaces/" + ws.ID + "/runtime-policy"

	reply := doJSON(t, router, http.MethodGet, path, token, "", nil)
	var view workspacePolicyView
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &view) != nil || view.AIEngineAvailable {
		t.Fatalf("worker mode advertised the workspace AI engine: %d %s", reply.Code, reply.Body.String())
	}

	reply = doJSON(t, router, http.MethodPut, path, token, "", map[string]any{
		"aiEngineEnabled": true, "revision": 0,
	})
	var errorBody struct {
		Code string `json:"code"`
	}
	if reply.Code != http.StatusServiceUnavailable || json.Unmarshal(reply.Body.Bytes(), &errorBody) != nil ||
		errorBody.Code != "AI_ENGINE_UNAVAILABLE" {
		t.Fatalf("worker mode accepted an AI engine enable: %d %s", reply.Code, reply.Body.String())
	}
}

func TestWorkspaceAIEngineTogglePersists(t *testing.T) {
	ctx := t.Context()
	memory := store.NewMemory()
	ws, _, err := memory.EnsurePersonalWorkspace(ctx, demoOrgID, desktopUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	st := &aiEnginePolicyStore{Memory: memory}
	router, token := newAIEnginePolicyRouter(t, st, "workspace")
	path := "/v1/orgs/" + demoOrgID + "/workspaces/" + ws.ID + "/runtime-policy"

	reply := doJSON(t, router, http.MethodGet, path, token, "", nil)
	var view workspacePolicyView
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &view) != nil || !view.AIEngineAvailable ||
		view.AIEngineEnabled {
		t.Fatalf("initial policy = %d %s", reply.Code, reply.Body.String())
	}

	reply = doJSON(t, router, http.MethodPut, path, token, "", map[string]any{
		"aiEngineEnabled": true, "revision": 0,
	})
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &view) != nil ||
		!view.AIEngineEnabled || view.Revision != 1 {
		t.Fatalf("enable AI engine = %d %s", reply.Code, reply.Body.String())
	}
	if !st.policy.AIEngineEnabled {
		t.Fatal("enable was not persisted")
	}

	reply = doJSON(t, router, http.MethodPut, path, token, "", map[string]any{
		"aiEngineEnabled": false, "revision": 1,
	})
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &view) != nil ||
		view.AIEngineEnabled || view.Revision != 2 {
		t.Fatalf("disable AI engine = %d %s", reply.Code, reply.Body.String())
	}
	if st.policy.AIEngineEnabled {
		t.Fatal("disable was not persisted")
	}
}

func TestWorkspaceAIEngineRejectsTeamWorkspace(t *testing.T) {
	ctx := t.Context()
	memory := store.NewMemory()
	ws, _, err := memory.EnsureTeamWorkspace(ctx, demoOrgID, desktopUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	st := &aiEnginePolicyStore{Memory: memory}
	router, token := newAIEnginePolicyRouter(t, st, "workspace")
	path := "/v1/orgs/" + demoOrgID + "/workspaces/" + ws.ID + "/runtime-policy"

	reply := doJSON(t, router, http.MethodGet, path, token, "", nil)
	var view workspacePolicyView
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &view) != nil || view.AIEngineAvailable {
		t.Fatalf("team workspace advertised the AI engine: %d %s", reply.Code, reply.Body.String())
	}

	reply = doJSON(t, router, http.MethodPut, path, token, "", map[string]any{
		"aiEngineEnabled": true, "revision": 0,
	})
	var errorBody struct {
		Code string `json:"code"`
	}
	if reply.Code != http.StatusBadRequest || json.Unmarshal(reply.Body.Bytes(), &errorBody) != nil ||
		errorBody.Code != "VALIDATION_ERROR" {
		t.Fatalf("team workspace accepted an AI engine enable: %d %s", reply.Code, reply.Body.String())
	}
}

func TestWorkspaceAIEngineEchoesStoredValue(t *testing.T) {
	ctx := t.Context()
	memory := store.NewMemory()
	ws, _, err := memory.EnsurePersonalWorkspace(ctx, demoOrgID, desktopUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	st := &aiEnginePolicyStore{Memory: memory, policy: workspace.RuntimePolicy{
		NetworkMode: workspace.NetworkDeployment, WebAccessEnabled: true, AIEngineEnabled: true,
	}}
	router, token := newAIEnginePolicyRouter(t, st, "off")
	path := "/v1/orgs/" + demoOrgID + "/workspaces/" + ws.ID + "/runtime-policy"

	reply := doJSON(t, router, http.MethodPut, path, token, "", map[string]any{
		"aiEngineEnabled": true, "revision": 0,
	})
	var view workspacePolicyView
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &view) != nil || !view.AIEngineEnabled {
		t.Fatalf("off mode rejected an echo of the stored AI engine switch: %d %s", reply.Code, reply.Body.String())
	}
}
