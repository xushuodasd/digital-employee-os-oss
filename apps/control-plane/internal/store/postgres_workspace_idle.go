package store

import (
	"context"
	"errors"
	"math"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/workspace"
	"github.com/jackc/pgx/v5"
)

var (
	_ workspace.RuntimePolicyStore = (*Postgres)(nil)
	_ workspace.ActivityStore      = (*Postgres)(nil)
	_ workspace.IdleStore          = (*Postgres)(nil)
)

const workspaceRuntimePolicyColumns = `idle_timeout_seconds, runtime_network_mode, runtime_policy_revision, runtime_network_pending, web_access_enabled, ai_engine_enabled`

func scanWorkspaceRuntimePolicy(row pgx.Row) (workspace.RuntimePolicy, error) {
	var item workspace.RuntimePolicy
	err := row.Scan(&item.IdleTimeoutSeconds, &item.NetworkMode, &item.Revision, &item.NetworkPending, &item.WebAccessEnabled, &item.AIEngineEnabled)
	if errors.Is(err, pgx.ErrNoRows) {
		return item, ErrNotFound
	}
	return item, err
}

func (p *Postgres) GetWorkspaceRuntimePolicy(ctx context.Context, orgID, workspaceID string) (workspace.RuntimePolicy, error) {
	var policy workspace.RuntimePolicy
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		policy, err = scanWorkspaceRuntimePolicy(tx.QueryRow(ctx, `
			SELECT `+workspaceRuntimePolicyColumns+` FROM workspaces WHERE org_id = $1 AND id = $2
		`, orgID, workspaceID))
		return err
	})
	return policy, err
}

func (p *Postgres) SetWorkspaceRuntimePolicy(
	ctx context.Context, orgID, workspaceID, actorUserID string, policy workspace.RuntimePolicy,
) (workspace.RuntimePolicy, error) {
	switch policy.NetworkMode {
	case workspace.NetworkDeployment, workspace.NetworkPrivate, workspace.NetworkDisabled:
	default:
		return workspace.RuntimePolicy{}, ErrValidation
	}
	if policy.Revision < 0 || (policy.IdleTimeoutSeconds != nil &&
		(*policy.IdleTimeoutSeconds < 1 || *policy.IdleTimeoutSeconds > math.MaxInt32)) {
		return workspace.RuntimePolicy{}, ErrValidation
	}
	var saved workspace.RuntimePolicy
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		current, err := lockWorkspaceForIdle(ctx, tx, orgID, workspaceID)
		if err != nil {
			return err
		}
		if err := requireWorkspaceActivityActor(ctx, tx, current, actorUserID); err != nil {
			return err
		}
		if current.Kind == domain.WorkspaceKindTeam {
			if err := lockWorkspaceForMembershipChange(ctx, tx, orgID, workspaceID, actorUserID); err != nil {
				return err
			}
		} else if current.OwnerUserID != actorUserID {
			return ErrForbidden
		}
		saved, err = scanWorkspaceRuntimePolicy(tx.QueryRow(ctx, `
			UPDATE workspaces
			SET idle_timeout_seconds = $3::integer, runtime_network_mode = $4,
			    web_access_enabled = $6, ai_engine_enabled = $7,
			    runtime_policy_revision = CASE
			        WHEN idle_timeout_seconds IS DISTINCT FROM $3 OR runtime_network_mode <> $4
			             OR web_access_enabled IS DISTINCT FROM $6
			             OR ai_engine_enabled IS DISTINCT FROM $7
			        THEN runtime_policy_revision + 1 ELSE runtime_policy_revision END,
			    runtime_network_pending = runtime_network_pending OR runtime_network_mode <> $4,
			    generation = generation + CASE WHEN runtime_network_mode <> $4 THEN 1 ELSE 0 END,
			    observed_state = CASE WHEN runtime_network_mode <> $4
			                         THEN CASE WHEN desired_state = 'running' THEN 'starting' ELSE 'stopping' END
			                         ELSE observed_state END,
			    idle_stop_generation = CASE WHEN runtime_network_mode <> $4 THEN NULL ELSE idle_stop_generation END,
			    idle_stop_retry_at = CASE WHEN runtime_network_mode <> $4 THEN NULL ELSE idle_stop_retry_at END,
			    last_error = CASE WHEN runtime_network_mode <> $4 THEN '' ELSE last_error END,
			    last_activity_at = CASE WHEN runtime_network_mode <> $4 OR (idle_timeout_seconds IS NULL AND $3 IS NOT NULL)
			                            THEN clock_timestamp() ELSE last_activity_at END,
			    updated_at = clock_timestamp()
			WHERE org_id = $1 AND id = $2 AND runtime_policy_revision = $5
			RETURNING `+workspaceRuntimePolicyColumns+`
		`, orgID, workspaceID, policy.IdleTimeoutSeconds, policy.NetworkMode, policy.Revision, policy.WebAccessEnabled, policy.AIEngineEnabled))
		if errors.Is(err, ErrNotFound) {
			return ErrConflict
		}
		return err
	})
	return saved, err
}

