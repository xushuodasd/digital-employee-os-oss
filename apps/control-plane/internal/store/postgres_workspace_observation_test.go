package store

import (
	"errors"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestPostgresIgnoresSupersededWorkspaceObservation(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	ws, _, err := st.EnsurePersonalWorkspace(ctx, testOrgID, testUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	starting, err := st.SetWorkspaceDesiredState(ctx, testOrgID, ws.ID, testUserID, domain.WorkspaceDesiredRunning)
	if err != nil {
		t.Fatal(err)
	}
	stopping, err := st.SetWorkspaceDesiredState(ctx, testOrgID, ws.ID, testUserID, domain.WorkspaceDesiredStopped)
	if err != nil {
		t.Fatal(err)
	}
	latest, err := st.ApplyWorkspaceObservation(ctx, testOrgID, ws.ID, domain.WorkspaceObservation{
		ExpectedGeneration: stopping.Generation,
		ObservedState:      domain.WorkspaceObservedStopped,
		ObservedGen:        stopping.Generation,
		NodeID:             "test-node",
		WorkloadID:         ws.ID,
		VolumeID:           ws.ID,
	})
	if err != nil {
		t.Fatal(err)
	}

	stale := domain.WorkspaceObservation{
		ExpectedGeneration: starting.Generation,
		ObservedState:      domain.WorkspaceObservedReady,
		ObservedGen:        starting.Generation,
		NodeID:             "old-node",
		WorkloadID:         "old-workload",
		VolumeID:           "old-volume",
		LastError:          "stale node result",
		Ready:              true,
	}
	if _, err := st.ApplyWorkspaceObservation(ctx, testOtherOrg, ws.ID, stale); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign tenant could see a workspace observation: %v", err)
	}
	got, err := st.ApplyWorkspaceObservation(ctx, testOrgID, ws.ID, stale)
	if err != nil {
		t.Fatal(err)
	}
	if got.ObservedState != domain.WorkspaceObservedStopped || got.ObservedGen != stopping.Generation ||
		got.NodeID != "test-node" || got.WorkloadID != ws.ID || got.VolumeID != ws.ID ||
		got.LastError != "" || !got.UpdatedAt.Equal(latest.UpdatedAt) {
		t.Fatalf("stale observation changed the latest saved generation: got %+v, latest %+v", got, latest)
	}
}
