package store

import (
	"context"
	"errors"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func pilotCreditRemainingTx(ctx context.Context, tx pgx.Tx, orgID, tier string) (int64, error) {
	policy, _ := domain.PilotTierPolicy(tier)
	var granted int64
	var count int
	err := tx.QueryRow(ctx, `SELECT COALESCE(sum(approved_micros), 0), count(*)
		FROM qiyao_pilot_credit_requests WHERE org_id = $1 AND status = 'approved'`, orgID).Scan(&granted, &count)
	if tier == domain.PilotTrial && count > 0 {
		return 0, err
	}
	return max(0, policy.ExtraMicros-granted), err
}

func pilotCreditNeededTx(ctx context.Context, tx pgx.Tx, wallet domain.Wallet) (bool, error) {
	if wallet.AvailableMicros <= 0 {
		return true, nil
	}
	var insufficient bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (
		SELECT 1 FROM desktop_tasks t
		WHERE t.org_id = $1 AND t.source = 'qiyao' AND t.error_code = 'insufficient_balance'
		  AND t.finished_at > (SELECT max(l.created_at) FROM billing_ledger l
		    WHERE l.org_id = $1 AND l.entry_type IN ('pilot_initial', 'pilot_extra'))
	)`, wallet.OrgID).Scan(&insufficient)
	return insufficient, err
}

const pilotRequestFields = `id, applicant_id, requested_micros, approved_micros, reason, decision_reason, status, created_at, decided_at`

func scanPilotCredit(row pgx.Row) (domain.PilotCreditRequest, error) {
	var request domain.PilotCreditRequest
	err := row.Scan(&request.ID, &request.ApplicantID, &request.RequestedMicros, &request.ApprovedMicros,
		&request.Reason, &request.DecisionReason, &request.Status, &request.CreatedAt, &request.DecidedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return request, ErrNotFound
	}
	return request, err
}

func pilotCreditReviewTx(ctx context.Context, tx pgx.Tx, orgID string, expiresAt time.Time) (domain.PilotCreditReview, error) {
	review := domain.PilotCreditReview{ExpiresAt: expiresAt}
	var err error
	review.Wallet, err = getWalletTx(ctx, tx, orgID)
	if err != nil {
		return review, err
	}
	err = tx.QueryRow(ctx, `SELECT
		COALESCE(sum(-amount_micros) FILTER (WHERE entry_type = 'charge' AND created_at >= now() - interval '7 days'), 0),
		COALESCE(sum(amount_micros) FILTER (WHERE entry_type IN ('pilot_initial', 'pilot_extra')), 0)
		FROM billing_ledger WHERE org_id = $1`, orgID).Scan(&review.SpentLast7DaysMicros, &review.GrantedMicros)
	return review, err
}

func (p *Postgres) PilotCreditRequests(ctx context.Context, orgID, actorID string, admin, operator bool) ([]domain.PilotCreditRequest, error) {
	items := []domain.PilotCreditRequest{}
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		pilot, err := loadPilotTx(ctx, tx, orgID)
		if errors.Is(err, ErrNotFound) && operator {
			return nil
		}
		if err != nil {
			return err
		}
		var review *domain.PilotCreditReview
		if operator {
			info, err := pilotCreditReviewTx(ctx, tx, orgID, pilot.ExpiresAt)
			if err != nil {
				return err
			}
			review = &info
		} else {
			seated, err := hasPilotSeatTx(ctx, tx, orgID, actorID)
			if err != nil {
				return err
			}
			if !seated || (pilot.Tier == domain.PilotTeam && !admin) {
				return ErrForbidden
			}
		}
		rows, err := tx.Query(ctx, `SELECT `+pilotRequestFields+` FROM qiyao_pilot_credit_requests
			WHERE org_id = $1 AND ($2 OR applicant_id = $3)
			ORDER BY (status = 'pending') DESC, created_at DESC, id DESC LIMIT 100`, orgID, operator || (admin && pilot.Tier == domain.PilotTeam), actorID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			item, err := scanPilotCredit(rows)
			if err != nil {
				return err
			}
			item.Review = review
			items = append(items, item)
		}
		return rows.Err()
	})
	return items, err
}

func (p *Postgres) CreatePilotCreditRequest(ctx context.Context, orgID, actorID, key, reason, traceID string, amount int64, admin bool) (domain.PilotCreditRequest, bool, error) {
	var request domain.PilotCreditRequest
	replayed := false
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := lockPilot(ctx, tx, orgID); err != nil {
			return err
		}
		pilot, err := loadPilotTx(ctx, tx, orgID)
		if errors.Is(err, ErrNotFound) {
			return ErrPilotRequired
		}
		if err != nil {
			return err
		}
		seated, err := hasPilotSeatTx(ctx, tx, orgID, actorID)
		if err != nil {
			return err
		}
		if !seated || (pilot.Tier == domain.PilotTeam && !admin) {
			return ErrForbidden
		}
		request, err = scanPilotCredit(tx.QueryRow(ctx, `SELECT `+pilotRequestFields+` FROM qiyao_pilot_credit_requests
			WHERE org_id = $1 AND applicant_id = $2 AND idempotency_key = $3`, orgID, actorID, key))
		if err == nil {
			if request.RequestedMicros != amount || request.Reason != reason {
				return ErrIdempotencyConflict
			}
			replayed = true
			return nil
		} else if !errors.Is(err, ErrNotFound) {
			return err
		}
		now := time.Now().UTC()
		if !pilot.ExpiresAt.After(now) {
			return ErrPilotExpired
		}
		var pending bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM qiyao_pilot_credit_requests WHERE org_id = $1 AND status = 'pending')`, orgID).Scan(&pending); err != nil {
			return err
		}
		if pending {
			return ErrPilotCreditPending
		}
		remaining, err := pilotCreditRemainingTx(ctx, tx, orgID, pilot.Tier)
		if err != nil {
			return err
		}
		policy, _ := domain.PilotTierPolicy(pilot.Tier)
		if amount > min(remaining, policy.RequestMicros) {
			return ErrPilotCreditLimit
		}
		wallet, err := getWalletTx(ctx, tx, orgID)
		if err != nil {
			return err
		}
		needed, err := pilotCreditNeededTx(ctx, tx, wallet)
		if err != nil {
			return err
		}
		if !needed {
			return ErrPilotCreditNotNeeded
		}
		request, err = scanPilotCredit(tx.QueryRow(ctx, `INSERT INTO qiyao_pilot_credit_requests
			(id, org_id, applicant_id, idempotency_key, requested_micros, reason, created_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING `+pilotRequestFields,
			uuid.NewString(), orgID, actorID, key, amount, reason, now))
		if err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, actorID, "pilot.credit.request", "pilot_credit_request", request.ID, "", traceID)
	})
	return request, replayed, err
}

