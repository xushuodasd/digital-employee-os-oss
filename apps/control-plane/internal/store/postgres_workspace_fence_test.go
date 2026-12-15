package store

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/deos/control-plane/internal/workspace"
)

func TestPostgresWorkspaceNodeMutationFollowsLatestGeneration(t *testing.T) {
	st, pool, _ := setupPostgres(t)
	for _, oldAction := range []string{"create", "start", "stop"} {
		t.Run(oldAction, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
			defer cancel()
			ws, candidate := idleRunningWorkspace(t, st, pool)
			node := &orderedWorkspaceNode{
				runtime: nodeagent.NewFakeRuntime("fence-node"), block: oldAction,
				entered: make(chan struct{}), release: make(chan struct{}),
			}
			client, err := nodeagent.NewClient("http://fixture.invalid", "", &http.Client{Transport: workspaceNodeTransport{node}})
			if err != nil {
				t.Fatal(err)
			}
			volumes := nodeagent.NewFakeVolumes()
			first := &workspace.Reconciler{Store: st, Runtime: client, Volumes: volumes}
			second := &workspace.Reconciler{Store: NewPostgres(pool), Runtime: client, Volumes: volumes}
			want := domain.WorkspaceDesiredStopped
			if oldAction != "create" {
				if _, err := first.Reconcile(ctx, ws.OrgID, ws.ID); err != nil {
					t.Fatal(err)
				}
			}
			if oldAction == "start" {
				if _, err := node.runtime.StopWorkload(ctx, ws.ID, ws.OrgID); err != nil {
					t.Fatal(err)
				}
			}
			if oldAction == "stop" {
				want = domain.WorkspaceDesiredRunning
				setWorkspaceIdleFixture(t, pool, ws, `
					UPDATE workspaces SET last_activity_at = clock_timestamp() - interval '1 minute'
					WHERE org_id = $1 AND id = $2
				`)
				if _, claimed, err := st.TryStopIdleWorkspace(ctx, candidate, time.Minute); err != nil || !claimed {
					t.Fatalf("claim old stop = %t, %v", claimed, err)
				}
			}
			oldCtx, abandon := context.WithCancel(ctx)
			defer abandon()
			exited := make(chan struct{})
			go func() {
				defer close(exited)
				_, _ = first.Reconcile(oldCtx, ws.OrgID, ws.ID)
			}()
			var releaseOnce sync.Once
			release := func() { releaseOnce.Do(func() { close(node.release) }) }
			defer release()
			select {
			case <-node.entered:
			case <-ctx.Done():
				t.Fatal("old reconciliation did not reach the node mutation")
			}
			secondIntent, err := st.SetWorkspaceDesiredState(ctx, ws.OrgID, ws.ID, testUserID, want)
			if err != nil {
				t.Fatal(err)
			}
			if want == domain.WorkspaceDesiredRunning {
				lease := workspace.ActivityLease{OrgID: ws.OrgID, WorkspaceID: ws.ID, WorkloadID: ws.ID,
					Generation: secondIntent.Generation, Kind: workspace.ActivityTerminal, ID: "new-terminal"}
				if _, err := st.AcquireWorkspaceActivity(ctx, lease, time.Minute); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := second.Reconcile(ctx, ws.OrgID, ws.ID); err != nil {
				t.Fatal(err)
			}
			// Abandon the old control-plane request before its already accepted
			// node request executes. It cannot perform a corrective reconcile.
			abandon()
			release()
			select {
			case <-exited:
			case <-ctx.Done():
				t.Fatal("old reconciliation did not finish")
			}
			item, err := st.GetWorkspace(ctx, ws.OrgID, ws.ID)
			if err != nil || item.Generation != secondIntent.Generation || item.DesiredState != want {
				t.Fatalf("persisted workspace = %+v, %v", item, err)
			}
			view, err := node.runtime.GetWorkload(ctx, ws.ID, ws.OrgID)
			if want == domain.WorkspaceDesiredRunning && (err != nil || view.Status != "running") {
				t.Fatalf("stale stop stranded a running intent with an active lease: %+v, %v", view, err)
			}
			if want == domain.WorkspaceDesiredStopped && err == nil && view.Status != "stopped" {
				t.Fatalf("stale %s left a confirmed stopped workspace live: %+v", oldAction, view)
			}
		})
	}
}

