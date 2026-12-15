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
	"github.com/jackc/pgx/v5/pgtype"
)

func (p *Postgres) ApprovalSummary(
	ctx context.Context,
	orgID, userID string,
) (domain.ApprovalSummary, error) {
	summary := domain.ApprovalSummary{OverdueThresholdHours: domain.ApprovalOverdueHours}
	var averageSeconds, oldestSeconds float64

	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT
				count(*),
				count(*) FILTER (WHERE r.status = 'draft'),
				count(*) FILTER (WHERE r.status = 'pending'),
				count(*) FILTER (WHERE r.status = 'approved'),
				count(*) FILTER (WHERE r.status = 'rejected'),
				count(*) FILTER (WHERE r.status = 'cancelled'),
				count(*) FILTER (
					WHERE r.status = 'pending'
					  AND COALESCE(r.submitted_at, r.created_at) <= now() - make_interval(hours => $3)
				),
				count(*) FILTER (
					WHERE r.status = 'pending' AND EXISTS (
						SELECT 1 FROM approval_steps s
						WHERE s.request_id = r.id AND s.approver_id = $2 AND s.status = 'pending'
					)
				),
				COALESCE(avg(EXTRACT(EPOCH FROM (now() - COALESCE(r.submitted_at, r.created_at))))
					FILTER (WHERE r.status = 'pending'), 0),
				COALESCE(max(EXTRACT(EPOCH FROM (now() - COALESCE(r.submitted_at, r.created_at))))
					FILTER (WHERE r.status = 'pending'), 0),
				count(*) FILTER (
					WHERE r.status IN ('approved', 'rejected') AND r.updated_at >= now() - interval '7 days'
				)
			FROM approval_requests r
			WHERE r.org_id = $1
		`, orgID, userID, domain.ApprovalOverdueHours).Scan(
			&summary.Total,
			&summary.Draft,
			&summary.Pending,
			&summary.Approved,
			&summary.Rejected,
			&summary.Cancelled,
			&summary.Overdue,
			&summary.PendingMine,
			&averageSeconds,
			&oldestSeconds,
			&summary.DecidedLast7Days,
		)
	})
	if err != nil {
		return domain.ApprovalSummary{}, fmt.Errorf("approval summary: %w", err)
	}
	summary.AveragePendingMinutes = int(averageSeconds) / 60
	summary.OldestPendingMinutes = int(oldestSeconds) / 60
	return summary, nil
}

func (p *Postgres) AddApprovalApprover(
	ctx context.Context,
	orgID, approvalID, actorID string,
	actorIsAdmin bool,
	approverID, comment, traceID string,
) (domain.Approval, error) {
	var approval domain.Approval
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		requesterID, status, err := lockApprovalTx(ctx, tx, approvalID)
		if err != nil {
			return err
		}
		if status != "pending" {
			return ErrConflict
		}
		if requesterID != actorID && !actorIsAdmin {
			hasStep, err := hasPendingApprovalStepTx(ctx, tx, approvalID, actorID)
			if err != nil {
				return err
			}
			if !hasStep {
				return ErrForbidden
			}
		}
		if err := validateApproverTx(ctx, tx, orgID, approvalID, requesterID, approverID); err != nil {
			return err
		}

		if _, err := tx.Exec(ctx, `
			INSERT INTO approval_steps (org_id, request_id, approver_id)
			VALUES ($1, $2, $3)
		`, orgID, approvalID, approverID); err != nil {
			return fmt.Errorf("insert approval step: %w", err)
		}
		if err := insertApprovalEvent(ctx, tx, orgID, approvalID, actorID, "approval.add_approver", comment); err != nil {
			return err
		}
		if err := insertAudit(ctx, tx, orgID, actorID, "approval.add_approver", "approval", approvalID, "", traceID); err != nil {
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

func (p *Postgres) TransferApprovalStep(
	ctx context.Context,
	orgID, approvalID, actorID, toApproverID, comment, traceID string,
) (domain.Approval, error) {
	var approval domain.Approval
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		requesterID, status, err := lockApprovalTx(ctx, tx, approvalID)
		if err != nil {
			return err
		}
		if status != "pending" {
			return ErrConflict
		}
		var stepID string
		err = tx.QueryRow(ctx, `
			SELECT id FROM approval_steps
			WHERE request_id = $1 AND approver_id = $2 AND status = 'pending'
			FOR UPDATE
		`, approvalID, actorID).Scan(&stepID)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrForbidden
		}
		if err != nil {
			return err
		}
		if err := validateApproverTx(ctx, tx, orgID, approvalID, requesterID, toApproverID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			UPDATE approval_steps SET approver_id = $2 WHERE id = $1
		`, stepID, toApproverID); err != nil {
			return err
		}
		if err := insertApprovalEvent(ctx, tx, orgID, approvalID, actorID, "approval.transfer", comment); err != nil {
			return err
		}
		if err := insertAudit(ctx, tx, orgID, actorID, "approval.transfer", "approval", approvalID, "", traceID); err != nil {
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

func (p *Postgres) AddApprovalComment(
	ctx context.Context,
	orgID, approvalID, actorID, body, traceID string,
) (domain.Approval, error) {
	body = strings.TrimSpace(body)
	if body == "" || len([]rune(body)) > domain.MaxApprovalCommentLength {
		return domain.Approval{}, fmt.Errorf("%w: comment must be 1-%d characters", ErrValidation, domain.MaxApprovalCommentLength)
	}

	var approval domain.Approval
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var exists int
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM approval_requests WHERE id = $1
		`, approvalID).Scan(&exists); err != nil {
			return err
		}
		if exists == 0 {
			return ErrNotFound
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO approval_comments (org_id, request_id, author_id, body)
			VALUES ($1, $2, $3, $4)
		`, orgID, approvalID, actorID, body); err != nil {
			return fmt.Errorf("insert approval comment: %w", err)
		}
		if err := insertAudit(ctx, tx, orgID, actorID, "approval.comment", "approval", approvalID, "", traceID); err != nil {
			return err
		}
		var err error
		approval, err = loadApprovalTx(ctx, tx, approvalID, true)
		if err != nil {
			return err
		}
		approval.Comments, err = loadApprovalComments(ctx, tx, approvalID)
		return err
	})
	if err != nil {
		return domain.Approval{}, err
	}
	return approval, nil
}

