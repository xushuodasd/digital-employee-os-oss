package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

const personalTokenColumns = `id, org_id, user_id, name, token_prefix, scopes, daily_task_limit,
	expires_at, last_used_at, revoked_at, created_at`

func scanPersonalToken(row pgx.Row) (domain.PersonalAccessToken, error) {
	var token domain.PersonalAccessToken
	err := row.Scan(
		&token.ID,
		&token.OrgID,
		&token.UserID,
		&token.Name,
		&token.TokenPrefix,
		&token.Scopes,
		&token.DailyTaskLimit,
		&token.ExpiresAt,
		&token.LastUsedAt,
		&token.RevokedAt,
		&token.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.PersonalAccessToken{}, ErrNotFound
	}
	if err != nil {
		return domain.PersonalAccessToken{}, err
	}
	if token.Scopes == nil {
		token.Scopes = []string{}
	}
	return token, nil
}

func (p *Postgres) CreatePersonalAccessToken(
	ctx context.Context,
	orgID, userID, actorID, traceID string,
	input domain.PATInput,
) (domain.PersonalAccessToken, error) {
	var token domain.PersonalAccessToken
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		token, err = scanPersonalToken(tx.QueryRow(ctx, `
			INSERT INTO personal_access_tokens (
				org_id, user_id, name, token_hash, token_prefix, scopes, daily_task_limit, expires_at
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
			RETURNING `+personalTokenColumns+`
		`, orgID, userID, input.Name, input.TokenHash, input.TokenPrefix,
			input.Scopes, input.DailyTaskLimit, input.ExpiresAt))
		if err != nil {
			if isUniqueViolation(err) {
				return ErrConflict
			}
			return err
		}
		return insertAudit(ctx, tx, orgID, actorID, "pat.create",
			"personal_access_token", token.ID, "", traceID)
	})
	if errors.Is(err, ErrConflict) {
		return domain.PersonalAccessToken{}, ErrConflict
	}
	if err != nil {
		return domain.PersonalAccessToken{}, fmt.Errorf("create personal access token: %w", err)
	}
	return token, nil
}

func (p *Postgres) ListPersonalAccessTokens(
	ctx context.Context,
	orgID, userID string,
) ([]domain.PersonalAccessToken, error) {
	items := make([]domain.PersonalAccessToken, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT `+personalTokenColumns+`
			FROM personal_access_tokens
			WHERE org_id = $1 AND user_id = $2
			ORDER BY created_at DESC
		`, orgID, userID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			token, err := scanPersonalToken(rows)
			if err != nil {
				return err
			}
			items = append(items, token)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list personal access tokens: %w", err)
	}
	return items, nil
}

func (p *Postgres) RevokePersonalAccessToken(
	ctx context.Context,
	orgID, userID, tokenID, actorID, traceID string,
) error {
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			UPDATE personal_access_tokens
			SET revoked_at = COALESCE(revoked_at, now())
			WHERE id = $1 AND org_id = $2 AND user_id = $3
		`, tokenID, orgID, userID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return insertAudit(ctx, tx, orgID, actorID, "pat.revoke",
			"personal_access_token", tokenID, "", traceID)
	})
	if errors.Is(err, ErrNotFound) {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("revoke personal access token: %w", err)
	}
	return nil
}

// ResolvePersonalAccessToken 必须在租户上下文之外执行，因此使用 SECURITY DEFINER 函数。
// 函数内部会同时更新 last_used_at，并只返回未撤销且未过期的令牌。
func (p *Postgres) ResolvePersonalAccessToken(
	ctx context.Context,
	tokenHash string,
) (domain.PATPrincipal, error) {
	var principal domain.PATPrincipal
	var expiresAt time.Time
	var rolesValidUntil *time.Time
	err := p.pool.QueryRow(ctx, `
		SELECT token_id, org_id, user_id, name, scopes, roles, role_permissions,
		       department, data_scope, roles_valid_until, expires_at, daily_task_limit
		FROM deos_resolve_pat($1)
	`, tokenHash).Scan(
		&principal.TokenID,
		&principal.OrgID,
		&principal.UserID,
		&principal.Name,
		&principal.Scopes,
		&principal.Roles,
		&principal.RolePermissions,
		&principal.Department,
		&principal.DataScope,
		&rolesValidUntil,
		&expiresAt,
		&principal.DailyTaskLimit,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.PATPrincipal{}, ErrNotFound
	}
	if err != nil {
		return domain.PATPrincipal{}, fmt.Errorf("resolve personal access token: %w", err)
	}
	if principal.Scopes == nil {
		principal.Scopes = []string{}
	}
	if principal.Roles == nil {
		principal.Roles = []string{}
	}
	principal.RolesValidUntil = rolesValidUntil
	return principal, nil
}

