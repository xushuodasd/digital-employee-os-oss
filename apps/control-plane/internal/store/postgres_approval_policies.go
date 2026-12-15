package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

func (p *Postgres) ListApprovalPolicies(
	ctx context.Context,
	orgID string,
) ([]domain.ApprovalPolicy, error) {
	overrides := make([]domain.ApprovalPolicy, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT kind, high_risk, min_approvers, updated_at
			FROM approval_policies
			WHERE org_id = $1
			ORDER BY kind
		`, orgID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var policy domain.ApprovalPolicy
			var updatedAt time.Time
			if err := rows.Scan(&policy.Kind, &policy.HighRisk, &policy.MinApprovers, &updatedAt); err != nil {
				return err
			}
			policy.Configured = true
			policy.UpdatedAt = &updatedAt
			overrides = append(overrides, policy)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("list approval policies: %w", err)
	}
	return domain.MergeApprovalPolicies(overrides), nil
}

func (p *Postgres) GetApprovalPolicy(
	ctx context.Context,
	orgID, kind string,
) (domain.ApprovalPolicy, error) {
	kind = domain.NormalizeApprovalKind(kind)
	var policy domain.ApprovalPolicy
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		policy, err = effectiveApprovalPolicyTx(ctx, tx, kind)
		return err
	})
	if err != nil {
		return domain.ApprovalPolicy{}, fmt.Errorf("get approval policy: %w", err)
	}
	return policy, nil
}

func (p *Postgres) UpsertApprovalPolicy(
	ctx context.Context,
	orgID, actorID, traceID string,
	input domain.ApprovalPolicy,
) (domain.ApprovalPolicy, error) {
	kind := domain.NormalizeApprovalKind(input.Kind)
	if err := domain.ValidateApprovalPolicyInput(kind, input.HighRisk, input.MinApprovers); err != nil {
		return domain.ApprovalPolicy{}, fmt.Errorf("%w: %v", ErrValidation, err)
	}

	stored := domain.ApprovalPolicy{
		Kind:         kind,
		HighRisk:     input.HighRisk,
		MinApprovers: input.MinApprovers,
		Configured:   true,
	}
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `
			INSERT INTO approval_policies (org_id, kind, high_risk, min_approvers, updated_by)
			VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (org_id, kind) DO UPDATE
			SET high_risk = EXCLUDED.high_risk,
			    min_approvers = EXCLUDED.min_approvers,
			    updated_by = EXCLUDED.updated_by,
			    updated_at = now()
			RETURNING updated_at
		`, orgID, kind, input.HighRisk, input.MinApprovers, actorID).Scan(&stored.UpdatedAt); err != nil {
			return fmt.Errorf("upsert approval policy: %w", err)
		}
		return insertAudit(
			ctx, tx, orgID, actorID, "approval.policy.update", "approval_policy", kind, "", traceID,
		)
	})
	if err != nil {
		return domain.ApprovalPolicy{}, err
	}
	return stored, nil
}

// effectiveApprovalPolicyTx resolves a tenant override or the built-in default.
// It must be called inside a tenant-scoped transaction so RLS applies.
func effectiveApprovalPolicyTx(
	ctx context.Context,
	tx pgx.Tx,
	kind string,
) (domain.ApprovalPolicy, error) {
	var policy domain.ApprovalPolicy
	err := tx.QueryRow(ctx, `
		SELECT high_risk, min_approvers, updated_at
		FROM approval_policies
		WHERE kind = $1
	`, kind).Scan(&policy.HighRisk, &policy.MinApprovers, &policy.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.DefaultApprovalPolicy(kind), nil
	}
	if err != nil {
		return domain.ApprovalPolicy{}, fmt.Errorf("load approval policy: %w", err)
	}
	policy.Kind = kind
	policy.Configured = true
	return policy, nil
}