func (p *Postgres) ConfirmWorkspaceNetworkPolicy(ctx context.Context, orgID, workspaceID string, generation int64, mode workspace.NetworkMode) error {
	return db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			UPDATE workspaces SET runtime_network_pending = false
			WHERE org_id = $1 AND id = $2 AND generation = $3 AND runtime_network_mode = $4
			  AND runtime_network_pending AND observed_generation = generation
			  AND ((desired_state = 'running' AND observed_state = 'ready')
			       OR (desired_state = 'stopped' AND observed_state = 'stopped'))
		`, orgID, workspaceID, generation, mode)
		return err
	})
}

func (p *Postgres) AcquireWorkspaceActivity(
	ctx context.Context, lease workspace.ActivityLease, ttl time.Duration,
) (domain.Workspace, error) {
	if !validWorkspaceActivity(lease, ttl) {
		return domain.Workspace{}, ErrValidation
	}
	var current domain.Workspace
	err := db.WithTenant(ctx, p.pool, lease.OrgID, func(tx pgx.Tx) error {
		var err error
		current, err = lockWorkspaceForIdle(ctx, tx, lease.OrgID, lease.WorkspaceID)
		if err != nil {
			return err
		}
		if !workspaceActivityMatches(current, lease) {
			return ErrConflict
		}
		if err := requireWorkspaceActivityActor(ctx, tx, current, lease.ActorID); err != nil {
			return err
		}
		if current.DesiredState == domain.WorkspaceDesiredStopped {
			// A new session may start a fully stopped opted-in workspace. Old
			// session generations cannot override a manual or automatic stop.
			if lease.RunningOnly || current.ObservedState != domain.WorkspaceObservedStopped {
				return ErrConflict
			}
			current, err = scanWorkspace(tx.QueryRow(ctx, `
				UPDATE workspaces
				SET desired_state = 'running', observed_state = 'starting', generation = generation + 1,
				    workload_id = $3, last_error = '', last_activity_at = clock_timestamp(),
				    updated_at = clock_timestamp(), idle_stop_generation = NULL, idle_stop_retry_at = NULL
				WHERE org_id = $1 AND id = $2 AND idle_timeout_seconds IS NOT NULL
				RETURNING `+workspaceColumns+`
			`, lease.OrgID, lease.WorkspaceID, lease.WorkloadID))
			if errors.Is(err, ErrNotFound) {
				return ErrConflict
			}
			if err != nil {
				return err
			}
			lease.Generation = current.Generation
		}
		if _, err := tx.Exec(ctx, `
			DELETE FROM workspace_activity_leases
			WHERE org_id = $1 AND workspace_id = $2 AND
			      (generation <> $3 OR expires_at <= clock_timestamp())
		`, lease.OrgID, lease.WorkspaceID, lease.Generation); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO workspace_activity_leases (org_id, workspace_id, workload_id, generation, kind, activity_id, expires_at)
			VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp() + $7::bigint * interval '1 microsecond')
			ON CONFLICT (org_id, workspace_id, workload_id, generation, kind, activity_id) DO UPDATE
			SET expires_at = GREATEST(workspace_activity_leases.expires_at, EXCLUDED.expires_at)
		`, lease.OrgID, lease.WorkspaceID, lease.WorkloadID, lease.Generation, lease.Kind, lease.ID, ttl.Microseconds()); err != nil {
			return err
		}
		current, err = touchWorkspaceActivity(ctx, tx, lease.OrgID, lease.WorkspaceID)
		return err
	})
	return current, err
}

func (p *Postgres) RenewWorkspaceActivity(ctx context.Context, lease workspace.ActivityLease, ttl time.Duration) error {
	if !validWorkspaceActivity(lease, ttl) {
		return ErrValidation
	}
	return db.WithTenant(ctx, p.pool, lease.OrgID, func(tx pgx.Tx) error {
		current, err := lockWorkspaceForIdle(ctx, tx, lease.OrgID, lease.WorkspaceID)
		if err != nil {
			return err
		}
		if !workspaceActivityMatches(current, lease) || current.DesiredState != domain.WorkspaceDesiredRunning {
			return ErrConflict
		}
		if err := requireWorkspaceActivityActor(ctx, tx, current, lease.ActorID); err != nil {
			return err
		}
		updated, err := tx.Exec(ctx, `
			UPDATE workspace_activity_leases
			SET expires_at = GREATEST(expires_at, clock_timestamp() + $7::bigint * interval '1 microsecond')
			WHERE org_id = $1 AND workspace_id = $2 AND workload_id = $3 AND generation = $4
			  AND kind = $5 AND activity_id = $6 AND expires_at > clock_timestamp()
		`, lease.OrgID, lease.WorkspaceID, lease.WorkloadID, lease.Generation, lease.Kind, lease.ID, ttl.Microseconds())
		if err != nil {
			return err
		}
		if updated.RowsAffected() == 0 {
			return ErrConflict
		}
		_, err = touchWorkspaceActivity(ctx, tx, lease.OrgID, lease.WorkspaceID)
		return err
	})
}

