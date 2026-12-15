package store

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func uniqueSuffix() string {
	return strings.ReplaceAll(uuid.NewString()[:8], "-", "")
}

func TestPostgresMemberRolesAndTemporaryGrants(t *testing.T) {
	st, pool, ctx := setupPostgres(t)
	ownerID := "00000000-0000-0000-0000-000000000002"
	t.Cleanup(func() { cleanupAccessFixtures(t, pool) })

	roleID := "custom_audit_" + uniqueSuffix()
	role, err := st.CreateRoleDefinition(ctx, testOrgID, ownerID, "trace-role", domain.RoleInput{
		ID:          roleID,
		Name:        "审计观察员",
		Description: "集成测试角色",
		Permissions: []string{string(domain.PermissionRoleRead), string(domain.PermissionBillingRead)},
	})
	if err != nil {
		t.Fatalf("create role: %v", err)
	}
	if role.ID != roleID || len(role.Permissions) != 2 {
		t.Fatalf("unexpected role: %+v", role)
	}

	expiry := time.Now().UTC().Add(time.Hour)
	email := "pg-sales-" + uniqueSuffix() + "@deos.local"
	member, err := st.CreateMember(ctx, testOrgID, ownerID, "trace-member", domain.MemberCreate{
		Email:       email,
		DisplayName: "PG 销售",
		Password:    "pg-sales-1234",
		Department:  "华东销售部",
		DataScope:   "department",
		Roles: []domain.RoleAssignment{
			{RoleID: "viewer"},
			{RoleID: roleID, ExpiresAt: &expiry},
		},
	})
	if err != nil {
		t.Fatalf("create member: %v", err)
	}
	if member.Department != "华东销售部" || member.DataScope != "department" {
		t.Fatalf("unexpected member: %+v", member)
	}

	login, err := st.LoginLookup(ctx, email)
	if err != nil {
		t.Fatalf("login lookup: %v", err)
	}
	if !containsRole(login.Roles, roleID) {
		t.Fatalf("custom role missing from login: %v", login.Roles)
	}
	permissions := domain.EffectivePermissions(login.Roles, login.RolePermissions)
	if !domain.HasPermission(permissions, string(domain.PermissionRoleRead)) {
		t.Fatalf("custom permission missing: %v", permissions)
	}

	past := time.Now().UTC().Add(-time.Minute)
	if _, err := st.UpdateMember(ctx, testOrgID, ownerID, "trace-expire", member.ID, domain.MemberUpdate{
		Roles: &[]domain.RoleAssignment{
			{RoleID: "viewer"},
			{RoleID: roleID, ExpiresAt: &past},
		},
	}); err != nil {
		t.Fatalf("expire role: %v", err)
	}
	login, err = st.LoginLookup(ctx, email)
	if err != nil {
		t.Fatalf("login lookup after expiry: %v", err)
	}
	if containsRole(login.Roles, roleID) {
		t.Fatalf("expired custom role still effective: %v", login.Roles)
	}
}

func TestPostgresPermissionChangeApprovalApplies(t *testing.T) {
	st, pool, ctx := setupPostgres(t)
	ownerID := "00000000-0000-0000-0000-000000000002"
	t.Cleanup(func() { cleanupAccessFixtures(t, pool) })

	target, err := st.CreateMember(ctx, testOrgID, ownerID, "trace-target", domain.MemberCreate{
		Email:       "pg-target-" + uniqueSuffix() + "@deos.local",
		DisplayName: "待授权成员",
		Password:    "pg-target-1234",
		DataScope:   "all",
		Roles:       []domain.RoleAssignment{{RoleID: "viewer"}},
	})
	if err != nil {
		t.Fatalf("create target: %v", err)
	}

	approval, err := st.CreateApproval(ctx, testOrgID, target.ID, "trace-approval", domain.ApprovalCreate{
		Kind:       "permission_change",
		Title:      "权限变更：待授权成员",
		Summary:    "集成测试",
		Mode:       "any",
		SourceType: "member",
		SourceID:   target.ID,
		Payload: map[string]any{
			"operation":    "role_change",
			"targetUserId": target.ID,
			"roles": []map[string]any{
				{"roleId": "viewer"},
				{"roleId": "owner"},
			},
			"department": "总部",
			"dataScope":  "self",
		},
		Approvers: []string{ownerID},
		Submit:    true,
	})
	if err != nil {
		t.Fatalf("create approval: %v", err)
	}

	decided, err := st.DecideApproval(ctx, testOrgID, approval.ID, ownerID, true, "approved", "同意", "trace-decide")
	if err != nil {
		t.Fatalf("decide approval: %v", err)
	}
	if decided.Status != "approved" {
		t.Fatalf("approval status = %s", decided.Status)
	}

	after, err := st.GetUser(ctx, testOrgID, target.ID)
	if err != nil {
		t.Fatalf("get target: %v", err)
	}
	if !containsRole(after.Roles, "owner") {
		t.Fatalf("role change not applied: %v", after.Roles)
	}
	if after.Department != "总部" || after.DataScope != "self" {
		t.Fatalf("data scope not applied: %+v", after)
	}

	var audits int
	if err := db.WithTenant(ctx, pool, testOrgID, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT count(*) FROM audit_log WHERE action = 'access.apply' AND resource_id = $1
		`, approval.ID).Scan(&audits)
	}); err != nil {
		t.Fatalf("count audit: %v", err)
	}
	if audits != 1 {
		t.Fatalf("access.apply audit count = %d", audits)
	}
}

func containsRole(roles []string, target string) bool {
	for _, role := range roles {
		if role == target {
			return true
		}
	}
	return false
}

// cleanupAccessFixtures 删除本测试创建的临时成员与自定义角色，避免污染演示数据。
func cleanupAccessFixtures(t *testing.T, pool interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}) {
	t.Helper()
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `
		DELETE FROM user_roles WHERE user_id IN (
			SELECT id FROM users WHERE email LIKE 'pg-%@deos.local'
		)
	`); err != nil {
		t.Fatalf("cleanup user roles: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		DELETE FROM users WHERE email LIKE 'pg-%@deos.local'
	`); err != nil {
		t.Fatalf("cleanup users: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		DELETE FROM roles WHERE id LIKE 'custom_audit_%' AND NOT is_system
	`); err != nil {
		t.Fatalf("cleanup roles: %v", err)
	}
}
