package store

import (
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/deos/control-plane/internal/workspace"
)

func TestPostgresInteractiveActivityRechecksAccessAndReleasesExactBinding(t *testing.T) {
	st, pool, ctx := setupPostgres(t)
	ws, candidate := idleRunningWorkspace(t, st, pool)
	lease := workspace.ActivityLease{
		OrgID: ws.OrgID, WorkspaceID: ws.ID, WorkloadID: ws.WorkloadID, Generation: ws.Generation,
		Kind: workspace.ActivityTerminal, ID: "workspace-terminal-test", ActorID: testViewerID,
	}
	if _, err := st.AcquireWorkspaceActivity(ctx, lease, time.Minute); !errors.Is(err, ErrForbidden) {
		t.Fatalf("uninvited member acquired a lease: %v", err)
	}
	if _, err := st.AddWorkspaceMember(ctx, ws.OrgID, ws.ID, testUserID, testViewerID, domain.WorkspaceMemberRoleMember); err != nil {
		t.Fatal(err)
	}
	if _, err := st.AcquireWorkspaceActivity(ctx, lease, time.Minute); err != nil {
		t.Fatal(err)
	}
	if err := st.RenewWorkspaceActivity(ctx, lease, time.Minute); err != nil {
		t.Fatal(err)
	}
	stale := lease
	stale.Generation--
	if err := st.ReleaseWorkspaceActivity(ctx, stale); err != nil {
		t.Fatal(err)
	}
	if err := st.RenewWorkspaceActivity(ctx, lease, time.Minute); err != nil {
		t.Fatalf("stale release removed the current lease: %v", err)
	}
	if err := st.RemoveWorkspaceMember(ctx, ws.OrgID, ws.ID, testUserID, testViewerID); err != nil {
		t.Fatal(err)
	}
	if err := st.RenewWorkspaceActivity(ctx, lease, time.Minute); !errors.Is(err, ErrForbidden) {
		t.Fatalf("removed member renewed: %v", err)
	}
	if err := st.ReleaseWorkspaceActivity(ctx, lease); err != nil {
		t.Fatal(err)
	}
	setWorkspaceIdleFixture(t, pool, ws, `
		UPDATE workspaces SET last_activity_at = clock_timestamp() - interval '1 minute'
		WHERE org_id = $1 AND id = $2
	`)
	stopped, claimed, err := st.TryStopIdleWorkspace(ctx, candidate, time.Minute)
	if err != nil || !claimed {
		t.Fatalf("released lease blocked idle stop: %+v, %t, %v", stopped, claimed, err)
	}
	if _, err := st.ApplyWorkspaceObservation(ctx, ws.OrgID, ws.ID, domain.WorkspaceObservation{
		ExpectedGeneration: stopped.Generation, ObservedGen: stopped.Generation,
		ObservedState: domain.WorkspaceObservedStopped, WorkloadID: ws.WorkloadID, VolumeID: ws.VolumeID,
	}); err != nil {
		t.Fatal(err)
	}
	lease.ActorID, lease.Generation, lease.Kind, lease.RunningOnly = testUserID, stopped.Generation, workspace.ActivityWeb, true
	if _, err := st.AcquireWorkspaceActivity(ctx, lease, time.Minute); !errors.Is(err, ErrConflict) {
		t.Fatalf("old web request woke the stopped workspace: %v", err)
	}
}

func TestPostgresWorkspaceIdleDiscoveryKeepsApplicationConnectionScoped(t *testing.T) {
	st, pool, ctx := setupPostgres(t)
	ws, _ := idleRunningWorkspace(t, st, pool)
	ownerPool, _ := testdb.Open(t)
	defer func() {
		if _, err := ownerPool.Exec(ctx, `DELETE FROM workspaces WHERE org_id = $1 AND id = $2`, ws.OrgID, ws.ID); err != nil {
			t.Error(err)
		}
	}()
	appTenants, err := st.ListWorkspaceIdleTenants(ctx, "", 10)
	if err != nil || len(appTenants) != 0 {
		t.Fatalf("ordinary app connection discovered cross-tenant data: %v, %v", appTenants, err)
	}
	discovery := NewPostgres(ownerPool)
	tenants, err := discovery.ListWorkspaceIdleTenants(ctx, "", 10)
	if err != nil || !slices.Contains(tenants, ws.OrgID) {
		t.Fatalf("scheduler did not discover due tenant: %v, %v", tenants, err)
	}
	tenants, err = discovery.ListWorkspaceIdleTenants(ctx, ws.OrgID, 10)
	if err != nil || slices.Contains(tenants, ws.OrgID) {
		t.Fatalf("tenant cursor admitted an already scanned tenant: %v, %v", tenants, err)
	}
}