func (p *Postgres) ReleaseWorkspaceActivity(ctx context.Context, lease workspace.ActivityLease) error {
	return db.WithTenant(ctx, p.pool, lease.OrgID, func(tx pgx.Tx) error {
		current, err := lockWorkspaceForIdle(ctx, tx, lease.OrgID, lease.WorkspaceID)
		if errors.Is(err, ErrNotFound) {
			return nil
		}
		if err != nil || !workspaceActivityMatches(current, lease) {
			return err
		}
		removed, err := tx.Exec(ctx, `
			DELETE FROM workspace_activity_leases
			WHERE org_id = $1 AND workspace_id = $2 AND workload_id = $3 AND generation = $4 AND kind = $5 AND activity_id = $6
		`, lease.OrgID, lease.WorkspaceID, lease.WorkloadID, lease.Generation, lease.Kind, lease.ID)
		if err != nil || removed.RowsAffected() == 0 {
			return err
		}
		_, err = touchWorkspaceActivity(ctx, tx, lease.OrgID, lease.WorkspaceID)
		return err
	})
}

func requireWorkspaceActivityActor(ctx context.Context, tx pgx.Tx, ws domain.Workspace, actorID string) error {
	if actorID == "" {
		return nil
	}
	var status string
	err := tx.QueryRow(ctx, `SELECT status FROM users WHERE org_id = $1 AND id = $2 FOR SHARE`, ws.OrgID, actorID).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrForbidden
	}
	if err != nil {
		return err
	}
	if status != "active" {
		return ErrForbidden
	}
	allowed := ws.OwnerUserID == actorID
	if ws.Kind == domain.WorkspaceKindTeam {
		err = tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM workspace_memberships WHERE org_id = $1 AND workspace_id = $2 AND user_id = $3)
		`, ws.OrgID, ws.ID, actorID).Scan(&allowed)
	}
	if err != nil {
		return err
	}
	if !allowed {
		return ErrForbidden
	}
	return nil
}

func validWorkspaceActivity(lease workspace.ActivityLease, ttl time.Duration) bool {
	switch lease.Kind {
	case workspace.ActivityTerminal, workspace.ActivityWeb, workspace.ActivityTask:
		return lease.Generation >= 0 && ttl >= time.Millisecond &&
			strings.TrimSpace(lease.ID) != "" && len(lease.ID) <= 128 &&
			strings.TrimSpace(lease.WorkloadID) != "" && len(lease.WorkloadID) <= 128
	default:
		return false
	}
}

func workspaceActivityMatches(current domain.Workspace, lease workspace.ActivityLease) bool {
	workloadID := current.WorkloadID
	if workloadID == "" {
		workloadID = current.ID
	}
	return current.Generation == lease.Generation && workloadID == lease.WorkloadID
}

func lockWorkspaceForIdle(ctx context.Context, tx pgx.Tx, orgID, workspaceID string) (domain.Workspace, error) {
	// Every lease mutation and stop claim takes this lock before reading
	// activity. The manual state and observation methods take the same lock.
	return scanWorkspace(tx.QueryRow(ctx, `
		SELECT `+workspaceColumns+` FROM workspaces WHERE org_id = $1 AND id = $2 FOR UPDATE
	`, orgID, workspaceID))
}

func touchWorkspaceActivity(ctx context.Context, tx pgx.Tx, orgID, workspaceID string) (domain.Workspace, error) {
	return scanWorkspace(tx.QueryRow(ctx, `
		UPDATE workspaces SET last_activity_at = clock_timestamp()
		WHERE org_id = $1 AND id = $2 RETURNING `+workspaceColumns+`
	`, orgID, workspaceID))
}

// These predicates are used both for discovery and after acquiring the
// workspace lock. The second read uses a fresh snapshot after waiting.
const workspaceIdleDue = `
	w.desired_state = 'running' AND w.idle_timeout_seconds IS NOT NULL
	AND COALESCE(w.last_activity_at, w.created_at) + w.idle_timeout_seconds * interval '1 second' <= clock_timestamp()
	AND NOT EXISTS (
	    SELECT 1 FROM workspace_activity_leases l
	    WHERE l.org_id = w.org_id AND l.workspace_id = w.id
	      AND l.workload_id = COALESCE(NULLIF(w.workload_id, ''), w.id::text) AND l.generation = w.generation
	      AND l.expires_at > clock_timestamp()
	)`

const workspaceIdleRetryDue = `
	w.desired_state = 'stopped' AND w.idle_stop_generation = w.generation
	AND (w.observed_state <> 'stopped' OR w.observed_generation <> w.generation)
	AND w.idle_stop_retry_at <= clock_timestamp()`

// ListWorkspaceIdleTenants is used with the existing scheduler connection,
// solely for discovery. The normal application connection remains subject to RLS.
func (p *Postgres) ListWorkspaceIdleTenants(ctx context.Context, after string, limit int) ([]string, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT DISTINCT w.org_id
		FROM workspaces w
		WHERE (NULLIF($1, '') IS NULL OR w.org_id > NULLIF($1, '')::uuid)
		  AND (w.idle_timeout_seconds IS NOT NULL OR w.idle_stop_generation IS NOT NULL)
		  AND ((`+workspaceIdleDue+`) OR (`+workspaceIdleRetryDue+`))
		ORDER BY w.org_id LIMIT $2
	`, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var tenants []string
	for rows.Next() {
		var orgID string
		if err := rows.Scan(&orgID); err != nil {
			return nil, err
		}
		tenants = append(tenants, orgID)
	}
	return tenants, rows.Err()
}

