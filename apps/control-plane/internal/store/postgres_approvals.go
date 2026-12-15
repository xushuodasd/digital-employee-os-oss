package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

func (p *Postgres) ListUsers(ctx context.Context, orgID string) ([]domain.User, error) {
	users := make([]domain.User, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT u.id, u.org_id, u.email, u.display_name, u.status, u.department,
			       u.data_scope, u.created_at,
			       COALESCE(
			           array_agg(DISTINCT ur.role_id)
			               FILTER (WHERE ur.role_id IS NOT NULL AND (ur.expires_at IS NULL OR ur.expires_at > now())),
			           '{}'
			       ),
			       COALESCE(
			           array_agg(DISTINCT p.permission)
			               FILTER (WHERE p.permission IS NOT NULL AND (ur.expires_at IS NULL OR ur.expires_at > now())),
			           '{}'
			       ),
			       COALESCE(
			           jsonb_agg(DISTINCT jsonb_build_object('roleId', ur.role_id, 'expiresAt', ur.expires_at))
			               FILTER (WHERE ur.role_id IS NOT NULL),
			           '[]'::jsonb
			       )
			FROM users u
			LEFT JOIN user_roles ur ON ur.user_id = u.id
			LEFT JOIN roles r ON r.id = ur.role_id
			LEFT JOIN LATERAL unnest(r.permissions) AS p(permission) ON true
			WHERE u.org_id = $1
			GROUP BY u.id
			ORDER BY u.display_name
		`, orgID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var user domain.User
			var rolePermissions []string
			var assignments []byte
			if err := rows.Scan(
				&user.ID, &user.OrgID, &user.Email, &user.DisplayName, &user.Status,
				&user.Department, &user.DataScope, &user.CreatedAt,
				&user.Roles, &rolePermissions, &assignments,
			); err != nil {
				return err
			}
			if err := json.Unmarshal(assignments, &user.RoleAssignments); err != nil {
				return err
			}
			user.Permissions = domain.EffectivePermissions(user.Roles, rolePermissions)
			users = append(users, user)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list users: %w", err)
	}
	return users, nil
}

func (p *Postgres) CreateApproval(
	ctx context.Context,
	orgID, requesterID, traceID string,
	input domain.ApprovalCreate,
) (domain.Approval, error) {
	payload, err := json.Marshal(input.Payload)
	if err != nil {
		return domain.Approval{}, fmt.Errorf("%w: invalid payload", ErrValidation)
	}
	if len(payload) == 0 || string(payload) == "null" {
		payload = []byte("{}")
	}

	status := "draft"
	eventAction := "approval.create"
	if input.Submit {
		status = "pending"
		eventAction = "approval.submit"
	}

	var approval domain.Approval
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if len(input.Approvers) == 0 {
			return fmt.Errorf("%w: at least one approver is required", ErrValidation)
		}
		policy, err := effectiveApprovalPolicyTx(ctx, tx, input.Kind)
		if err != nil {
			return err
		}
		if err := domain.ValidateApprovalPolicyWith(
			input.Kind, input.Mode, input.Approvers, requesterID, policy,
		); err != nil {
			return fmt.Errorf("%w: %v", ErrValidation, err)
		}
		var approverCount int
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM users WHERE org_id = $1 AND id = ANY($2)
		`, orgID, input.Approvers).Scan(&approverCount); err != nil {
			return err
		}
		if approverCount != len(input.Approvers) {
			return fmt.Errorf("%w: unknown approver", ErrValidation)
		}

		// 夜间放行演练的同一来源必须原子去重：先锁住整个来源范围，再在
		// 当前租户事务内按组织、申请人、来源和规范化 JSON 载荷精确查找。
		// 命中时返回当前审批单（含状态与步骤），不插入步骤、事件或审计，
		// 也不替换另一浏览器选择的审批人。不同载荷代表新的复核决定。
		if domain.IsNightReleaseApprovalSource(input.Kind, input.SourceType, input.SourceID) {
			if _, err := tx.Exec(ctx, `
				SELECT pg_advisory_xact_lock(hashtextextended($1, 0))
			`, "approval-source:"+orgID+":"+input.Kind+":"+input.SourceType+":"+input.SourceID); err != nil {
				return fmt.Errorf("lock approval source: %w", err)
			}
			var existingID string
			err := tx.QueryRow(ctx, `
				SELECT id FROM approval_requests
				WHERE org_id = $1
				  AND requester_id = $2
				  AND kind = $3
				  AND source_type = $4
				  AND source_id = $5
				  AND payload = $6::jsonb
				ORDER BY created_at ASC, id ASC
				LIMIT 1
			`,
				orgID, requesterID, input.Kind, input.SourceType, input.SourceID, string(payload),
			).Scan(&existingID)
			if err == nil {
				existing, loadErr := loadApprovalTx(ctx, tx, existingID, true)
				if loadErr != nil {
					return loadErr
				}
				approval = existing
				return nil
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return fmt.Errorf("find approval source: %w", err)
			}
		}

		var approvalID string
		err = tx.QueryRow(ctx, `
			INSERT INTO approval_requests (
				org_id, kind, title, summary, status, mode, requester_id,
				source_type, source_id, payload, submitted_at
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, CASE WHEN $11 THEN now() END)
			RETURNING id
		`,
			orgID, input.Kind, input.Title, input.Summary, status, input.Mode, requesterID,
			input.SourceType, input.SourceID, string(payload), input.Submit,
		).Scan(&approvalID)
		if err != nil {
			return fmt.Errorf("insert approval: %w", err)
		}

		for _, approverID := range input.Approvers {
			if _, err := tx.Exec(ctx, `
				INSERT INTO approval_steps (org_id, request_id, approver_id)
				VALUES ($1, $2, $3)
			`, orgID, approvalID, approverID); err != nil {
				return fmt.Errorf("insert approval step: %w", err)
			}
		}

		if err := insertApprovalEvent(ctx, tx, orgID, approvalID, requesterID, eventAction, ""); err != nil {
			return err
		}
		if err := insertAudit(ctx, tx, orgID, requesterID, eventAction, "approval", approvalID, "", traceID); err != nil {
			return err
		}

		approval, err = loadApprovalTx(ctx, tx, approvalID, true)
		return err
	})
	if err != nil {
		return domain.Approval{}, err
	}
	return approval, nil
}

