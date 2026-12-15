package store

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
)

// effectiveRoleIDs 返回当前仍然有效的角色；没有显式授权记录时回退到 Roles 字段。
func (m *Memory) effectiveRoleIDs(user domain.LoginUser) []string {
	if len(user.RoleAssignments) > 0 {
		return domain.ActiveRoleIDs(user.RoleAssignments, time.Now().UTC())
	}
	return append([]string(nil), user.Roles...)
}

func (m *Memory) customPermissions(roleIDs []string, orgID string) []string {
	result := make([]string, 0)
	for _, roleID := range roleIDs {
		role, ok := m.customRoles[roleID]
		if !ok || role.OrgID != orgID || role.System {
			continue
		}
		result = append(result, role.Permissions...)
	}
	return result
}

func (m *Memory) userView(user domain.LoginUser) domain.User {
	roleIDs := m.effectiveRoleIDs(user)
	permissions := m.customPermissions(roleIDs, user.OrgID)
	return domain.User{
		ID:              user.ID,
		OrgID:           user.OrgID,
		Email:           user.Email,
		DisplayName:     user.DisplayName,
		Status:          userStatus(user.Status),
		Department:      user.Department,
		DataScope:       dataScope(user.DataScope),
		Roles:           roleIDs,
		RoleAssignments: append([]domain.RoleAssignment(nil), user.RoleAssignments...),
		Permissions:     domain.EffectivePermissions(roleIDs, permissions),
		CreatedAt:       time.Now().UTC(),
	}
}

func userStatus(status string) string {
	if status == "" {
		return "active"
	}
	return status
}

func dataScope(scope string) string {
	if scope == "" {
		return "all"
	}
	return scope
}

func (m *Memory) roleByIDLocked(orgID, roleID string) (domain.RoleDefinition, bool) {
	if definition, ok := domain.SystemRoleByID(roleID); ok {
		return definition, true
	}
	definition, ok := m.customRoles[roleID]
	if !ok || definition.OrgID != orgID {
		return domain.RoleDefinition{}, false
	}
	return definition, true
}

func (m *Memory) countMembersLocked(orgID, roleID string) int {
	count := 0
	for _, user := range m.users {
		if user.OrgID != orgID {
			continue
		}
		for _, id := range m.effectiveRoleIDs(user) {
			if id == roleID {
				count++
				break
			}
		}
	}
	return count
}

func (m *Memory) ListRoleDefinitions(_ context.Context, orgID string) ([]domain.RoleDefinition, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	result := make([]domain.RoleDefinition, 0, len(domain.SystemRoleDefinitions)+len(m.customRoles))
	for _, definition := range domain.SystemRoleDefinitions {
		copy := definition
		copy.Permissions = append([]string(nil), definition.Permissions...)
		copy.MemberCount = m.countMembersLocked(orgID, definition.ID)
		result = append(result, copy)
	}
	custom := make([]domain.RoleDefinition, 0)
	for _, definition := range m.customRoles {
		if definition.OrgID != orgID {
			continue
		}
		copy := definition
		copy.Permissions = append([]string(nil), definition.Permissions...)
		copy.MemberCount = m.countMembersLocked(orgID, definition.ID)
		custom = append(custom, copy)
	}
	sort.Slice(custom, func(i, j int) bool { return custom[i].Name < custom[j].Name })
	return append(result, custom...), nil
}

