package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

const workspaceColumns = `id, org_id, kind, owner_user_id, runtime_profile_id, desired_state, observed_state,
	node_id, workload_id, volume_id, generation, observed_generation, last_error, last_activity_at,
	created_at, updated_at`

func scanWorkspace(row pgx.Row) (domain.Workspace, error) {
	var item domain.Workspace
	var owner *string
	err := row.Scan(
		&item.ID,
		&item.OrgID,
		&item.Kind,
		&owner,
		&item.RuntimeProfileID,
		&item.DesiredState,
		&item.ObservedState,
		&item.NodeID,
		&item.WorkloadID,
		&item.VolumeID,
		&item.Generation,
		&item.ObservedGen,
		&item.LastError,
		&item.LastActivityAt,
		&item.CreatedAt,
		&item.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.Workspace{}, ErrNotFound
	}
	if err != nil {
		return domain.Workspace{}, err
	}
	if owner != nil {
		item.OwnerUserID = *owner
	}
	return item, nil
}

func (p *Postgres) EnsurePersonalWorkspace(
	ctx context.Context,
	orgID, ownerUserID, runtimeProfileID string,
) (domain.Workspace, bool, error) {
	orgID = strings.TrimSpace(orgID)
	ownerUserID = strings.TrimSpace(ownerUserID)
	runtimeProfileID = strings.TrimSpace(runtimeProfileID)
	if orgID == "" || ownerUserID == "" || runtimeProfileID == "" {
		return domain.Workspace{}, false, ErrValidation
	}

	var (
		item    domain.Workspace
		created bool
	)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		existing, err := scanWorkspace(tx.QueryRow(ctx, `
			SELECT `+workspaceColumns+`
			FROM workspaces
			WHERE org_id = $1 AND kind = 'personal' AND owner_user_id = $2
		`, orgID, ownerUserID))
		if err == nil {
			item = existing
			created = false
			return nil
		}
		if !errors.Is(err, ErrNotFound) {
			return err
		}
		item, err = scanWorkspace(tx.QueryRow(ctx, `
			INSERT INTO workspaces (
				org_id, kind, owner_user_id, runtime_profile_id, desired_state, observed_state
			) VALUES ($1, 'personal', $2, $3, 'stopped', 'stopped')
			RETURNING `+workspaceColumns+`
		`, orgID, ownerUserID, runtimeProfileID))
		if err != nil {
			if isUniqueViolation(err) {
				item, err = scanWorkspace(tx.QueryRow(ctx, `
					SELECT `+workspaceColumns+`
					FROM workspaces
					WHERE org_id = $1 AND kind = 'personal' AND owner_user_id = $2
				`, orgID, ownerUserID))
				if err != nil {
					return err
				}
				created = false
				return nil
			}
			return err
		}
		created = true
		return nil
	})
	if err != nil {
		return domain.Workspace{}, false, fmt.Errorf("ensure personal workspace: %w", err)
	}
	return item, created, nil
}

func (p *Postgres) GetWorkspace(ctx context.Context, orgID, workspaceID string) (domain.Workspace, error) {
	var item domain.Workspace
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		item, err = scanWorkspace(tx.QueryRow(ctx, `
			SELECT `+workspaceColumns+`
			FROM workspaces
			WHERE org_id = $1 AND id = $2
		`, orgID, workspaceID))
		return err
	})
	if errors.Is(err, ErrNotFound) {
		return domain.Workspace{}, ErrNotFound
	}
	if err != nil {
		return domain.Workspace{}, fmt.Errorf("get workspace: %w", err)
	}
	return item, nil
}