func (p *Postgres) ListApprovals(
	ctx context.Context,
	orgID string,
	filter domain.ApprovalFilter,
) (domain.ApprovalList, error) {
	filter = domain.NormalizeApprovalFilter(filter)
	result := domain.ApprovalList{
		Items:  make([]domain.Approval, 0),
		Limit:  filter.Limit,
		Offset: filter.Offset,
	}
	query := strings.TrimSpace(filter.Query)
	like := ""
	if query != "" {
		like = "%" + escapeLike(query) + "%"
	}

	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		const where = `
			r.org_id = $1
			AND ($2 = '' OR r.status = $2)
			AND ($3 = '' OR r.kind = $3)
			AND ($4 = '' OR r.title ILIKE $4 ESCAPE '\' OR r.summary ILIKE $4 ESCAPE '\')
			AND (
				$5 = 'all'
				OR ($5 = 'created' AND r.requester_id = NULLIF($6, '')::uuid)
				OR ($5 = 'mine' AND r.status = 'pending' AND EXISTS (
					SELECT 1 FROM approval_steps s
					WHERE s.request_id = r.id
					  AND s.approver_id = NULLIF($6, '')::uuid
					  AND s.status = 'pending'
				))
			)
		`
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM approval_requests r WHERE `+where,
			orgID, filter.Status, filter.Kind, like, filter.Scope, filter.ViewerID,
		).Scan(&result.Total); err != nil {
			return err
		}

		rows, err := tx.Query(ctx, `
			SELECT r.id FROM approval_requests r
			WHERE `+where+`
			ORDER BY r.created_at DESC
			LIMIT $7 OFFSET $8
		`,
			orgID, filter.Status, filter.Kind, like, filter.Scope, filter.ViewerID,
			filter.Limit, filter.Offset,
		)
		if err != nil {
			return err
		}
		ids := make([]string, 0)
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			ids = append(ids, id)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		for _, id := range ids {
			approval, err := loadApprovalTx(ctx, tx, id, false)
			if err != nil {
				return err
			}
			result.Items = append(result.Items, approval)
		}
		return nil
	})
	if err != nil {
		return domain.ApprovalList{}, fmt.Errorf("list approvals: %w", err)
	}
	return result, nil
}

func (p *Postgres) GetApproval(
	ctx context.Context,
	orgID, approvalID string,
) (domain.Approval, error) {
	var approval domain.Approval
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		approval, err = loadApprovalTx(ctx, tx, approvalID, true)
		if err != nil {
			return err
		}
		approval.Comments, err = loadApprovalComments(ctx, tx, approvalID)
		return err
	})
	if errors.Is(err, ErrNotFound) {
		return domain.Approval{}, ErrNotFound
	}
	if err != nil {
		return domain.Approval{}, fmt.Errorf("get approval: %w", err)
	}
	return approval, nil
}

func (p *Postgres) SubmitApproval(
	ctx context.Context,
	orgID, approvalID, actorID, traceID string,
) (domain.Approval, error) {
	var approval domain.Approval
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var requesterID, status, kind, mode string
		err := tx.QueryRow(ctx, `
			SELECT requester_id, status, kind, mode FROM approval_requests
			WHERE id = $1
			FOR UPDATE
		`, approvalID).Scan(&requesterID, &status, &kind, &mode)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if requesterID != actorID {
			return ErrForbidden
		}
		if status != "draft" {
			return ErrConflict
		}
		policy, err := effectiveApprovalPolicyTx(ctx, tx, kind)
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `
			SELECT approver_id FROM approval_steps WHERE request_id = $1 ORDER BY created_at
		`, approvalID)
		if err != nil {
			return err
		}
		approvers := make([]string, 0)
		for rows.Next() {
			var approverID string
			if err := rows.Scan(&approverID); err != nil {
				rows.Close()
				return err
			}
			approvers = append(approvers, approverID)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if err := domain.ValidateApprovalPolicyWith(
			kind, mode, approvers, requesterID, policy,
		); err != nil {
			return fmt.Errorf("%w: %v", ErrValidation, err)
		}
		if _, err := tx.Exec(ctx, `
			UPDATE approval_requests
			SET status = 'pending', submitted_at = COALESCE(submitted_at, now()), updated_at = now()
			WHERE id = $1
		`, approvalID); err != nil {
			return err
		}
		if err := insertApprovalEvent(ctx, tx, orgID, approvalID, actorID, "approval.submit", ""); err != nil {
			return err
		}
		if err := insertAudit(ctx, tx, orgID, actorID, "approval.submit", "approval", approvalID, "", traceID); err != nil {
			return err
		}
		approval, err = loadApprovalTx(ctx, tx, approvalID, true)
		return err
	})
	if err != nil {
		return domain.Approval{}, err
	}
	return approval, nil
}

func (p *Postgres) DecideApproval(
	ctx context.Context,
	orgID, approvalID, actorID string,
	actorIsAdmin bool,
	action, comment, traceID string,
) (domain.Approval, error) {
	if action != "approved" && action != "rejected" {
		return domain.Approval{}, fmt.Errorf("%w: invalid approval action", ErrValidation)
	}

	var approval domain.Approval
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var mode, status, requesterID, kind string
		var payloadRaw []byte
		err := tx.QueryRow(ctx, `
			SELECT mode, status, requester_id, kind, payload FROM approval_requests WHERE id = $1 FOR UPDATE
		`, approvalID).Scan(&mode, &status, &requesterID, &kind, &payloadRaw)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if status != "pending" {
			return ErrConflict
		}
		if requesterID == actorID {
			return ErrSelfApproval
		}
		policy, err := effectiveApprovalPolicyTx(ctx, tx, kind)
		if err != nil {
			return err
		}

		rows, err := tx.Query(ctx, `
			SELECT id, approver_id FROM approval_steps
			WHERE request_id = $1 AND status = 'pending'
			FOR UPDATE
		`, approvalID)
		if err != nil {
			return err
		}
		targetIDs := make([]string, 0)
		allIDs := make([]string, 0)
		for rows.Next() {
			var stepID, approverID string
			if err := rows.Scan(&stepID, &approverID); err != nil {
				rows.Close()
				return err
			}
			allIDs = append(allIDs, stepID)
			if approverID == actorID {
				targetIDs = append(targetIDs, stepID)
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if len(targetIDs) == 0 {
			if !actorIsAdmin || policy.HighRisk {
				return ErrForbidden
			}
			targetIDs = allIDs
		}
		if len(targetIDs) == 0 {
			return ErrConflict
		}

		if action == "rejected" {
			if _, err := tx.Exec(ctx, `
				UPDATE approval_steps
				SET status = 'rejected', comment = $2, decided_at = now()
				WHERE id = ANY($1)
			`, targetIDs, comment); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
				UPDATE approval_steps SET status = 'skipped'
				WHERE request_id = $1 AND status = 'pending'
			`, approvalID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
				UPDATE approval_requests SET status = 'rejected', updated_at = now() WHERE id = $1
			`, approvalID); err != nil {
				return err
			}
		} else {
			if _, err := tx.Exec(ctx, `
				UPDATE approval_steps
				SET status = 'approved', comment = $2, decided_at = now()
				WHERE id = ANY($1)
			`, targetIDs, comment); err != nil {
				return err
			}
			if mode == "any" {
				if _, err := tx.Exec(ctx, `
					UPDATE approval_steps SET status = 'skipped'
					WHERE request_id = $1 AND status = 'pending'
				`, approvalID); err != nil {
					return err
				}
			}
			var remaining int
			if err := tx.QueryRow(ctx, `
				SELECT count(*) FROM approval_steps
				WHERE request_id = $1 AND status = 'pending'
			`, approvalID).Scan(&remaining); err != nil {
				return err
			}
			if remaining == 0 {
				if _, err := tx.Exec(ctx, `
					UPDATE approval_requests SET status = 'approved', updated_at = now() WHERE id = $1
				`, approvalID); err != nil {
					return err
				}
				// 权限变更审批通过后，在同一事务内应用角色与数据范围变更，
				// 避免审批已通过但权限未生效的中间状态。
				if kind == "permission_change" {
					var payload map[string]any
					if len(payloadRaw) > 0 {
						if err := json.Unmarshal(payloadRaw, &payload); err != nil {
							return err
						}
					}
					if err := applyPermissionChangeTx(ctx, tx, orgID, actorID, approvalID, payload); err != nil {
						return err
					}
				}
			}
		}

		eventAction := "approval.approve"
		if action == "rejected" {
			eventAction = "approval.reject"
		}
		if err := insertApprovalEvent(ctx, tx, orgID, approvalID, actorID, eventAction, comment); err != nil {
			return err
		}
		if err := insertAudit(ctx, tx, orgID, actorID, eventAction, "approval", approvalID, "", traceID); err != nil {
			return err
		}
		approval, err = loadApprovalTx(ctx, tx, approvalID, true)
		return err
	})
	if err != nil {
		return domain.Approval{}, err
	}
	return approval, nil
}

func (p *Postgres) CancelApproval(
	ctx context.Context,
	orgID, approvalID, actorID, traceID string,
) (domain.Approval, error) {
	var approval domain.Approval
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var requesterID, status string
		err := tx.QueryRow(ctx, `
			SELECT requester_id, status FROM approval_requests WHERE id = $1 FOR UPDATE
		`, approvalID).Scan(&requesterID, &status)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if requesterID != actorID {
			return ErrForbidden
		}
		if status != "draft" && status != "pending" {
			return ErrConflict
		}
		if _, err := tx.Exec(ctx, `
			UPDATE approval_requests SET status = 'cancelled', updated_at = now() WHERE id = $1
		`, approvalID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			UPDATE approval_steps SET status = 'skipped'
			WHERE request_id = $1 AND status = 'pending'
		`, approvalID); err != nil {
			return err
		}
		if err := insertApprovalEvent(ctx, tx, orgID, approvalID, actorID, "approval.cancel", ""); err != nil {
			return err
		}
		if err := insertAudit(ctx, tx, orgID, actorID, "approval.cancel", "approval", approvalID, "", traceID); err != nil {
			return err
		}
		approval, err = loadApprovalTx(ctx, tx, approvalID, true)
		return err
	})
	if err != nil {
		return domain.Approval{}, err
	}
	return approval, nil
}

