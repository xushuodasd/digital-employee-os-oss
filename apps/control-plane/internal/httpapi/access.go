package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

type memberRoleRequest struct {
	RoleID    string     `json:"roleId"`
	ExpiresAt *time.Time `json:"expiresAt"`
}

type memberCreateRequest struct {
	Email       string              `json:"email"`
	DisplayName string              `json:"displayName"`
	Password    string              `json:"password"`
	Department  string              `json:"department"`
	DataScope   string              `json:"dataScope"`
	Roles       []memberRoleRequest `json:"roles"`
}

type memberUpdateRequest struct {
	DisplayName *string              `json:"displayName"`
	Status      *string              `json:"status"`
	Department  *string              `json:"department"`
	DataScope   *string              `json:"dataScope"`
	Roles       *[]memberRoleRequest `json:"roles"`
}

type roleBody struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Permissions []string `json:"permissions"`
}

func normalizeDataScope(scope string) string {
	if scope == "self" || scope == "department" {
		return scope
	}
	return "all"
}

func toRoleAssignments(items []memberRoleRequest) []domain.RoleAssignment {
	result := make([]domain.RoleAssignment, 0, len(items))
	for _, item := range items {
		result = append(result, domain.RoleAssignment{RoleID: strings.TrimSpace(item.RoleID), ExpiresAt: item.ExpiresAt})
	}
	return result
}

func (m *authHandlers) listPermissions(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionRoleRead)) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": domain.PermissionCatalog})
}

func (m *authHandlers) listRoleDefinitions(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionRoleRead)) {
		return
	}
	roles, err := m.store.ListRoleDefinitions(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": roles})
}

func (m *authHandlers) createRoleDefinition(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionRoleManage)) {
		return
	}
	var body roleBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	role, err := m.store.CreateRoleDefinition(
		r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()),
		domain.RoleInput{ID: body.ID, Name: body.Name, Description: body.Description, Permissions: body.Permissions},
	)
	if err != nil {
		m.writeAccessError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, role)
}

func (m *authHandlers) updateRoleDefinition(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionRoleManage)) {
		return
	}
	var body roleBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	role, err := m.store.UpdateRoleDefinition(
		r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()), r.PathValue("roleId"),
		domain.RoleInput{Name: body.Name, Description: body.Description, Permissions: body.Permissions},
	)
	if err != nil {
		m.writeAccessError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, role)
}

func (m *authHandlers) deleteRoleDefinition(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionRoleManage)) {
		return
	}
	if err := m.store.DeleteRoleDefinition(
		r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()), r.PathValue("roleId"),
	); err != nil {
		m.writeAccessError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *authHandlers) createMember(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionMemberManage)) {
		return
	}
	var body memberCreateRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	roles := toRoleAssignments(body.Roles)
	if strings.TrimSpace(body.DataScope) == "" {
		body.DataScope = "all"
	}
	// 非所有者只能创建普通成员；授予 owner/admin 必须由所有者本人操作或走审批。
	if !auth.HasRole(claims, "owner") && containsSensitiveRole(roles) {
		writeError(w, http.StatusForbidden, "FORBIDDEN",
			"only owners can grant owner or admin roles", traceIDFrom(r.Context()))
		return
	}
	user, err := m.store.CreateMember(
		r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()),
		domain.MemberCreate{
			Email:       body.Email,
			DisplayName: body.DisplayName,
			Password:    body.Password,
			Department:  body.Department,
			DataScope:   body.DataScope,
			Roles:       roles,
		},
	)
	if err != nil {
		m.writeAccessError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, user)
}

func (m *authHandlers) updateMember(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionMemberManage)) {
		return
	}
	var body memberUpdateRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	userID := r.PathValue("userId")
	current, err := m.store.GetUser(r.Context(), orgID, userID)
	if err != nil {
		m.writeAccessError(w, r, err)
		return
	}

	update := domain.MemberUpdate{
		DisplayName: body.DisplayName,
		Status:      body.Status,
		Department:  body.Department,
		DataScope:   body.DataScope,
	}
	nextAssignments := currentAssignments(current)
	if body.Roles != nil {
		nextAssignments = toRoleAssignments(*body.Roles)
	}
	nextRoles := make([]string, 0, len(nextAssignments))
	for _, assignment := range nextAssignments {
		nextRoles = append(nextRoles, assignment.RoleID)
	}
	// 非所有者修改 owner/admin 成员，或变更中触及 owner/admin，都先生成审批。
	// 这样既能保护敏感角色，也能阻止管理员直接禁用所有者来绕过审批。
	sensitiveChange := domain.IsHighRiskRoleChange(current.Roles, nextRoles) ||
		containsRoleID(current.Roles, "owner") || containsRoleID(current.Roles, "admin") ||
		containsSensitiveRole(nextAssignments)
	if !auth.HasRole(claims, "owner") && sensitiveChange {
		m.createPermissionChangeApproval(w, r, claims, current, nextAssignments, update)
		return
	}
	if body.Roles != nil {
		update.Roles = &nextAssignments
	}

	user, err := m.store.UpdateMember(
		r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()), userID, update,
	)
	if err != nil {
		m.writeAccessError(w, r, err)
		return
	}
	if update.Status != nil && user.Status == "disabled" {
		m.revokeWorkspaceAccount(user.OrgID, user.ID)
	}
	writeJSON(w, http.StatusOK, user)
}

