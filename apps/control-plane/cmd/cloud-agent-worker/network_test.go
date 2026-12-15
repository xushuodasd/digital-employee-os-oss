package main

import (
	"context"
	"errors"
	"testing"

	"github.com/deos/control-plane/internal/cloudagent/queue"
	"github.com/deos/control-plane/internal/cloudagent/tools"
	"github.com/deos/control-plane/internal/workspace"
)

func TestRunNetworkModeUsesTrustedWorkspaceAndReadsCurrentPolicy(t *testing.T) {
	job := queue.Job{ID: "run", OrgID: "tenant", WorkspaceID: "home", OwnerID: "owner"}
	scope := tools.Scope{RunID: job.ID, OrgID: job.OrgID, WorkspaceID: job.WorkspaceID, OwnerID: job.OwnerID}
	mode := workspace.NetworkDeployment
	pending := false
	reads := 0
	check := runNetworkMode(job, func(ctx context.Context, orgID, workspaceID string) (workspace.RuntimePolicy, error) {
		reads++
		if _, ok := ctx.Deadline(); !ok {
			t.Error("workspace lookup lacks a deadline")
		}
		if orgID != job.OrgID || workspaceID != job.WorkspaceID {
			t.Errorf("store read = %q/%q, want %q/%q", orgID, workspaceID, job.OrgID, job.WorkspaceID)
		}
		return workspace.RuntimePolicy{NetworkMode: mode, NetworkPending: pending}, nil
	})

	foreignWorkspace := scope
	foreignWorkspace.WorkspaceID = "foreign"
	if _, err := check(t.Context(), foreignWorkspace); !errors.Is(err, tools.ErrInvalidScope) {
		t.Fatalf("foreign workspace = %v, want invalid scope", err)
	}
	if reads != 0 {
		t.Fatal("foreign scope reached the policy store")
	}
	for _, current := range []workspace.NetworkMode{workspace.NetworkDeployment, workspace.NetworkPrivate, workspace.NetworkDisabled} {
		mode = current
		if got, err := check(t.Context(), scope); err != nil || got != current {
			t.Fatalf("policy = %q, %v, want %q", got, err, current)
		}
	}
	if reads != 3 {
		t.Fatalf("policy reads = %d, want one per operation", reads)
	}

	mode, pending = workspace.NetworkDeployment, true
	if got, err := check(t.Context(), scope); err != nil || got != workspace.NetworkDisabled {
		t.Fatalf("pending deployment policy = %q, %v, want disabled", got, err)
	}
}