func loadApprovalTx(
	ctx context.Context,
	tx pgx.Tx,
	approvalID string,
	withEvents bool,
) (domain.Approval, error) {
	var approval domain.Approval
	var payload []byte
	var submittedAt, lastRemindedAt pgtype.Timestamptz
	err := tx.QueryRow(ctx, `
		SELECT r.id, r.kind, r.title, r.summary, r.status, r.mode,
		       r.requester_id, u.display_name, r.source_type, r.source_id,
		       r.payload, r.submitted_at, r.last_reminded_at, r.created_at, r.updated_at
		FROM approval_requests r
		JOIN users u ON u.id = r.requester_id
		WHERE r.id = $1
	`, approvalID).Scan(
		&approval.ID, &approval.Kind, &approval.Title, &approval.Summary,
		&approval.Status, &approval.Mode, &approval.RequesterID, &approval.RequesterName,
		&approval.SourceType, &approval.SourceID, &payload,
		&submittedAt, &lastRemindedAt,
		&approval.CreatedAt, &approval.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.Approval{}, ErrNotFound
	}
	if err != nil {
		return domain.Approval{}, fmt.Errorf("load approval: %w", err)
	}
	if submittedAt.Valid {
		value := submittedAt.Time
		approval.SubmittedAt = &value
	}
	if lastRemindedAt.Valid {
		value := lastRemindedAt.Time
		approval.LastRemindedAt = &value
	}
	if len(payload) > 0 {
		if err := json.Unmarshal(payload, &approval.Payload); err != nil {
			return domain.Approval{}, fmt.Errorf("decode approval payload: %w", err)
		}
	}
	policy, err := effectiveApprovalPolicyTx(ctx, tx, approval.Kind)
	if err != nil {
		return domain.Approval{}, err
	}
	approval.HighRisk = policy.HighRisk

	steps, err := loadApprovalSteps(ctx, tx, approvalID)
	if err != nil {
		return domain.Approval{}, err
	}
	approval.Steps = steps

	if withEvents {
		events, err := loadApprovalEvents(ctx, tx, approvalID)
		if err != nil {
			return domain.Approval{}, err
		}
		approval.Events = events
	}
	return approval, nil
}

