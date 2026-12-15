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
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
)

const opportunitySelect = `
	SELECT o.id, o.title, o.customer, o.region, o.stage, o.amount_yuan, o.probability,
	       COALESCE(o.owner_id::text, ''), COALESCE(u.display_name, ''),
	       o.source_type, o.source_id, o.expected_close_at, o.next_action_at,
	       o.note, o.lost_reason,
	       COALESCE(o.created_by::text, ''), COALESCE(c.display_name, ''),
	       o.created_at, o.updated_at, o.closed_at,
	       (SELECT count(*) FROM opportunity_activities a WHERE a.opportunity_id = o.id)
	FROM opportunities o
	LEFT JOIN users u ON u.id = o.owner_id
	LEFT JOIN users c ON c.id = o.created_by
	WHERE o.org_id = $1
`

func (p *Postgres) ListOpportunities(
	ctx context.Context,
	orgID string,
	filter domain.OpportunityFilter,
) ([]domain.Opportunity, error) {
	limit := filter.Limit
	if limit < 0 {
		limit = 0
	}
	scope := filter.Scope
	if scope == "" {
		scope = "all"
	}

	items := make([]domain.Opportunity, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, opportunitySelect+`
			AND ($2 = '' OR o.stage = $2)
			AND ($3 = '' OR o.owner_id::text = $3)
			AND (
				$4 = ''
				OR o.title ILIKE '%' || $4 || '%'
				OR o.customer ILIKE '%' || $4 || '%'
				OR o.region ILIKE '%' || $4 || '%'
			)
			AND (
				$6 = 'all'
				OR ($6 = 'self' AND o.owner_id::text = $7)
				OR (
					$6 = 'department'
					AND $8 <> ''
					AND EXISTS (
						SELECT 1 FROM users du
						WHERE du.id = o.owner_id AND du.department = $8
					)
				)
			)
			ORDER BY o.updated_at DESC
			LIMIT NULLIF($5, 0)
		`, orgID, filter.Stage, filter.OwnerID, strings.TrimSpace(filter.Query), limit, scope, filter.ViewerID, filter.Department)
		if err != nil {
			return err
		}
		defer rows.Close()

		for rows.Next() {
			opportunity, err := scanOpportunity(rows)
			if err != nil {
				return err
			}
			items = append(items, opportunity)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list opportunities: %w", err)
	}
	return items, nil
}

func (p *Postgres) GetOpportunity(
	ctx context.Context,
	orgID, opportunityID string,
) (domain.Opportunity, error) {
	var result domain.Opportunity
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		opportunity, err := loadOpportunity(ctx, tx, orgID, opportunityID, true)
		if err != nil {
			return err
		}
		result = opportunity
		return nil
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.Opportunity{}, ErrNotFound
		}
		return domain.Opportunity{}, fmt.Errorf("get opportunity: %w", err)
	}
	return result, nil
}

func (p *Postgres) CreateOpportunity(
	ctx context.Context,
	orgID, actorID, traceID string,
	input domain.OpportunityInput,
) (domain.Opportunity, error) {
	stage := input.Stage
	if stage == "" {
		stage = "lead"
	}
	if !domain.IsOpportunityStage(stage) || strings.TrimSpace(input.Title) == "" {
		return domain.Opportunity{}, fmt.Errorf("%w: invalid opportunity", ErrValidation)
	}
	sourceType := input.SourceType
	if sourceType == "" {
		sourceType = "manual"
	}
	if sourceType == "bid" && input.SourceID == "" {
		return domain.Opportunity{}, fmt.Errorf("%w: missing bid source", ErrValidation)
	}
	ownerID := input.OwnerID
	if ownerID == "" {
		ownerID = actorID
	}
	probability := defaultOpportunityProbability(stage)
	if input.Probability != nil {
		probability = clampProbability(*input.Probability)
	}

	var createdID string
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var closedAt *time.Time
		if stage == "won" || stage == "lost" {
			now := time.Now().UTC()
			closedAt = &now
		}
		err := tx.QueryRow(ctx, `
			INSERT INTO opportunities (
				org_id, title, customer, region, stage, amount_yuan, probability,
				owner_id, source_type, source_id, expected_close_at, next_action_at,
				note, created_by, closed_at
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
			RETURNING id::text
		`,
			orgID, strings.TrimSpace(input.Title), input.Customer, input.Region, stage,
			input.AmountYuan, probability, ownerID, sourceType, input.SourceID,
			input.ExpectedCloseAt, input.NextActionAt, input.Note, actorID, closedAt,
		).Scan(&createdID)
		if err != nil {
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.Code == "23505" {
				return ErrConflict
			}
			return err
		}
		return insertAudit(ctx, tx, orgID, actorID, "opportunity.create", "opportunity", createdID, "", traceID)
	})
	if err != nil {
		return domain.Opportunity{}, fmt.Errorf("create opportunity: %w", err)
	}

	opportunity, err := p.GetOpportunity(ctx, orgID, createdID)
	if err != nil {
		return domain.Opportunity{}, err
	}
	return opportunity, nil
}