func (p *Postgres) ListWorkspaces(ctx context.Context, orgID, viewerUserID string) ([]domain.Workspace, error) {
	items := make([]domain.Workspace, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT `+workspaceColumns+`
			FROM workspaces w
			WHERE w.org_id = $1
			  AND (
			    (w.kind = 'personal' AND w.owner_user_id = $2)
			    OR (
			      w.kind = 'team' AND EXISTS (
			        SELECT 1 FROM workspace_memberships m
			        WHERE m.workspace_id = w.id AND m.org_id = w.org_id AND m.user_id = $2
			      )
			    )
			  )
			ORDER BY w.created_at ASC, w.id ASC
		`, orgID, viewerUserID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			item, err := scanWorkspace(rows)
			if err != nil {
				return err
			}
			items = append(items, item)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list workspaces: %w", err)
	}
	return items, nil
}

func (p *Postgres) SetWorkspaceDesiredState(
	ctx context.Context,
	orgID, workspaceID, actorUserID, desired string,
) (domain.Workspace, error) {
	if desired != domain.WorkspaceDesiredRunning && desired != domain.WorkspaceDesiredStopped {
		return domain.Workspace{}, ErrValidation
	}
	var item domain.Workspace
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		current, err := scanWorkspace(tx.QueryRow(ctx, `
			SELECT `+workspaceColumns+`
			FROM workspaces
			WHERE org_id = $1 AND id = $2
			FOR UPDATE
		`, orgID, workspaceID))
		if err != nil {
			return err
		}
		if current.Kind == domain.WorkspaceKindPersonal {
			if current.OwnerUserID != actorUserID {
				return ErrForbidden
			}
		} else {
			var member bool
			if err := tx.QueryRow(ctx, `
				SELECT EXISTS (
					SELECT 1 FROM workspace_memberships
					WHERE org_id = $1 AND workspace_id = $2 AND user_id = $3
				)
			`, orgID, workspaceID, actorUserID).Scan(&member); err != nil {
				return err
			}
			if !member {
				return ErrForbidden
			}
		}
		if current.DesiredState == desired {
			switch desired {
			case domain.WorkspaceDesiredRunning:
				if current.ObservedState == domain.WorkspaceObservedStarting ||
					current.ObservedState == domain.WorkspaceObservedReady {
					item, err = touchWorkspaceActivity(ctx, tx, orgID, workspaceID)
					return err
				}
			case domain.WorkspaceDesiredStopped:
				if current.ObservedState == domain.WorkspaceObservedStopping ||
					current.ObservedState == domain.WorkspaceObservedStopped {
					item = current
					return nil
				}
			}
		}
		observed := domain.WorkspaceObservedStarting
		if desired == domain.WorkspaceDesiredStopped {
			observed = domain.WorkspaceObservedStopping
		}
		workloadID := current.WorkloadID
		if desired == domain.WorkspaceDesiredRunning && workloadID == "" {
			workloadID = current.ID
		}
		item, err = scanWorkspace(tx.QueryRow(ctx, `
			UPDATE workspaces
			SET desired_state = $3,
			    observed_state = $4,
			    generation = generation + 1,
			    workload_id = $5,
			    last_error = '',
			    last_activity_at = clock_timestamp(),
			    updated_at = now()
			WHERE org_id = $1 AND id = $2
			RETURNING `+workspaceColumns+`
		`, orgID, workspaceID, desired, observed, workloadID))
		return err
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) || errors.Is(err, ErrValidation) {
		return domain.Workspace{}, err
	}
	if err != nil {
		return domain.Workspace{}, fmt.Errorf("set workspace desired state: %w", err)
	}
	return item, nil
}

func (p *Postgres) ApplyWorkspaceObservation(
	ctx context.Context,
	orgID, workspaceID string,
	obs domain.WorkspaceObservation,
) (domain.Workspace, error) {
	var item domain.Workspace
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		current, err := scanWorkspace(tx.QueryRow(ctx, `
			SELECT `+workspaceColumns+`
			FROM workspaces
			WHERE org_id = $1 AND id = $2
			FOR UPDATE
		`, orgID, workspaceID))
		if err != nil {
			return err
		}
		if current.Generation != obs.ExpectedGeneration {
			item = current
			return nil
		}
		observedState := current.ObservedState
		if obs.ObservedState != "" {
			observedState = obs.ObservedState
		}
		nodeID := current.NodeID
		if obs.NodeID != "" {
			nodeID = obs.NodeID
		}
		workloadID := current.WorkloadID
		if obs.WorkloadID != "" || obs.ObservedState == domain.WorkspaceObservedStopped {
			workloadID = obs.WorkloadID
		}
		volumeID := current.VolumeID
		if obs.VolumeID != "" {
			volumeID = obs.VolumeID
		}
		var lastActivity any
		if obs.Ready || obs.ObservedState == domain.WorkspaceObservedReady {
			lastActivity = time.Now().UTC()
		}
		item, err = scanWorkspace(tx.QueryRow(ctx, `
			UPDATE workspaces
			SET observed_state = $3,
			    observed_generation = $4,
			    node_id = $5,
			    workload_id = $6,
			    volume_id = $7,
			    last_error = $8,
			    last_activity_at = COALESCE($9, last_activity_at),
			    updated_at = now()
			WHERE org_id = $1 AND id = $2
			RETURNING `+workspaceColumns+`
		`, orgID, workspaceID, observedState, obs.ObservedGen, nodeID, workloadID, volumeID,
			strings.TrimSpace(obs.LastError), lastActivity))
		return err
	})
	if errors.Is(err, ErrNotFound) {
		return domain.Workspace{}, ErrNotFound
	}
	if err != nil {
		return domain.Workspace{}, fmt.Errorf("apply workspace observation: %w", err)
	}
	return item, nil
}

func (p *Postgres) EnsureTeamWorkspace(
	ctx context.Context,
	orgID, actorUserID, runtimeProfileID string,
) (domain.Workspace, bool, error) {
	orgID = strings.TrimSpace(orgID)
	actorUserID = strings.TrimSpace(actorUserID)
	runtimeProfileID = strings.TrimSpace(runtimeProfileID)
	if orgID == "" || actorUserID == "" || runtimeProfileID == "" {
		return domain.Workspace{}, false, ErrValidation
	}
	var item domain.Workspace
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		created, err := scanWorkspace(tx.QueryRow(ctx, `
			INSERT INTO workspaces (
				org_id, kind, runtime_profile_id, desired_state, observed_state
			) VALUES ($1, 'team', $2, 'stopped', 'stopped')
			RETURNING `+workspaceColumns+`
		`, orgID, runtimeProfileID))
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO workspace_memberships (org_id, workspace_id, user_id, role)
			VALUES ($1, $2, $3, 'owner')
		`, orgID, created.ID, actorUserID); err != nil {
			return err
		}
		item = created
		return nil
	})
	if err != nil {
		return domain.Workspace{}, false, fmt.Errorf("ensure team workspace: %w", err)
	}
	return item, true, nil
}