const desktopTaskColumns = `t.id, t.org_id, t.user_id,
	COALESCE(t.employee_id::text, ''), COALESCE(e.name, ''),
	t.title, t.input, t.model, t.status, t.output, t.error_message, t.error_code,
	t.prompt_tokens, t.completion_tokens, t.cost_micros, t.steps,
	t.trace_id, t.source, t.external_id, t.metadata, t.idempotency_key,
	COALESCE(t.pat_token_id::text, ''), t.started_at, t.finished_at, t.created_at, t.updated_at`

func scanDesktopTask(row pgx.Row) (domain.DesktopTask, error) {
	var task domain.DesktopTask
	var steps, metadata []byte
	err := row.Scan(
		&task.ID,
		&task.OrgID,
		&task.UserID,
		&task.EmployeeID,
		&task.EmployeeName,
		&task.Title,
		&task.Input,
		&task.Model,
		&task.Status,
		&task.Output,
		&task.ErrorMessage,
		&task.ErrorCode,
		&task.PromptTokens,
		&task.CompletionTokens,
		&task.CostMicros,
		&steps,
		&task.TraceID,
		&task.Source,
		&task.ExternalID,
		&metadata,
		&task.IdempotencyKey,
		&task.PATTokenID,
		&task.StartedAt,
		&task.FinishedAt,
		&task.CreatedAt,
		&task.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.DesktopTask{}, ErrNotFound
	}
	if err != nil {
		return domain.DesktopTask{}, err
	}
	task.Steps = make([]domain.EmployeeRunStep, 0)
	if len(steps) > 0 {
		if err := json.Unmarshal(steps, &task.Steps); err != nil {
			return domain.DesktopTask{}, fmt.Errorf("decode desktop task steps: %w", err)
		}
	}
	if len(metadata) > 0 {
		task.Metadata = append(json.RawMessage(nil), metadata...)
	}
	return task, nil
}

const desktopTaskFrom = `
	FROM desktop_tasks t
	LEFT JOIN digital_employees e ON e.id = t.employee_id`

func (p *Postgres) CreateDesktopTask(
	ctx context.Context,
	orgID, userID string,
	input domain.DesktopTaskInput,
	traceID string,
) (domain.DesktopTask, bool, error) {
	source := input.Source
	if source == "" {
		source = "desktop-api"
	}
	metadata := input.Metadata
	if len(metadata) == 0 {
		metadata = json.RawMessage(`{}`)
	}

	var taskID string
	replayed := false
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var employeeID any
		if input.EmployeeID != "" {
			var exists bool
			if err := tx.QueryRow(ctx, `
				SELECT EXISTS (
					SELECT 1 FROM digital_employees WHERE id = $1 AND org_id = $2
				)
			`, input.EmployeeID, orgID).Scan(&exists); err != nil {
				return err
			}
			if !exists {
				return ErrNotFound
			}
			employeeID = input.EmployeeID
		}
		err := tx.QueryRow(ctx, `
			INSERT INTO desktop_tasks (
				org_id, user_id, employee_id, title, input, model, status, trace_id,
				source, external_id, idempotency_key, metadata, pat_token_id
			)
			VALUES ($1, $2, $3, $4, $5, $6, 'queued', $7, $8, $9, $10, $11, $12)
			ON CONFLICT (org_id, user_id, idempotency_key) WHERE idempotency_key <> ''
			DO NOTHING
			RETURNING id
		`, orgID, userID, employeeID, input.Title, input.Input, input.Model, traceID,
			source, input.ExternalID, input.IdempotencyKey, metadata,
			nullable(input.PATTokenID),
		).Scan(&taskID)
		if errors.Is(err, pgx.ErrNoRows) && input.IdempotencyKey != "" {
			// 幂等键命中：返回已存在的任务，不再重复创建或写审计。
			if err := tx.QueryRow(ctx, `
				SELECT id FROM desktop_tasks
				WHERE org_id = $1 AND user_id = $2 AND idempotency_key = $3
			`, orgID, userID, input.IdempotencyKey).Scan(&taskID); err != nil {
				return err
			}
			replayed = true
			return nil
		}
		if err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, userID, "desktop.task.create",
			"desktop_task", taskID, "", traceID)
	})
	if errors.Is(err, ErrNotFound) {
		return domain.DesktopTask{}, false, ErrNotFound
	}
	if err != nil {
		return domain.DesktopTask{}, false, fmt.Errorf("create desktop task: %w", err)
	}
	task, err := p.getDesktopTask(ctx, orgID, userID, taskID)
	if err != nil {
		return domain.DesktopTask{}, false, err
	}
	return task, replayed, nil
}

