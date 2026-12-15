package store

import (
	"context"
	"errors"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestPostgresCoreVersionGateAndProtectedApp(t *testing.T) {
	st, appPool, ctx := setupPostgres(t)

	if _, err := appPool.Exec(ctx,
		`UPDATE apps SET min_core_version = '99.0.0' WHERE id = 'bid-radar'`,
	); err != nil {
		t.Fatalf("raise min core version: %v", err)
	}
	t.Cleanup(func() {
		_, _ = appPool.Exec(context.Background(),
			`UPDATE apps SET min_core_version = '0.0.0' WHERE id = 'bid-radar'`)
	})

	_, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "bid-radar", "1.0.0", "trace-core", "idem-core", "hash-core",
		[]string{"bid.read"}, false,
	)
	if !errors.Is(err, ErrCoreVersionTooLow) {
		t.Fatalf("expected core version error, got %v", err)
	}

	if err := st.UninstallApp(ctx, testOrgID, testUserID, domain.AppStoreID, "trace-core"); !errors.Is(err, ErrCoreAppProtected) {
		t.Fatalf("expected protected app error, got %v", err)
	}
}
