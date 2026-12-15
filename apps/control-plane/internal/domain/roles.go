package domain

// SeparatedAdminRoles are the mutually exclusive administration roles used by
// G-end deployments: system, security and audit administration.
var SeparatedAdminRoles = []string{"sysadmin", "secadmin", "auditadmin"}

// AdminRoleConflict returns the first pair of conflicting separated roles.
// Duplicate roles are not a conflict.
func AdminRoleConflict(roles []string) (string, string, bool) {
	isSeparated := func(role string) bool {
		for _, candidate := range SeparatedAdminRoles {
			if role == candidate {
				return true
			}
		}
		return false
	}

	first := ""
	for _, role := range roles {
		if !isSeparated(role) {
			continue
		}
		if first == "" {
			first = role
			continue
		}
		if role != first {
			return first, role, true
		}
	}
	return "", "", false
}
