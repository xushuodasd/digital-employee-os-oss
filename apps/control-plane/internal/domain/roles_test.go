package domain

import "testing"

func TestAdminRoleConflict(t *testing.T) {
	cases := []struct {
		name     string
		roles    []string
		conflict bool
	}{
		{name: "no admin roles", roles: []string{"owner", "viewer"}},
		{name: "single sysadmin", roles: []string{"sysadmin"}},
		{name: "duplicate sysadmin", roles: []string{"sysadmin", "sysadmin"}},
		{name: "owner plus sysadmin", roles: []string{"owner", "sysadmin"}},
		{name: "sysadmin and secadmin", roles: []string{"sysadmin", "secadmin"}, conflict: true},
		{name: "secadmin and auditadmin", roles: []string{"secadmin", "auditadmin"}, conflict: true},
		{name: "auditadmin and sysadmin", roles: []string{"auditadmin", "sysadmin"}, conflict: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			first, second, conflict := AdminRoleConflict(tc.roles)
			if conflict != tc.conflict {
				t.Fatalf("conflict = %v, want %v (roles=%v)", conflict, tc.conflict, tc.roles)
			}
			if conflict && first == "" && second == "" {
				t.Fatalf("conflict roles should be reported")
			}
		})
	}
}
