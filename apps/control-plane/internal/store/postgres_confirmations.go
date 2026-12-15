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

const taskConfirmationColumns = `id::text, org_id::text, task_id::text, user_id::text, step_index,
	tool, action, status, COALESCE(decided_by::text, ''), decision_note, expires_at, decided_at, created_at`

func scanTaskConfirmation(row pgx.Row) (domain.TaskConfirmation, error) {
	var item domain.TaskConfirmation
	err := row.Scan(
		&item.ID,
		&item.OrgID,
		&item.TaskID,
		&item.UserID,
		&item.StepIndex,
		&item.Tool,
		&item.Action,
		&item.Status,
		&item.DecidedBy,
		&item.DecisionNote,
		&item.ExpiresAt,
		&item.DecidedAt,
		&item.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.TaskConfirmation{}, ErrNotFound
	}
	if err != nil {
		return domain.TaskConfirmation{}, err
	}
	return item, nil
}

func (p *Postgres) CreateTaskConfirmation(
	ctx context.Context,
	orgID, taskID, userID, tool, action string,
	stepIndex int,
	expiresAt time.Time,
) (domain.TaskConfirmation, error) {
	orgID = strings.TrimSpace(orgID)
	taskID = strings.TrimSpace(taskID)
	userID = strings.TrimSpace(userID)
	tool = strings.TrimSpace(tool)
	action = strings.TrimSpace(action)
	if orgID == "" || taskID == "" || userID == "" || tool == "" || stepIndex < 0 {
		return domain.TaskConfirmation{}, ErrValidation
	}
	if expiresAt.IsZero() {
		expiresAt = time.Now().UTC().Add(24 * time.Hour)
	}
	var item domain.TaskConfirmation
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		item, err = createTaskConfirmationTx(ctx, tx, orgID, taskID, userID, tool, action, stepIndex, expiresAt)
		return err
	})
	if errors.Is(err, ErrValidation) {
		return domain.TaskConfirmation{}, err
	}
	if err != nil {
		return domain.TaskConfirmation{}, fmt.Errorf("create task confirmation: %w", err)
	}
	return item, nil
}

func createTaskConfirmationTx(ctx context.Context, tx pgx.Tx, orgID, taskID, userID, tool, action string, stepIndex int, expiresAt time.Time) (domain.TaskConfirmation, error) {
	return scanTaskConfirmation(tx.QueryRow(ctx, `
		INSERT INTO task_confirmations (org_id, task_id, user_id, step_index, tool, action, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		ON CONFLICT (task_id, step_index) DO UPDATE SET tool = EXCLUDED.tool
		RETURNING `+taskConfirmationColumns, orgID, taskID, userID, stepIndex, tool, action, expiresAt.UTC()))
}

