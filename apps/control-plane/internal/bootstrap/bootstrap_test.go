package bootstrap

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/testdb"
)

func TestValidate(t *testing.T) {
	valid := Options{
		OrgName:  "Demo Org",
		OrgSlug:  "demo-org",
		Email:    "owner@deos.local",
		Password: "password123",
		Role:     "owner",
	}
	if err := valid.Validate(); err != nil {
		t.Fatalf("valid options rejected: %v", err)
	}

	cases := []Options{
		{OrgName: "", OrgSlug: "demo", Email: "a@b.com", Password: "password123", Role: "owner"},
		{OrgName: "Demo", OrgSlug: "Bad Slug", Email: "a@b.com", Password: "password123", Role: "owner"},
		{OrgName: "Demo", OrgSlug: "demo", Email: "not-an-email", Password: "password123", Role: "owner"},
		{OrgName: "Demo", OrgSlug: "demo", Email: "a@b.com", Password: "short", Role: "owner"},
	}
	for index, options := range cases {
		if err := options.Normalize().Validate(); err == nil {
			t.Fatalf("case %d should be invalid", index)
		}
	}
}

func TestRunPostgres(t *testing.T) {
	ctx := context.Background()
	pool := testdb.Owner(t)
	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	opts := Options{
		OrgName:     "Bootstrap Test",
		OrgSlug:     "bootstrap-" + suffix,
		Email:       "bootstrap+" + suffix + "@deos.local",
		Password:    "bootstrap1234",
		DisplayName: "Bootstrap User",
		Role:        "owner",
	}

	first, err := Run(ctx, pool, opts)
	if err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	if !first.UserCreated || first.OrgID == "" || first.UserID == "" {
		t.Fatalf("unexpected result: %+v", first)
	}

	second, err := Run(ctx, pool, opts)
	if err != nil {
		t.Fatalf("idempotent bootstrap: %v", err)
	}
	if second.UserCreated || second.UserID != first.UserID || second.OrgID != first.OrgID {
		t.Fatalf("bootstrap should be idempotent: %+v", second)
	}

	var roleCount int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM user_roles WHERE user_id = $1 AND role_id = 'owner'
	`, first.UserID).Scan(&roleCount); err != nil {
		t.Fatalf("count roles: %v", err)
	}
	if roleCount != 1 {
		t.Fatalf("role count = %d, want 1", roleCount)
	}

	var auditCount int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM audit_log WHERE resource_id = $1 AND action = 'bootstrap.provision'
	`, first.UserID).Scan(&auditCount); err != nil {
		t.Fatalf("count audit: %v", err)
	}
	if auditCount < 1 {
		t.Fatalf("audit count = %d, want at least 1", auditCount)
	}
}

func TestRunPostgresRejectsConflictingAdminRoles(t *testing.T) {
	ctx := context.Background()
	pool := testdb.Owner(t)
	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	opts := Options{
		OrgName:     "Bootstrap Conflict",
		OrgSlug:     "bootstrap-conflict-" + suffix,
		Email:       "conflict+" + suffix + "@deos.local",
		Password:    "bootstrap1234",
		DisplayName: "Conflict User",
		Role:        "sysadmin",
	}
	first, err := Run(ctx, pool, opts)
	if err != nil {
		t.Fatalf("bootstrap sysadmin: %v", err)
	}

	opts.Role = "secadmin"
	if _, err := Run(ctx, pool, opts); !errors.Is(err, ErrValidation) {
		t.Fatalf("err = %v, want ErrValidation", err)
	}

	var count int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM user_roles
		WHERE user_id = $1 AND role_id IN ('sysadmin', 'secadmin')
	`, first.UserID).Scan(&count); err != nil {
		t.Fatalf("count roles: %v", err)
	}
	if count != 1 {
		t.Fatalf("separated admin role count = %d, want 1", count)
	}
}
