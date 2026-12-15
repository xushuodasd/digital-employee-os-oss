package dialog

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/deos/control-plane/internal/cloudagent/qiyaoengine"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
)

// Workspace engine failures are fixed and safe to surface. They never include
// node, database, or provider diagnostics.
var (
	ErrAIEngineDisabled    = errors.New("AI engine is not enabled for this workspace")
	ErrEngineBusy          = errors.New("AI engine is already running for this workspace")
	ErrWorkspaceNotReady   = errors.New("workspace is not ready for the AI engine")
	ErrAIEngineUnavailable = errors.New("AI engine runtime is unavailable")
)

// EngineHost runs one personal app tool engine invocation. A workspace host
// streams the engine into the workspace container; other hosts may evaluate it
// locally.
type EngineHost interface {
	Open(ctx context.Context, job Job, source []byte, budget time.Duration) (qiyaoengine.Stream, error)
}

// WorkspaceReconciler converges one workspace onto its node before the engine
// starts. The returned workload is the one the node hosts the engine in.
type WorkspaceReconciler interface {
	Reconcile(ctx context.Context, orgID, workspaceID string) (domain.Workspace, error)
}

// WorkspaceEngineHost runs 七曜AI引擎 inside the user's personal workspace. It
// takes one cross-instance lock per workspace, holds an activity lease for the
// whole run, and reconciles the workspace before opening the node stream.
type WorkspaceEngineHost struct {
	Directory  Directory
	Policies   workspace.RuntimePolicyStore
	Activities workspace.ActivityStore
	Releaser   workspace.ActivityReleaser
	Reconciler WorkspaceReconciler
	Locks      workspace.EngineLockStore
	Runtime    interface {
		OpenEngine(ctx context.Context, workloadID, orgID string, source []byte, budget time.Duration) (nodeagent.EngineSession, error)
	}
	LeaseTTL time.Duration
	// Logger is optional; when set it records lease-renewal failures only.
	Logger *slog.Logger
}

// workspaceEngineWakeTimeout bounds waking a stopped workspace. The variable is
// overridable so tests do not wait the production twenty seconds.
var workspaceEngineWakeTimeout = 20 * time.Second

// Open acquires the workspace engine lock and activity lease, reconciles the
// workspace, and returns the node-hosted engine stream. The activity lease is
// renewed while the stream is open. Closing the stream releases the lease and
// lock exactly once.
func (h *WorkspaceEngineHost) Open(
	ctx context.Context, job Job, source []byte, budget time.Duration,
) (qiyaoengine.Stream, error) {
	if h == nil || h.Directory == nil || h.Policies == nil || h.Activities == nil ||
		h.Releaser == nil || h.Reconciler == nil || h.Locks == nil || h.Runtime == nil {
		return nil, ErrAIEngineUnavailable
	}

	policy, err := h.Policies.GetWorkspaceRuntimePolicy(ctx, job.OrgID, job.WorkspaceID)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrAIEngineUnavailable, err)
	}
	if !policy.AIEngineEnabled {
		return nil, ErrAIEngineDisabled
	}

	releaseLock, acquired, err := h.Locks.TryWorkspaceEngineLock(ctx, job.OrgID, job.WorkspaceID)
	if err != nil {
		// A database or store failure is not contention. Report it as
		// unavailable with its cause instead of telling the user to retry a busy
		// workspace.
		return nil, fmt.Errorf("%w: %v", ErrAIEngineUnavailable, err)
	}
	if !acquired || releaseLock == nil {
		return nil, ErrEngineBusy
	}

	ws, err := h.Directory.GetWorkspace(ctx, job.OrgID, job.WorkspaceID)
	if err != nil {
		releaseLock()
		return nil, ErrWorkspaceNotReady
	}
	lease := workspace.ActivityLease{
		OrgID:       job.OrgID,
		WorkspaceID: job.WorkspaceID,
		WorkloadID:  engineWorkloadID(ws),
		Generation:  ws.Generation,
		Kind:        workspace.ActivityTask,
		ID:          job.RunID,
	}
	// Waking a stopped workspace is bounded; a timeout leaves the task retryable.
	wakeCtx, cancelWake := context.WithTimeout(ctx, workspaceEngineWakeTimeout)
	bound, err := h.Activities.AcquireWorkspaceActivity(wakeCtx, lease, h.leaseTTL())
	if err != nil {
		cancelWake()
		releaseLock()
		return nil, ErrWorkspaceNotReady
	}
	// The acquisition may have committed a new running intent, so keep the
	// returned workload and generation for renewal and release.
	lease.WorkloadID = engineWorkloadID(bound)
	lease.Generation = bound.Generation
	stopRenewal := h.startRenewal(ctx, lease, h.leaseTTL())

	ready, err := h.Reconciler.Reconcile(wakeCtx, job.OrgID, job.WorkspaceID)
	cancelWake()
	if err != nil {
		stopRenewal()
		h.releaseActivity(ctx, lease)
		releaseLock()
		return nil, ErrWorkspaceNotReady
	}

	session, err := h.Runtime.OpenEngine(ctx, engineWorkloadID(ready), job.OrgID, source, budget)
	if err != nil {
		stopRenewal()
		h.releaseActivity(ctx, lease)
		releaseLock()
		if errors.Is(err, nodeagent.ErrNotFound) || errors.Is(err, nodeagent.ErrEngineUnavailable) {
			return nil, ErrAIEngineUnavailable
		}
		return nil, err
	}
	return &workspaceEngineStream{
		session:   session,
		stopRenew: stopRenewal,
		release: func() {
			h.releaseActivity(ctx, lease)
			releaseLock()
		},
	}, nil
}