func loadApprovalSteps(
	ctx context.Context,
	tx pgx.Tx,
	approvalID string,
) ([]domain.ApprovalStep, error) {
	rows, err := tx.Query(ctx, `
		SELECT s.id, s.approver_id, u.display_name, s.status, s.comment, s.decided_at
		FROM approval_steps s
		JOIN users u ON u.id = s.approver_id
		WHERE s.request_id = $1
		ORDER BY s.created_at
	`, approvalID)
	if err != nil {
		return nil, fmt.Errorf("load approval steps: %w", err)
	}
	defer rows.Close()

	steps := make([]domain.ApprovalStep, 0)
	for rows.Next() {
		var step domain.ApprovalStep
		var decidedAt pgtype.Timestamptz
		if err := rows.Scan(
			&step.ID, &step.ApproverID, &step.ApproverName,
			&step.Status, &step.Comment, &decidedAt,
		); err != nil {
			return nil, err
		}
		if decidedAt.Valid {
			value := decidedAt.Time
			step.DecidedAt = &value
		}
		steps = append(steps, step)
	}
	return steps, rows.Err()
}

func loadApprovalEvents(
	ctx context.Context,
	tx pgx.Tx,
	approvalID string,
) ([]domain.ApprovalEvent, error) {
	rows, err := tx.Query(ctx, `
		SELECT e.id, e.actor_id, u.display_name, e.action, e.comment, e.created_at
		FROM approval_events e
		JOIN users u ON u.id = e.actor_id
		WHERE e.request_id = $1
		ORDER BY e.id
	`, approvalID)
	if err != nil {
		return nil, fmt.Errorf("load approval events: %w", err)
	}
	defer rows.Close()

	events := make([]domain.ApprovalEvent, 0)
	for rows.Next() {
		var event domain.ApprovalEvent
		if err := rows.Scan(
			&event.ID, &event.ActorID, &event.ActorName,
			&event.Action, &event.Comment, &event.CreatedAt,
		); err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	return events, rows.Err()
}

func loadApprovalComments(
	ctx context.Context,
	tx pgx.Tx,
	approvalID string,
) ([]domain.ApprovalComment, error) {
	rows, err := tx.Query(ctx, `
		SELECT c.id, c.author_id, u.display_name, c.body, c.created_at
		FROM approval_comments c
		JOIN users u ON u.id = c.author_id
		WHERE c.request_id = $1
		ORDER BY c.id
	`, approvalID)
	if err != nil {
		return nil, fmt.Errorf("load approval comments: %w", err)
	}
	defer rows.Close()

	comments := make([]domain.ApprovalComment, 0)
	for rows.Next() {
		var comment domain.ApprovalComment
		if err := rows.Scan(
			&comment.ID, &comment.AuthorID, &comment.AuthorName, &comment.Body, &comment.CreatedAt,
		); err != nil {
			return nil, err
		}
		comments = append(comments, comment)
	}
	return comments, rows.Err()
}

func insertApprovalEvent(
	ctx context.Context,
	tx pgx.Tx,
	orgID, approvalID, actorID, action, comment string,
) error {
	if _, err := tx.Exec(ctx, `
		INSERT INTO approval_events (org_id, request_id, actor_id, action, comment)
		VALUES ($1, $2, $3, $4, $5)
	`, orgID, approvalID, actorID, action, comment); err != nil {
		return fmt.Errorf("insert approval event: %w", err)
	}
	return nil
}