func (p *Postgres) UserCanAccessWorkspace(
	ctx context.Context, orgID, workspaceID, userID string,
) (bool, error) {
	var allowed bool
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		current, err := scanWorkspace(tx.QueryRow(ctx, `
			SELECT `+workspaceColumns+` FROM workspaces WHERE org_id = $1 AND id = $2
		`, orgID, workspaceID))
		if err != nil {
			return err
		}
		if current.Kind == domain.WorkspaceKindPersonal {
			allowed = current.OwnerUserID == userID
			return nil
		}
		return tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM workspace_memberships
				WHERE org_id = $1 AND workspace_id = $2 AND user_id = $3
			)
		`, orgID, workspaceID, userID).Scan(&allowed)
	})
	if errors.Is(err, ErrNotFound) {
		return false, ErrNotFound
	}
	if err != nil {
		return false, fmt.Errorf("workspace access check: %w", err)
	}
	return allowed, nil
}

func (p *Postgres) ListWorkspaceMembers(
	ctx context.Context, orgID, workspaceID string,
) ([]domain.WorkspaceMembership, error) {
	items := make([]domain.WorkspaceMembership, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		current, err := scanWorkspace(tx.QueryRow(ctx, `
			SELECT `+workspaceColumns+` FROM workspaces WHERE org_id = $1 AND id = $2
		`, orgID, workspaceID))
		if err != nil {
			return err
		}
		if current.Kind != domain.WorkspaceKindTeam {
			return ErrValidation
		}
		rows, err := tx.Query(ctx, `
			SELECT org_id::text, workspace_id::text, user_id::text, role, created_at
			FROM workspace_memberships
			WHERE org_id = $1 AND workspace_id = $2
			ORDER BY created_at ASC
		`, orgID, workspaceID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item domain.WorkspaceMembership
			if err := rows.Scan(&item.OrgID, &item.WorkspaceID, &item.UserID, &item.Role, &item.CreatedAt); err != nil {
				return err
			}
			items = append(items, item)
		}
		return rows.Err()
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrValidation) {
		return nil, err
	}
	if err != nil {
		return nil, fmt.Errorf("list workspace members: %w", err)
	}
	return items, nil
}

func (p *Postgres) AddWorkspaceMember(
	ctx context.Context, orgID, workspaceID, actorUserID, userID, role string,
) (domain.WorkspaceMembership, error) {
	userID = strings.TrimSpace(userID)
	role = strings.TrimSpace(role)
	if role == "" {
		role = domain.WorkspaceMemberRoleMember
	}
	if role != domain.WorkspaceMemberRoleOwner && role != domain.WorkspaceMemberRoleMember {
		return domain.WorkspaceMembership{}, ErrValidation
	}
	var item domain.WorkspaceMembership
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := lockWorkspaceForMembershipChange(ctx, tx, orgID, workspaceID, actorUserID); err != nil {
			return err
		}
		if role == domain.WorkspaceMemberRoleOwner {
			var exists bool
			if err := tx.QueryRow(ctx, `
				SELECT EXISTS (SELECT 1 FROM users WHERE org_id = $1 AND id = $2)
			`, orgID, userID).Scan(&exists); err != nil {
				return err
			}
			if !exists {
				return ErrNotFound
			}
		} else if err := ensureWorkspaceRetainsOwner(ctx, tx, orgID, workspaceID, userID); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
			INSERT INTO workspace_memberships (org_id, workspace_id, user_id, role)
			VALUES ($1, $2, $3, $4)
			ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role
			RETURNING org_id::text, workspace_id::text, user_id::text, role, created_at
		`, orgID, workspaceID, userID, role).Scan(
			&item.OrgID, &item.WorkspaceID, &item.UserID, &item.Role, &item.CreatedAt,
		)
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) ||
		errors.Is(err, ErrValidation) || errors.Is(err, ErrConflict) {
		return domain.WorkspaceMembership{}, err
	}
	if err != nil {
		return domain.WorkspaceMembership{}, fmt.Errorf("add workspace member: %w", err)
	}
	return item, nil
}