func (p *Postgres) FindDesktopTaskByIdempotencyKey(
	ctx context.Context,
	orgID, userID, idempotencyKey string,
) (domain.DesktopTask, error) {
	if idempotencyKey == "" {
		return domain.DesktopTask{}, ErrNotFound
	}
	var taskID string
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT id FROM desktop_tasks
			WHERE org_id = $1 AND user_id = $2 AND idempotency_key = $3
		`, orgID, userID, idempotencyKey).Scan(&taskID)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.DesktopTask{}, ErrNotFound
	}
	if err != nil {
		return domain.DesktopTask{}, fmt.Errorf("find desktop task by idempotency key: %w", err)
	}
	return p.getDesktopTask(ctx, orgID, userID, taskID)
}

func (p *Postgres) CountDesktopTasksSince(
	ctx context.Context,
	orgID, userID, patTokenID string,
	since time.Time,
) (int, error) {
	var count int
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		query := `
			SELECT count(*) FROM desktop_tasks
			WHERE org_id = $1 AND user_id = $2 AND created_at >= $3`
		args := []any{orgID, userID, since}
		if patTokenID != "" {
			query += " AND pat_token_id = $4"
			args = append(args, patTokenID)
		} else {
			query += " AND pat_token_id IS NULL"
		}
		return tx.QueryRow(ctx, query, args...).Scan(&count)
	})
	if err != nil {
		return 0, fmt.Errorf("count desktop tasks: %w", err)
	}
	return count, nil
}

// DesktopTaskStaleAfter limits how long a task without a lease can stay queued or running.
const DesktopTaskStaleAfter = 30 * time.Minute

// The scheduler and user-scoped reads apply the same guarded transition. A live
// lease takes precedence over task age. Only tasks without a lease use the cutoff.
const desktopRecoveryCandidates = `
	WITH candidates AS (
		SELECT t.org_id, t.id, t.xmin AS revision, CASE
		    WHEN t.status IN ('queued', 'running')
		      AND (t.lease_until < now() OR (t.lease_until IS NULL AND t.created_at < $1))
		      THEN 'interrupted'
		    WHEN t.status = 'awaiting_confirmation'
		      AND NOT EXISTS (SELECT 1 FROM task_confirmations c WHERE c.org_id = t.org_id AND c.task_id = t.id)
		      THEN 'missing'
		    WHEN t.status = 'awaiting_confirmation' AND EXISTS (
		        SELECT 1 FROM task_confirmations c WHERE c.org_id = t.org_id AND c.task_id = t.id
		          AND (c.status = 'expired' OR (c.status = 'pending' AND c.expires_at < now()))
		    ) THEN 'expired'
		END AS reason
		FROM desktop_tasks t
		WHERE t.status IN ('queued', 'running', 'awaiting_confirmation')`

// Match the row version observed when checking the lease and confirmation. A
// concurrent finish may have committed a confirmation invisible to this scan's snapshot.
const applyDesktopRecovery = `
	)
	UPDATE desktop_tasks t
	SET status = 'failed',
	    error_message = CASE WHEN t.error_message <> '' THEN t.error_message ELSE
	        CASE c.reason WHEN 'interrupted' THEN '服务重启，任务未完成'
	                      WHEN 'missing' THEN '确认单缺失，任务未完成'
	                      WHEN 'expired' THEN '确认已过期' END END,
	    error_code = CASE WHEN t.error_code = '' AND c.reason = 'expired'
	                      THEN 'CONFIRMATION_EXPIRED' ELSE t.error_code END,
	    finished_at = now(), updated_at = now(), lease_id = NULL, lease_until = NULL
	FROM candidates c
	WHERE c.reason IS NOT NULL AND t.org_id = c.org_id AND t.id = c.id AND t.xmin = c.revision`

func recoverUserDesktopTasks(ctx context.Context, tx pgx.Tx, orgID, userID, taskID string) error {
	query := desktopRecoveryCandidates + " AND t.org_id = $2 AND t.user_id = $3"
	args := []any{time.Now().UTC().Add(-DesktopTaskStaleAfter), orgID, userID}
	if taskID != "" {
		query += " AND t.id = $4"
		args = append(args, taskID)
	}
	_, err := tx.Exec(ctx, query+applyDesktopRecovery, args...)
	return err
}

func (p *Postgres) ListDesktopTasks(
	ctx context.Context,
	orgID, userID, status string,
	limit int,
) ([]domain.DesktopTask, error) {
	items := make([]domain.DesktopTask, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := recoverUserDesktopTasks(ctx, tx, orgID, userID, ""); err != nil {
			return err
		}
		query := `SELECT ` + desktopTaskColumns + desktopTaskFrom + `
			WHERE t.org_id = $1 AND t.user_id = $2`
		args := []any{orgID, userID}
		if status != "" {
			query += fmt.Sprintf(" AND t.status = $%d", len(args)+1)
			args = append(args, status)
		}
		query += fmt.Sprintf(" ORDER BY t.created_at DESC LIMIT $%d", len(args)+1)
		args = append(args, limit)

		rows, err := tx.Query(ctx, query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			task, err := scanDesktopTask(rows)
			if err != nil {
				return err
			}
			items = append(items, task)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list desktop tasks: %w", err)
	}
	return items, nil
}

func (p *Postgres) getDesktopTask(
	ctx context.Context,
	orgID, userID, taskID string,
) (domain.DesktopTask, error) {
	var task domain.DesktopTask
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := recoverUserDesktopTasks(ctx, tx, orgID, userID, taskID); err != nil {
			return err
		}
		var err error
		task, err = scanDesktopTask(tx.QueryRow(ctx, `
			SELECT `+desktopTaskColumns+desktopTaskFrom+`
			WHERE t.org_id = $1 AND t.user_id = $2 AND t.id = $3
		`, orgID, userID, taskID))
		return err
	})
	if errors.Is(err, ErrNotFound) {
		return domain.DesktopTask{}, ErrNotFound
	}
	if err != nil {
		return domain.DesktopTask{}, fmt.Errorf("get desktop task: %w", err)
	}
	return task, nil
}

func (p *Postgres) GetDesktopTask(
	ctx context.Context,
	orgID, userID, taskID string,
) (domain.DesktopTask, error) {
	return p.getDesktopTask(ctx, orgID, userID, taskID)
}

func (p *Postgres) StartDesktopTask(ctx context.Context, orgID, taskID string) (domain.DesktopTask, error) {
	var userID, traceID string
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			UPDATE desktop_tasks
			SET status = 'running',
			    started_at = COALESCE(started_at, now()),
			    updated_at = now(),
			    lease_id = COALESCE(lease_id, gen_random_uuid()),
			    lease_until = now() + interval '5 minutes',
			    attempt_count = CASE WHEN status = 'queued' THEN attempt_count + 1 ELSE attempt_count END
			WHERE id = $1 AND org_id = $2 AND status IN ('queued', 'running')
			RETURNING user_id::text, trace_id
		`, taskID, orgID).Scan(&userID, &traceID)
		if errors.Is(err, pgx.ErrNoRows) {
			var exists bool
			if err := tx.QueryRow(ctx, `
				SELECT EXISTS (SELECT 1 FROM desktop_tasks WHERE id = $1 AND org_id = $2)
			`, taskID, orgID).Scan(&exists); err != nil {
				return err
			}
			if !exists {
				return ErrNotFound
			}
			return ErrConflict
		}
		if err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, userID, "desktop.task.start",
			"desktop_task", taskID, "", traceID)
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrConflict) {
		return domain.DesktopTask{}, err
	}
	if err != nil {
		return domain.DesktopTask{}, fmt.Errorf("start desktop task: %w", err)
	}
	return p.getDesktopTask(ctx, orgID, userID, taskID)
}

