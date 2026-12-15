package store

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

func (p *Postgres) RegisterWorkspaceWebApp(
	ctx context.Context,
	orgID, workspaceID, actorUserID string,
	port int,
	label string,
) (domain.WorkspaceWebApp, error) {
	if port < 1024 || port > 65535 {
		return domain.WorkspaceWebApp{}, ErrValidation
	}
	label = strings.TrimSpace(label)
	if len([]rune(label)) > 80 {
		return domain.WorkspaceWebApp{}, ErrValidation
	}
	var app domain.WorkspaceWebApp
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		allowed, err := p.userCanAccessWorkspaceTx(ctx, tx, orgID, workspaceID, actorUserID)
		if err != nil {
			return err
		}
		if !allowed {
			return ErrForbidden
		}
		return tx.QueryRow(ctx, `
			INSERT INTO workspace_web_apps (org_id, workspace_id, port, label, created_by)
			VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (workspace_id, port) DO UPDATE
			SET label = CASE WHEN EXCLUDED.label = '' THEN workspace_web_apps.label ELSE EXCLUDED.label END
			RETURNING id::text, org_id::text, workspace_id::text, port, label, created_by::text, created_at
		`, orgID, workspaceID, port, label, actorUserID).Scan(
			&app.ID, &app.OrgID, &app.WorkspaceID, &app.Port, &app.Label, &app.CreatedBy, &app.CreatedAt,
		)
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) || errors.Is(err, ErrValidation) {
		return domain.WorkspaceWebApp{}, err
	}
	if err != nil {
		return domain.WorkspaceWebApp{}, fmt.Errorf("register workspace web app: %w", err)
	}
	return app, nil
}

func (p *Postgres) ListWorkspaceWebApps(
	ctx context.Context, orgID, workspaceID, actorUserID string,
) ([]domain.WorkspaceWebApp, error) {
	items := make([]domain.WorkspaceWebApp, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		allowed, err := p.userCanAccessWorkspaceTx(ctx, tx, orgID, workspaceID, actorUserID)
		if err != nil {
			return err
		}
		if !allowed {
			return ErrForbidden
		}
		rows, err := tx.Query(ctx, `
			SELECT id::text, org_id::text, workspace_id::text, port, label, created_by::text, created_at
			FROM workspace_web_apps
			WHERE org_id = $1 AND workspace_id = $2
			ORDER BY port ASC
		`, orgID, workspaceID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var app domain.WorkspaceWebApp
			if err := rows.Scan(
				&app.ID, &app.OrgID, &app.WorkspaceID, &app.Port, &app.Label, &app.CreatedBy, &app.CreatedAt,
			); err != nil {
				return err
			}
			items = append(items, app)
		}
		return rows.Err()
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) {
		return nil, err
	}
	if err != nil {
		return nil, fmt.Errorf("list workspace web apps: %w", err)
	}
	return items, nil
}

func (p *Postgres) GetWorkspaceWebAppByPort(
	ctx context.Context, orgID, workspaceID string, port int,
) (domain.WorkspaceWebApp, error) {
	var app domain.WorkspaceWebApp
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT id::text, org_id::text, workspace_id::text, port, label, created_by::text, created_at
			FROM workspace_web_apps
			WHERE org_id = $1 AND workspace_id = $2 AND port = $3
		`, orgID, workspaceID, port).Scan(
			&app.ID, &app.OrgID, &app.WorkspaceID, &app.Port, &app.Label, &app.CreatedBy, &app.CreatedAt,
		)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.WorkspaceWebApp{}, ErrNotFound
	}
	if err != nil {
		return domain.WorkspaceWebApp{}, fmt.Errorf("get workspace web app: %w", err)
	}
	return app, nil
}

func (p *Postgres) userCanAccessWorkspaceTx(
	ctx context.Context, tx pgx.Tx, orgID, workspaceID, userID string,
) (bool, error) {
	current, err := scanWorkspace(tx.QueryRow(ctx, `
		SELECT `+workspaceColumns+` FROM workspaces WHERE org_id = $1 AND id = $2
	`, orgID, workspaceID))
	if err != nil {
		return false, err
	}
	if current.Kind == domain.WorkspaceKindPersonal {
		return current.OwnerUserID == userID, nil
	}
	var allowed bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM workspace_memberships
			WHERE org_id = $1 AND workspace_id = $2 AND user_id = $3
		)
	`, orgID, workspaceID, userID).Scan(&allowed); err != nil {
		return false, err
	}
	return allowed, nil
}