func (p *Postgres) ListWorkspaceIdleCandidates(ctx context.Context, orgID string, limit int) ([]workspace.IdleCandidate, error) {
	if limit < 1 {
		return nil, ErrValidation
	}
	var candidates []workspace.IdleCandidate
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT w.org_id, w.id, w.generation, w.runtime_policy_revision
			FROM workspaces w
			WHERE w.org_id = $1 AND (w.idle_timeout_seconds IS NOT NULL OR w.idle_stop_generation IS NOT NULL)
			  AND ((`+workspaceIdleDue+`) OR (`+workspaceIdleRetryDue+`))
			ORDER BY CASE WHEN w.desired_state = 'running'
			              THEN COALESCE(w.last_activity_at, w.created_at) + w.idle_timeout_seconds * interval '1 second'
			              ELSE w.idle_stop_retry_at END,
			         w.id
			LIMIT $2
		`, orgID, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var candidate workspace.IdleCandidate
			if err := rows.Scan(&candidate.OrgID, &candidate.WorkspaceID, &candidate.Generation, &candidate.PolicyRevision); err != nil {
				return err
			}
			candidates = append(candidates, candidate)
		}
		return rows.Err()
	})
	return candidates, err
}

func (p *Postgres) TryStopIdleWorkspace(
	ctx context.Context, candidate workspace.IdleCandidate, retryAfter time.Duration,
) (domain.Workspace, bool, error) {
	if retryAfter < time.Millisecond {
		return domain.Workspace{}, false, ErrValidation
	}
	var item domain.Workspace
	var claimed bool
	err := db.WithTenant(ctx, p.pool, candidate.OrgID, func(tx pgx.Tx) error {
		var err error
		item, err = lockWorkspaceForIdle(ctx, tx, candidate.OrgID, candidate.WorkspaceID)
		if err != nil || item.Generation != candidate.Generation {
			return err
		}
		var changed domain.Workspace
		if item.DesiredState == domain.WorkspaceDesiredRunning {
			changed, err = scanWorkspace(tx.QueryRow(ctx, `
				UPDATE workspaces w
				SET desired_state = 'stopped', observed_state = 'stopping', generation = generation + 1,
				    idle_stop_generation = generation + 1, idle_stop_retry_at = clock_timestamp() + $4::bigint * interval '1 microsecond',
				    last_error = '', updated_at = clock_timestamp()
				WHERE w.org_id = $1 AND w.id = $2 AND w.runtime_policy_revision = $3 AND (`+workspaceIdleDue+`)
				RETURNING `+workspaceColumns+`
			`, candidate.OrgID, candidate.WorkspaceID, candidate.PolicyRevision, retryAfter.Microseconds()))
		} else {
			changed, err = scanWorkspace(tx.QueryRow(ctx, `
				UPDATE workspaces w
				SET idle_stop_retry_at = clock_timestamp() + $3::bigint * interval '1 microsecond'
				WHERE w.org_id = $1 AND w.id = $2 AND (`+workspaceIdleRetryDue+`)
				RETURNING `+workspaceColumns+`
			`, candidate.OrgID, candidate.WorkspaceID, retryAfter.Microseconds()))
		}
		if errors.Is(err, ErrNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			DELETE FROM workspace_activity_leases WHERE org_id = $1 AND workspace_id = $2
		`, candidate.OrgID, candidate.WorkspaceID); err != nil {
			return err
		}
		item, claimed = changed, true
		return nil
	})
	return item, claimed && err == nil, err
}