func (p *Postgres) FinishDesktopTask(
	ctx context.Context,
	orgID, taskID string,
	result domain.DesktopTaskResult,
) (domain.DesktopTask, error) {
	steps, err := json.Marshal(result.Steps)
	if err != nil {
		return domain.DesktopTask{}, fmt.Errorf("encode desktop task steps: %w", err)
	}
	if result.Steps == nil {
		steps = []byte("[]")
	}
	var userID, traceID string
	finishedAtSQL := "now()"
	if result.Status == domain.DesktopTaskAwaitingConfirmation {
		finishedAtSQL = "NULL"
	}
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			UPDATE desktop_tasks
			SET status = $3,
			    output = $4,
			    error_message = $5,
			    prompt_tokens = $6,
			    completion_tokens = $7,
			    cost_micros = $8,
			    steps = $9::jsonb,
			    trace_id = CASE WHEN $10 = '' THEN trace_id ELSE $10 END,
			    error_code = $11,
			    finished_at = `+finishedAtSQL+`,
			    updated_at = now(),
			    lease_id = NULL,
			    lease_until = NULL
			WHERE id = $1 AND org_id = $2 AND status IN ('queued', 'running')
			RETURNING user_id::text, trace_id
		`, taskID, orgID, result.Status, result.Output, result.ErrorMessage,
			result.PromptTokens, result.CompletionTokens, result.CostMicros,
			string(steps), result.TraceID, result.ErrorCode,
		).Scan(&userID, &traceID)
		if errors.Is(err, pgx.ErrNoRows) {
			var exists bool
			if err := tx.QueryRow(ctx, `
				SELECT EXISTS (SELECT 1 FROM desktop_tasks WHERE id = $1 AND org_id = $2)
			`, taskID, orgID).Scan(&exists); err != nil {
				return err
			}
			if !exists {
				return ErrNotFound
			}
			return ErrConflict
		}
		if err != nil {
			return err
		}
		action := "desktop.task.finish"
		switch result.Status {
		case domain.DesktopTaskFailed:
			action = "desktop.task.fail"
		case domain.DesktopTaskAwaitingConfirmation:
			index, step, err := desktopConfirmationStep(result.Steps)
			if err != nil {
				return err
			}
			if _, err := createTaskConfirmationTx(ctx, tx, orgID, taskID, userID, strings.TrimSpace(step.Tool), strings.TrimSpace(step.Detail), index, time.Now().UTC().Add(24*time.Hour)); err != nil {
				return err
			}
			action = "desktop.task.await_confirmation"
		}
		if err := insertAudit(ctx, tx, orgID, userID, action, "desktop_task", taskID, "", traceID); err != nil {
			return err
		}
		var title string
		if err := tx.QueryRow(ctx, `
			SELECT title FROM desktop_tasks WHERE id = $1 AND org_id = $2
		`, taskID, orgID).Scan(&title); err != nil {
			return err
		}
		return emitDesktopTaskNotificationTx(ctx, tx, domain.DesktopTask{
			ID: taskID, OrgID: orgID, UserID: userID, Title: title,
			Status: result.Status, Output: result.Output, ErrorMessage: result.ErrorMessage,
		})
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrConflict) {
		return domain.DesktopTask{}, err
	}
	if err != nil {
		return domain.DesktopTask{}, fmt.Errorf("finish desktop task: %w", err)
	}
	return p.getDesktopTask(ctx, orgID, userID, taskID)
}

func (p *Postgres) CancelDesktopTask(
	ctx context.Context,
	orgID, userID, taskID, traceID string,
) (domain.DesktopTask, error) {
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			UPDATE desktop_tasks
			SET status = 'cancelled',
			    error_message = CASE WHEN error_message = '' THEN '任务已取消' ELSE error_message END,
			    finished_at = now(),
			    updated_at = now()
			WHERE id = $1 AND org_id = $2 AND user_id = $3
			  AND status IN ('queued', 'running', 'awaiting_confirmation')
		`, taskID, orgID, userID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			var exists bool
			if err := tx.QueryRow(ctx, `
				SELECT EXISTS (
					SELECT 1 FROM desktop_tasks WHERE id = $1 AND org_id = $2 AND user_id = $3
				)
			`, taskID, orgID, userID).Scan(&exists); err != nil {
				return err
			}
			if !exists {
				return ErrNotFound
			}
			return ErrConflict
		}
		if err := insertAudit(ctx, tx, orgID, userID, "desktop.task.cancel",
			"desktop_task", taskID, "", traceID); err != nil {
			return err
		}
		var title, output, errorMessage string
		if err := tx.QueryRow(ctx, `
			SELECT title, output, error_message FROM desktop_tasks WHERE id = $1 AND org_id = $2
		`, taskID, orgID).Scan(&title, &output, &errorMessage); err != nil {
			return err
		}
		return emitDesktopTaskNotificationTx(ctx, tx, domain.DesktopTask{
			ID: taskID, OrgID: orgID, UserID: userID, Title: title,
			Status: domain.DesktopTaskCancelled, Output: output, ErrorMessage: errorMessage,
		})
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrConflict) {
		return domain.DesktopTask{}, err
	}
	if err != nil {
		return domain.DesktopTask{}, fmt.Errorf("cancel desktop task: %w", err)
	}
	return p.getDesktopTask(ctx, orgID, userID, taskID)
}

