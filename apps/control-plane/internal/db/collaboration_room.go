package db

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// WithCollaborationUser scopes room policies to the tenant and authenticated user.
func WithCollaborationUser(
	ctx context.Context, pool *pgxpool.Pool, orgID, userID string, fn func(pgx.Tx) error,
) error {
	return WithTenant(ctx, pool, orgID, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT set_config('app.collaboration_user_id', $1, true)", userID); err != nil {
			return fmt.Errorf("set collaboration user context: %w", err)
		}
		return fn(tx)
	})
}