func (p *Postgres) ListTaskConfirmations(
	ctx context.Context,
	orgID, userID, status string,
	limit int,
) ([]domain.TaskConfirmation, error) {
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	status = strings.TrimSpace(status)
	items := make([]domain.TaskConfirmation, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			UPDATE task_confirmations
			SET status = 'expired', decided_at = COALESCE(decided_at, now())
			WHERE org_id = $1::uuid AND user_id = $2::uuid
			  AND status = 'pending' AND expires_at < now()
		`, orgID, userID); err != nil {
			return err
		}
		query := `
			SELECT ` + taskConfirmationColumns + `
			FROM task_confirmations
			WHERE org_id = $1::uuid AND user_id = $2::uuid
		`
		args := []any{orgID, userID}
		if status != "" {
			query += ` AND status = $3`
			args = append(args, status)
			query += ` ORDER BY created_at DESC LIMIT $4`
			args = append(args, limit)
		} else {
			query += ` ORDER BY created_at DESC LIMIT $3`
			args = append(args, limit)
		}
		rows, err := tx.Query(ctx, query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			item, err := scanTaskConfirmation(rows)
			if err != nil {
				return err
			}
			items = append(items, item)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list task confirmations: %w", err)
	}
	return items, nil
}

func (p *Postgres) DecideTaskConfirmation(
	ctx context.Context,
	orgID, confirmationID, actorID, decision, note string,
) (domain.TaskConfirmation, *domain.DesktopTask, error) {
	if decision != domain.ConfirmationApproved && decision != domain.ConfirmationRejected {
		return domain.TaskConfirmation{}, nil, ErrValidation
	}
	note = strings.TrimSpace(note)
	if len([]rune(note)) > 1000 {
		return domain.TaskConfirmation{}, nil, ErrValidation
	}
	var item domain.TaskConfirmation
	var updated *domain.DesktopTask
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		current, err := scanTaskConfirmation(tx.QueryRow(ctx, `
			SELECT `+taskConfirmationColumns+`
			FROM task_confirmations
			WHERE id = $1::uuid AND org_id = $2::uuid AND user_id = $3::uuid
			FOR UPDATE
		`, confirmationID, orgID, actorID))
		if err != nil {
			return err
		}
		if current.Status == domain.ConfirmationPending && time.Now().UTC().After(current.ExpiresAt) {
			if _, err := tx.Exec(ctx, `
				UPDATE task_confirmations
				SET status = 'expired', decided_at = now()
				WHERE id = $1::uuid AND org_id = $2::uuid AND status = 'pending'
			`, confirmationID, orgID); err != nil {
				return err
			}
			return ErrConflict
		}
		if current.Status != domain.ConfirmationPending {
			return ErrConflict
		}
		item, err = scanTaskConfirmation(tx.QueryRow(ctx, `
			UPDATE task_confirmations
			SET status = $3,
			    decided_by = $4::uuid,
			    decision_note = $5,
			    decided_at = now()
			WHERE id = $1::uuid AND org_id = $2::uuid AND status = 'pending'
			RETURNING `+taskConfirmationColumns+`
		`, confirmationID, orgID, decision, actorID, note))
		if errors.Is(err, ErrNotFound) {
			return ErrConflict
		}
		if err != nil {
			return err
		}

		taskStatus := domain.DesktopTaskSucceeded
		errorMessage := ""
		errorCode := ""
		outputSuffix := "已批准高风险操作确认：" + item.Tool
		if decision == domain.ConfirmationRejected {
			taskStatus = domain.DesktopTaskFailed
			errorMessage = "已拒绝高风险操作确认：" + item.Tool
			errorCode = "CONFIRMATION_REJECTED"
			outputSuffix = ""
		}
		task := domain.DesktopTask{ID: item.TaskID, OrgID: orgID, Status: taskStatus}
		err = tx.QueryRow(ctx, `
			UPDATE desktop_tasks
			SET status = $3,
			    output = CASE
			        WHEN $4 = '' THEN output
			        WHEN output = '' THEN $4
			        ELSE output || E'\n' || $4
			    END,
			    error_message = CASE WHEN $5 = '' THEN error_message ELSE $5 END,
			    error_code = CASE WHEN $6 = '' THEN error_code ELSE $6 END,
			    finished_at = now(),
			    updated_at = now(),
			    lease_id = NULL,
			    lease_until = NULL
			WHERE id = $1::uuid AND org_id = $2::uuid AND status = 'awaiting_confirmation'
			RETURNING user_id::text, title, output, error_message, error_code
		`, item.TaskID, orgID, taskStatus, outputSuffix, errorMessage, errorCode).
			Scan(&task.UserID, &task.Title, &task.Output, &task.ErrorMessage, &task.ErrorCode)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if err := insertAudit(ctx, tx, orgID, actorID, "desktop.task.confirmation."+decision,
			"desktop_task", item.TaskID, item.ID, ""); err != nil {
			return err
		}
		updated = &task
		return emitDesktopTaskNotificationTx(ctx, tx, task)
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrConflict) || errors.Is(err, ErrValidation) {
		return domain.TaskConfirmation{}, nil, err
	}
	if err != nil {
		return domain.TaskConfirmation{}, nil, fmt.Errorf("decide task confirmation: %w", err)
	}
	return item, updated, nil
}