const desktopWebhookColumns = `id, org_id, user_id, url, secret, events, enabled,
	last_delivery_at, COALESCE(last_status, 0), last_error, created_at`

func scanDesktopWebhook(row pgx.Row) (domain.DesktopWebhook, error) {
	var webhook domain.DesktopWebhook
	err := row.Scan(
		&webhook.ID,
		&webhook.OrgID,
		&webhook.UserID,
		&webhook.URL,
		&webhook.Secret,
		&webhook.Events,
		&webhook.Enabled,
		&webhook.LastDeliveryAt,
		&webhook.LastStatus,
		&webhook.LastError,
		&webhook.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.DesktopWebhook{}, ErrNotFound
	}
	if err != nil {
		return domain.DesktopWebhook{}, err
	}
	if webhook.Events == nil {
		webhook.Events = []string{}
	}
	return webhook, nil
}

func (p *Postgres) CreateDesktopWebhook(
	ctx context.Context,
	orgID, userID string,
	input domain.DesktopWebhookInput,
	secret, traceID string,
) (domain.DesktopWebhook, error) {
	var webhookID string
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `
			INSERT INTO desktop_webhooks (org_id, user_id, url, secret, events)
			VALUES ($1, $2, $3, $4, $5)
			RETURNING id
		`, orgID, userID, input.URL, secret, input.Events).Scan(&webhookID); err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, userID, "desktop.webhook.create",
			"desktop_webhook", webhookID, "", traceID)
	})
	if err != nil {
		return domain.DesktopWebhook{}, fmt.Errorf("create desktop webhook: %w", err)
	}
	var webhook domain.DesktopWebhook
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		webhook, err = scanDesktopWebhook(tx.QueryRow(ctx, `
			SELECT `+desktopWebhookColumns+` FROM desktop_webhooks WHERE id = $1 AND org_id = $2
		`, webhookID, orgID))
		return err
	})
	if err != nil {
		return domain.DesktopWebhook{}, fmt.Errorf("load desktop webhook: %w", err)
	}
	return webhook, nil
}

