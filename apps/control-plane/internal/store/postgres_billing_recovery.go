package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	// A gateway invocation can run for up to 10 minutes before settlement.
	billingHoldGracePeriod    = 30 * time.Minute
	tenantBillingHoldBatch    = 16
	scheduledBillingHoldBatch = 100
)

type billingHoldKey struct {
	orgID     string
	requestID string
}

func (p *Postgres) recoverTenantBillingHolds(ctx context.Context, orgID string) (int, error) {
	cutoff := time.Now().Add(-billingHoldGracePeriod)
	var holds []billingHoldKey
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT org_id, request_id FROM billing_reservations
			WHERE org_id = $1 AND status = 'held' AND created_at < $2
			ORDER BY created_at, id
			LIMIT $3
		`, orgID, cutoff, tenantBillingHoldBatch)
		holds, err = readBillingHoldKeys(rows, err)
		return err
	})
	if err != nil {
		return 0, err
	}
	return p.recoverBillingHolds(ctx, holds, cutoff)
}

// RecoverStaleBillingHolds finds expired holds with the scheduler's owner
// connection. Each release still uses the application pool and tenant RLS.
func (p *Postgres) RecoverStaleBillingHolds(ctx context.Context, schedulerPool *pgxpool.Pool) (int, error) {
	cutoff := time.Now().Add(-billingHoldGracePeriod)
	rows, err := schedulerPool.Query(ctx, `
		SELECT org_id, request_id FROM billing_reservations
		WHERE status = 'held' AND created_at < $1
		ORDER BY created_at, id
		LIMIT $2
	`, cutoff, scheduledBillingHoldBatch)
	holds, err := readBillingHoldKeys(rows, err)
	if err != nil {
		return 0, err
	}
	return p.recoverBillingHolds(ctx, holds, cutoff)
}

func readBillingHoldKeys(rows pgx.Rows, err error) ([]billingHoldKey, error) {
	if err != nil {
		return nil, fmt.Errorf("scan stale billing holds: %w", err)
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (billingHoldKey, error) {
		var hold billingHoldKey
		err := row.Scan(&hold.orgID, &hold.requestID)
		return hold, err
	})
}

func (p *Postgres) recoverBillingHolds(ctx context.Context, holds []billingHoldKey, cutoff time.Time) (int, error) {
	var recoveryErr error
	recovered := 0
	for _, hold := range holds {
		if ctx.Err() != nil {
			return recovered, errors.Join(recoveryErr, ctx.Err())
		}
		released := false
		err := db.WithTenant(ctx, p.pool, hold.orgID, func(tx pgx.Tx) error {
			// Recheck after the earlier scan and let a concurrent settlement
			// or release finish without waiting on its lock.
			reservation, err := scanReservation(tx.QueryRow(ctx, `SELECT `+reservationColumns+` FROM billing_reservations
				WHERE org_id = $1 AND request_id = $2 AND status = 'held' AND created_at < $3
				FOR UPDATE SKIP LOCKED
			`, hold.orgID, hold.requestID, cutoff))
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			if err != nil {
				return err
			}
			_, err = releaseBillingReservationTx(ctx, tx, reservation)
			released = err == nil
			return err
		})
		if err != nil {
			recoveryErr = errors.Join(recoveryErr, fmt.Errorf("recover billing hold: %w", err))
		} else if released {
			recovered++
		}
	}
	return recovered, recoveryErr
}