func (m *authHandlers) revokeWorkspaceAccount(orgID, userID string) {
	if m.terminalHub != nil {
		m.terminalHub.RevokeUser(orgID, userID)
	}
	m.revokeWorkspaceWebUser(orgID, userID)
}

func (m *authHandlers) createPermissionChangeApproval(
	w http.ResponseWriter,
	r *http.Request,
	claims *auth.Claims,
	current domain.User,
	roles []domain.RoleAssignment,
	update domain.MemberUpdate,
) {
	orgID := r.PathValue("orgId")
	users, err := m.store.ListUsers(r.Context(), orgID)
	if err != nil {
		m.writeAccessError(w, r, err)
		return
	}
	approvers := make([]string, 0)
	for _, candidate := range users {
		if candidate.ID == claims.Subject || candidate.Status != "active" {
			continue
		}
		for _, role := range candidate.Roles {
			if role == "owner" {
				approvers = append(approvers, candidate.ID)
				break
			}
		}
	}
	if len(approvers) == 0 {
		writeError(w, http.StatusConflict, "NO_APPROVER",
			"no other owner is available to approve this role change", traceIDFrom(r.Context()))
		return
	}

	payload := map[string]any{
		"operation":    "role_change",
		"targetUserId": current.ID,
		"roles":        roles,
	}
	if update.Department != nil {
		payload["department"] = *update.Department
	}
	if update.DisplayName != nil {
		payload["displayName"] = *update.DisplayName
	}
	if update.DataScope != nil {
		payload["dataScope"] = *update.DataScope
	}
	if update.Status != nil {
		payload["status"] = *update.Status
	}

	approval, err := m.store.CreateApproval(
		r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()),
		domain.ApprovalCreate{
			Kind:       "permission_change",
			Title:      "权限变更：" + current.DisplayName,
			Summary:    "调整成员角色或数据范围，审批通过后自动生效。",
			Mode:       "any",
			SourceType: "member",
			SourceID:   current.ID,
			Payload:    payload,
			Approvers:  approvers,
			Submit:     true,
		},
	)
	if err != nil {
		m.writeAccessError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{
		"status":   "pending_approval",
		"message":  "敏感角色变更已提交审批，通过后生效",
		"approval": approval,
	})
}

func containsSensitiveRole(assignments []domain.RoleAssignment) bool {
	for _, assignment := range assignments {
		if assignment.RoleID == "owner" || assignment.RoleID == "admin" {
			return true
		}
	}
	return false
}

func containsRoleID(roles []string, target string) bool {
	for _, role := range roles {
		if role == target {
			return true
		}
	}
	return false
}

// currentAssignments 把当前角色转换为带到期时间的授权，供审批通过后原样应用。
func currentAssignments(user domain.User) []domain.RoleAssignment {
	if len(user.RoleAssignments) > 0 {
		return append([]domain.RoleAssignment(nil), user.RoleAssignments...)
	}
	result := make([]domain.RoleAssignment, 0, len(user.Roles))
	for _, role := range user.Roles {
		result = append(result, domain.RoleAssignment{RoleID: role})
	}
	return result
}

func (m *authHandlers) writeAccessError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "NOT_FOUND", "resource not found", traceIDFrom(r.Context()))
	case errors.Is(err, store.ErrConflict):
		writeError(w, http.StatusConflict, "CONFLICT", "resource conflict", traceIDFrom(r.Context()))
	case errors.Is(err, store.ErrForbidden):
		writeError(w, http.StatusForbidden, "FORBIDDEN", "operation is not allowed", traceIDFrom(r.Context()))
	case errors.Is(err, store.ErrValidation):
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
	default:
		m.writeStoreError(w, r, err, "NOT_FOUND")
	}
}