func TestPostgresWorkspaceRepeatedStartRefreshesActivity(t *testing.T) {
	st, pool, ctx := setupPostgres(t)
	ws, candidate := idleRunningWorkspace(t, st, pool)
	started, err := st.SetWorkspaceDesiredState(ctx, ws.OrgID, ws.ID, testUserID, domain.WorkspaceDesiredRunning)
	if err != nil || started.Generation != ws.Generation {
		t.Fatalf("repeated Start changed the generation: %+v, %v", started, err)
	}
	if _, claimed, err := st.TryStopIdleWorkspace(ctx, candidate, time.Minute); err != nil || claimed {
		t.Fatalf("idle stop took a workspace immediately after explicit Start: %t, %v", claimed, err)
	}
}

func TestPostgresWorkspaceLegacyNodeOnlyReconcilesManualPolicy(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	ws, _, err := st.EnsureTeamWorkspace(ctx, testOrgID, testUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.SetWorkspaceDesiredState(ctx, ws.OrgID, ws.ID, testUserID, domain.WorkspaceDesiredRunning); err != nil {
		t.Fatal(err)
	}
	node := &orderedWorkspaceNode{runtime: nodeagent.NewFakeRuntime("legacy-node")}
	client, err := nodeagent.NewClient("http://fixture.invalid", "", &http.Client{Transport: workspaceNodeTransport{node}})
	if err != nil {
		t.Fatal(err)
	}
	reconciler := &workspace.Reconciler{Store: st, Runtime: client, Volumes: nodeagent.NewFakeVolumes()}
	running, err := reconciler.Reconcile(ctx, ws.OrgID, ws.ID)
	if err != nil || running.ObservedState != domain.WorkspaceObservedReady {
		t.Fatalf("upgraded node rejected an existing manual workspace: %+v %v", running, err)
	}
	if node.fenceCalls != 0 {
		t.Fatalf("ordinary manual workspace published a fence against an upgraded node")
	}
	manual, err := st.SetWorkspaceRuntimePolicy(ctx, ws.OrgID, ws.ID, testUserID, workspace.RuntimePolicy{
		NetworkMode: workspace.NetworkDeployment, WebAccessEnabled: true,
	})
	if err != nil || manual.Revision != 0 {
		t.Fatalf("saving the existing manual policy turned on fencing: %+v %v", manual, err)
	}
	seconds := 15
	optedIn, err := st.SetWorkspaceRuntimePolicy(ctx, ws.OrgID, ws.ID, testUserID, workspace.RuntimePolicy{
		IdleTimeoutSeconds: &seconds, NetworkMode: workspace.NetworkDeployment, WebAccessEnabled: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := reconciler.Reconcile(ctx, ws.OrgID, ws.ID); err != nil || node.fenceCalls != 1 {
		t.Fatalf("opted-in workspace did not publish a fence: %v", err)
	}
	if _, err := st.SetWorkspaceRuntimePolicy(ctx, ws.OrgID, ws.ID, testUserID, workspace.RuntimePolicy{
		NetworkMode: workspace.NetworkDeployment, Revision: optedIn.Revision, WebAccessEnabled: true,
	}); err != nil {
		t.Fatal(err)
	}
	node.legacy = true
	if _, err := st.SetWorkspaceDesiredState(ctx, ws.OrgID, ws.ID, testUserID, domain.WorkspaceDesiredStopped); err != nil {
		t.Fatal(err)
	}
	failed, err := reconciler.Reconcile(ctx, ws.OrgID, ws.ID)
	if err == nil || failed.ObservedState != domain.WorkspaceObservedError || node.runtime.Stops != 0 {
		t.Fatalf("legacy node accepted an unfenced stop after the workspace returned to manual: %+v %v", failed, err)
	}
}

func TestPostgresWorkspaceIdleDiscoveryPrioritizesOldestDueTime(t *testing.T) {
	st, pool, ctx := setupPostgres(t)
	track := workspaceIdleDiscoveryCleanup(t)
	retry, retryCandidate := idleRunningWorkspace(t, st, pool)
	track(retry.ID)
	if _, claimed, err := st.TryStopIdleWorkspace(ctx, retryCandidate, time.Millisecond); err != nil || !claimed {
		t.Fatalf("claim retry fixture = %t, %v", claimed, err)
	}
	setWorkspaceIdleFixture(t, pool, retry, `
		UPDATE workspaces SET idle_stop_retry_at = clock_timestamp() - interval '1 day'
		WHERE org_id = $1 AND id = $2
	`)
	first, _ := idleRunningWorkspace(t, st, pool)
	track(first.ID)
	second, _ := idleRunningWorkspace(t, st, pool)
	track(second.ID)
	// Make the higher UUID older so an ID-sort implementation always fails.
	if first.ID > second.ID {
		first, second = second, first
	}
	setWorkspaceIdleFixture(t, pool, second, `
		UPDATE workspaces SET last_activity_at = clock_timestamp() - interval '3 days'
		WHERE org_id = $1 AND id = $2
	`)
	candidates, err := st.ListWorkspaceIdleCandidates(ctx, testOrgID, 1)
	if err != nil || len(candidates) != 1 || candidates[0].WorkspaceID != second.ID {
		t.Fatalf("first candidate = %+v, %v, want oldest new stop %s", candidates, err, second.ID)
	}
}

func TestPostgresWorkspaceIdleDiscoveryIncludesOverdueRetryInFullBatch(t *testing.T) {
	st, pool, ctx := setupPostgres(t)
	track := workspaceIdleDiscoveryCleanup(t)
	retry, candidate := idleRunningWorkspace(t, st, pool)
	track(retry.ID)
	stopping, claimed, err := st.TryStopIdleWorkspace(ctx, candidate, time.Minute)
	if err != nil || !claimed {
		t.Fatalf("claim stop fixture = %t, %v", claimed, err)
	}
	setWorkspaceIdleFixture(t, pool, retry, `
		UPDATE workspaces SET observed_state = 'error', idle_stop_retry_at = clock_timestamp() - interval '1 day'
		WHERE org_id = $1 AND id = $2
	`)
	for range 50 {
		ws, _ := idleRunningWorkspace(t, st, pool)
		track(ws.ID)
	}
	candidates, err := st.ListWorkspaceIdleCandidates(ctx, testOrgID, 50)
	if err != nil || len(candidates) != 50 {
		t.Fatalf("full candidate batch has %d workspaces, %v", len(candidates), err)
	}
	if candidates[0].WorkspaceID != retry.ID || candidates[0].Generation != stopping.Generation {
		t.Fatalf("full batch delayed an overdue stop retry: first candidate = %+v, want %s at generation %d",
			candidates[0], retry.ID, stopping.Generation)
	}
}

func workspaceIdleDiscoveryCleanup(t *testing.T) func(string) {
	t.Helper()
	pool := testdb.Owner(t)
	var ids []string
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := pool.Exec(ctx, `DELETE FROM workspaces WHERE org_id = $1 AND id = ANY($2::uuid[])`, testOrgID, ids); err != nil {
			t.Errorf("delete disposable idle candidate fixtures: %v", err)
		}
	})
	return func(id string) { ids = append(ids, id) }
}

type workspaceNodeTransport struct{ handler http.Handler }

func (f workspaceNodeTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	return w.Result(), nil
}

// The fixture stalls a request before its runtime mutation and verifies the
// Control Plane's generation protocol while the real PostgreSQL store advances.
type orderedWorkspaceNode struct {
	runtime          *nodeagent.FakeRuntime
	block            string
	entered, release chan struct{}
	generation       int64
	fenceCalls       int
	mu               sync.Mutex
	legacy           bool
}

func (n *orderedWorkspaceNode) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	var id, action string
	org := r.URL.Query().Get("orgId")
	var spec nodeagent.WorkloadSpec
	switch len(parts) {
	case 2:
		if err := json.NewDecoder(r.Body).Decode(&spec); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		id, org, action = spec.ID, spec.OrgID, "create"
	case 3:
		id, action = parts[2], "get"
	case 4:
		id, action = parts[2], parts[3]
	}
	if action == n.block {
		close(n.entered)
		<-n.release
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if action == "workspace-generation" {
		n.fenceCalls++
		if n.legacy {
			w.WriteHeader(http.StatusNotFound)
			return
		}
	}
	if value := r.Header.Get("X-Deos-Workspace-Generation"); value != "" {
		generation, _ := strconv.ParseInt(value, 10, 64)
		if generation < n.generation {
			w.WriteHeader(http.StatusConflict)
			_, _ = w.Write([]byte(`{"code":"WORKSPACE_GENERATION_SUPERSEDED"}`))
			return
		}
		n.generation = generation
	}
	var view nodeagent.WorkloadView
	var err error
	ctx := context.Background()
	switch action {
	case "workspace-generation":
		w.WriteHeader(http.StatusNoContent)
		return
	case "create":
		view, err = n.runtime.CreateWorkload(ctx, spec)
	case "start":
		view, err = n.runtime.StartWorkload(ctx, id, org)
	case "stop":
		view, err = n.runtime.StopWorkload(ctx, id, org)
	default:
		view, err = n.runtime.GetWorkload(ctx, id, org)
	}
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	_ = json.NewEncoder(w).Encode(view)
}
