package domain

import (
	"testing"
	"time"
)

func TestSystemRolePermissionSeparation(t *testing.T) {
	cases := map[string]struct {
		role       string
		permission string
		allowed    bool
	}{
		"sysadmin installs":    {"sysadmin", string(PermissionAppInstall), true},
		"sysadmin no billing":  {"sysadmin", string(PermissionBillingWrite), false},
		"sysadmin reads bills": {"sysadmin", string(PermissionBillingRead), true},
		"secadmin bills":       {"secadmin", string(PermissionBillingWrite), true},
		"secadmin no install":  {"secadmin", string(PermissionAppInstall), false},
		"auditadmin audit":     {"auditadmin", string(PermissionAuditRead), true},
		"auditadmin no topup":  {"auditadmin", string(PermissionBillingWrite), false},
		"viewer business":      {"viewer", string(PermissionOpportunityWrite), true},
		"viewer no audit":      {"viewer", string(PermissionAuditRead), false},
		"platform catalog":     {"platform", string(PermissionPlatformAppManage), true},
		"platform no member":   {"platform", string(PermissionMemberManage), false},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			got := HasPermission(EffectivePermissions([]string{tc.role}, nil), tc.permission)
			if got != tc.allowed {
				t.Fatalf("role %s permission %s = %v, want %v", tc.role, tc.permission, got, tc.allowed)
			}
		})
	}
}

func TestCustomRolePermissionValidation(t *testing.T) {
	if _, err := ValidateCustomRolePermissions([]string{"unknown.permission"}); err == nil {
		t.Fatal("expected unknown permission to fail")
	}
	if _, err := ValidateCustomRolePermissions([]string{string(PermissionPlatformAppManage)}); err == nil {
		t.Fatal("expected platform permission to be rejected for tenant role")
	}
	cleaned, err := ValidateCustomRolePermissions([]string{
		string(PermissionRoleRead), string(PermissionRoleRead), " ",
	})
	if err != nil {
		t.Fatalf("validate permissions: %v", err)
	}
	if len(cleaned) != 1 || cleaned[0] != string(PermissionRoleRead) {
		t.Fatalf("unexpected permissions: %v", cleaned)
	}
}

func TestHighRiskRoleChangeDetection(t *testing.T) {
	cases := []struct {
		before []string
		after  []string
		risk   bool
	}{
		{[]string{"viewer"}, []string{"viewer", "owner"}, true},
		{[]string{"admin"}, []string{"viewer"}, true},
		{[]string{"viewer"}, []string{"viewer", "custom_sales"}, false},
		{[]string{"auditor"}, []string{"auditor"}, false},
	}
	for index, tc := range cases {
		if got := IsHighRiskRoleChange(tc.before, tc.after); got != tc.risk {
			t.Fatalf("case %d risk = %v, want %v", index, got, tc.risk)
		}
	}
}

func TestTenantRoleAssignmentRules(t *testing.T) {
	if err := ValidateTenantRoleAssignment([]string{"platform"}); err == nil {
		t.Fatal("platform role should not be assignable in tenant")
	}
	if err := ValidateTenantRoleAssignment([]string{"sysadmin", "secadmin"}); err == nil {
		t.Fatal("three-admin conflict should be rejected")
	}
	if err := ValidateTenantRoleAssignment([]string{"viewer", "custom_sales"}); err != nil {
		t.Fatalf("valid roles rejected: %v", err)
	}
}

func TestExpiredAssignments(t *testing.T) {
	now := time.Now().UTC()
	future := now.Add(2 * time.Minute)
	past := now.Add(-time.Minute)
	assignments := []RoleAssignment{
		{RoleID: "viewer"},
		{RoleID: "custom_temp", ExpiresAt: &future},
	}
	if roles := ActiveRoleIDs(assignments, now); len(roles) != 2 {
		t.Fatalf("active roles = %v", roles)
	}
	if RolesValidUntil(assignments, now) != nil {
		t.Fatal("permanent role should disable token expiry")
	}
	allTemporary := []RoleAssignment{{RoleID: "custom_temp", ExpiresAt: &future}}
	if validUntil := RolesValidUntil(allTemporary, now); validUntil == nil || !validUntil.Equal(future) {
		t.Fatalf("roles valid until = %v", validUntil)
	}
	expired := []RoleAssignment{{RoleID: "custom_temp", ExpiresAt: &past}}
	if roles := ActiveRoleIDs(expired, now); len(roles) != 0 {
		t.Fatalf("expired roles = %v", roles)
	}
}
