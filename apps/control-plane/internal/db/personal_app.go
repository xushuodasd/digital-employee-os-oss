package db

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// WithPersonalAppOwner scopes personal-app row policies to both the tenant and
// the authenticated or lease-bound owner for this transaction.
func WithPersonalAppOwner(
	ctx context.Context, pool *pgxpool.Pool, orgID, ownerUserID string, fn func(pgx.Tx) error,
) error {
	return WithTenant(ctx, pool, orgID, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT set_config('app.personal_app_owner_id', $1, true)", ownerUserID); err != nil {
			return fmt.Errorf("set personal app owner context: %w", err)
		}
		return fn(tx)
	})
}