// startRenewal keeps the activity lease alive for the whole engine run. The
// returned stop function cancels the loop and waits for it to exit.
func (h *WorkspaceEngineHost) startRenewal(
	ctx context.Context, lease workspace.ActivityLease, ttl time.Duration,
) func() {
	renewCtx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	interval := ttl / 3
	if interval <= 0 {
		interval = time.Millisecond
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-renewCtx.Done():
				return
			case <-ticker.C:
				callCtx, callCancel := context.WithTimeout(renewCtx, storeCallTimeout)
				if err := h.Activities.RenewWorkspaceActivity(callCtx, lease, ttl); err != nil && h.Logger != nil {
					// Lease semantics stay unchanged; the failure is recorded so an
					// expiring run is diagnosable.
					h.Logger.Warn("renew workspace AI engine lease",
						"org_id", lease.OrgID, "workspace_id", lease.WorkspaceID,
						"run_id", lease.ID, "err", err)
				}
				callCancel()
			}
		}
	}()
	var once sync.Once
	return func() {
		once.Do(func() {
			cancel()
			<-done
		})
	}
}

func (h *WorkspaceEngineHost) leaseTTL() time.Duration {
	if h.LeaseTTL > 0 {
		return h.LeaseTTL
	}
	return DefaultLeaseTTL
}

// releaseActivity uses a detached context so cleanup still runs after the run
// context is canceled.
func (h *WorkspaceEngineHost) releaseActivity(ctx context.Context, lease workspace.ActivityLease) {
	releaseCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), storeCallTimeout)
	defer cancel()
	_ = h.Releaser.ReleaseWorkspaceActivity(releaseCtx, lease)
}

func engineWorkloadID(ws domain.Workspace) string {
	if ws.WorkloadID != "" {
		return ws.WorkloadID
	}
	return ws.ID
}

// workspaceEngineStream adapts the node session to qiyaoengine.Stream. Close is
// idempotent because RunStream closes a failed stream before the caller's
// deferred Close runs.
type workspaceEngineStream struct {
	session   nodeagent.EngineSession
	stopRenew func()
	release   func()
	once      sync.Once
}

func (s *workspaceEngineStream) Read(p []byte) (int, error) {
	n, err := s.session.Read(p)
	if errors.Is(err, nodeagent.ErrEngineUnavailable) {
		// The node declared the runtime unavailable after the stream opened
		// (missing node binary or a zero-output engine). Translate it to the
		// dialog sentinel so the run reports a fixed, retryable message.
		return n, ErrAIEngineUnavailable
	}
	return n, err
}

func (s *workspaceEngineStream) Write(p []byte) (int, error) { return s.session.Write(p) }

func (s *workspaceEngineStream) Close() error {
	var err error
	s.once.Do(func() {
		if s.stopRenew != nil {
			// Stop renewing before releasing the lease so no tick races the release.
			s.stopRenew()
		}
		err = s.session.Close()
		if s.release != nil {
			s.release()
		}
	})
	return err
}

var _ qiyaoengine.Stream = (*workspaceEngineStream)(nil)