func (p *Postgres) ListDesktopWebhooks(
	ctx context.Context,
	orgID, userID string,
) ([]domain.DesktopWebhook, error) {
	items := make([]domain.DesktopWebhook, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT `+desktopWebhookColumns+`
			FROM desktop_webhooks
			WHERE org_id = $1 AND user_id = $2
			ORDER BY created_at DESC
		`, orgID, userID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			webhook, err := scanDesktopWebhook(rows)
			if err != nil {
				return err
			}
			webhook.Secret = ""
			items = append(items, webhook)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list desktop webhooks: %w", err)
	}
	return items, nil
}

func (p *Postgres) DeleteDesktopWebhook(
	ctx context.Context,
	orgID, userID, webhookID, traceID string,
) error {
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			DELETE FROM desktop_webhooks WHERE id = $1 AND org_id = $2 AND user_id = $3
		`, webhookID, orgID, userID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return insertAudit(ctx, tx, orgID, userID, "desktop.webhook.delete",
			"desktop_webhook", webhookID, "", traceID)
	})
	if errors.Is(err, ErrNotFound) {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("delete desktop webhook: %w", err)
	}
	return nil
}

func (p *Postgres) ListActiveDesktopWebhooks(
	ctx context.Context,
	orgID string,
) ([]domain.DesktopWebhook, error) {
	items := make([]domain.DesktopWebhook, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT `+desktopWebhookColumns+`
			FROM desktop_webhooks
			WHERE org_id = $1 AND enabled
			ORDER BY created_at DESC
		`, orgID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			webhook, err := scanDesktopWebhook(rows)
			if err != nil {
				return err
			}
			items = append(items, webhook)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list active desktop webhooks: %w", err)
	}
	return items, nil
}

func (p *Postgres) RecordDesktopWebhookDelivery(
	ctx context.Context,
	orgID, webhookID string,
	status int,
	errMessage string,
) error {
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			UPDATE desktop_webhooks
			SET last_delivery_at = now(), last_status = $3, last_error = $4
			WHERE id = $1 AND org_id = $2
		`, webhookID, orgID, status, errMessage)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return nil
	})
	if errors.Is(err, ErrNotFound) {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("record desktop webhook delivery: %w", err)
	}
	return nil
}
