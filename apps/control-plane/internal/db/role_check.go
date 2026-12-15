package db

import (
	"context"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
)

// tenantRLSTables 是租户隔离所依赖的关键表。应用连接不能拥有这些表，
// 否则表所有者身份会绕过 RLS，把第二道隔离降级为仅靠查询条件。
var tenantRLSTables = []string{
	"orgs",
	"users",
	"user_roles",
	"app_installs",
	"app_grants",
	"audit_log",
	"idempotency_keys",
	"wallets",
	"billing_reservations",
	"billing_ledger",
	"personal_access_tokens",
	"digital_employees",
	"employee_runs",
}

// VerifyTenantRole 确认当前连接使用受限的 RLS 应用角色：不能是超级用户，
// 不能带 BYPASSRLS，也不能拥有租户关键表。生产启动时调用，误用所有者或
// 高权限角色应当直接拒绝启动，而不是让租户隔离静默失效。
func VerifyTenantRole(ctx context.Context, pool *pgxpool.Pool) error {
	if pool == nil {
		return fmt.Errorf("verify tenant database role: no connection pool (应用连接必须使用受限的 RLS 应用角色)")
	}

	var (
		role      string
		superuser bool
		bypassRLS bool
		owned     []string
	)
	err := pool.QueryRow(ctx, `
		SELECT r.rolname,
		       r.rolsuper,
		       r.rolbypassrls,
		       COALESCE((
		           SELECT array_agg(t.tablename ORDER BY t.tablename)
		           FROM pg_catalog.pg_tables t
		           WHERE t.schemaname = 'public'
		             AND t.tablename = ANY($1::text[])
		             AND t.tableowner = r.rolname
		       ), '{}'::text[])
		FROM pg_catalog.pg_roles r
		WHERE r.rolname = current_user
	`, tenantRLSTables).Scan(&role, &superuser, &bypassRLS, &owned)
	if err != nil {
		return fmt.Errorf("verify tenant database role: %w", err)
	}

	var problems []string
	if superuser {
		problems = append(problems, "role is a superuser")
	}
	if bypassRLS {
		problems = append(problems, "role has BYPASSRLS")
	}
	if len(owned) > 0 {
		problems = append(problems, "role owns tenant tables: "+strings.Join(owned, ", "))
	}
	if len(problems) > 0 {
		return fmt.Errorf(
			"application database role %q is unsafe: %s (应用连接必须使用受限的 RLS 应用角色)",
			role, strings.Join(problems, "; "),
		)
	}
	return nil
}