func (p *Postgres) DecidePilotCreditRequest(ctx context.Context, orgID, actorID, requestID, traceID string, decision domain.PilotCreditDecision) (domain.PilotCreditRequest, error) {
	var request domain.PilotCreditRequest
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := lockPilot(ctx, tx, orgID); err != nil {
			return err
		}
		var err error
		request, err = scanPilotCredit(tx.QueryRow(ctx, `SELECT `+pilotRequestFields+` FROM qiyao_pilot_credit_requests
			WHERE org_id = $1 AND id = $2 FOR UPDATE`, orgID, requestID))
		if err != nil {
			return err
		}
		if actorID == request.ApplicantID {
			return ErrForbidden
		}
		status := "rejected"
		var amount *int64
		if decision.Decision == "approve" {
			status = "approved"
			amount = decision.AmountMicros
			if amount == nil {
				amount = &request.RequestedMicros
			}
			if *amount <= 0 || *amount > request.RequestedMicros {
				return ErrPilotCreditLimit
			}
		}
		if request.Status != "pending" {
			if request.Status == status && request.DecisionReason == decision.Reason &&
				(amount == nil || (request.ApprovedMicros != nil && *request.ApprovedMicros == *amount)) {
				return nil
			}
			return ErrConflict
		}
		now := time.Now().UTC()
		if amount != nil {
			pilot, err := loadPilotTx(ctx, tx, orgID)
			if err != nil {
				return err
			}
			if !pilot.ExpiresAt.After(now) {
				return ErrPilotExpired
			}
			remaining, err := pilotCreditRemainingTx(ctx, tx, orgID, pilot.Tier)
			if err != nil {
				return err
			}
			if *amount > remaining {
				return ErrPilotCreditLimit
			}
			if err := grantPilotCreditTx(ctx, tx, orgID, "pilot:extra:"+request.ID, "pilot_extra", *amount); err != nil {
				return err
			}
		}
		request, err = scanPilotCredit(tx.QueryRow(ctx, `UPDATE qiyao_pilot_credit_requests
			SET status = $3, approved_micros = $4, decision_reason = $5, decided_at = $6
			WHERE org_id = $1 AND id = $2 RETURNING `+pilotRequestFields,
			orgID, requestID, status, amount, decision.Reason, now))
		if err != nil {
			return err
		}
		return insertAudit(ctx, tx, orgID, actorID, "pilot.credit."+decision.Decision, "pilot_credit_request", requestID, "", traceID)
	})
	return request, err
}
