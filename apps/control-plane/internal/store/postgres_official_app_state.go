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

func (p *Postgres) GetOfficialAppState(
	ctx context.Context, orgID, ownerID, appID string,
) (domain.OfficialAppUserState, error) {
	var state domain.OfficialAppUserState
	err := db.WithPersonalAppOwner(ctx, p.pool, orgID, ownerID, func(tx pgx.Tx) error {
		if err := authorizeOfficialAppState(ctx, tx, orgID, ownerID, appID); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `
			SELECT revision, data FROM official_app_user_state
			WHERE org_id = $1 AND owner_user_id = $2 AND app_id = $3
		`, orgID, ownerID, appID).Scan(&state.Revision, &state.Data)
		if errors.Is(err, pgx.ErrNoRows) {
			state = initialOfficialAppState()
			return nil
		}
		if err != nil {
			return fmt.Errorf("read official app state: %w", err)
		}
		return nil
	})
	return state, err
}

func (p *Postgres) SaveOfficialAppState(
	ctx context.Context, orgID, ownerID, appID string, next domain.OfficialAppUserState,
) (domain.OfficialAppUserState, error) {
	if err := validateOfficialAppState(next); err != nil {
		return domain.OfficialAppUserState{}, err
	}
	var saved domain.OfficialAppUserState
	err := db.WithPersonalAppOwner(ctx, p.pool, orgID, ownerID, func(tx pgx.Tx) error {
		if err := authorizeOfficialAppState(ctx, tx, orgID, ownerID, appID); err != nil {
			return err
		}
		var row pgx.Row
		if next.Revision == 0 {
			row = tx.QueryRow(ctx, `
				INSERT INTO official_app_user_state (org_id, owner_user_id, app_id, revision, data)
				VALUES ($1, $2, $3, 1, $4)
				ON CONFLICT (org_id, owner_user_id, app_id) DO NOTHING
				RETURNING revision, data
			`, orgID, ownerID, appID, next.Data)
		} else {
			row = tx.QueryRow(ctx, `
				UPDATE official_app_user_state
				SET revision = revision + 1, data = $4
				WHERE org_id = $1 AND owner_user_id = $2 AND app_id = $3 AND revision = $5
				RETURNING revision, data
			`, orgID, ownerID, appID, next.Data, next.Revision)
		}
		err := row.Scan(&saved.Revision, &saved.Data)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrVersionConflict
		}
		if err != nil {
			return fmt.Errorf("save official app state: %w", err)
		}
		return nil
	})
	return saved, err
}

func authorizeOfficialAppState(ctx context.Context, tx pgx.Tx, orgID, ownerID, appID string) error {
	// Share locks keep account changes, uninstall and catalog changes ordered
	// with the state operation without serializing ordinary saves.
	var status string
	err := tx.QueryRow(ctx, "SELECT status FROM users WHERE org_id = $1 AND id = $2 FOR SHARE",
		orgID, ownerID).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && status != "active") {
		return ErrOfficialAppAccountUnavailable
	}
	if err != nil {
		return fmt.Errorf("authorize official app state account: %w", err)
	}
	if !isOfficialStateAppID(appID) {
		return ErrNotFound
	}
	var priceCents int
	var subscription string
	var trialEndsAt, currentPeriodEnd *time.Time
	err = tx.QueryRow(ctx, `
		SELECT a.price_cents, i.subscription_status, i.trial_ends_at, i.current_period_end
		FROM apps a
		JOIN app_installs i ON i.app_id = a.id
		WHERE i.org_id = $1 AND a.id = $2 AND a.distribution = 'builtin'
		  AND a.status IN ('published', 'hidden') AND i.status = 'installed'
		FOR SHARE OF a, i
	`, orgID, appID).Scan(&priceCents, &subscription, &trialEndsAt, &currentPeriodEnd)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("authorize official app state install: %w", err)
	}
	if priceCents > 0 && !domain.AppSubscriptionActive(subscription, trialEndsAt, currentPeriodEnd, time.Now()) {
		return ErrOfficialAppSubscription
	}
	return nil
}
