package workspace

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

type NetworkMode string

const (
	NetworkDeployment NetworkMode = "deployment"
	NetworkPrivate    NetworkMode = "private"
	NetworkDisabled   NetworkMode = "disabled"
)

// RuntimePolicy keeps explicit start and stop when IdleTimeoutSeconds is nil.
type RuntimePolicy struct {
	IdleTimeoutSeconds *int        `json:"idleTimeoutSeconds"`
	NetworkMode        NetworkMode `json:"networkMode"`
	WebAccessEnabled   bool        `json:"webAccessEnabled"`
	AIEngineEnabled    bool        `json:"aiEngineEnabled"`
	Revision           int64       `json:"revision"`
	NetworkPending     bool        `json:"-"`
}

type RuntimePolicyStore interface {
	GetWorkspaceRuntimePolicy(ctx context.Context, orgID, workspaceID string) (RuntimePolicy, error)
	SetWorkspaceRuntimePolicy(ctx context.Context, orgID, workspaceID, actorUserID string, policy RuntimePolicy) (RuntimePolicy, error)
}

type RuntimeNetworkConfirmationStore interface {
	ConfirmWorkspaceNetworkPolicy(ctx context.Context, orgID, workspaceID string, generation int64, mode NetworkMode) error
}

type ActivityKind string

const (
	ActivityTerminal ActivityKind = "terminal"
	ActivityWeb      ActivityKind = "web"
	ActivityTask     ActivityKind = "task"
)

// ActivityLease identifies one authorized session or task. Callers use a
// server-generated ID per consumer and retain the acquired workload and generation.
type ActivityLease struct {
	OrgID, WorkspaceID, WorkloadID string
	Generation                     int64
	Kind                           ActivityKind
	ID                             string
	// ActorID binds interactive renewals to live tenant membership. A future
	// trusted task caller can omit it for work already authorized by its queue.
	ActorID string
	// RunningOnly prevents a follow-up request from waking a stopped runtime.
	RunningOnly bool
}

type ActivityStore interface {
	// AcquireWorkspaceActivity may commit a new running intent for a stopped
	// workspace with an idle timeout. Callers must reconcile that intent before
	// using the runtime and use the returned workload and generation for renewal.
	AcquireWorkspaceActivity(ctx context.Context, lease ActivityLease, ttl time.Duration) (domain.Workspace, error)
	// RenewWorkspaceActivity extends an unexpired lease for the same generation.
	RenewWorkspaceActivity(ctx context.Context, lease ActivityLease, ttl time.Duration) error
}

type ActivityReleaser interface {
	ReleaseWorkspaceActivity(ctx context.Context, lease ActivityLease) error
}

// EngineLockStore serializes AI engine runs for one workspace across every
// control-plane instance. A successful acquisition returns a release function
// that must be called exactly once, even when later steps fail.
type EngineLockStore interface {
	TryWorkspaceEngineLock(ctx context.Context, orgID, workspaceID string) (release func(), acquired bool, err error)
}

type IdleCandidate struct {
	OrgID, WorkspaceID string
	Generation         int64
	PolicyRevision     int64
}

type IdleStore interface {
	ListWorkspaceIdleCandidates(ctx context.Context, orgID string, limit int) ([]IdleCandidate, error)
	TryStopIdleWorkspace(ctx context.Context, candidate IdleCandidate, retryAfter time.Duration) (domain.Workspace, bool, error)
}

// IdleTenantSource discovers candidates across tenants. The sweeper still
// claims and reconciles each workspace through the tenant-scoped store.
type IdleTenantSource interface {
	ListWorkspaceIdleTenants(ctx context.Context, after string, limit int) ([]string, error)
}

// IdleSweeper claims durable stops before asking the normal reconciler to
// converge the runtime. If a node is unreachable, a later pass can retry.
type IdleSweeper struct {
	Store      IdleStore
	Reconciler *Reconciler
}

func (s IdleSweeper) Run(ctx context.Context, tenants IdleTenantSource, logger *slog.Logger) {
	const interval = 5 * time.Second
	const timeout = 5 * time.Second
	const pageSize = 16
	timer := time.NewTimer(0)
	defer timer.Stop()
	var after string
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		query, cancel := context.WithTimeout(ctx, timeout)
		orgs, err := tenants.ListWorkspaceIdleTenants(query, after, pageSize)
		if err == nil && len(orgs) > 0 {
			// Keep automatic mutation disabled on older nodes during a rolling upgrade.
			err = s.Reconciler.RequireWorkspaceGenerationFence(query)
		}
		cancel()
		if err != nil {
			if ctx.Err() == nil {
				logger.Warn("prepare workspace idle sweep", "err", err)
			}
		} else {
			for _, org := range orgs {
				sweep, cancel := context.WithTimeout(ctx, timeout)
				err := s.SweepTenant(sweep, org)
				cancel()
				if err != nil && ctx.Err() == nil {
					logger.Warn("sweep idle workspaces", "org_id", org, "err", err)
				}
			}
			after = ""
			if len(orgs) == pageSize {
				after = orgs[len(orgs)-1]
			}
		}
		timer.Reset(interval)
	}
}

func (s IdleSweeper) SweepTenant(ctx context.Context, orgID string) error {
	if s.Store == nil || s.Reconciler == nil {
		return errors.New("workspace idle sweeper is not configured")
	}
	const batchSize = 50
	const retryAfter = time.Minute
	candidates, err := s.Store.ListWorkspaceIdleCandidates(ctx, orgID, batchSize)
	if err != nil {
		return err
	}
	var failures []error
	for _, candidate := range candidates {
		intent, claimed, err := s.Store.TryStopIdleWorkspace(ctx, candidate, retryAfter)
		if err == nil && claimed {
			var observed domain.Workspace
			observed, err = s.Reconciler.Reconcile(ctx, intent.OrgID, intent.ID)
			if err == nil && observed.Generation != intent.Generation && observed.DesiredState == domain.WorkspaceDesiredRunning {
				// A newer start may have raced a node stop already in flight.
				_, err = s.Reconciler.Reconcile(ctx, intent.OrgID, intent.ID)
			}
		}
		if err != nil {
			failures = append(failures, fmt.Errorf("sweep workspace %s: %w", candidate.WorkspaceID, err))
		}
	}
	return errors.Join(failures...)
}
