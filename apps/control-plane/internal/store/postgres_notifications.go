package store

import (
	"context"
	"fmt"
	"strings"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

const userNotificationColumns = `n.id::text, n.org_id::text, n.user_id::text, n.kind,
	COALESCE(n.task_id::text, ''), n.title, n.body, n.artifact_path, n.created_at`

func insertUserNotificationTx(
	ctx context.Context,
	tx pgx.Tx,
	orgID, userID, kind, taskID, title, body, artifactPath string,
) error {
	kind = strings.TrimSpace(kind)
	title = strings.TrimSpace(title)
	if kind == "" || title == "" {
		return nil
	}
	var task any
	if strings.TrimSpace(taskID) == "" {
		task = nil
	} else {
		task = taskID
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO user_notifications (
			org_id, user_id, kind, task_id, title, body, artifact_path
		) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6, $7)
	`, orgID, userID, kind, task, title, strings.TrimSpace(body), strings.TrimSpace(artifactPath))
	return err
}

func emitDesktopTaskNotificationTx(ctx context.Context, tx pgx.Tx, task domain.DesktopTask) error {
	kind := domain.NotificationKindForDesktopTask(task.Status)
	if kind == "" {
		return nil
	}
	title := strings.TrimSpace(task.Title)
	if title == "" {
		title = "桌面任务"
	}
	body := strings.TrimSpace(task.Output)
	if task.Status == domain.DesktopTaskFailed && task.ErrorMessage != "" {
		body = task.ErrorMessage
	}
	artifact := ""
	if task.Status == domain.DesktopTaskSucceeded && strings.TrimSpace(task.Output) != "" {
		artifact = "tasks/" + task.ID + "/output.txt"
	}
	return insertUserNotificationTx(ctx, tx, task.OrgID, task.UserID, kind, task.ID, title, body, artifact)
}

func (p *Postgres) CreateUserNotification(
	ctx context.Context,
	orgID, userID, kind, taskID, title, body, artifactPath string,
) (domain.UserNotification, error) {
	orgID = strings.TrimSpace(orgID)
	userID = strings.TrimSpace(userID)
	kind = strings.TrimSpace(kind)
	title = strings.TrimSpace(title)
	if orgID == "" || userID == "" || kind == "" || title == "" {
		return domain.UserNotification{}, ErrValidation
	}
	var item domain.UserNotification
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var task any
		if strings.TrimSpace(taskID) == "" {
			task = nil
		} else {
			task = taskID
		}
		return tx.QueryRow(ctx, `
			INSERT INTO user_notifications (
				org_id, user_id, kind, task_id, title, body, artifact_path
			) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6, $7)
			RETURNING id::text, org_id::text, user_id::text, kind,
			          COALESCE(task_id::text, ''), title, body, artifact_path, created_at
		`, orgID, userID, kind, task, title, strings.TrimSpace(body), strings.TrimSpace(artifactPath),
		).Scan(
			&item.ID, &item.OrgID, &item.UserID, &item.Kind, &item.TaskID,
			&item.Title, &item.Body, &item.ArtifactPath, &item.CreatedAt,
		)
	})
	if err != nil {
		return domain.UserNotification{}, fmt.Errorf("create user notification: %w", err)
	}
	return item, nil
}

func (p *Postgres) ListUserNotifications(
	ctx context.Context,
	orgID, userID, cursor string,
	limit int,
) ([]domain.UserNotification, string, error) {
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	items := make([]domain.UserNotification, 0, limit)
	var nextCursor string
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		query := `
			SELECT ` + userNotificationColumns + `,
			       link.run_id::text, link.workspace_id::text,
			       EXISTS (
			           SELECT 1 FROM user_notification_reads r
			           WHERE r.org_id = n.org_id AND r.user_id = n.user_id
			             AND r.notification_id = n.id
			       ) AS is_read
			FROM user_notifications n
			LEFT JOIN LATERAL (
			    SELECT cr.id AS run_id, cr.workspace_id
			    FROM cloud_agent_runs cr
			    JOIN workspaces w
			      ON w.id = cr.workspace_id AND w.org_id = cr.org_id
			    JOIN users u
			      ON u.org_id = cr.org_id AND u.id = cr.owner_user_id
			    WHERE cr.id = n.cloud_run_id
			      AND cr.org_id = n.org_id
			      AND cr.owner_user_id = n.user_id
			      AND w.kind = 'personal'
			      AND w.owner_user_id = n.user_id
			      AND u.status = 'active'
			) link ON true
			WHERE n.org_id = $1::uuid AND n.user_id = $2::uuid
		`
		args := []any{orgID, userID}
		if strings.TrimSpace(cursor) != "" {
			query += `
			  AND (n.created_at, n.id) < (
			      SELECT created_at, id FROM user_notifications
			      WHERE id = $3::uuid AND org_id = $1::uuid AND user_id = $2::uuid
			  )
			`
			args = append(args, cursor)
			query += ` ORDER BY n.created_at DESC, n.id DESC LIMIT $4`
			args = append(args, limit+1)
		} else {
			query += ` ORDER BY n.created_at DESC, n.id DESC LIMIT $3`
			args = append(args, limit+1)
		}
		rows, err := tx.Query(ctx, query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item domain.UserNotification
			var read bool
			var runID, workspaceID *string
			if err := rows.Scan(
				&item.ID, &item.OrgID, &item.UserID, &item.Kind, &item.TaskID,
				&item.Title, &item.Body, &item.ArtifactPath, &item.CreatedAt,
				&runID, &workspaceID, &read,
			); err != nil {
				return err
			}
			item.Read = read
			if runID != nil && workspaceID != nil && *runID != "" && *workspaceID != "" {
				item.CloudAgentRun = &domain.CloudAgentRunRef{
					WorkspaceID: *workspaceID,
					RunID:       *runID,
				}
			}
			items = append(items, item)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if len(items) > limit {
			nextCursor = items[limit-1].ID
			items = items[:limit]
		}
		return nil
	})
	if err != nil {
		return nil, "", fmt.Errorf("list user notifications: %w", err)
	}
	return items, nextCursor, nil
}

func (p *Postgres) MarkUserNotificationsRead(
	ctx context.Context,
	orgID, userID string,
	ids []string,
) (int, error) {
	orgID = strings.TrimSpace(orgID)
	userID = strings.TrimSpace(userID)
	if orgID == "" || userID == "" {
		return 0, ErrValidation
	}
	clean := make([]string, 0, len(ids))
	seen := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		clean = append(clean, id)
	}
	if len(clean) == 0 {
		return 0, nil
	}
	var count int
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			INSERT INTO user_notification_reads (org_id, user_id, notification_id)
			SELECT n.org_id, n.user_id, n.id
			FROM user_notifications n
			WHERE n.org_id = $1::uuid AND n.user_id = $2::uuid
			  AND n.id = ANY($3::uuid[])
			ON CONFLICT DO NOTHING
		`, orgID, userID, clean)
		if err != nil {
			return err
		}
		count = int(tag.RowsAffected())
		return nil
	})
	if err != nil {
		return 0, fmt.Errorf("mark user notifications read: %w", err)
	}
	return count, nil
}
