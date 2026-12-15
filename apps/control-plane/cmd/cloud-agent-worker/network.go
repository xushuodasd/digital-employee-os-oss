package main

import (
	"context"

	"github.com/deos/control-plane/internal/cloudagent/queue"
	"github.com/deos/control-plane/internal/cloudagent/tools"
	"github.com/deos/control-plane/internal/workspace"
)

func runNetworkMode(
	job queue.Job, read func(context.Context, string, string) (workspace.RuntimePolicy, error),
) func(context.Context, tools.Scope) (workspace.NetworkMode, error) {
	return func(ctx context.Context, scope tools.Scope) (workspace.NetworkMode, error) {
		if scope.RunID != job.ID || scope.OrgID != job.OrgID || scope.OwnerID != job.OwnerID || scope.WorkspaceID != job.WorkspaceID {
			return "", tools.ErrInvalidScope
		}
		callCtx, cancel := context.WithTimeout(ctx, adapterCallTimeout)
		defer cancel()
		policy, err := read(callCtx, job.OrgID, job.WorkspaceID)
		if err != nil {
			return "", err
		}
		if policy.NetworkPending {
			return workspace.NetworkDisabled, nil
		}
		return policy.NetworkMode, nil
	}
}