func (p *Postgres) RemindApproval(
	ctx context.Context,
	orgID, approvalID, actorID string,
	actorIsAdmin bool,
	traceID string,
) (domain.Approval, error) {
	var approval domain.Approval
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var requesterID, status string
		var lastRemindedAt pgtype.Timestamptz
		err := tx.QueryRow(ctx, `
			SELECT requester_id, status, last_reminded_at
			FROM approval_requests WHERE id = $1 FOR UPDATE
		`, approvalID).Scan(&requesterID, &status, &lastRemindedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if requesterID != actorID && !actorIsAdmin {
			return ErrForbidden
		}
		if status != "pending" {
			return ErrConflict
		}
		now := time.Now().UTC()
		var last *time.Time
		if lastRemindedAt.Valid {
			value := lastRemindedAt.Time
			last = &value
		}
		if !domain.ApprovalCanRemind(last, now) {
			return ErrTooFrequent
		}
		if _, err := tx.Exec(ctx, `
			UPDATE approval_requests
			SET last_reminded_at = now(), updated_at = now()
			WHERE id = $1
		`, approvalID); err != nil {
			return err
		}
		if err := insertApprovalEvent(ctx, tx, orgID, approvalID, actorID, "approval.remind", ""); err != nil {
			return err
		}
		if err := insertAudit(ctx, tx, orgID, actorID, "approval.remind", "approval", approvalID, "", traceID); err != nil {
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

func lockApprovalTx(ctx context.Context, tx pgx.Tx, approvalID string) (string, string, error) {
	var requesterID, status string
	err := tx.QueryRow(ctx, `
		SELECT requester_id, status FROM approval_requests WHERE id = $1 FOR UPDATE
	`, approvalID).Scan(&requesterID, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", ErrNotFound
	}
	if err != nil {
		return "", "", err
	}
	return requesterID, status, nil
}

func hasPendingApprovalStepTx(
	ctx context.Context,
	tx pgx.Tx,
	approvalID, approverID string,
) (bool, error) {
	var count int
	if err := tx.QueryRow(ctx, `
		SELECT count(*) FROM approval_steps
		WHERE request_id = $1 AND approver_id = $2 AND status = 'pending'
	`, approvalID, approverID).Scan(&count); err != nil {
		return false, err
	}
	return count > 0, nil
}

func validateApproverTx(
	ctx context.Context,
	tx pgx.Tx,
	orgID, approvalID, requesterID, approverID string,
) error {
	approverID = strings.TrimSpace(approverID)
	if approverID == "" {
		return fmt.Errorf("%w: approver is required", ErrValidation)
	}
	if approverID == requesterID {
		return fmt.Errorf("%w: approver cannot be the requester", ErrValidation)
	}
	var exists int
	if err := tx.QueryRow(ctx, `
		SELECT count(*) FROM users WHERE org_id = $1 AND id = $2
	`, orgID, approverID).Scan(&exists); err != nil {
		return err
	}
	if exists == 0 {
		return fmt.Errorf("%w: approver is not a member of this org", ErrValidation)
	}
	var businessRoles int
	if err := tx.QueryRow(ctx, `
		SELECT count(*) FROM user_roles
		WHERE org_id = $1 AND user_id = $2 AND role_id IN ('owner', 'admin', 'viewer')
	`, orgID, approverID).Scan(&businessRoles); err != nil {
		return err
	}
	if businessRoles == 0 {
		return fmt.Errorf("%w: approver must have a business write role", ErrValidation)
	}
	var assigned int
	if err := tx.QueryRow(ctx, `
		SELECT count(*) FROM approval_steps WHERE request_id = $1 AND approver_id = $2
	`, approvalID, approverID).Scan(&assigned); err != nil {
		return err
	}
	if assigned > 0 {
		return fmt.Errorf("%w: approver is already assigned", ErrValidation)
	}
	return nil
}

func (p *Postgres) ListApprovalTemplates(
	ctx context.Context,
	orgID string,
) ([]domain.ApprovalTemplate, error) {
	templates := make([]domain.ApprovalTemplate, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT t.id, t.name, t.kind, t.title, t.summary, t.mode, t.approvers,
			       t.created_by, u.display_name, t.created_at, t.updated_at
			FROM approval_templates t
			JOIN users u ON u.id = t.created_by
			WHERE t.org_id = $1
			ORDER BY t.created_at DESC
		`, orgID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			template, err := scanApprovalTemplate(rows)
			if err != nil {
				return err
			}
			templates = append(templates, template)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list approval templates: %w", err)
	}
	return templates, nil
}

func (p *Postgres) CreateApprovalTemplate(
	ctx context.Context,
	orgID, actorID, traceID string,
	input domain.ApprovalTemplateInput,
) (domain.ApprovalTemplate, error) {
	input.Name = strings.TrimSpace(input.Name)
	input.Title = strings.TrimSpace(input.Title)
	input.Summary = strings.TrimSpace(input.Summary)
	if err := domain.ValidateApprovalTemplateInput(input); err != nil {
		return domain.ApprovalTemplate{}, fmt.Errorf("%w: %v", ErrValidation, err)
	}
	kind := domain.NormalizeApprovalKind(input.Kind)
	if kind == "" {
		kind = "general"
	}
	mode := input.Mode
	if mode == "" {
		mode = "any"
	}
	approvers := uniqueSorted(input.Approvers)
	encoded, err := json.Marshal(approvers)
	if err != nil {
		return domain.ApprovalTemplate{}, fmt.Errorf("%w: invalid approvers", ErrValidation)
	}

	var template domain.ApprovalTemplate
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if len(approvers) > 0 {
			var valid int
			if err := tx.QueryRow(ctx, `
				SELECT count(DISTINCT u.id)
				FROM users u
				JOIN user_roles ur ON ur.user_id = u.id AND ur.org_id = u.org_id
				WHERE u.org_id = $1 AND u.id = ANY($2)
				  AND ur.role_id IN ('owner', 'admin', 'viewer')
			`, orgID, approvers).Scan(&valid); err != nil {
				return err
			}
			if valid != len(approvers) {
				return fmt.Errorf("%w: template approver must have a business write role", ErrValidation)
			}
		}
		var templateID string
		err := tx.QueryRow(ctx, `
			INSERT INTO approval_templates (
				org_id, name, kind, title, summary, mode, approvers, created_by
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
			RETURNING id
		`,
			orgID, input.Name, kind, input.Title, input.Summary, mode, string(encoded), actorID,
		).Scan(&templateID)
		if isUniqueViolation(err) {
			return ErrConflict
		}
		if err != nil {
			return fmt.Errorf("insert approval template: %w", err)
		}
		if err := insertAudit(ctx, tx, orgID, actorID, "approval.template.create", "approval_template", templateID, "", traceID); err != nil {
			return err
		}
		template, err = loadApprovalTemplateTx(ctx, tx, orgID, templateID)
		return err
	})
	if err != nil {
		return domain.ApprovalTemplate{}, err
	}
	return template, nil
}

func (p *Postgres) DeleteApprovalTemplate(
	ctx context.Context,
	orgID, templateID, actorID, traceID string,
) error {
	return db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `DELETE FROM approval_templates WHERE id = $1`, templateID)
		if err != nil {
			return fmt.Errorf("delete approval template: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return insertAudit(ctx, tx, orgID, actorID, "approval.template.delete", "approval_template", templateID, "", traceID)
	})
}

func loadApprovalTemplateTx(
	ctx context.Context,
	tx pgx.Tx,
	orgID, templateID string,
) (domain.ApprovalTemplate, error) {
	row := tx.QueryRow(ctx, `
		SELECT t.id, t.name, t.kind, t.title, t.summary, t.mode, t.approvers,
		       t.created_by, u.display_name, t.created_at, t.updated_at
		FROM approval_templates t
		JOIN users u ON u.id = t.created_by
		WHERE t.org_id = $1 AND t.id = $2
	`, orgID, templateID)
	template, err := scanApprovalTemplate(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.ApprovalTemplate{}, ErrNotFound
	}
	if err != nil {
		return domain.ApprovalTemplate{}, fmt.Errorf("load approval template: %w", err)
	}
	return template, nil
}

type approvalTemplateScanner interface {
	Scan(dest ...any) error
}

func scanApprovalTemplate(row approvalTemplateScanner) (domain.ApprovalTemplate, error) {
	var template domain.ApprovalTemplate
	var approvers []byte
	if err := row.Scan(
		&template.ID, &template.Name, &template.Kind, &template.Title, &template.Summary,
		&template.Mode, &approvers, &template.CreatedBy, &template.CreatedByName,
		&template.CreatedAt, &template.UpdatedAt,
	); err != nil {
		return domain.ApprovalTemplate{}, err
	}
	if len(approvers) > 0 {
		if err := json.Unmarshal(approvers, &template.Approvers); err != nil {
			return domain.ApprovalTemplate{}, fmt.Errorf("decode template approvers: %w", err)
		}
	}
	if template.Approvers == nil {
		template.Approvers = []string{}
	}
	return template, nil
}
