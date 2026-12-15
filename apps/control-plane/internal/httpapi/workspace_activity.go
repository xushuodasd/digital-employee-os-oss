package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/workspace"
)

const (
	workspaceActivityTicketTTL = 65 * time.Second
	workspaceActivityTTL       = 30 * time.Second
	workspaceActivityInterval  = 10 * time.Second
	workspaceActivityDBTimeout = 3 * time.Second
)

func newWorkspaceActivity(ws domain.Workspace, actorID, id string, kind workspace.ActivityKind) workspace.ActivityLease {
	return workspace.ActivityLease{
		OrgID: ws.OrgID, WorkspaceID: ws.ID, WorkloadID: firstNonEmpty(ws.WorkloadID, ws.ID),
		Generation: ws.Generation, ActorID: actorID, ID: id, Kind: kind,
	}
}

func workspaceInteractionReady(ws domain.Workspace, kind workspace.ActivityKind) bool {
	return ws.DesiredState == domain.WorkspaceDesiredRunning &&
		(ws.ObservedState == domain.WorkspaceObservedReady ||
			(kind == workspace.ActivityTerminal && ws.ObservedState == domain.WorkspaceObservedStarting))
}

func workspaceInteractionObserved(ws domain.Workspace) bool {
	return ws.DesiredState == domain.WorkspaceDesiredRunning && ws.ObservedState == domain.WorkspaceObservedReady &&
		ws.ObservedGen == ws.Generation
}

func (m *workspaceHandlers) beginWorkspaceInteraction(
	w http.ResponseWriter, r *http.Request, ws domain.Workspace, actorID, id string, kind workspace.ActivityKind,
) (domain.Workspace, bool) {
	activity, hasActivity := m.store.(workspace.ActivityStore)
	policies, hasPolicy := m.store.(workspace.RuntimePolicyStore)
	if !hasActivity || !hasPolicy {
		if !workspaceInteractionReady(ws, kind) {
			m.writeWorkspaceInteractionError(w, r, kind, store.ErrConflict)
			return ws, false
		}
		return ws, true
	}

	ctx := r.Context()
	observed := workspaceInteractionObserved(ws)
	reconcile := !observed
	if reconcile {
		policy, err := policies.GetWorkspaceRuntimePolicy(ctx, ws.OrgID, ws.ID)
		if err != nil {
			m.writeWorkspaceInteractionError(w, r, kind, err)
			return ws, false
		}
		reconcile = policy.IdleTimeoutSeconds != nil ||
			(policy.NetworkPending && ws.DesiredState == domain.WorkspaceDesiredRunning)
		if !reconcile && !workspaceInteractionReady(ws, kind) {
			m.writeWorkspaceInteractionError(w, r, kind, store.ErrConflict)
			return ws, false
		}
		if reconcile && m.workspaceReconciler.RequireWorkspaceGenerationFence(ctx) != nil {
			m.writeWorkspaceInteractionError(w, r, kind, nodeagent.ErrWorkspaceFenceUnsupported)
			return ws, false
		}
	}

	lease := newWorkspaceActivity(ws, actorID, id, kind)
	lease.RunningOnly = ws.DesiredState == domain.WorkspaceDesiredRunning
	bound, err := activity.AcquireWorkspaceActivity(ctx, lease, workspaceActivityTicketTTL)
	if err != nil {
		m.writeWorkspaceInteractionError(w, r, kind, err)
		return ws, false
	}
	if reconcile {
		// A previous open might have committed the intent but disconnected
		// before reaching the node. Continue the admitted generation.
		reconciled, err := m.workspaceReconciler.Reconcile(ctx, bound.OrgID, bound.ID)
		if err != nil || reconciled.Generation != bound.Generation || !workspaceInteractionObserved(reconciled) {
			m.releaseWorkspaceInteraction(ctx, newWorkspaceActivity(bound, actorID, id, kind))
			m.writeWorkspaceInteractionError(w, r, kind, store.ErrConflict)
			return ws, false
		}
		bound = reconciled
		// The ticket is minted after reconciliation. Give it its full handoff
		// window even when the node took several seconds to start.
		lease := newWorkspaceActivity(bound, actorID, id, kind)
		if err := activity.RenewWorkspaceActivity(ctx, lease, workspaceActivityTicketTTL); err != nil {
			m.releaseWorkspaceInteraction(ctx, lease)
			m.writeWorkspaceInteractionError(w, r, kind, err)
			return ws, false
		}
	}
	if !workspaceInteractionReady(bound, kind) || (observed && !workspaceInteractionObserved(bound)) {
		m.releaseWorkspaceInteraction(ctx, newWorkspaceActivity(bound, actorID, id, kind))
		m.writeWorkspaceInteractionError(w, r, kind, store.ErrConflict)
		return ws, false
	}
	return bound, true
}

func (m *workspaceHandlers) writeWorkspaceInteractionError(w http.ResponseWriter, r *http.Request, kind workspace.ActivityKind, err error) {
	switch {
	case errors.Is(err, store.ErrConflict):
		message := "workspace must be ready before opening a web entry"
		if kind == workspace.ActivityTerminal {
			message = "workspace must be started before opening a terminal"
		}
		writeError(w, http.StatusConflict, "WORKSPACE_NOT_READY", message, traceIDFrom(r.Context()))
	case errors.Is(err, nodeagent.ErrWorkspaceFenceUnsupported):
		writeError(w, http.StatusServiceUnavailable, "WORKSPACE_RUNTIME_UNAVAILABLE",
			"workspace node cannot safely start an idle workspace", traceIDFrom(r.Context()))
	default:
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
	}
}

func (m *workspaceHandlers) releaseWorkspaceInteraction(ctx context.Context, lease workspace.ActivityLease) {
	releaser, ok := m.store.(workspace.ActivityReleaser)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), workspaceActivityDBTimeout)
	defer cancel()
	if err := releaser.ReleaseWorkspaceActivity(ctx, lease); err != nil {
		m.logger.Warn("release workspace activity", "workspace_id", lease.WorkspaceID, "err", err)
	}
}

func (m *workspaceHandlers) renewWorkspaceInteraction(ctx context.Context, lease workspace.ActivityLease) error {
	activity, ok := m.store.(workspace.ActivityStore)
	if !ok {
		return nil
	}
	return activity.RenewWorkspaceActivity(ctx, lease, workspaceActivityTTL)
}

func (m *workspaceHandlers) touchWorkspaceWebInteraction(ctx context.Context, lease workspace.ActivityLease) error {
	activity, ok := m.store.(workspace.ActivityStore)
	if !ok {
		return nil
	}
	err := activity.RenewWorkspaceActivity(ctx, lease, workspaceActivityTTL)
	if !errors.Is(err, store.ErrConflict) {
		return err
	}
	// A valid HTTP session can return to a still-running workspace after a
	// quiet period. Reacquisition must never wake it or cross a generation.
	lease.RunningOnly = true
	_, err = activity.AcquireWorkspaceActivity(ctx, lease, workspaceActivityTTL)
	return err
}

// watchWorkspaceInteraction runs only while the proxy request or socket is
// alive. Revocation, an obsolete generation, or a failed lease renewal closes it.
func watchWorkspaceInteraction(ctx context.Context, cancel context.CancelFunc, interval time.Duration, refresh func(context.Context) bool) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			check, finish := context.WithTimeout(ctx, workspaceActivityDBTimeout)
			alive := refresh(check)
			finish()
			if !alive {
				cancel()
				return
			}
		}
	}
}
