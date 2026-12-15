package db

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func TestPostgresVerifyTenantRole(t *testing.T) {
	ownerPool, appPool := testdb.Open(t)
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()

	if err := VerifyTenantRole(ctx, ownerPool); err == nil {
		t.Fatal("owner connection must be rejected by tenant role verification")
	} else if !strings.Contains(err.Error(), "应用连接必须使用受限的 RLS 应用角色") {
		t.Fatalf("owner rejection does not explain the required RLS role: %v", err)
	}

	if err := VerifyTenantRole(ctx, appPool); err != nil {
		t.Fatalf("application connection must pass tenant role verification: %v", err)
	}
}

func TestPostgresAppendOnlyAuditAndLedger(t *testing.T) {
	ownerPool, appPool := testdb.Open(t)
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()

	if err := Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	orgID := uuid.NewString()
	if _, err := ownerPool.Exec(ctx,
		`INSERT INTO orgs (id, name, slug) VALUES ($1, 'append-only test', $2)`,
		orgID, "append-only-"+orgID,
	); err != nil {
		t.Fatalf("seed organization: %v", err)
	}
	for _, statement := range []string{
		`INSERT INTO audit_log (org_id, action, resource_type, resource_id, trace_id)
		 VALUES ($1, 'seed', 'seed', 'seed', 'seed')`,
		`INSERT INTO billing_ledger (
		     org_id, request_id, entry_type, amount_micros,
		     balance_after_micros, reserved_after_micros
		 ) VALUES ($1, 'seed', 'recharge', 1, 1, 0)`,
	} {
		if _, err := ownerPool.Exec(ctx, statement, orgID); err != nil {
			t.Fatalf("seed ledger row: %v", err)
		}
	}

	requirePermissionDenied := func(label string, err error) {
		t.Helper()
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != "42501" {
			t.Fatalf("%s: expected SQLSTATE 42501 permission denied, got %v", label, err)
		}
	}

	_, err := appPool.Exec(ctx, `UPDATE audit_log SET action = 'tampered' WHERE org_id = $1`, orgID)
	requirePermissionDenied("app role updated audit_log", err)

	_, err = appPool.Exec(ctx, `DELETE FROM billing_ledger WHERE org_id = $1`, orgID)
	requirePermissionDenied("app role deleted billing_ledger", err)

	// INSERT/SELECT 必须保留：审计与账本仍由应用角色以追加方式写入和读取。
	err = WithTenant(ctx, appPool, orgID, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			INSERT INTO audit_log (org_id, action, resource_type, resource_id, trace_id)
			VALUES ($1, 'append', 'test', 'case', 'trace-append')`, orgID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO billing_ledger (
			    org_id, request_id, entry_type, amount_micros,
			    balance_after_micros, reserved_after_micros
			) VALUES ($1, 'append', 'recharge', 2, 1, 0)`, orgID)
		return err
	})
	if err != nil {
		t.Fatalf("app role must retain INSERT on audit_log and billing_ledger: %v", err)
	}

	if err := WithTenant(ctx, appPool, orgID, func(tx pgx.Tx) error {
		var audits, ledger int
		if err := tx.QueryRow(ctx,
			`SELECT count(*) FROM audit_log WHERE org_id = $1`, orgID).Scan(&audits); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx,
			`SELECT count(*) FROM billing_ledger WHERE org_id = $1`, orgID).Scan(&ledger); err != nil {
			return err
		}
		if audits != 2 || ledger != 2 {
			t.Fatalf("app role read audit=%d ledger=%d rows, want 2 and 2", audits, ledger)
		}
		return nil
	}); err != nil {
		t.Fatalf("app role must retain SELECT on audit_log and billing_ledger: %v", err)
	}
}