func (m *Memory) CreateRoleDefinition(
	_ context.Context,
	orgID, actorID, traceID string,
	input domain.RoleInput,
) (domain.RoleDefinition, error) {
	if err := domain.ValidateRoleInput(input, true); err != nil {
		return domain.RoleDefinition{}, fmt.Errorf("%w: %s", ErrValidation, err)
	}
	permissions, err := domain.ValidateCustomRolePermissions(input.Permissions)
	if err != nil {
		return domain.RoleDefinition{}, fmt.Errorf("%w: %s", ErrValidation, err)
	}
	roleID := strings.TrimSpace(input.ID)
	if !strings.HasPrefix(roleID, "custom_") {
		roleID = "custom_" + roleID
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if _, exists := m.customRoles[roleID]; exists {
		return domain.RoleDefinition{}, ErrConflict
	}
	now := time.Now().UTC()
	definition := domain.RoleDefinition{
		ID:          roleID,
		Name:        strings.TrimSpace(input.Name),
		Description: strings.TrimSpace(input.Description),
		Permissions: permissions,
		System:      false,
		OrgID:       orgID,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	m.customRoles[roleID] = definition
	m.addAuditLocked(orgID, actorID, "role.create", "role", roleID, "", traceID)
	return definition, nil
}

func (m *Memory) UpdateRoleDefinition(
	_ context.Context,
	orgID, actorID, traceID, roleID string,
	input domain.RoleInput,
) (domain.RoleDefinition, error) {
	if _, ok := domain.SystemRoleByID(roleID); ok {
		return domain.RoleDefinition{}, ErrForbidden
	}
	if err := domain.ValidateRoleInput(input, false); err != nil {
		return domain.RoleDefinition{}, fmt.Errorf("%w: %s", ErrValidation, err)
	}
	permissions, err := domain.ValidateCustomRolePermissions(input.Permissions)
	if err != nil {
		return domain.RoleDefinition{}, fmt.Errorf("%w: %s", ErrValidation, err)
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	definition, ok := m.customRoles[roleID]
	if !ok || definition.OrgID != orgID {
		return domain.RoleDefinition{}, ErrNotFound
	}
	definition.Name = strings.TrimSpace(input.Name)
	definition.Description = strings.TrimSpace(input.Description)
	definition.Permissions = permissions
	definition.UpdatedAt = time.Now().UTC()
	m.customRoles[roleID] = definition
	m.addAuditLocked(orgID, actorID, "role.update", "role", roleID, "", traceID)
	return definition, nil
}

func (m *Memory) DeleteRoleDefinition(_ context.Context, orgID, actorID, traceID, roleID string) error {
	if _, ok := domain.SystemRoleByID(roleID); ok {
		return ErrForbidden
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	definition, ok := m.customRoles[roleID]
	if !ok || definition.OrgID != orgID {
		return ErrNotFound
	}
	if m.countMembersLocked(orgID, roleID) > 0 {
		return ErrConflict
	}
	delete(m.customRoles, roleID)
	m.addAuditLocked(orgID, actorID, "role.delete", "role", roleID, "", traceID)
	return nil
}

func (m *Memory) CreateMember(
	_ context.Context,
	orgID, actorID, traceID string,
	input domain.MemberCreate,
) (domain.User, error) {
	email := strings.ToLower(strings.TrimSpace(input.Email))
	displayName := strings.TrimSpace(input.DisplayName)
	if email == "" || displayName == "" || len([]rune(input.Password)) < 8 {
		return domain.User{}, fmt.Errorf("%w: email, displayName and password (>=8) are required", ErrValidation)
	}
	if err := domain.ValidateDataScope(dataScope(input.DataScope)); err != nil {
		return domain.User{}, fmt.Errorf("%w: %s", ErrValidation, err)
	}
	roles := make([]string, 0, len(input.Roles))
	for _, assignment := range input.Roles {
		roles = append(roles, assignment.RoleID)
	}
	if err := domain.ValidateTenantRoleAssignment(roles); err != nil {
		return domain.User{}, fmt.Errorf("%w: %s", ErrValidation, err)
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(input.Password), bcrypt.DefaultCost)
	if err != nil {
		return domain.User{}, fmt.Errorf("hash password: %w", err)
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	for _, user := range m.users {
		if strings.EqualFold(user.Email, email) {
			return domain.User{}, ErrConflict
		}
	}
	for _, assignment := range input.Roles {
		if _, ok := m.roleByIDLocked(orgID, assignment.RoleID); !ok {
			return domain.User{}, fmt.Errorf("%w: role %s not found", ErrValidation, assignment.RoleID)
		}
	}

	now := time.Now().UTC()
	user := domain.LoginUser{
		ID:              uuid.NewString(),
		OrgID:           orgID,
		Email:           email,
		DisplayName:     displayName,
		PasswordHash:    string(hash),
		Status:          "active",
		Department:      strings.TrimSpace(input.Department),
		DataScope:       dataScope(input.DataScope),
		Roles:           roles,
		RoleAssignments: append([]domain.RoleAssignment(nil), input.Roles...),
		CreatedAt:       now,
	}
	m.users[user.ID] = user
	m.addAuditLocked(orgID, actorID, "member.create", "user", user.ID, "", traceID)
	return m.userView(user), nil
}

func (m *Memory) UpdateMember(
	_ context.Context,
	orgID, actorID, traceID, userID string,
	input domain.MemberUpdate,
) (domain.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	user, ok := m.users[userID]
	if !ok || user.OrgID != orgID {
		return domain.User{}, ErrNotFound
	}
	if input.DisplayName != nil {
		name := strings.TrimSpace(*input.DisplayName)
		if name == "" || len([]rune(name)) > 60 {
			return domain.User{}, fmt.Errorf("%w: displayName is invalid", ErrValidation)
		}
		user.DisplayName = name
	}
	if input.Status != nil {
		status := strings.TrimSpace(*input.Status)
		if status != "active" && status != "disabled" {
			return domain.User{}, fmt.Errorf("%w: status must be active or disabled", ErrValidation)
		}
		if status == "disabled" && userID == actorID {
			return domain.User{}, fmt.Errorf("%w: cannot disable yourself", ErrValidation)
		}
		user.Status = status
	}
	if input.Department != nil {
		user.Department = strings.TrimSpace(*input.Department)
	}
	if input.DataScope != nil {
		if err := domain.ValidateDataScope(*input.DataScope); err != nil {
			return domain.User{}, fmt.Errorf("%w: %s", ErrValidation, err)
		}
		user.DataScope = *input.DataScope
	}
	if input.Roles != nil {
		roles := make([]string, 0, len(*input.Roles))
		for _, assignment := range *input.Roles {
			roles = append(roles, assignment.RoleID)
		}
		if err := domain.ValidateTenantRoleAssignment(roles); err != nil {
			return domain.User{}, fmt.Errorf("%w: %s", ErrValidation, err)
		}
		for _, assignment := range *input.Roles {
			if _, ok := m.roleByIDLocked(orgID, assignment.RoleID); !ok {
				return domain.User{}, fmt.Errorf("%w: role %s not found", ErrValidation, assignment.RoleID)
			}
		}
		if err := m.ensureOwnerRemainsLocked(orgID, userID, roles); err != nil {
			return domain.User{}, err
		}
		user.Roles = roles
		user.RoleAssignments = append([]domain.RoleAssignment(nil), (*input.Roles)...)
	}
	m.users[userID] = user
	m.addAuditLocked(orgID, actorID, "member.update", "user", userID, "", traceID)
	return m.userView(user), nil
}

func (m *Memory) ensureOwnerRemainsLocked(orgID, targetID string, nextRoles []string) error {
	hasOwner := false
	for _, role := range nextRoles {
		if role == "owner" {
			hasOwner = true
			break
		}
	}
	if hasOwner {
		return nil
	}
	owners := 0
	for id, user := range m.users {
		if user.OrgID != orgID || id == targetID {
			continue
		}
		for _, role := range m.effectiveRoleIDs(user) {
			if role == "owner" {
				owners++
				break
			}
		}
	}
	if owners == 0 {
		return fmt.Errorf("%w: at least one owner must remain", ErrValidation)
	}
	return nil
}

// applyPermissionChangeLocked 在权限变更审批通过后应用成员角色与数据范围变更。
func (m *Memory) applyPermissionChangeLocked(
	orgID, actorID, approvalID string,
	payload map[string]any,
) error {
	if payload == nil {
		return nil
	}
	operation, _ := payload["operation"].(string)
	if operation != "role_change" {
		return nil
	}
	targetID, _ := payload["targetUserId"].(string)
	if targetID == "" {
		return fmt.Errorf("%w: targetUserId is required", ErrValidation)
	}
	user, ok := m.users[targetID]
	if !ok || user.OrgID != orgID {
		return ErrNotFound
	}

	raw, err := json.Marshal(payload["roles"])
	if err != nil {
		return err
	}
	var assignments []domain.RoleAssignment
	if err := json.Unmarshal(raw, &assignments); err != nil {
		return err
	}
	roles := make([]string, 0, len(assignments))
	for _, assignment := range assignments {
		roles = append(roles, assignment.RoleID)
	}
	if err := domain.ValidateTenantRoleAssignment(roles); err != nil {
		return fmt.Errorf("%w: %s", ErrValidation, err)
	}
	for _, assignment := range assignments {
		if _, ok := m.roleByIDLocked(orgID, assignment.RoleID); !ok {
			return fmt.Errorf("%w: role %s not found", ErrValidation, assignment.RoleID)
		}
	}
	if err := m.ensureOwnerRemainsLocked(orgID, targetID, roles); err != nil {
		return err
	}

	if displayName, ok := payload["displayName"].(string); ok {
		name := strings.TrimSpace(displayName)
		if name == "" {
			return fmt.Errorf("%w: displayName is invalid", ErrValidation)
		}
		user.DisplayName = name
	}
	if department, ok := payload["department"].(string); ok {
		user.Department = strings.TrimSpace(department)
	}
	if scope, ok := payload["dataScope"].(string); ok {
		if err := domain.ValidateDataScope(scope); err != nil {
			return fmt.Errorf("%w: %s", ErrValidation, err)
		}
		user.DataScope = scope
	}
	if status, ok := payload["status"].(string); ok {
		if status != "active" && status != "disabled" {
			return fmt.Errorf("%w: status must be active or disabled", ErrValidation)
		}
		user.Status = status
	}
	user.Roles = roles
	user.RoleAssignments = assignments
	m.users[targetID] = user
	m.addAuditLocked(orgID, actorID, "access.apply", "approval", approvalID, "", "permission-change")
	return nil
}