func (p *Postgres) RemoveWorkspaceMember(
	ctx context.Context, orgID, workspaceID, actorUserID, userID string,
) error {
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := lockWorkspaceForMembershipChange(ctx, tx, orgID, workspaceID, actorUserID); err != nil {
			return err
		}
		if err := ensureWorkspaceRetainsOwner(ctx, tx, orgID, workspaceID, userID); err != nil {
			return err
		}
		deleted, err := tx.Exec(ctx, `
			DELETE FROM workspace_memberships
			WHERE org_id = $1 AND workspace_id = $2 AND user_id = $3
		`, orgID, workspaceID, userID)
		if err == nil && deleted.RowsAffected() == 0 {
			return ErrNotFound
		}
		return err
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) ||
		errors.Is(err, ErrValidation) || errors.Is(err, ErrConflict) {
		return err
	}
	if err != nil {
		return fmt.Errorf("remove workspace member: %w", err)
	}
	return nil
}

func lockWorkspaceForMembershipChange(ctx context.Context, tx pgx.Tx, orgID, workspaceID, actorUserID string) error {
	// Serialize membership writes before reading the actor's role or checking the remaining owners.
	var kind string
	err := tx.QueryRow(ctx, `
		SELECT kind FROM workspaces WHERE org_id = $1 AND id = $2 FOR NO KEY UPDATE
	`, orgID, workspaceID).Scan(&kind)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if kind != domain.WorkspaceKindTeam {
		return ErrValidation
	}
	var actorIsOwner bool
	err = tx.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1
			FROM workspace_memberships m
			JOIN users u ON u.id = m.user_id AND u.org_id = m.org_id
			WHERE m.org_id = $1 AND m.workspace_id = $2 AND m.user_id = $3 AND m.role = 'owner'
		)
	`, orgID, workspaceID, actorUserID).Scan(&actorIsOwner)
	if err != nil {
		return err
	}
	if !actorIsOwner {
		return ErrForbidden
	}
	return nil
}

func ensureWorkspaceRetainsOwner(ctx context.Context, tx pgx.Tx, orgID, workspaceID, userID string) error {
	var lastOwner bool
	err := tx.QueryRow(ctx, `
		SELECT count(*) = 1 AND count(*) FILTER (WHERE m.user_id = $3) = 1
		FROM workspace_memberships m
		JOIN users u ON u.id = m.user_id AND u.org_id = m.org_id
		WHERE m.org_id = $1 AND m.workspace_id = $2 AND m.role = 'owner'
	`, orgID, workspaceID, userID).Scan(&lastOwner)
	if err != nil {
		return err
	}
	if lastOwner {
		return ErrConflict
	}
	return nil
}
