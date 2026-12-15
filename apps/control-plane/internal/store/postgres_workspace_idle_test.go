package store

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestPostgresWorkspaceWebAccess(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	ws, _, err := st.EnsureTeamWorkspace(ctx, testOrgID, testUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := st.GetWorkspaceRuntimePolicy(ctx, testOrgID, ws.ID)
	if err != nil || !policy.WebAccessEnabled || policy.Revision != 0 {
		t.Fatalf("default web access policy = %+v, %v", policy, err)
	}
	saved, err := st.SetWorkspaceRuntimePolicy(ctx, testOrgID, ws.ID, testUserID, workspace.RuntimePolicy{
		NetworkMode: workspace.NetworkDeployment, WebAccessEnabled: false,
	})
	if err != nil || saved.WebAccessEnabled || saved.Revision != 1 ||
		saved.NetworkMode != workspace.NetworkDeployment || saved.IdleTimeoutSeconds != nil {
		t.Fatalf("disabled web access policy = %+v, %v", saved, err)
	}
}

func TestPostgresWorkspaceIdlePolicyDefaults(t *testing.T) {
	st, pool, ctx := setupPostgres(t)
	ws, _, err := st.EnsureTeamWorkspace(ctx, testOrgID, testUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	err = db.WithTenant(ctx, pool, testOrgID, func(tx pgx.Tx) error {
		var timeout *int
		var mode string
		var revision int64
		if err := tx.QueryRow(ctx, `
			SELECT idle_timeout_seconds, runtime_network_mode, runtime_policy_revision
			FROM workspaces WHERE org_id = $1 AND id = $2
		`, testOrgID, ws.ID).Scan(&timeout, &mode, &revision); err != nil {
			return err
		}
		if timeout != nil || mode != "deployment" || revision != 0 {
			t.Fatalf("defaults = %v, %s, %d", timeout, mode, revision)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestPostgresWorkspaceIdlePolicyRevisionAndManager(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	ws, _, err := st.EnsureTeamWorkspace(ctx, testOrgID, testUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.AddWorkspaceMember(ctx, testOrgID, ws.ID, testUserID, testViewerID, domain.WorkspaceMemberRoleMember); err != nil {
		t.Fatal(err)
	}
	defaults, err := st.GetWorkspaceRuntimePolicy(ctx, testOrgID, ws.ID)
	if err != nil || defaults.IdleTimeoutSeconds != nil || defaults.NetworkMode != workspace.NetworkDeployment || defaults.Revision != 0 {
		t.Fatalf("existing workspace policy = %+v, %v", defaults, err)
	}
	seconds := 3
	policy := workspace.RuntimePolicy{IdleTimeoutSeconds: &seconds, NetworkMode: workspace.NetworkPrivate, WebAccessEnabled: true}
	if _, err := st.SetWorkspaceRuntimePolicy(ctx, testOrgID, ws.ID, testViewerID, policy); !errors.Is(err, ErrForbidden) {
		t.Fatalf("ordinary member policy change = %v", err)
	}
	zero := 0
	if _, err := st.SetWorkspaceRuntimePolicy(ctx, testOrgID, ws.ID, testUserID, workspace.RuntimePolicy{
		IdleTimeoutSeconds: &zero, NetworkMode: workspace.NetworkDeployment,
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("zero timeout = %v", err)
	}
	if _, err := st.SetWorkspaceRuntimePolicy(ctx, testOrgID, ws.ID, testUserID, workspace.RuntimePolicy{
		NetworkMode: "public",
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("invalid network mode = %v", err)
	}
	if _, err := st.GetWorkspaceRuntimePolicy(ctx, testOtherOrg, ws.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign tenant policy = %v", err)
	}
	saved, err := st.SetWorkspaceRuntimePolicy(ctx, testOrgID, ws.ID, testUserID, policy)
	if err != nil || saved.Revision != 1 || saved.NetworkMode != workspace.NetworkPrivate ||
		saved.IdleTimeoutSeconds == nil || *saved.IdleTimeoutSeconds != 3 {
		t.Fatalf("updated policy = %+v, %v", saved, err)
	}
	if _, err := st.SetWorkspaceRuntimePolicy(ctx, testOrgID, ws.ID, testUserID, policy); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale policy change = %v", err)
	}
	saved, err = st.SetWorkspaceRuntimePolicy(ctx, testOrgID, ws.ID, testUserID, workspace.RuntimePolicy{
		NetworkMode: workspace.NetworkDeployment, Revision: saved.Revision, WebAccessEnabled: true,
	})
	if err != nil || saved.IdleTimeoutSeconds != nil || saved.Revision != 2 {
		t.Fatalf("restored manual policy = %+v, %v", saved, err)
	}
}

func TestPostgresWorkspaceIdleActivityScopesAndExpiry(t *testing.T) {
	st, pool, _ := setupPostgres(t)
	ctx := t.Context()
	for _, kind := range []workspace.ActivityKind{workspace.ActivityTerminal, workspace.ActivityWeb, workspace.ActivityTask} {
		t.Run(string(kind), func(t *testing.T) {
			ws, candidate := idleRunningWorkspace(t, st, pool)
			lease := workspace.ActivityLease{
				OrgID: testOrgID, WorkspaceID: ws.ID, WorkloadID: ws.WorkloadID,
				Generation: ws.Generation, Kind: kind, ID: "same-consumer-id",
			}
			foreign := lease
			foreign.OrgID = testOtherOrg
			if _, err := st.AcquireWorkspaceActivity(ctx, foreign, time.Minute); !errors.Is(err, ErrNotFound) {
				t.Fatalf("foreign lease = %v", err)
			}
			if _, err := st.AcquireWorkspaceActivity(ctx, lease, time.Minute); err != nil {
				t.Fatal(err)
			}
			setWorkspaceIdleFixture(t, pool, ws, `
				UPDATE workspaces SET last_activity_at = clock_timestamp() - interval '1 minute'
				WHERE org_id = $1 AND id = $2
			`)
			if _, claimed, err := st.TryStopIdleWorkspace(ctx, candidate, time.Minute); err != nil || claimed {
				t.Fatalf("stop with active %s = %t, %v", kind, claimed, err)
			}
			setWorkspaceIdleFixture(t, pool, ws, `
				UPDATE workspace_activity_leases SET expires_at = clock_timestamp() - interval '1 second'
				WHERE org_id = $1 AND workspace_id = $2
			`)
			if err := st.RenewWorkspaceActivity(ctx, lease, time.Minute); !errors.Is(err, ErrConflict) {
				t.Fatalf("renew expired lease = %v", err)
			}
			if err := db.WithTenant(ctx, pool, testOrgID, func(tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `
					INSERT INTO workspace_activity_leases
						(org_id, workspace_id, workload_id, generation, kind, activity_id, expires_at)
					VALUES ($1, $2, $3, $4::bigint - 1, 'terminal', 'old-generation', clock_timestamp() + interval '1 hour'),
					       ($1, $2, 'other-workload', $4, 'task', 'disjoint', clock_timestamp() + interval '1 hour')
				`, testOrgID, ws.ID, ws.WorkloadID, ws.Generation)
				return err
			}); err != nil {
				t.Fatal(err)
			}
			stopping, claimed, err := st.TryStopIdleWorkspace(ctx, candidate, time.Minute)
			if err != nil || !claimed || stopping.DesiredState != domain.WorkspaceDesiredStopped ||
				stopping.Generation != ws.Generation+1 || stopping.WorkloadID != ws.WorkloadID || stopping.VolumeID != ws.VolumeID {
				t.Fatalf("expired, stale and disjoint leases blocked idle intent or changed its identity: %+v %t %v", stopping, claimed, err)
			}
		})
	}
}

func TestPostgresWorkspaceIdleClaimUsesCurrentActivityAndGeneration(t *testing.T) {
	st, pool, _ := setupPostgres(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	ws, candidate := idleRunningWorkspace(t, st, pool)
	lease := workspace.ActivityLease{
		OrgID: ws.OrgID, WorkspaceID: ws.ID, WorkloadID: ws.WorkloadID,
		Generation: ws.Generation, Kind: workspace.ActivityTerminal, ID: "concurrent-terminal",
	}
	activityResult, claimResult := make(chan error, 1), make(chan error, 1)
	withLockedIdleWorkspace(t, ctx, pool, ws, func() error {
		go func() {
			_, err := st.AcquireWorkspaceActivity(ctx, lease, time.Minute)
			activityResult <- err
		}()
		if err := waitForWorkspaceIdleLocks(ctx, pool, 1); err != nil {
			return err
		}
		go func() {
			_, claimed, err := st.TryStopIdleWorkspace(ctx, candidate, time.Minute)
			if claimed {
				err = errors.New("stop claimed despite concurrent lease")
			}
			claimResult <- err
		}()
		return waitForWorkspaceIdleLocks(ctx, pool, 2)
	})
	if err := <-activityResult; err != nil {
		t.Fatal(err)
	}
	if err := <-claimResult; err != nil {
		t.Fatal(err)
	}
	if err := st.RenewWorkspaceActivity(ctx, lease, time.Minute); err != nil {
		t.Fatalf("renew current lease: %v", err)
	}
	if _, err := st.SetWorkspaceDesiredState(ctx, ws.OrgID, ws.ID, testUserID, domain.WorkspaceDesiredStopped); err != nil {
		t.Fatal(err)
	}
	if err := st.RenewWorkspaceActivity(ctx, lease, time.Minute); !errors.Is(err, ErrConflict) {
		t.Fatalf("old heartbeat after manual stop = %v", err)
	}
	if _, err := st.AcquireWorkspaceActivity(ctx, lease, time.Minute); !errors.Is(err, ErrConflict) {
		t.Fatalf("old acquisition after manual stop = %v", err)
	}
	started, err := st.SetWorkspaceDesiredState(ctx, ws.OrgID, ws.ID, testUserID, domain.WorkspaceDesiredRunning)
	if err != nil {
		t.Fatal(err)
	}
	got, claimed, err := st.TryStopIdleWorkspace(ctx, candidate, time.Minute)
	if err != nil || claimed || got.Generation != started.Generation || got.DesiredState != domain.WorkspaceDesiredRunning {
		t.Fatalf("stale idle candidate changed a newer start: %+v %t %v", got, claimed, err)
	}
}

func TestPostgresWorkspaceIdleClaimedOnceByTwoSweepers(t *testing.T) {
	st, pool, _ := setupPostgres(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	ws, candidate := idleRunningWorkspace(t, st, pool)
	results := make(chan bool, 2)
	withLockedIdleWorkspace(t, ctx, pool, ws, func() error {
		for _, sweeper := range []*Postgres{st, NewPostgres(pool)} {
			go func() {
				_, claimed, err := sweeper.TryStopIdleWorkspace(ctx, candidate, time.Minute)
				if err != nil {
					t.Errorf("claim idle stop: %v", err)
				}
				results <- claimed
			}()
		}
		return waitForWorkspaceIdleLocks(ctx, pool, 2)
	})
	first, second := <-results, <-results
	if first == second {
		t.Fatalf("claim results = %t and %t, want one winner", first, second)
	}
	got, err := st.GetWorkspace(t.Context(), ws.OrgID, ws.ID)
	if err != nil || got.Generation != ws.Generation+1 {
		t.Fatalf("idle stop wrote more than one generation: %+v, %v", got, err)
	}
}

func withLockedIdleWorkspace(t *testing.T, ctx context.Context, pool *pgxpool.Pool, ws domain.Workspace, fn func() error) {
	t.Helper()
	if err := db.WithTenant(ctx, pool, ws.OrgID, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT id FROM workspaces WHERE org_id = $1 AND id = $2 FOR UPDATE`, ws.OrgID, ws.ID); err != nil {
			return err
		}
		return fn()
	}); err != nil {
		t.Fatal(err)
	}
}

func waitForWorkspaceIdleLocks(ctx context.Context, pool *pgxpool.Pool, want int) error {
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
			var blocked int
			err := pool.QueryRow(ctx, `
				SELECT count(*) FROM pg_stat_activity
				WHERE datname = current_database() AND usename = current_user
				  AND wait_event_type = 'Lock' AND query LIKE '%FROM workspaces%FOR UPDATE%'
			`).Scan(&blocked)
			if err != nil || blocked == want {
				return err
			}
		}
	}
}

func TestPostgresWorkspaceIdleReconcilesAfterNodeRecovery(t *testing.T) {
	st, pool, _ := setupPostgres(t)
	ctx := t.Context()
	ws, _, err := st.EnsureTeamWorkspace(ctx, testOrgID, testUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	lease := workspace.ActivityLease{
		OrgID: ws.OrgID, WorkspaceID: ws.ID, WorkloadID: ws.ID,
		Generation: ws.Generation, Kind: workspace.ActivityTask, ID: "first-task",
	}
	if _, err := st.AcquireWorkspaceActivity(ctx, lease, time.Minute); !errors.Is(err, ErrConflict) {
		t.Fatalf("activity started a manually controlled workspace: %v", err)
	}
	runtime := nodeagent.NewFakeRuntime("local-node")
	volumes := nodeagent.NewFakeVolumes()
	reconciler := &workspace.Reconciler{Store: st, Runtime: runtime, Volumes: volumes, NodeID: "local-node"}
	if _, err := st.SetWorkspaceDesiredState(ctx, ws.OrgID, ws.ID, testUserID, domain.WorkspaceDesiredRunning); err != nil {
		t.Fatal(err)
	}
	running, err := reconciler.Reconcile(ctx, ws.OrgID, ws.ID)
	if err != nil || running.ObservedState != domain.WorkspaceObservedReady || running.VolumeID == "" {
		t.Fatalf("start workspace = %+v, %v", running, err)
	}
	sweeper := workspace.IdleSweeper{Store: st, Reconciler: reconciler}
	ageWorkspace := `
		UPDATE workspaces SET last_activity_at = clock_timestamp() - interval '1 minute'
		WHERE org_id = $1 AND id = $2
	`
	setWorkspaceIdleFixture(t, pool, ws, ageWorkspace)
	if err := sweeper.SweepTenant(ctx, ws.OrgID); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetWorkspace(ctx, ws.OrgID, ws.ID)
	if err != nil || got.Generation != running.Generation || got.DesiredState != domain.WorkspaceDesiredRunning {
		t.Fatalf("idle sweep changed a manual workspace: %+v, %v", got, err)
	}
	seconds := 15
	if _, err := st.SetWorkspaceRuntimePolicy(ctx, ws.OrgID, ws.ID, testUserID, workspace.RuntimePolicy{
		IdleTimeoutSeconds: &seconds, NetworkMode: workspace.NetworkDeployment, WebAccessEnabled: true,
	}); err != nil {
		t.Fatal(err)
	}
	setWorkspaceIdleFixture(t, pool, ws, ageWorkspace)
	reconciler.Runtime = unavailableIdleRuntime{Runtime: runtime}
	if err := sweeper.SweepTenant(ctx, ws.OrgID); err == nil {
		t.Fatal("sweep did not report the unavailable node")
	}
	failed, err := st.GetWorkspace(ctx, ws.OrgID, ws.ID)
	if err != nil || failed.DesiredState != domain.WorkspaceDesiredStopped ||
		failed.ObservedState != domain.WorkspaceObservedError || failed.Generation != running.Generation+1 {
		t.Fatalf("node outage lost the stop intent: %+v, %v", failed, err)
	}
	lease.Generation = failed.Generation
	if _, err := st.AcquireWorkspaceActivity(ctx, lease, time.Minute); !errors.Is(err, ErrConflict) {
		t.Fatalf("started an unconfirmed stopped workload during node outage: %v", err)
	}

	setWorkspaceIdleFixture(t, pool, ws, `
		UPDATE workspaces SET idle_stop_retry_at = clock_timestamp() - interval '1 second'
		WHERE org_id = $1 AND id = $2
	`)
	// Instantiate a new reconciler as a restarted control-plane process would.
	recovered := workspace.IdleSweeper{
		Store: NewPostgres(pool), Reconciler: &workspace.Reconciler{Store: st, Runtime: runtime, Volumes: volumes, NodeID: "local-node"},
	}
	if err := recovered.SweepTenant(ctx, ws.OrgID); err != nil {
		t.Fatal(err)
	}
	stopped, err := st.GetWorkspace(ctx, ws.OrgID, ws.ID)
	if err != nil || stopped.ObservedState != domain.WorkspaceObservedStopped ||
		stopped.ObservedGen != failed.Generation || stopped.Generation != failed.Generation ||
		stopped.WorkloadID != running.WorkloadID || stopped.VolumeID != running.VolumeID {
		t.Fatalf("node recovery did not converge the original stop: %+v, %v", stopped, err)
	}
	starting, err := st.AcquireWorkspaceActivity(ctx, lease, time.Minute)
	if err != nil || starting.DesiredState != domain.WorkspaceDesiredRunning || starting.Generation != stopped.Generation+1 {
		t.Fatalf("new task did not wake the opted-in workspace: %+v, %v", starting, err)
	}
	resumed, err := recovered.Reconciler.Reconcile(ctx, ws.OrgID, ws.ID)
	if err != nil || resumed.ObservedState != domain.WorkspaceObservedReady ||
		resumed.WorkloadID != running.WorkloadID || resumed.VolumeID != running.VolumeID || runtime.Creates != 1 {
		t.Fatalf("workspace resumed with different resources or lost readiness: %+v, %v", resumed, err)
	}
	lease.Generation = resumed.Generation
	if err := st.RenewWorkspaceActivity(ctx, lease, time.Minute); err != nil {
		t.Fatalf("renew task lease after wake: %v", err)
	}
}

type unavailableIdleRuntime struct {
	nodeagent.Runtime
}

func (unavailableIdleRuntime) GetWorkload(context.Context, string, string) (nodeagent.WorkloadView, error) {
	return nodeagent.WorkloadView{}, errors.New("test node is offline")
}

func idleRunningWorkspace(t *testing.T, st *Postgres, pool *pgxpool.Pool) (domain.Workspace, workspace.IdleCandidate) {
	t.Helper()
	ctx := t.Context()
	ws, _, err := st.EnsureTeamWorkspace(ctx, testOrgID, testUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	seconds := 10
	policy, err := st.SetWorkspaceRuntimePolicy(ctx, ws.OrgID, ws.ID, testUserID, workspace.RuntimePolicy{
		IdleTimeoutSeconds: &seconds, NetworkMode: workspace.NetworkDeployment, WebAccessEnabled: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	ws, err = st.SetWorkspaceDesiredState(ctx, ws.OrgID, ws.ID, testUserID, domain.WorkspaceDesiredRunning)
	if err != nil {
		t.Fatal(err)
	}
	ws, err = st.ApplyWorkspaceObservation(ctx, ws.OrgID, ws.ID, domain.WorkspaceObservation{
		ExpectedGeneration: ws.Generation, ObservedGen: ws.Generation, ObservedState: domain.WorkspaceObservedReady,
		NodeID: "local-node", WorkloadID: ws.ID, VolumeID: ws.ID, Ready: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	setWorkspaceIdleFixture(t, pool, ws, `
		UPDATE workspaces SET last_activity_at = clock_timestamp() - interval '1 minute'
		WHERE org_id = $1 AND id = $2
	`)
	return ws, workspace.IdleCandidate{
		OrgID: ws.OrgID, WorkspaceID: ws.ID, Generation: ws.Generation, PolicyRevision: policy.Revision,
	}
}

func setWorkspaceIdleFixture(t *testing.T, pool *pgxpool.Pool, ws domain.Workspace, query string) {
	t.Helper()
	err := db.WithTenant(t.Context(), pool, ws.OrgID, func(tx pgx.Tx) error {
		_, err := tx.Exec(t.Context(), query, ws.OrgID, ws.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestPostgresWorkspaceEngineLock(t *testing.T) {
	st, pool, _ := setupPostgres(t)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	const workspaceID = "ws-engine-lock"

	// Engine locks must live outside the shared pool: hold more locks than the
	// pool has connections, then keep using the pool normally.
	limit := int(pool.Config().MaxConns) + 2
	releases := make([]func(), 0, limit+2)
	t.Cleanup(func() {
		for _, release := range releases {
			release()
		}
	})
	for index := 0; index < limit; index++ {
		key := workspaceID
		if index > 0 {
			key = fmt.Sprintf("%s-%d", workspaceID, index)
		}
		release, acquired, err := st.TryWorkspaceEngineLock(ctx, testOrgID, key)
		if err != nil || !acquired || release == nil {
			t.Fatalf("engine lock %d = %t, %v", index, acquired, err)
		}
		releases = append(releases, release)
	}
	if stats := pool.Stat(); stats.AcquiredConns() != 0 {
		t.Fatalf("engine locks checked out %d pool connections", stats.AcquiredConns())
	}
	var one int
	if err := pool.QueryRow(ctx, `SELECT 1`).Scan(&one); err != nil || one != 1 {
		t.Fatalf("pool query with %d engine locks held = %d, %v", limit, one, err)
	}

	second, acquired, err := st.TryWorkspaceEngineLock(ctx, testOrgID, workspaceID)
	if err != nil || acquired || second != nil {
		t.Fatalf("concurrent lock = %t, %v", acquired, err)
	}

	other, acquired, err := st.TryWorkspaceEngineLock(ctx, testOtherOrg, workspaceID)
	if err != nil || !acquired {
		t.Fatalf("other tenant lock = %t, %v", acquired, err)
	}
	releases = append(releases, other)

	// Release unlocks and closes each dedicated connection.
	for _, release := range releases {
		release()
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		var open int
		if err := pool.QueryRow(ctx, `
			SELECT count(*) FROM pg_stat_activity WHERE application_name = $1
		`, engineLockApplicationName).Scan(&open); err != nil {
			t.Fatal(err)
		}
		if open == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d engine lock connections remain open", open)
		}
		time.Sleep(20 * time.Millisecond)
	}

	third, acquired, err := st.TryWorkspaceEngineLock(ctx, testOrgID, workspaceID)
	if err != nil || !acquired {
		t.Fatalf("relock after release = %t, %v", acquired, err)
	}
	third()
}

func TestPostgresWorkspaceAIEnginePolicy(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	ws, _, err := st.EnsureTeamWorkspace(ctx, testOrgID, testUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := st.GetWorkspaceRuntimePolicy(ctx, testOrgID, ws.ID)
	if err != nil || policy.AIEngineEnabled || policy.Revision != 0 {
		t.Fatalf("default ai engine policy = %+v, %v", policy, err)
	}
	saved, err := st.SetWorkspaceRuntimePolicy(ctx, testOrgID, ws.ID, testUserID, workspace.RuntimePolicy{
		NetworkMode: workspace.NetworkDeployment, WebAccessEnabled: true, AIEngineEnabled: true,
	})
	if err != nil || !saved.AIEngineEnabled || saved.Revision != 1 {
		t.Fatalf("enabled ai engine policy = %+v, %v", saved, err)
	}
}