func (p *Postgres) UpdateOpportunity(
	ctx context.Context,
	orgID, opportunityID, actorID, traceID string,
	input domain.OpportunityUpdate,
) (domain.Opportunity, error) {
	if strings.TrimSpace(input.Title) == "" {
		return domain.Opportunity{}, fmt.Errorf("%w: title is required", ErrValidation)
	}

	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		probability := (*int)(nil)
		if input.Probability != nil {
			value := clampProbability(*input.Probability)
			probability = &value
		}
		tag, err := tx.Exec(ctx, `
			UPDATE opportunities SET
				title = $3,
				customer = $4,
				region = $5,
				amount_yuan = $6,
				probability = COALESCE($7, probability),
				owner_id = COALESCE(NULLIF($8, '')::uuid, owner_id),
				expected_close_at = $9,
				next_action_at = $10,
				note = $11,
				updated_at = now()
			WHERE org_id = $1 AND id = $2
		`,
			orgID, opportunityID, strings.TrimSpace(input.Title), input.Customer, input.Region,
			input.AmountYuan, probability, input.OwnerID, input.ExpectedCloseAt,
			input.NextActionAt, input.Note,
		)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return insertAudit(ctx, tx, orgID, actorID, "opportunity.update", "opportunity", opportunityID, "", traceID)
	})
	if err != nil {
		return domain.Opportunity{}, fmt.Errorf("update opportunity: %w", err)
	}
	return p.GetOpportunity(ctx, orgID, opportunityID)
}

func (p *Postgres) ChangeOpportunityStage(
	ctx context.Context,
	orgID, opportunityID, actorID, stage, note, lostReason, traceID string,
) (domain.Opportunity, error) {
	if !domain.IsOpportunityStage(stage) {
		return domain.Opportunity{}, fmt.Errorf("%w: invalid stage", ErrValidation)
	}
	if stage == "lost" && strings.TrimSpace(lostReason) == "" {
		return domain.Opportunity{}, fmt.Errorf("%w: lost reason is required", ErrValidation)
	}

	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var fromStage string
		err := tx.QueryRow(ctx, `
			SELECT stage FROM opportunities WHERE org_id = $1 AND id = $2 FOR UPDATE
		`, orgID, opportunityID).Scan(&fromStage)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if fromStage == stage {
			return fmt.Errorf("%w: opportunity already in stage", ErrValidation)
		}

		lost := ""
		if stage == "lost" {
			lost = strings.TrimSpace(lostReason)
		}
		_, err = tx.Exec(ctx, `
			UPDATE opportunities SET
				stage = $3,
				probability = $4,
				lost_reason = $5,
				closed_at = CASE WHEN $3 IN ('won', 'lost') THEN now() ELSE NULL END,
				updated_at = now()
			WHERE org_id = $1 AND id = $2
		`, orgID, opportunityID, stage, defaultOpportunityProbability(stage), lost)
		if err != nil {
			return err
		}

		content := strings.TrimSpace(note)
		if content == "" {
			content = "阶段推进：" + domain.OpportunityStageLabels[fromStage] +
				" → " + domain.OpportunityStageLabels[stage]
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO opportunity_activities (
				org_id, opportunity_id, kind, content, from_stage, to_stage, actor_id
			)
			VALUES ($1, $2, 'stage', $3, $4, $5, $6)
		`, orgID, opportunityID, content, fromStage, stage, actorID)
		if err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, actorID, "opportunity.stage", "opportunity", opportunityID, "", traceID)
	})
	if err != nil {
		return domain.Opportunity{}, fmt.Errorf("change opportunity stage: %w", err)
	}
	return p.GetOpportunity(ctx, orgID, opportunityID)
}

func (p *Postgres) AddOpportunityActivity(
	ctx context.Context,
	orgID, opportunityID, actorID, traceID string,
	input domain.OpportunityActivityInput,
) (domain.Opportunity, error) {
	switch input.Kind {
	case "note", "call", "visit", "meeting", "email":
	default:
		return domain.Opportunity{}, fmt.Errorf("%w: invalid activity kind", ErrValidation)
	}
	if strings.TrimSpace(input.Content) == "" {
		return domain.Opportunity{}, fmt.Errorf("%w: content is required", ErrValidation)
	}

	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var exists int
		err := tx.QueryRow(ctx, `
			SELECT 1 FROM opportunities WHERE org_id = $1 AND id = $2
		`, orgID, opportunityID).Scan(&exists)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}

		var occurredAt any
		if input.OccurredAt != nil {
			occurredAt = *input.OccurredAt
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO opportunity_activities (
				org_id, opportunity_id, kind, content, actor_id, occurred_at
			)
			VALUES ($1, $2, $3, $4, $5, COALESCE($6, now()))
		`, orgID, opportunityID, input.Kind, strings.TrimSpace(input.Content), actorID, occurredAt)
		if err != nil {
			return err
		}
		if input.NextActionAt != nil {
			_, err = tx.Exec(ctx, `
				UPDATE opportunities SET next_action_at = $3, updated_at = now()
				WHERE org_id = $1 AND id = $2
			`, orgID, opportunityID, *input.NextActionAt)
			if err != nil {
				return err
			}
		} else {
			_, err = tx.Exec(ctx, `
				UPDATE opportunities SET updated_at = now() WHERE org_id = $1 AND id = $2
			`, orgID, opportunityID)
			if err != nil {
				return err
			}
		}
		return insertAudit(ctx, tx, orgID, actorID, "opportunity.activity", "opportunity", opportunityID, "", traceID)
	})
	if err != nil {
		return domain.Opportunity{}, fmt.Errorf("add opportunity activity: %w", err)
	}
	return p.GetOpportunity(ctx, orgID, opportunityID)
}

func (p *Postgres) DeleteOpportunity(
	ctx context.Context,
	orgID, opportunityID, actorID, traceID string,
) error {
	return db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
			DELETE FROM opportunities WHERE org_id = $1 AND id = $2
		`, orgID, opportunityID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return insertAudit(ctx, tx, orgID, actorID, "opportunity.delete", "opportunity", opportunityID, "", traceID)
	})
}

func loadOpportunity(
	ctx context.Context,
	tx pgx.Tx,
	orgID, opportunityID string,
	withActivities bool,
) (domain.Opportunity, error) {
	row := tx.QueryRow(ctx, opportunitySelect+` AND o.id = $2`, orgID, opportunityID)
	opportunity, err := scanOpportunity(row)
	if err != nil {
		return domain.Opportunity{}, err
	}
	if !withActivities {
		return opportunity, nil
	}

	rows, err := tx.Query(ctx, `
		SELECT a.id::text, a.opportunity_id::text, a.kind, a.content, a.from_stage, a.to_stage,
		       COALESCE(a.actor_id::text, ''), COALESCE(u.display_name, ''),
		       a.occurred_at, a.created_at
		FROM opportunity_activities a
		LEFT JOIN users u ON u.id = a.actor_id
		WHERE a.org_id = $1 AND a.opportunity_id = $2
		ORDER BY a.occurred_at DESC, a.created_at DESC
	`, orgID, opportunityID)
	if err != nil {
		return domain.Opportunity{}, err
	}
	defer rows.Close()

	activities := make([]domain.OpportunityActivity, 0)
	for rows.Next() {
		var activity domain.OpportunityActivity
		if err := rows.Scan(
			&activity.ID, &activity.OpportunityID, &activity.Kind, &activity.Content,
			&activity.FromStage, &activity.ToStage, &activity.ActorID, &activity.ActorName,
			&activity.OccurredAt, &activity.CreatedAt,
		); err != nil {
			return domain.Opportunity{}, err
		}
		activities = append(activities, activity)
	}
	if err := rows.Err(); err != nil {
		return domain.Opportunity{}, err
	}
	opportunity.Activities = activities
	opportunity.ActivityCount = len(activities)
	return opportunity, nil
}

type opportunityScanner interface {
	Scan(dest ...any) error
}

func scanOpportunity(row opportunityScanner) (domain.Opportunity, error) {
	var opportunity domain.Opportunity
	var expectedClose pgtype.Timestamptz
	var nextAction pgtype.Timestamptz
	var closedAt pgtype.Timestamptz
	var activityCount int64

	err := row.Scan(
		&opportunity.ID, &opportunity.Title, &opportunity.Customer, &opportunity.Region,
		&opportunity.Stage, &opportunity.AmountYuan, &opportunity.Probability,
		&opportunity.OwnerID, &opportunity.OwnerName,
		&opportunity.SourceType, &opportunity.SourceID, &expectedClose, &nextAction,
		&opportunity.Note, &opportunity.LostReason,
		&opportunity.CreatedBy, &opportunity.CreatedByName,
		&opportunity.CreatedAt, &opportunity.UpdatedAt, &closedAt,
		&activityCount,
	)
	if err != nil {
		return domain.Opportunity{}, err
	}
	if expectedClose.Valid {
		value := expectedClose.Time
		opportunity.ExpectedCloseAt = &value
	}
	if nextAction.Valid {
		value := nextAction.Time
		opportunity.NextActionAt = &value
	}
	if closedAt.Valid {
		value := closedAt.Time
		opportunity.ClosedAt = &value
	}
	opportunity.ActivityCount = int(activityCount)
	return opportunity, nil
}
